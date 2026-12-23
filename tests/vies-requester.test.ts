import validateTaxId, { checkOnline, createMemoryOnlineCache } from '../src/index';
import { handle } from '../worker/src/index';

describe('VIES requester VAT and consultation number (audit proof)', () => {
    const workerEnv = {
        ALLOWED_ORIGINS: 'https://demo.test',
        RATE_LIMITER: { limit: async () => ({ success: true }) },
    };

    const realFetch = global.fetch;
    const realCaches = (globalThis as { caches?: unknown }).caches;

    afterEach(() => {
        global.fetch = realFetch;
        if (realCaches === undefined) delete (globalThis as { caches?: unknown }).caches;
        else (globalThis as { caches?: unknown }).caches = realCaches;
    });

    test('checkOnline sends requesterMemberStateCode/requesterNumber and returns consultationNumber/requestDate', async () => {
        const mockFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
            new Response(JSON.stringify({
                valid: true,
                name: 'NV Anheuser-Busch InBev',
                address: 'Grote Markt 1',
                requestIdentifier: 'WAPIAAAAW1234567',
                requestDate: '2026-12-21T10:00:00.000Z',
            }))
        );

        const result = await checkOnline('BE', 'BE0417497106', {
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'GR',
            requesterVatNumber: 'EL094014201',
        });

        expect(result).toEqual({
            status: 'valid',
            provider: 'vies',
            details: {
                name: 'NV Anheuser-Busch InBev',
                address: 'Grote Markt 1',
                consultationNumber: 'WAPIAAAAW1234567',
                requestDate: '2026-12-21T10:00:00.000Z',
            },
        });
        const sentBody = JSON.parse(String(mockFetch.mock.calls[0][1]?.body));
        expect(sentBody).toEqual({
            countryCode: 'BE',
            vatNumber: '0417497106',
            requesterMemberStateCode: 'EL',
            requesterNumber: '094014201',
        });
    });

    test('preserves consultationNumber/requestDate even on valid: false responses', async () => {
        const mockFetch = jest.fn(async () =>
            new Response(JSON.stringify({
                valid: false,
                requestIdentifier: 'WAPIAAAAW9999999',
                requestDate: '2026-12-21T11:00:00.000Z',
            }))
        );

        const result = await checkOnline('BE', 'BE0417497106', {
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'DE',
            requesterVatNumber: 'DE136695976',
        });

        expect(result).toEqual({
            status: 'invalid',
            provider: 'vies',
            reason: 'NOT_REGISTERED',
            details: {
                consultationNumber: 'WAPIAAAAW9999999',
                requestDate: '2026-12-21T11:00:00.000Z',
            },
        });
    });

    test('bypasses cache and in-flight dedupe when requester VAT is supplied', async () => {
        let count = 0;
        const mockFetch = jest.fn(async () => {
            count++;
            return new Response(JSON.stringify({
                valid: true,
                name: 'Example Co',
                requestIdentifier: `REQ-${count}`,
                requestDate: '2026-12-21T10:00:00.000Z',
            }));
        });
        const cache = createMemoryOnlineCache();

        const opts = {
            fetch: mockFetch as unknown as typeof fetch,
            cache,
            dedupe: true,
            requesterCountryCode: 'DE',
            requesterVatNumber: 'DE136695976',
        };
        const [r1, r2] = await Promise.all([
            checkOnline('BE', 'BE0417497106', opts),
            checkOnline('BE', 'BE0417497106', opts),
        ]);
        const r3 = await checkOnline('BE', 'BE0417497106', opts);

        expect(mockFetch).toHaveBeenCalledTimes(3);
        expect(new Set([
            r1.details?.consultationNumber,
            r2.details?.consultationNumber,
            r3.details?.consultationNumber,
        ]).size).toBe(3);
    });

    test('refuses half-specified, non-VIES, or checksum-invalid requester VAT without sending a request', async () => {
        const mockFetch = jest.fn();

        // Half-specified on checkOnline
        expect(await checkOnline('BE', 'BE0417497106', {
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'DE',
        })).toEqual({ status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' });

        // Non-EU country on checkOnline
        expect(await checkOnline('BE', 'BE0417497106', {
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'US',
            requesterVatNumber: '94-1577458',
        })).toEqual({ status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' });

        // Bad checksum via validateTaxId (offline check catches it)
        const badChecksum = await validateTaxId('BE', 'BE0417497106', {
            online: true,
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'DE',
            requesterVatNumber: 'DE136695977', // bad check digit
        });
        expect(typeof badChecksum).toBe('object');
        if (typeof badChecksum === 'object') {
            expect(badChecksum.onlineStatus).toBe('invalid');
            expect(badChecksum.onlineReason).toBe('INVALID_REQUESTER_VAT');
        }

        // Personal ID (IT Codice Fiscale) rejected as requester
        const personalReq = await validateTaxId('BE', 'BE0417497106', {
            online: true,
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'IT',
            requesterVatNumber: 'RSSMRA85T10A562S',
        });
        expect(typeof personalReq).toBe('object');
        if (typeof personalReq === 'object') {
            expect(personalReq.onlineStatus).toBe('invalid');
            expect(personalReq.onlineReason).toBe('INVALID_REQUESTER_VAT');
        }

        expect(mockFetch).not.toHaveBeenCalled();
    });

    test('forwards requester fields through proxy endpoint and sanitizes consultationNumber/requestDate', async () => {
        const mockFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
            new Response(JSON.stringify({
                status: 'valid',
                provider: 'vies',
                details: {
                    name: 'NV Anheuser-Busch InBev',
                    consultationNumber: 'WAPI-PROXY-1',
                    requestDate: '2026-12-21T12:00:00Z',
                    extraIgnored: 'nope',
                },
            }))
        );

        const res = await checkOnline('BE', 'BE0417497106', {
            endpoint: 'https://proxy.test/check',
            fetch: mockFetch as unknown as typeof fetch,
            requesterCountryCode: 'DE',
            requesterVatNumber: 'DE136695976',
        });

        expect(JSON.parse(String(mockFetch.mock.calls[0][1]?.body))).toEqual({
            countryCode: 'BE',
            taxId: 'BE0417497106',
            requesterCountryCode: 'DE',
            requesterVatNumber: '136695976',
        });
        expect(res).toEqual({
            status: 'valid',
            provider: 'vies',
            details: {
                name: 'NV Anheuser-Busch InBev',
                consultationNumber: 'WAPI-PROXY-1',
                requestDate: '2026-12-21T12:00:00Z',
            },
        });
    });

    test('Worker forwards valid requester VAT, rejects invalid requester, and bypasses edge cache', async () => {
        const upstream = jest.fn(async () =>
            new Response(JSON.stringify({
                valid: true,
                name: 'NV Anheuser-Busch InBev',
                requestIdentifier: 'WORKER-REQ-1',
                requestDate: '2026-12-21T12:30:00Z',
            }))
        );
        global.fetch = upstream as unknown as typeof fetch;

        const cacheMatch = jest.fn(async () => new Response(JSON.stringify({ status: 'valid', provider: 'vies' })));
        const cachePut = jest.fn(async () => undefined);
        (globalThis as { caches?: unknown }).caches = { default: { match: cacheMatch, put: cachePut } };

        const post = (body: unknown) =>
            new Request('https://w.test/check', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json', Origin: 'https://demo.test' },
                body: JSON.stringify(body),
            });

        // Malformed requester refused before upstream call
        const badRes = await handle(post({
            countryCode: 'BE',
            taxId: 'BE0417497106',
            requesterCountryCode: 'DE',
            requesterVatNumber: 'DE136695977',
        }), workerEnv);
        expect(badRes.status).toBe(200);
        expect(await badRes.json()).toEqual({ status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' });
        expect(upstream).not.toHaveBeenCalled();

        // Valid requester forwarded and edge cache bypassed
        const okRes = await handle(post({
            countryCode: 'BE',
            taxId: 'BE0417497106',
            requesterCountryCode: 'GR',
            requesterVatNumber: 'EL094014201',
        }), workerEnv);
        expect(okRes.status).toBe(200);
        expect(okRes.headers.get('X-Cache')).toBe('BYPASS');
        expect(await okRes.json()).toEqual({
            status: 'valid',
            provider: 'vies',
            details: {
                name: 'NV Anheuser-Busch InBev',
                consultationNumber: 'WORKER-REQ-1',
                requestDate: '2026-12-21T12:30:00Z',
            },
        });
        expect(JSON.parse(String((upstream.mock.calls[0] as unknown[])[1] ? ((upstream.mock.calls[0] as unknown[])[1] as RequestInit).body : ''))).toEqual({
            countryCode: 'BE',
            vatNumber: '0417497106',
            requesterMemberStateCode: 'EL',
            requesterNumber: '094014201',
        });
        expect(cacheMatch).not.toHaveBeenCalled();
        expect(cachePut).not.toHaveBeenCalled();
    });
});
