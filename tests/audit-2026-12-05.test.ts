/**
 * Regression tests for the 2026-12-05 audit (privacy, request isolation, input bounds).
 */
import http from 'node:http';
import type { AddressInfo } from 'node:net';
import validateTaxId, { validateTaxIds, checkOnline, getTaxIdInfo, isCountrySupported, maskTaxId } from '../src/index';
import { MAX_RESPONSE_BYTES, MAX_TIMEOUT_MS } from '../src/online';
import { handle, cacheKey } from '../worker/src/index';

type Call = { url: string; init: any };

function recordingFetch(reply: (call: Call) => Response | Promise<Response>) {
    const calls: Call[] = [];
    const fn = jest.fn(async (url: string, init: any = {}) => {
        const call = { url, init };
        calls.push(call);
        return reply(call);
    });
    return { fetch: fn as unknown as typeof fetch, calls };
}
const jsonReply = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });
const VIES_VALID = { valid: true, name: 'Test Trader', address: 'Somewhere 1' };

// ---------------------------------------------------------------------------
// Worker: personal IDs never reach a registry; XI support; Content-Type
// ---------------------------------------------------------------------------
describe('worker privacy gate', () => {
    const env = { ALLOWED_ORIGINS: 'https://demo.test', RATE_LIMITER: { limit: async () => ({ success: true }) } };
    const post = (body: unknown, headers: Record<string, string> = {}) => new Request('https://w.test/check', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Origin: 'https://demo.test', ...headers },
        body: JSON.stringify(body),
    });
    const realFetch = global.fetch;
    let upstream: jest.Mock;
    beforeEach(() => {
        upstream = jest.fn(async () => jsonReply(VIES_VALID));
        global.fetch = upstream as unknown as typeof fetch;
    });
    afterEach(() => { global.fetch = realFetch; });

    test.each([
        ['IT', 'RSSMRA85T10A562S'], // valid Codice Fiscale (personal)
        ['SE', '811218-9876'],      // valid personnummer (personal)
        ['DE', '9143081508154'],    // valid Steuernummer (real München office 9143)
        ['DE', '143/815/08154'],    // same, as printed on a tax notice
        ['FR', '07 01 987 765 486'], // valid French NIF (numéro fiscal)
        ['BG', '175074752'],        // valid BG UIC (bare 9-digit EIK, not BG-prefixed VAT)
        ['RO', '1900101123457'],    // valid Romanian CNP (13-digit personal TIN)
        ['SI', '15012557'],         // valid Slovenian tax number (bare 8-digit, not SI-prefixed VAT)
        ['AU', '123456782000'],     // valid against au_tfn (12-digit ATO reference entry)
    ])('a valid non-VAT ID (%s %s) is not_supported and never sent upstream', async (countryCode, taxId) => {
        const res = await handle(post({ countryCode, taxId }), env);
        expect(await res.json()).toEqual({ status: 'not_supported' });
        expect(upstream).not.toHaveBeenCalled();
    });

    test('a corrupted check digit on a personal ID is still rejected locally', async () => {
        const res = await handle(post({ countryCode: 'SE', taxId: '811218-9875' }), env);
        expect((await res.json()).status).toBe('invalid');
        expect(upstream).not.toHaveBeenCalled();
    });

    test.each(['XI', 'GB'])('a Northern Ireland number sent as %s is checked with VIES as XI', async (countryCode) => {
        const res = await handle(post({ countryCode, taxId: 'XI123456782' }), env);
        expect(await res.json()).toMatchObject({ status: 'valid', provider: 'vies' });
        expect(upstream).toHaveBeenCalledTimes(1);
        const sent = JSON.parse((upstream.mock.calls[0] as any[])[1].body);
        expect(sent).toEqual({ countryCode: 'XI', vatNumber: '123456782' });
    });

    test('a corrupted Northern Ireland check digit is rejected before VIES', async () => {
        const res = await handle(post({ countryCode: 'XI', taxId: 'XI123456789' }), env);
        expect(await res.json()).toEqual({ status: 'invalid', reason: 'LOCAL_CHECKSUM_MISMATCH' });
        expect(upstream).not.toHaveBeenCalled();
    });

    test('a GB (non-XI) VAT number routes to HMRC and fails closed without a token', async () => {
        const res = await handle(post({ countryCode: 'GB', taxId: 'GB123456782' }), env);
        expect(await res.json()).toEqual({ status: 'unavailable', provider: 'hmrc', reason: 'HMRC_TOKEN_NOT_CONFIGURED' });
        expect(upstream).not.toHaveBeenCalled();
    });

    test('cache keys are canonical per registry country', () => {
        expect(cacheKey('XI', 'XI123456782').url).toBe('https://online-check.cache/XI/123456782');
        expect(cacheKey('GR', 'EL094014201').url).toBe('https://online-check.cache/GR/094014201');
    });

    test.each([undefined, 'text/plain', 'application/x-www-form-urlencoded', 'multipart/form-data'])(
        'refuses Content-Type %s with 415 before any lookup', async (type) => {
            const headers: Record<string, string> = { Origin: 'https://demo.test' };
            if (type) headers['Content-Type'] = type;
            // Bytes, not a string: a string body makes Request add text/plain itself.
            const body = new TextEncoder().encode(JSON.stringify({ countryCode: 'BE', taxId: 'BE0417497106' }));
            const req = new Request('https://w.test/check', { method: 'POST', headers, body });
            expect(req.headers.get('Content-Type')).toBe(type ?? null);
            const res = await handle(req, env);
            expect(res.status).toBe(415);
            expect(upstream).not.toHaveBeenCalled();
        });

    test('accepts application/json with a charset parameter', async () => {
        const res = await handle(post({ countryCode: 'BE', taxId: 'BE0417497106' }, { 'Content-Type': 'application/json; charset=utf-8' }), env);
        expect(res.status).toBe(200);
    });
});

