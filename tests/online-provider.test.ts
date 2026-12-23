/**
 * Tests for explicit OnlineProvider interface and isolated custom registries (#172).
 */
import validateTaxId, {
    brregProvider,
    checkOnline,
    createMemoryOnlineCache,
    createOnlineProviderRegistry,
    createProxyProvider,
    defaultProviderRegistry,
    type OnlineCheckResult,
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

    describe('registry refusal, key isolation and provider failures', () => {
        const IVA = 'IT00743110157';
        const reply = () => jest.fn(async (url: string | URL | Request, _init?: RequestInit) =>
            new Response(JSON.stringify({ status: 'valid', provider: new URL(String(url)).hostname })));
        const proxy = (endpoint: string, headers?: Record<string, string>) => createOnlineProviderRegistry([
            createProxyProvider({ endpoint, headers, supportedCountries: ['IT'] }),
        ]);

        test('a registry that refuses is final, even when endpoint is set', async () => {
            const mockFetch = reply();
            const opts = {
                registry: createOnlineProviderRegistry([createProxyProvider({ endpoint: 'https://a.test/' })]),
                endpoint: 'https://b.test/',
                fetch: mockFetch as unknown as typeof fetch,
            };
            expect(await checkOnline('IT', IVA, opts)).toEqual({ status: 'not_supported' });
            expect(await validateTaxId('IT', IVA, { ...opts, online: true })).toMatchObject({ onlineStatus: 'not_supported' });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        test('cache and dedupe keys are isolated per endpoint and headers', async () => {
            const mockFetch = reply();
            const keys: string[] = [];
            const memory = createMemoryOnlineCache();
            const common = {
                cache: { get: memory.get, set: (k: string, v: OnlineCheckResult, ttl: number) => { keys.push(k); memory.set(k, v, ttl); } },
                dedupe: true,
                fetch: mockFetch as unknown as typeof fetch,
            };
            const [a, b] = await Promise.all([
                checkOnline('IT', IVA, { ...common, registry: proxy('https://a.test/') }),
                checkOnline('IT', IVA, { ...common, registry: proxy('https://b.test/') }),
            ]);
            expect([a.provider, b.provider]).toEqual(['a.test', 'b.test']);
            await checkOnline('IT', IVA, { ...common, registry: proxy('https://a.test/', { Authorization: 'secret-1' }) });
            await checkOnline('IT', IVA, { ...common, registry: proxy('https://a.test/'), endpointHeaders: { Authorization: 'secret-2' } });
            expect(mockFetch).toHaveBeenCalledTimes(4);
            // Same configuration in a new registry object still hits the cache
            await checkOnline('IT', IVA, { ...common, registry: proxy('https://a.test/') });
            expect(mockFetch).toHaveBeenCalledTimes(4);
            expect(keys.join()).not.toMatch(/secret|a\.test/);
        });

        test('custom providers are recognised by identity, not id', async () => {
            const mockFetch = reply();
            const named = createProxyProvider({ id: 'vies', endpoint: 'https://a.test/', supportedTypes: ['it_cf'] });
            expect(await validateTaxId('IT', 'RSSMRA85T10A562S', {
                online: true,
                registry: createOnlineProviderRegistry([named]),
                fetch: mockFetch as unknown as typeof fetch,
            })).toMatchObject({ onlineStatus: 'valid' });

            // Built-ins never widen which ID types are sent
            const permissive = { providers: [brregProvider], resolve: () => brregProvider };
            const noFetch = reply();
            expect(await validateTaxId('NO', '1234567', {
                online: true, registry: permissive, fetch: noFetch as unknown as typeof fetch,
            })).toMatchObject({ onlineStatus: 'not_supported' });
            expect(noFetch).not.toHaveBeenCalled();
        });

        test('throwing supports()/cacheScope() never rejects; local failures skip provider code', async () => {
            const supports = jest.fn((): boolean => { throw new Error('boom'); });
            const registry = createOnlineProviderRegistry([{ id: 'bad', supports, check: async () => ({ status: 'valid' }) }]);
            expect(await checkOnline('IT', IVA, { registry })).toEqual({ status: 'unavailable', reason: 'PROVIDER_ERROR' });
            expect(await validateTaxId('IT', IVA, { online: true, registry }))
                .toMatchObject({ isValid: true, onlineStatus: 'unavailable', onlineReason: 'PROVIDER_ERROR' });
            supports.mockClear();
            expect(await validateTaxId('IT', 'IT00743110158', { online: true, registry })).toMatchObject({ onlineStatus: 'skipped' });
            expect(supports).not.toHaveBeenCalled();

            const badScope: OnlineProvider = {
                id: 'scope',
                supports: () => true,
                check: async () => ({ status: 'valid' }),
                cacheScope: () => { throw new Error('boom'); },
            };
            expect(await checkOnline('IT', IVA, { registry: createOnlineProviderRegistry([badScope]), dedupe: true }))
                .toMatchObject({ status: 'valid' });
        });

        test('proxy provider reports refused redirects as PROXY_REDIRECT without retrying', async () => {
            const mockFetch = jest.fn(async () => { throw new TypeError('fetch failed', { cause: new Error('unexpected redirect') }); });
            expect(await checkOnline('IT', IVA, { registry: proxy('https://a.test/'), fetch: mockFetch as unknown as typeof fetch }))
                .toMatchObject({ status: 'unavailable', reason: 'PROXY_REDIRECT' });
            expect(mockFetch).toHaveBeenCalledTimes(1);
        });

        test('hmrcRequesterVrn is forwarded to an endpoint, for GB only, and validated', async () => {
            const mockFetch = reply();
            const opts = { endpoint: 'https://a.test/', fetch: mockFetch as unknown as typeof fetch };
            await checkOnline('GB', '123456782', { ...opts, hmrcRequesterVrn: 'GB 123456782' });
            await checkOnline('IT', IVA, { ...opts, hmrcRequesterVrn: '123456782' });
            expect(mockFetch.mock.calls.map((c) => JSON.parse(String(c[1]?.body)))).toEqual([
                { countryCode: 'GB', taxId: '123456782', hmrcRequesterVrn: '123456782' },
                { countryCode: 'IT', taxId: IVA },
            ]);
            expect(await checkOnline('GB', '123456782', { ...opts, hmrcRequesterVrn: 'nope' }))
                .toEqual({ status: 'invalid', provider: 'hmrc', reason: 'INVALID_REQUESTER_VRN' });
            expect(mockFetch).toHaveBeenCalledTimes(2);
        });
    });
});
