/**
 * Tests for bulk validation ergonomics: caller metadata, structured per-item errors,
 * summary helper, and async iterator (#173).
 */
import {
    validateTaxIds,
    validateTaxIdsStream,
    summarizeBulkResults,
} from '../src/index';

describe('bulk ergonomics (#173)', () => {
    test('preserves caller metadata via generics and attaches structured errors', async () => {
        const items = [
            { invoiceId: 'inv-1', countryCode: 'DE', taxId: 'DE136695976' },
            { invoiceId: 'inv-2', countryCode: 'ZZ', taxId: '12345' },
            { invoiceId: 'inv-3', countryCode: 'DE', taxId: 'DE136695977' },
        ];
        const results = await validateTaxIds(items);

        expect(results[0].invoiceId).toBe('inv-1');
        expect(results[0].result).toMatchObject({ isValid: true });
        expect(results[0].error).toBeUndefined();

        expect(results[1].invoiceId).toBe('inv-2');
        expect(results[1].result).toBe('Country code not found');
        expect(results[1].error).toEqual({
            code: 'COUNTRY_NOT_SUPPORTED',
            message: 'Country code not found',
        });

        expect(results[2].invoiceId).toBe('inv-3');
        expect(results[2].result).toMatchObject({ isValid: false });
        expect(results[2].error).toBeUndefined();

        const summary = summarizeBulkResults(results);
        expect(summary).toEqual({
            total: 3,
            valid: 1,
            invalid: 1,
            unavailable: 0,
            unsupported: 1,
            errors: 0,
        });
    });

    test('summarizeBulkResults counts unavailable results', async () => {
        const mockFetch = jest.fn(async () => new Response('down', { status: 503 }));
        const results = await validateTaxIds(
            [{ id: 1, countryCode: 'BE', taxId: 'BE0417497106' }],
            { online: true, fetch: mockFetch as unknown as typeof fetch, retries: 0 },
        );
        expect(summarizeBulkResults(results)).toEqual({
            total: 1,
            valid: 1,
            invalid: 0,
            unavailable: 1,
            unsupported: 0,
            errors: 0,
        });
    });

    test('validateTaxIdsStream yields all results from an async iterable with bounded concurrency', async () => {
        async function* gen() {
            yield { row: 1, countryCode: 'DE', taxId: 'DE136695976' };
            yield { row: 2, countryCode: 'BE', taxId: 'BE0477472701' };
            yield { row: 3, countryCode: 'ZZ', taxId: '000' };
            yield { row: 4, countryCode: 'AT', taxId: 'ATU12345675' };
        }
        const collected = [];
        for await (const item of validateTaxIdsStream(gen(), { concurrency: 2 })) {
            collected.push(item);
        }
        expect(collected).toHaveLength(4);
        expect(collected.map((c) => c.row).sort()).toEqual([1, 2, 3, 4]);
        expect(collected.find((c) => c.row === 3)?.error?.code).toBe('COUNTRY_NOT_SUPPORTED');
    });

    test('validateTaxIdsStream enforces maxItems without off-by-one on exact limit', async () => {
        const items = [
            { countryCode: 'DE', taxId: 'DE136695976' },
            { countryCode: 'BE', taxId: 'BE0477472701' },
        ];
        const exact = [];
        for await (const item of validateTaxIdsStream(items, { maxItems: 2 })) {
            exact.push(item);
        }
        expect(exact).toHaveLength(2);

        await expect(async () => {
            for await (const _item of validateTaxIdsStream(items, { maxItems: 1 })) {
                // drain
            }
        }).rejects.toThrow(RangeError);
    });

    test('validateTaxIdsStream yields immediately before slow source completes and cleans up on early break', async () => {
        let releaseSecond!: () => void;
        const secondGate = new Promise<void>((r) => { releaseSecond = r; });
        let closed = false;
        async function* slowGen() {
            try {
                yield { id: 1, countryCode: 'DE', taxId: 'DE136695976' };
                await secondGate;
                yield { id: 2, countryCode: 'BE', taxId: 'BE0477472701' };
            } finally {
                closed = true;
            }
        }
        for await (const item of validateTaxIdsStream(slowGen(), { concurrency: 5 })) {
            // Item 1 must arrive even though item 2 is still blocked on secondGate.
            expect(item.id).toBe(1);
            break;
        }
        releaseSecond();
        await new Promise((r) => setImmediate(r));
        expect(closed).toBe(true);
    });

    test('validateTaxIdsStream stops promptly when caller AbortSignal fires', async () => {
        const ac = new AbortController();
        const items = [
            { id: 1, countryCode: 'BE', taxId: 'BE0417497106' },
            { id: 2, countryCode: 'DE', taxId: 'DE136695976' },
        ];
        ac.abort();
        const out = [];
        for await (const item of validateTaxIdsStream(items, { online: true, signal: ac.signal })) {
            out.push(item);
        }
        expect(out).toHaveLength(0);
    });
});