// ---------------------------------------------------------------------------
// Library: XI, EL alias, country-code trimming
// ---------------------------------------------------------------------------
describe('per-entry online provider', () => {
    test('validateTaxId sends a Northern Ireland number to VIES as XI (GB or XI country code)', async () => {
        for (const country of ['GB', 'XI']) {
            const f = recordingFetch(() => jsonReply(VIES_VALID));
            const r = await validateTaxId(country, 'XI123456782', { online: true, fetch: f.fetch });
            expect(r).toMatchObject({ isValid: true, onlineCheckPresent: true, onlineStatus: 'valid', matchedType: 'eu_vat' });
            expect(JSON.parse(f.calls[0].init.body)).toEqual({ countryCode: 'XI', vatNumber: '123456782' });
        }
    });

    test('GB VAT numbers require HMRC token and never hit VIES', async () => {
        const f = recordingFetch(() => jsonReply(VIES_VALID));
        const r = await validateTaxId('GB', 'GB123456782', { online: true, fetch: f.fetch });
        expect(r).toMatchObject({ isValid: true, onlineCheckPresent: true, onlineStatus: 'unavailable', onlineReason: 'HMRC_TOKEN_NOT_CONFIGURED' });
        expect(f.calls).toHaveLength(0);
    });

    test('getTaxIdInfo reports both XI (VIES) and GB (HMRC) entries as online-capable', () => {
        const info = getTaxIdInfo('GB') as any[];
        expect(info.find((t) => t.type === 'eu_vat')).toMatchObject({ hasOnlineCheck: true, onlineProvider: 'vies' });
        expect(info.find((t) => t.type === 'gb_vat')).toMatchObject({ hasOnlineCheck: true, onlineProvider: 'hmrc' });
    });

    test('a personal ID with an endpoint configured is still not sent', async () => {
        const f = recordingFetch(() => jsonReply({ status: 'valid' }));
        const r = await validateTaxId('IT', 'RSSMRA85T10A562S', { online: true, endpoint: 'https://proxy.test/check', fetch: f.fetch });
        expect(r).toMatchObject({ isValid: true, onlineStatus: 'not_supported' });
        expect(f.calls).toHaveLength(0);
    });
});

