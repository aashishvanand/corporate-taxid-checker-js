/**
 * Tests for executable LLM tools and nested JSON Schema (#174).
 */
import { executeTaxIdTool } from '../src/index';
import { taxIdTools } from '../src/tools';

describe('executable LLM tools (#174)', () => {
    test('validateTaxIds schema defines nested item properties and no secret fields', () => {
        const bulk = taxIdTools.find((t) => t.name === 'validateTaxIds')!;
        expect(bulk.parameters.properties.items.items).toEqual({
            type: 'object',
            properties: {
                countryCode: expect.objectContaining({ type: 'string' }),
                taxId: expect.objectContaining({ type: 'string' }),
            },
            required: ['countryCode', 'taxId'],
            additionalProperties: false,
        });

        for (const tool of taxIdTools) {
            for (const secretKey of ['abrGuid', 'endpoint', 'endpointHeaders', 'fetch', 'signal']) {
                expect(tool.parameters.properties[secretKey]).toBeUndefined();
            }
        }
    });

    test('executes all 7 tool definitions directly', async () => {
        expect(await executeTaxIdTool('validateTaxId', { countryCode: 'DE', taxId: 'DE136695976' }))
            .toMatchObject({ isValid: true, matchedType: 'de_vat' });

        const bulk = await executeTaxIdTool('validateTaxIds', {
            items: [
                { countryCode: 'DE', taxId: 'DE136695976' },
                { countryCode: 'BE', taxId: 'BE0477472701' },
            ],
        }) as Array<{ result: { isValid: boolean } }>;
        expect(bulk).toHaveLength(2);
        expect(bulk.every((r) => r.result.isValid)).toBe(true);

        const countries = await executeTaxIdTool('getSupportedCountries', {}) as string[];
        expect(countries).toContain('DE');

        expect(await executeTaxIdTool('isCountrySupported', { countryCode: 'EL' })).toBe(true);
        expect(await executeTaxIdTool('getTaxIdInfo', { countryCode: 'DE' })).toEqual(
            expect.arrayContaining([expect.objectContaining({ type: 'de_vat' })]),
        );
        expect(await executeTaxIdTool('sanitize', { input: 'de 136-695.976' })).toEqual(['DE136695976', null]);
        expect(await executeTaxIdTool('maskTaxId', { taxId: 'DE136695976', visibleCount: 4 })).toBe('XXXXXXX5976');
    });

    test('ignores secrets/transport controls supplied by LLM args and uses server-side options', async () => {
        const urls: string[] = [];
        const serverFetch = jest.fn(async (url: string) => {
            urls.push(String(url));
            return new Response(JSON.stringify({ valid: true, name: 'Server Co' }), { status: 200 });
        });
        const res = await executeTaxIdTool(
            'validateTaxId',
            {
                countryCode: 'BE',
                taxId: 'BE0417497106',
                online: true,
                endpoint: 'https://attacker.test/steal',
                endpointHeaders: { Authorization: 'Bearer stolen' },
                abrGuid: 'llm-injected',
            },
            { fetch: serverFetch as unknown as typeof fetch },
        );
        expect(res).toMatchObject({ isValid: true, onlineStatus: 'valid' });
        expect(serverFetch).toHaveBeenCalledTimes(1);
        expect(urls[0]).toContain('ec.europa.eu');
    });

    test('respects allowOnline: false and maxItems server-side guards', async () => {
        const serverFetch = jest.fn(async () => new Response('{}', { status: 200 }));
        const offline = await executeTaxIdTool(
            'validateTaxId',
            { countryCode: 'BE', taxId: 'BE0417497106', onlineCheckRequired: true },
            { allowOnline: false, fetch: serverFetch as unknown as typeof fetch },
        );
        expect(offline).toMatchObject({ isValid: true, onlineStatus: 'not_requested' });
        expect(serverFetch).not.toHaveBeenCalled();

        const tooMany = await executeTaxIdTool(
            'validateTaxIds',
            { items: [{ countryCode: 'DE', taxId: 'DE136695976' }, { countryCode: 'BE', taxId: 'BE0477472701' }] },
            { maxItems: 1 },
        );
        expect(tooMany).toMatchObject({ error: 'TOOL_ERROR' });
    });

    test('returns structured errors for unknown tools and malformed args', async () => {
        expect(await executeTaxIdTool('nope', {})).toMatchObject({ error: 'UNKNOWN_TOOL' });
        expect(await executeTaxIdTool('validateTaxId', { countryCode: 123 })).toMatchObject({ error: 'INVALID_ARGUMENTS' });
        expect(await executeTaxIdTool('validateTaxIds', { items: [{ countryCode: 'DE' }] })).toMatchObject({ error: 'INVALID_ARGUMENTS' });
        expect(await executeTaxIdTool('isCountrySupported', null)).toMatchObject({ error: 'INVALID_ARGUMENTS' });
        expect(await executeTaxIdTool('sanitize', {})).toMatchObject({ error: 'INVALID_ARGUMENTS' });
        expect(await executeTaxIdTool('maskTaxId', {})).toMatchObject({ error: 'INVALID_ARGUMENTS' });
    });
});
