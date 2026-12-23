import validateTaxId, {
    checkOnline,
    createMemoryOnlineCache,
} from '../src/index';
import { getOnlineProvider } from '../src/online';
import { handle, cacheKey } from '../worker/src/index';

describe('New online registries: UK HMRC, Norway Brønnøysund, Swiss UID (#195)', () => {
    const workerEnv = {
        ALLOWED_ORIGINS: 'https://demo.test',
        RATE_LIMITER: { limit: async () => ({ success: true }) },
        HMRC_ACCESS_TOKEN: 'hmrc-secret-token',
    };
    const post = (body: unknown) =>
        new Request('https://w.test/check', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json', Origin: 'https://demo.test' },
            body: JSON.stringify(body),
        });

    const realFetch = global.fetch;
    const realCaches = (globalThis as { caches?: unknown }).caches;

    const realHmrcToken = process.env.HMRC_ACCESS_TOKEN;

    beforeEach(() => {
        delete process.env.HMRC_ACCESS_TOKEN;
    });

    afterEach(() => {
        if (realHmrcToken !== undefined) process.env.HMRC_ACCESS_TOKEN = realHmrcToken;
        global.fetch = realFetch;
        if (realCaches === undefined) delete (globalThis as { caches?: unknown }).caches;
        else (globalThis as { caches?: unknown }).caches = realCaches;
    });

    describe('UK HMRC (hmrc)', () => {
        test('validates GB VAT via HMRC v2 with requester consultation number and bypasses cache', async () => {
            const mockFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
                new Response(JSON.stringify({
                    target: {
                        name: 'Example UK Ltd',
                        vatNumber: '123456782',
                        address: { line1: '10 Downing St', postcode: 'SW1A 2AA', countryCode: 'GB' },
                    },
                    consultationNumber: 'ABC123456',
                    processingDate: '2026-12-21T10:00:00+00:00',
                }))
            );
            const cache = createMemoryOnlineCache();

            const res = await checkOnline('GB', 'GB123456782', {
                hmrcAccessToken: 'tok-123',
                hmrcRequesterVrn: '123456782',
                cache,
                dedupe: true,
                fetch: mockFetch as unknown as typeof fetch,
            });
            await checkOnline('GB', 'GB123456782', {
                hmrcAccessToken: 'tok-123',
                hmrcRequesterVrn: '123456782',
                cache,
                dedupe: true,
                fetch: mockFetch as unknown as typeof fetch,
            });

            expect(mockFetch).toHaveBeenCalledTimes(2);
            expect(mockFetch.mock.calls[0][0]).toBe(
                'https://api.service.hmrc.gov.uk/organisations/vat/check-vat-number/lookup/123456782/123456782'
            );
            expect(mockFetch.mock.calls[0][1]?.redirect).toBe('error');
            expect(mockFetch.mock.calls[0][1]?.headers).toEqual({
                Accept: 'application/vnd.hmrc.2.0+json',
                Authorization: 'Bearer tok-123',
            });
            expect(res).toEqual({
                status: 'valid',
                provider: 'hmrc',
                details: {
                    name: 'Example UK Ltd',
                    address: '10 Downing St, SW1A 2AA, GB',
                    consultationNumber: 'ABC123456',
                    requestDate: '2026-12-21T10:00:00+00:00',
                },
            });
        });

        test('handles missing token, 404, and 401/403', async () => {
            expect(await checkOnline('GB', '123456782', {
                fetch: jest.fn() as unknown as typeof fetch,
            })).toEqual({ status: 'unavailable', provider: 'hmrc', reason: 'HMRC_TOKEN_NOT_CONFIGURED' });

            const notFound = jest.fn(async () => new Response('{}', { status: 404 }));
            expect(await checkOnline('GB', '123456782', {
                hmrcAccessToken: 'tok',
                fetch: notFound as unknown as typeof fetch,
            })).toEqual({ status: 'invalid', provider: 'hmrc', reason: 'NOT_REGISTERED' });

            const unauth = jest.fn(async () => new Response('{}', { status: 401 }));
            expect(await checkOnline('GB', '123456782', {
                hmrcAccessToken: 'bad',
                fetch: unauth as unknown as typeof fetch,
            })).toEqual({ status: 'unavailable', provider: 'hmrc', reason: 'HMRC_UNAUTHORIZED' });
        });

        test('keeps Northern Ireland XI VAT routed to VIES instead of HMRC', async () => {
            const mockFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
                new Response(JSON.stringify({ valid: true, name: 'NI Trader' }))
            );
            const res = await validateTaxId('GB', 'XI123456782', {
                online: true,
                fetch: mockFetch as unknown as typeof fetch,
            });
            expect(res).toMatchObject({ isValid: true, onlineStatus: 'valid' });
            expect(mockFetch.mock.calls[0][0]).toContain('vies/rest-api/check-vat-number');
        });

        test('Worker forwards HMRC_ACCESS_TOKEN and bypasses cache when hmrcRequesterVrn is set', async () => {
            global.fetch = jest.fn(async () =>
                new Response(JSON.stringify({
                    target: { name: 'UK Co', vatNumber: '123456782' },
                    consultationNumber: 'HMRC-999',
                    processingDate: '2026-12-21T10:00:00Z',
                }))
            ) as unknown as typeof fetch;
            const cacheMatch = jest.fn();
            const cachePut = jest.fn();
            (globalThis as { caches?: unknown }).caches = { default: { match: cacheMatch, put: cachePut } };

            const res = await handle(post({
                countryCode: 'GB',
                taxId: 'GB123456782',
                hmrcRequesterVrn: '123456782',
            }), workerEnv);
            expect(res.status).toBe(200);
            expect(res.headers.get('X-Cache')).toBe('BYPASS');
            expect(await res.json()).toEqual({
                status: 'valid',
                provider: 'hmrc',
                details: { name: 'UK Co', consultationNumber: 'HMRC-999', requestDate: '2026-12-21T10:00:00Z' },
            });
            expect(cacheMatch).not.toHaveBeenCalled();
            expect(cachePut).not.toHaveBeenCalled();
        });
    });

    describe('Norway Brønnøysund (brreg)', () => {
        test('requires registrertIMvaregisteret === true (not just entity existence)', async () => {
            const mvaYes = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
                new Response(JSON.stringify({
                    organisasjonsnummer: '974760673',
                    navn: 'BRØNNØYSUNDREGISTRENE',
                    registrertIMvaregisteret: true,
                    forretningsadresse: { adresse: ['Havnegata 48'], postnummer: '8900', poststed: 'BRØNNØYSUND', land: 'Norge' },
                }))
            );
            const ok = await checkOnline('NO', 'NO974760673MVA', { fetch: mvaYes as unknown as typeof fetch });
            expect(ok).toEqual({
                status: 'valid',
                provider: 'brreg',
                details: {
                    name: 'BRØNNØYSUNDREGISTRENE',
                    address: 'Havnegata 48, 8900 BRØNNØYSUND, Norge',
                    status: 'MVA Registered',
                },
            });
            expect(mvaYes.mock.calls[0][1]?.redirect).toBe('error');

            const mvaNo = jest.fn(async () =>
                new Response(JSON.stringify({
                    organisasjonsnummer: '974760673',
                    navn: 'Non-VAT Entity AS',
                    registrertIMvaregisteret: false,
                }))
            );
            expect(await checkOnline('NO', '974760673', { fetch: mvaNo as unknown as typeof fetch })).toEqual({
                status: 'invalid',
                provider: 'brreg',
                details: { name: 'Non-VAT Entity AS', status: 'Not MVA Registered' },
                reason: 'NOT_MVA_REGISTERED',
            });

            const bankrupt = jest.fn(async () =>
                new Response(JSON.stringify({
                    navn: 'Closed AS',
                    registrertIMvaregisteret: true,
                    konkurs: true,
                }))
            );
            expect(await checkOnline('NO', '974760673', { fetch: bankrupt as unknown as typeof fetch })).toEqual({
                status: 'invalid',
                provider: 'brreg',
                details: { name: 'Closed AS', status: 'Bankrupt' },
                reason: 'NOT_ACTIVE',
            });
        });

        test('privacy gate: no_voec is never sent to Brønnøysund', async () => {
            const mockFetch = jest.fn();
            const res = await validateTaxId('NO', '1234567', {
                online: true,
                fetch: mockFetch as unknown as typeof fetch,
            });
            expect(res).toMatchObject({ isValid: true, onlineStatus: 'not_supported' });
            expect(mockFetch).not.toHaveBeenCalled();
        });
    });

    describe('Swiss / Liechtenstein UID register (swiss_uid)', () => {
        test('parses ValidateVatNumber SOAP response (active, inactive, rate-limited)', async () => {
            const okFetch = jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
                new Response(
                    '<s:Envelope><s:Body><ValidateVatNumberResponse><ValidateVatNumberResult>true</ValidateVatNumberResult></ValidateVatNumberResponse></s:Body></s:Envelope>',
                    { headers: { 'Content-Type': 'text/xml' } }
                )
            );
            const ok = await checkOnline('CH', 'CHE-100.155.212 MWST', { fetch: okFetch as unknown as typeof fetch });
            expect(ok).toEqual({ status: 'valid', provider: 'swiss_uid', details: { status: 'Active' } });
            expect(okFetch.mock.calls[0][1]?.redirect).toBe('error');
            expect(String(okFetch.mock.calls[0][1]?.body)).toContain('<uid:vatNumber>CHE100155212</uid:vatNumber>');

            const inactiveFetch = jest.fn(async () =>
                new Response('<s:Envelope><s:Body><ValidateVatNumberResult>false</ValidateVatNumberResult></s:Body></s:Envelope>')
            );
            expect(await checkOnline('CH', 'CHE-100.155.212 MWST', { fetch: inactiveFetch as unknown as typeof fetch })).toEqual({
                status: 'invalid',
                provider: 'swiss_uid',
                details: { status: 'Inactive' },
                reason: 'NOT_VAT_REGISTERED',
            });

            const limitedFetch = jest.fn(async () =>
                new Response('<s:Fault><faultstring>Request_limit_exceeded</faultstring></s:Fault>')
            );
            expect(await checkOnline('CH', 'CHE-100.155.212 MWST', {
                retries: 0,
                fetch: limitedFetch as unknown as typeof fetch,
            })).toEqual({ status: 'unavailable', provider: 'swiss_uid', reason: 'RATE_LIMITED' });
        });

        test('LI uses ValidateUID, so a registered UID without VAT is not reported invalid', async () => {
            const uidFetch = (result: boolean) => jest.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
                new Response(`<s:Envelope><s:Body><ValidateUIDResponse><ValidateUIDResult>${result}</ValidateUIDResult></ValidateUIDResponse></s:Body></s:Envelope>`));
            const okFetch = uidFetch(true);
            expect(await validateTaxId('LI', 'CHE109322551', { online: true, fetch: okFetch as unknown as typeof fetch }))
                .toMatchObject({ isValid: true, onlineStatus: 'valid' });
            const init = okFetch.mock.calls[0][1];
            expect(String(init?.body)).toContain('<uid:ValidateUID><uid:uid>CHE109322551</uid:uid></uid:ValidateUID>');
            expect(new Headers(init?.headers).get('SOAPAction')).toContain('IPublicServices/ValidateUID"');

            expect(await checkOnline('LI', 'CHE123456788', { fetch: uidFetch(false) as unknown as typeof fetch }))
                .toMatchObject({ status: 'invalid', reason: 'NOT_REGISTERED' });
        });

        test('privacy gate: li_vat (5 digits) is never sent to Swiss UID register', async () => {
            const mockFetch = jest.fn();
            const res = await validateTaxId('LI', '12345', {
                online: true,
                fetch: mockFetch as unknown as typeof fetch,
            });
            expect(res).toMatchObject({ isValid: true, onlineStatus: 'not_supported' });
            expect(mockFetch).not.toHaveBeenCalled();
        });

        test('cacheKey normalizes hmrc, brreg, and swiss_uid consistently', () => {
            expect(getOnlineProvider('GB')).toBe('hmrc');
            expect(getOnlineProvider('NO')).toBe('brreg');
            expect(getOnlineProvider('CH')).toBe('swiss_uid');
            expect(getOnlineProvider('LI')).toBe('swiss_uid');

            expect(cacheKey('GB', 'GB123456782').url).toBe(cacheKey('GB', '123456782').url);
            expect(cacheKey('NO', 'NO974760673MVA').url).toBe(cacheKey('NO', '974760673').url);
            expect(cacheKey('CH', 'CHE-100.155.212 MWST').url).toBe(cacheKey('CH', 'CHE100155212TVA').url);
        });
    });
});