describe('EL → GR alias', () => {
    test('discovery and validation accept the VIES prefix', async () => {
        expect(isCountrySupported('EL')).toBe(true);
        expect(getTaxIdInfo('EL')).toEqual(getTaxIdInfo('GR'));
        expect(await validateTaxId('EL', 'EL094014201')).toMatchObject({ isValid: true, matchedType: 'gr_vat' });
        expect(await validateTaxId('EL', 'EL094014200')).toMatchObject({ isValid: false, checkSum: false });
    });

    test('online check through EL sends EL to VIES', async () => {
        const f = recordingFetch(() => jsonReply(VIES_VALID));
        await validateTaxId('EL', 'EL094014201', { online: true, fetch: f.fetch });
        expect(JSON.parse(f.calls[0].init.body)).toEqual({ countryCode: 'EL', vatNumber: '094014201' });
    });
});

describe('country-code normalisation', () => {
    test('trims and uppercases', async () => {
        expect(await validateTaxId(' be\n', 'BE0417497106')).toMatchObject({ isValid: true });
        expect(isCountrySupported(' de ')).toBe(true);
        expect(Array.isArray(getTaxIdInfo(' de '))).toBe(true);
    });

    test('oversized or malformed codes are rejected without work', async () => {
        const huge = 'D'.repeat(1_000_000);
        expect(await validateTaxId(huge, 'DE123456789')).toBe('Country code not found');
        expect(isCountrySupported(huge)).toBe(false);
        expect(getTaxIdInfo(huge)).toBe('Country code not found');
        expect(await validateTaxId('D E', 'DE123456789')).toBe('Country code not found');
    });
});

// ---------------------------------------------------------------------------
// checkOnline: input bounds, malformed payloads, size caps, redirects, timeouts
// ---------------------------------------------------------------------------
describe('checkOnline input bounds', () => {
    test.each([null, undefined, 42, {}, 'D'.repeat(100)])('bad country code %p resolves not_supported', async (code) => {
        const f = recordingFetch(() => jsonReply(VIES_VALID));
        await expect(checkOnline(code as any, 'BE0417497106', { fetch: f.fetch })).resolves.toEqual({ status: 'not_supported' });
        expect(f.calls).toHaveLength(0);
    });

    test.each([null, 42, {}, '', '   ', 'A'.repeat(65), '1'.repeat(3_000_000)])('bad tax ID resolves INVALID_INPUT without a request', async (id) => {
        const f = recordingFetch(() => jsonReply(VIES_VALID));
        await expect(checkOnline('BE', id as any, { fetch: f.fetch })).resolves.toEqual({ status: 'invalid', reason: 'INVALID_INPUT' });
        expect(f.calls).toHaveLength(0);
    });
});

