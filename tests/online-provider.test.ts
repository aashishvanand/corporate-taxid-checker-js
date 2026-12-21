/**
 * Tests for explicit OnlineProvider interface and isolated custom registries (#172).
 */
import validateTaxId, {
    checkOnline,
    createOnlineProviderRegistry,
    createProxyProvider,
    defaultProviderRegistry,
    type OnlineProvider,
} from '../src/index';

describe('online provider interface and custom registries (#172)', () => {
    test('defaultProviderRegistry exposes built-in providers safely', () => {
        expect(defaultProviderRegistry.providers.map((p) => p.id)).toEqual(['vies', 'abr', 'hmrc', 'brreg', 'swiss_uid']);
        expect(defaultProviderRegistry.resolve('BE')?.id).toBe('vies');
        expect(defaultProviderRegistry.resolve('EL')?.id).toBe('vies');
        expect(defaultProviderRegistry.resolve('XI')?.id).toBe('vies');
        expect(defaultProviderRegistry.resolve('AU')?.id).toBe('abr');
        expect(defaultProviderRegistry.resolve('GB', 'gb_vat')?.id).toBe('hmrc');
        expect(defaultProviderRegistry.resolve('NO', 'no_mva')?.id).toBe('brreg');
        expect(defaultProviderRegistry.resolve('CH', 'ch_vat')?.id).toBe('swiss_uid');
        expect(defaultProviderRegistry.resolve('LI', 'li_uid')?.id).toBe('swiss_uid');
        expect(defaultProviderRegistry.resolve('US')).toBeNull();
    });

    test('custom registry is isolated and sanitizes provider responses', async () => {
        const calls: string[] = [];
        const customProvider: OnlineProvider = {
            id: 'custom-jp',
            supports: (cc) => cc === 'JP',
            async check(cc, taxId) {
                calls.push(`${cc}:${taxId}`);
                return { status: 'valid', details: { name: 'Example KK' } };
            },
        };
        const registry = createOnlineProviderRegistry([customProvider]);

        // Isolated: does not affect defaultProviderRegistry
        expect(defaultProviderRegistry.resolve('JP')).toBeNull();

        const res = await validateTaxId('JP', '5835678256246', { online: true, registry });
        expect(res).toMatchObject({ isValid: true, onlineStatus: 'valid', onlineDetails: { name: 'Example KK' } });
        expect(calls).toEqual(['JP:5835678256246']);

        // Bad status from a buggy custom provider is sanitized to unavailable
        const buggy: OnlineProvider = {
            id: 'buggy',
            supports: (cc) => cc === 'CH',
            async check() {
                return { status: 'injected' as unknown as 'valid' };
            },
        };
        const badRes = await checkOnline('CH', 'CHE-100.155.212 MWST', { registry: createOnlineProviderRegistry([buggy]) });
        expect(badRes).toEqual({ status: 'unavailable', provider: 'buggy', reason: 'PROXY_UNEXPECTED_RESPONSE' });
    });

    test('createProxyProvider requires explicit allowlist and protects personal IDs', async () => {
        const mockFetch = jest.fn(async () => new Response(JSON.stringify({ status: 'valid', provider: 'custom' }), { status: 200 }));
        const emptyProxy = createProxyProvider({ endpoint: 'https://proxy.test/check' });
        expect(emptyProxy.supports('IT', 'it_cf')).toBe(false);

        const scopedProxy = createProxyProvider({
            id: 'vat-proxy',
            endpoint: 'https://proxy.test/check',
            supportedCountries: ['IT'],
            supportedTypes: ['it_iva'],
        });
        const registry = createOnlineProviderRegistry([scopedProxy]);

        // Personal Codice Fiscale must never be sent.
        const cf = await validateTaxId('IT', 'RSSMRA85T10A562S', {
            online: true,
            registry,
            fetch: mockFetch as unknown as typeof fetch,
        });
        expect(cf).toMatchObject({ isValid: true, onlineStatus: 'not_supported' });
        expect(mockFetch).not.toHaveBeenCalled();

        // Allowed VAT number IS sent.
        const iva = await validateTaxId('IT', 'IT00743110157', {
            online: true,
            registry,
            fetch: mockFetch as unknown as typeof fetch,
        });
        expect(iva).toMatchObject({ isValid: true, onlineStatus: 'valid' });
        expect(mockFetch).toHaveBeenCalledTimes(1);
    });

    test('safe default: arbitrary endpoint still refuses personal IDs', async () => {
        const mockFetch = jest.fn(async () => new Response(JSON.stringify({ status: 'valid' }), { status: 200 }));
        const res = await validateTaxId('SE', '811218-9876', {
            online: true,
            endpoint: 'https://proxy.test/check',
            fetch: mockFetch as unknown as typeof fetch,
        });
        expect(res).toMatchObject({ isValid: true, onlineStatus: 'not_supported' });
        expect(mockFetch).not.toHaveBeenCalled();
    });
});
