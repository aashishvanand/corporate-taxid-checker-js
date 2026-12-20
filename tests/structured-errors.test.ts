/**
 * Tests for structured offline errors, validationLevel, and validateTaxIdSafe (#169).
 */
import validateTaxId, { validateTaxIdSafe } from '../src/index';

describe('structured offline errors and validateTaxIdSafe (#169)', () => {
    test('preserves legacy string return on validateTaxId for unsupported country', async () => {
        expect(await validateTaxId('ZZ', '12345')).toBe('Country code not found');
    });

    test('validateTaxIdSafe returns structured object for unsupported country', async () => {
        const res = await validateTaxIdSafe('ZZ', '12345');
        expect(res).toMatchObject({
            isValid: false,
            regexValid: false,
            validationLevel: 'format',
            errorCode: 'COUNTRY_NOT_SUPPORTED',
        });
    });

    test('reports INVALID_INPUT for non-string or oversized tax ID', async () => {
        const nonStr = await validateTaxIdSafe('DE', 123 as unknown as string);
        expect(nonStr).toMatchObject({ isValid: false, validationLevel: 'format', errorCode: 'INVALID_INPUT' });

        const huge = await validateTaxIdSafe('DE', '1'.repeat(100));
        expect(huge).toMatchObject({ isValid: false, validationLevel: 'format', errorCode: 'INVALID_INPUT' });
    });

    test('reports FORMAT_MISMATCH when regex does not match', async () => {
        const res = await validateTaxIdSafe('DE', 'BAD');
        expect(res).toMatchObject({
            isValid: false,
            regexValid: false,
            validationLevel: 'format',
            errorCode: 'FORMAT_MISMATCH',
        });
    });

    test('reports CHECKSUM_MISMATCH and validationLevel checksum when check digit fails', async () => {
        const res = await validateTaxIdSafe('DE', 'DE136695977');
        expect(res).toMatchObject({
            isValid: false,
            regexValid: true,
            checkSumCheckPresent: true,
            checkSum: false,
            validationLevel: 'checksum',
            errorCode: 'CHECKSUM_MISMATCH',
        });
    });

    test('reports validationLevel format/checksum/registry across passing checks', async () => {
        const formatOnly = await validateTaxIdSafe('AE', '123456789012345');
        expect(formatOnly).toMatchObject({ isValid: true, validationLevel: 'format' });
        expect(formatOnly.errorCode).toBeUndefined();

        const checksumOnly = await validateTaxIdSafe('DE', 'DE136695976');
        expect(checksumOnly).toMatchObject({ isValid: true, validationLevel: 'checksum' });
        expect(checksumOnly.errorCode).toBeUndefined();

        const mockFetch = jest.fn(async () => new Response(JSON.stringify({ valid: true, name: 'Test' }), { status: 200 }));
        const registryOk = await validateTaxIdSafe('BE', 'BE0417497106', { online: true, fetch: mockFetch as unknown as typeof fetch });
        expect(registryOk).toMatchObject({ isValid: true, onlineStatus: 'valid', validationLevel: 'registry' });

        const downFetch = jest.fn(async () => new Response('err', { status: 503 }));
        const registryDown = await validateTaxIdSafe('BE', 'BE0417497106', {
            online: true,
            fetch: downFetch as unknown as typeof fetch,
            retries: 0,
        });
        expect(registryDown).toMatchObject({ isValid: true, onlineStatus: 'unavailable', validationLevel: 'checksum' });
    });

    test('validateTaxIdSafe snapshots options once and catches throwing getters', async () => {
        let reads = 0;
        const flakyOpts = {
            get online() {
                reads++;
                return reads === 1;
            },
        };
        const res = await validateTaxIdSafe('ZZ', '12345', flakyOpts);
        expect(reads).toBe(1);
        expect(res).toMatchObject({
            isValid: false,
            errorCode: 'COUNTRY_NOT_SUPPORTED',
            onlineStatus: 'skipped',
        });

        const throwingOpts = {
            get online(): boolean {
                throw new Error('getter boom');
            },
        };
        const safe = await validateTaxIdSafe('DE', 'DE136695976', throwingOpts);
        expect(safe).toMatchObject({
            isValid: false,
            validationLevel: 'format',
            errorCode: 'INVALID_INPUT',
        });
    });
});