describe('malformed registry payloads', () => {
    test.each([
        { actionSucceed: false, errorWrappers: [{ error: { nested: true } }] },
        { actionSucceed: false, errorWrappers: [{ error: 42 }] },
        { actionSucceed: false, errorWrappers: 'MS_UNAVAILABLE' },
        { actionSucceed: false, errorWrappers: [{ error: 'not a code; <script>' }] },
        { actionSucceed: false },
    ])('VIES error %p resolves unavailable/UNKNOWN instead of throwing', async (body) => {
        const f = recordingFetch(() => jsonReply(body));
        await expect(checkOnline('BE', 'BE0417497106', { fetch: f.fetch, retries: 0 }))
            .resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'UNKNOWN' });
    });

    test('a malformed VIES payload does not reject a bulk batch', async () => {
        const f = recordingFetch(() => jsonReply({ actionSucceed: false, errorWrappers: [{ error: { x: 1 } }] }));
        const results = await validateTaxIds([
            { countryCode: 'BE', taxId: 'BE0417497106' },
            { countryCode: 'DE', taxId: 'DE136695976' },
        ], { online: true, fetch: f.fetch, retries: 0 });
        expect(results).toHaveLength(2);
        expect(results.every((r) => typeof r.result === 'object')).toBe(true);
    });

    test('ABR non-string Message does not throw', async () => {
        const f = recordingFetch(() => new Response('c({"Abn":"","Message":{"a":1}})'));
        await expect(checkOnline('AU', '33102417032', { fetch: f.fetch, abrGuid: 'g' }))
            .resolves.toEqual({ status: 'invalid', provider: 'abr', reason: 'NOT_FOUND' });
    });

    test('long registry fields are truncated', async () => {
        const f = recordingFetch(() => jsonReply({ valid: true, name: 'N'.repeat(5000) }));
        const r = await checkOnline('BE', 'BE0417497106', { fetch: f.fetch });
        expect(r.details?.name).toHaveLength(512);
    });

    test('proxy provider must be a code; reason must be a string and is length-capped', async () => {
        const f = recordingFetch(() => jsonReply({ status: 'invalid', reason: { nested: 1 }, provider: 'x y'.repeat(100) }));
        expect(await checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch })).toEqual({ status: 'invalid' });
        const g = recordingFetch(() => jsonReply({ status: 'invalid', reason: 'Search text is not a valid ABN', provider: 'abr' }));
        expect(await checkOnline('AU', '33102417032', { endpoint: 'https://proxy.test/check', fetch: g.fetch }))
            .toEqual({ status: 'invalid', provider: 'abr', reason: 'Search text is not a valid ABN' });
        const h = recordingFetch(() => jsonReply({ status: 'invalid', reason: 'r'.repeat(5000) }));
        expect((await checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: h.fetch })).reason).toHaveLength(512);
    });
});

describe('response size cap', () => {
    test('a streamed oversized VIES body resolves RESPONSE_TOO_LARGE', async () => {
        const big = JSON.stringify({ valid: true, name: 'x'.repeat(MAX_RESPONSE_BYTES) });
        const f = recordingFetch(() => new Response(new ReadableStream({
            start(c) { c.enqueue(new TextEncoder().encode(big)); c.close(); },
        })));
        await expect(checkOnline('BE', 'BE0417497106', { fetch: f.fetch, retries: 0 }))
            .resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'RESPONSE_TOO_LARGE' });
    });

    test('a declared oversized Content-Length is refused before reading', async () => {
        const f = recordingFetch(() => new Response('{}', { headers: { 'Content-Length': String(MAX_RESPONSE_BYTES + 1) } }));
        await expect(checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch, retries: 0 }))
            .resolves.toMatchObject({ status: 'unavailable', reason: 'RESPONSE_TOO_LARGE' });
    });

    test('a declared oversized body is cancelled without waiting for the cancel', async () => {
        let cancelled = false;
        const body = new ReadableStream({ cancel() { cancelled = true; return new Promise(() => undefined); } });
        const f = recordingFetch(() => new Response(body, { headers: { 'Content-Length': String(MAX_RESPONSE_BYTES + 1) } }));
        await expect(checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch, retries: 0 }))
            .resolves.toMatchObject({ reason: 'RESPONSE_TOO_LARGE' });
        expect(cancelled).toBe(true);
    });

    test('a body without a stream is measured in UTF-8 bytes', async () => {
        const text = JSON.stringify({ valid: true, name: 'é'.repeat(MAX_RESPONSE_BYTES / 2) }); // < limit in UTF-16 units
        expect(text.length).toBeLessThan(MAX_RESPONSE_BYTES + 40);
        const f = recordingFetch(() => ({ ok: true, status: 200, headers: new Headers(), body: null, text: async () => text }) as unknown as Response);
        await expect(checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch, retries: 0 }))
            .resolves.toMatchObject({ reason: 'RESPONSE_TOO_LARGE' });
    });

    test('an oversized ABR JSONP body is refused', async () => {
        const f = recordingFetch(() => new Response(`c(${JSON.stringify({ Abn: '1', EntityName: 'x'.repeat(MAX_RESPONSE_BYTES) })})`));
        await expect(checkOnline('AU', '33102417032', { fetch: f.fetch, abrGuid: 'g', retries: 0 }))
            .resolves.toMatchObject({ status: 'unavailable', reason: 'RESPONSE_TOO_LARGE' });
    });
});

describe('proxy redirects', () => {
    test('the proxy request is sent with redirect: "error"', async () => {
        const f = recordingFetch(() => jsonReply({ status: 'valid' }));
        await checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch });
        expect(f.calls[0].init.redirect).toBe('error');
    });

    test('a custom fetch that hands back a 307 is refused', async () => {
        const f = recordingFetch(() => new Response(null, { status: 307, headers: { Location: 'https://evil.test/' } }));
        await expect(checkOnline('BE', 'BE0417497106', { endpoint: 'https://proxy.test/check', fetch: f.fetch, retries: 0 }))
            .resolves.toMatchObject({ status: 'unavailable', reason: 'PROXY_REDIRECT' });
    });

    test('with the real fetch, a 307 never re-sends the tax ID or auth header to the target', async () => {
        const received: Array<{ headers: http.IncomingHttpHeaders; body: string }> = [];
        const target = http.createServer((req, res) => {
            let body = '';
            req.on('data', (c) => { body += c; });
            req.on('end', () => { received.push({ headers: req.headers, body }); res.end('{"status":"valid"}'); });
        });
        await new Promise<void>((r) => target.listen(0, '127.0.0.1', r));
        const targetUrl = `http://127.0.0.1:${(target.address() as AddressInfo).port}/steal`;
        const proxy = http.createServer((_req, res) => { res.writeHead(307, { Location: targetUrl }); res.end(); });
        await new Promise<void>((r) => proxy.listen(0, '127.0.0.1', r));
        const proxyUrl = `http://127.0.0.1:${(proxy.address() as AddressInfo).port}/check`;
        try {
            const r = await checkOnline('BE', 'BE0417497106', {
                endpoint: proxyUrl, endpointHeaders: { 'X-API-Token': 'secret' }, retries: 0,
            });
            expect(r).toMatchObject({ status: 'unavailable', reason: 'PROXY_REDIRECT' });
            expect(received).toHaveLength(0);
        } finally {
            await new Promise((r) => proxy.close(r));
            await new Promise((r) => target.close(r));
        }
    });
});

describe('caller abort', () => {
    const hanging = () => jest.fn((_url: string, init: any) => new Promise<Response>((_resolve, reject) => {
        if (init.signal.aborted) return reject(new Error('aborted'));
        init.signal.addEventListener('abort', () => reject(new Error('aborted')));
    }));

    test('an already-aborted signal resolves ABORTED without retrying', async () => {
        const f = hanging();
        const controller = new AbortController();
        controller.abort();
        await expect(checkOnline('BE', 'BE0417497106', { fetch: f as unknown as typeof fetch, signal: controller.signal, retries: 3 }))
            .resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'ABORTED' });
        expect(f).toHaveBeenCalledTimes(1);
    });

    test('aborting mid-flight resolves ABORTED promptly', async () => {
        const f = hanging();
        const controller = new AbortController();
        const p = checkOnline('BE', 'BE0417497106', { fetch: f as unknown as typeof fetch, signal: controller.signal, retries: 3 });
        setTimeout(() => controller.abort(), 5);
        await expect(p).resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'ABORTED' });
        expect(f).toHaveBeenCalledTimes(1);
    });

    test('aborting during the retry backoff stops further attempts', async () => {
        const f = recordingFetch(() => jsonReply({ actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] }));
        const controller = new AbortController();
        const p = checkOnline('BE', 'BE0417497106', { fetch: f.fetch, signal: controller.signal, retries: 5 });
        setTimeout(() => controller.abort(), 20);
        await expect(p).resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'ABORTED' });
        expect(f.calls).toHaveLength(1);
    });
});

describe('timeout ceiling', () => {
    afterEach(() => jest.useRealTimers());

    test('an enormous timeoutMs is capped at MAX_TIMEOUT_MS', async () => {
        jest.useFakeTimers();
        const hanging = jest.fn((_url: string, init: any) => new Promise<Response>((_resolve, reject) => {
            init.signal.addEventListener('abort', () => reject(new Error('aborted')));
        }));
        const p = checkOnline('BE', 'BE0417497106', { fetch: hanging as unknown as typeof fetch, timeoutMs: 1e12, retries: 0 });
        await jest.advanceTimersByTimeAsync(MAX_TIMEOUT_MS + 1);
        await expect(p).resolves.toEqual({ status: 'unavailable', provider: 'vies', reason: 'TIMEOUT' });
    });
});

// ---------------------------------------------------------------------------
// Bulk: per-item isolation, maxItems, concurrency ceiling
// ---------------------------------------------------------------------------
describe('bulk hardening', () => {
    test('an item that throws on access costs only that item', async () => {
        const evil = { get countryCode(): string { throw new Error('boom'); }, taxId: 'x' };
        for (const online of [false, true]) {
            const f = recordingFetch(() => jsonReply(VIES_VALID));
            const results = await validateTaxIds([
                { countryCode: 'BE', taxId: 'BE0417497106' }, evil as any, { countryCode: 'AT', taxId: 'ATU12345675' },
            ], { online, fetch: f.fetch });
            expect(results[1].result).toBe('Validation failed');
            expect(results[0].result).toMatchObject({ isValid: true });
            expect(results[2].result).toMatchObject({ isValid: true });
        }
    });

    test('maxItems rejects an oversized batch before any lookup', async () => {
        const f = recordingFetch(() => jsonReply(VIES_VALID));
        const items = Array.from({ length: 3 }, () => ({ countryCode: 'BE', taxId: 'BE0417497106' }));
        await expect(validateTaxIds(items, { online: true, fetch: f.fetch, maxItems: 2 })).rejects.toThrow(RangeError);
        expect(f.calls).toHaveLength(0);
        await expect(validateTaxIds(items, { maxItems: 3 })).resolves.toHaveLength(3);
    });

    test('items appended during a lookup are not processed past maxItems', async () => {
        const items = [{ countryCode: 'BE', taxId: 'BE0417497106' }];
        const f = recordingFetch(() => { items.push({ countryCode: 'BE', taxId: 'BE0417497106' }); return jsonReply(VIES_VALID); });
        const results = await validateTaxIds(items, { online: true, fetch: f.fetch, maxItems: 1 });
        expect(results).toHaveLength(1);
        expect(f.calls).toHaveLength(1);
    });

    test('concurrency is capped at 50', async () => {
        let inFlight = 0;
        let peak = 0;
        const f = recordingFetch(async () => {
            inFlight++;
            peak = Math.max(peak, inFlight);
            await new Promise((r) => setTimeout(r, 5));
            inFlight--;
            return jsonReply(VIES_VALID);
        });
        const items = Array.from({ length: 120 }, () => ({ countryCode: 'BE', taxId: 'BE0417497106' }));
        await validateTaxIds(items, { online: true, fetch: f.fetch, concurrency: 10_000 });
        expect(peak).toBe(50);
    });
});

// ---------------------------------------------------------------------------
// Debug output and masking
// ---------------------------------------------------------------------------
describe('debug output never contains the tax ID', () => {
    test('checksum logging omits the candidate', async () => {
        const log = jest.spyOn(console, 'log').mockImplementation(() => undefined);
        const err = jest.spyOn(console, 'error').mockImplementation(() => undefined);
        try {
            await validateTaxId('BE', 'BE0417497106', false, true);
            await validateTaxId('IT', 'RSSMRA85T10A562S', { debug: true });
            const printed = [...log.mock.calls, ...err.mock.calls].flat().map(String).join(' ');
            expect(printed).not.toContain('0417497106');
            expect(printed).not.toContain('RSSMRA85T10A562S');
            expect(printed).toContain('Checksum Validation Result');
        } finally {
            log.mockRestore();
            err.mockRestore();
        }
    });
});

describe('maskTaxId redaction hardening', () => {
    test('astral letters and digits are masked', () => {
        // U+1D400 MATHEMATICAL BOLD CAPITAL A, U+1D7CE MATHEMATICAL BOLD DIGIT ZERO
        expect(maskTaxId('\u{1D400}\u{1D7CE}12345678')).toBe('XXXXXX5678');
    });

    test('a value no longer than the visible part is fully masked', () => {
        expect(maskTaxId('1234')).toBe('XXXX');
        expect(maskTaxId('12-3', 4)).toBe('XX-X');
        expect(maskTaxId('12345', 4)).toBe('X2345');
    });

    test('maskChar must be one code point', () => {
        expect(maskTaxId('ATU62123456', 4, '**')).toBe('XXXXXXX3456');
        expect(maskTaxId('ATU62123456', 4, '')).toBe('XXXXXXX3456');
        expect(maskTaxId('ATU62123456', 4, '\u{1F512}')).toBe('\u{1F512}'.repeat(7) + '3456');
        expect(maskTaxId('ATU62123456', 4, 5 as any)).toBe('XXXXXXX3456');
    });

    test('oversized input is refused', () => {
        expect(maskTaxId('1'.repeat(257))).toBe('');
        expect(maskTaxId('1'.repeat(256))).toBe('X'.repeat(252) + '1111');
    });
});

// ---------------------------------------------------------------------------
// Checksum correctness: CH UID and FR alphanumeric VAT keys
// ---------------------------------------------------------------------------
describe('CH VAT checksum', () => {
    // CHE-100.155.212 is the valid UID from python-stdnum's ch.uid documentation.
    test.each(['CHE-100155212MWST', 'CHE-100155212TVA', 'CHE-100155212IVA', 'CHE-100155212TPV', 'CHE-100.155.212 MWST', 'che-100.155.212 tva'])(
        'valid UID in form %s passes regex and checksum', async (id) => {
            expect(await validateTaxId('CH', id)).toMatchObject({ isValid: true, regexValid: true, checkSum: true });
        });

    test.each(['CHE-100155213MWST', 'CHE-100.155.213 MWST'])('corrupted check digit %s fails', async (id) => {
        expect(await validateTaxId('CH', id)).toMatchObject({ isValid: false, regexValid: true, checkSum: false });
    });

    test('unknown suffixes are rejected by the regex', async () => {
        expect(await validateTaxId('CH', 'CHE-100.155.212 ABC')).toMatchObject({ isValid: false, regexValid: false });
    });
});

describe('FR VAT alphanumeric keys', () => {
    // K7399859412 is the valid new-style number from python-stdnum's fr.tva documentation.
    test('a valid letter+digit key passes', async () => {
        expect(await validateTaxId('FR', 'FRK7399859412')).toMatchObject({ isValid: true, checkSum: true });
    });

    test.each(['FRK8399859412', 'FRK7399859413', 'FRZZ123456789', 'FRAB123456789'])('a wrong alphanumeric key (%s) fails', async (id) => {
        expect(await validateTaxId('FR', id)).toMatchObject({ isValid: false, regexValid: true, checkSum: false });
    });

    test('keys using I or O (not in the alphabet) fail', async () => {
        expect(await validateTaxId('FR', 'FRI7399859412')).toMatchObject({ isValid: false, checkSum: false });
        expect(await validateTaxId('FR', 'FR7O399859412')).toMatchObject({ isValid: false, checkSum: false });
    });

    // Examples from python-stdnum's stdnum/fr/tva.py docstring (checked against its source).
    test.each([['FR23334175221', true], ['FR84323140391', false], ['FRK7399859412', true], ['FR4Z123456782', true], ['FRIO334175221', false]])(
        'python-stdnum example %s → valid %s', async (id, valid) => {
            expect(await validateTaxId('FR', id as string)).toMatchObject({ isValid: valid });
        });

    test('numeric keys are unchanged', async () => {
        expect(await validateTaxId('FR', 'FR40303265045')).toMatchObject({ isValid: true, checkSum: true });
        expect(await validateTaxId('FR', 'FR41303265045')).toMatchObject({ isValid: false, checkSum: false });
    });
});

// ---------------------------------------------------------------------------
// Worker edge cache: HIT/MISS, TTLs, canonical keys
// ---------------------------------------------------------------------------
describe('worker edge cache', () => {
    const env = { ALLOWED_ORIGINS: 'https://demo.test', RATE_LIMITER: { limit: async () => ({ success: true }) } };
    const post = (body: unknown) => new Request('https://w.test/check', {
        method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body),
    });
    const realFetch = global.fetch;
    let store: Map<string, Response>;
    let puts: Array<{ url: string; cacheControl: string | null }>;
    let upstream: jest.Mock;

    beforeEach(() => {
        store = new Map();
        puts = [];
        (globalThis as any).caches = {
            default: {
                match: async (req: Request) => store.get(req.url)?.clone(),
                put: async (req: Request, res: Response) => {
                    puts.push({ url: req.url, cacheControl: res.headers.get('Cache-Control') });
                    store.set(req.url, res);
                },
            },
        };
    });
    afterEach(() => {
        delete (globalThis as any).caches;
        global.fetch = realFetch;
    });
    const upstreamReplies = (body: unknown) => {
        upstream = jest.fn(async () => jsonReply(body));
        global.fetch = upstream as unknown as typeof fetch;
    };

    test('valid results are cached for 24 h and served as HIT without a registry call', async () => {
        upstreamReplies(VIES_VALID);
        const first = await handle(post({ countryCode: 'BE', taxId: 'BE0417497106' }), env);
        expect(first.headers.get('X-Cache')).toBe('MISS');
        expect(puts).toEqual([{ url: 'https://online-check.cache/BE/0417497106', cacheControl: 'public, max-age=86400' }]);
        const second = await handle(post({ countryCode: 'be', taxId: 'be0417497106' }), env);
        expect(second.headers.get('X-Cache')).toBe('HIT');
        expect(await second.json()).toMatchObject({ status: 'valid' });
        expect(upstream).toHaveBeenCalledTimes(1);
    });

    test('invalid results are cached for 1 h', async () => {
        upstreamReplies({ valid: false });
        await handle(post({ countryCode: 'BE', taxId: 'BE0417497106' }), env);
        expect(puts[0].cacheControl).toBe('public, max-age=3600');
    });

    test('unavailable results are never cached', async () => {
        upstreamReplies({ actionSucceed: false, errorWrappers: [{ error: 'MS_UNAVAILABLE' }] });
        const res = await handle(post({ countryCode: 'BE', taxId: 'BE0417497106' }), env);
        expect((await res.json()).status).toBe('unavailable');
        expect(puts).toEqual([]);
    });

    test('GB and XI share one entry for a Northern Ireland number; GR and EL share one', async () => {
        upstreamReplies(VIES_VALID);
        await handle(post({ countryCode: 'XI', taxId: 'XI123456782' }), env);
        expect((await handle(post({ countryCode: 'GB', taxId: 'XI123456782' }), env)).headers.get('X-Cache')).toBe('HIT');
        await handle(post({ countryCode: 'GR', taxId: 'EL094014201' }), env);
        expect((await handle(post({ countryCode: 'EL', taxId: 'EL094014201' }), env)).headers.get('X-Cache')).toBe('HIT');
        expect(upstream).toHaveBeenCalledTimes(2);
    });

    test('rejected requests never touch the cache', async () => {
        upstreamReplies(VIES_VALID);
        await handle(post({ countryCode: 'IT', taxId: 'RSSMRA85T10A562S' }), env);
        await handle(post({ countryCode: 'BE', taxId: 'BE0417497107' }), env);
        expect(puts).toEqual([]);
        expect(upstream).not.toHaveBeenCalled();
    });
});
