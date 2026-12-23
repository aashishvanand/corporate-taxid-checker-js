/**
 * Online-check proxy for the corporate-taxid-checker-js demo.
 *
 * Browsers can't call VIES / ABN Lookup directly (no CORS headers), so the demo calls
 * this Worker instead:
 *
 *   validateTaxId('BE', 'BE0417497106', { online: true, endpoint: 'https://<worker>/check' })
 *
 * It is deliberately *not* an open proxy: it accepts only `{ countryCode, taxId }`,
 * only for countries with a wired-up registry, and only ever calls the fixed registry
 * URLs inside `checkOnline`. Results are cached at the edge and requests are rate-limited
 * per IP so the Worker's egress IPs don't get throttled by VIES.
 */
import { checkOnline, getOnlineProvider, normalizeForVies } from '../../src/online';
import type { OnlineCheckResult } from '../../src/online';
import { matchTaxId, countryHasOnlineEntry } from '../../src/match';

type LocalDecision =
    | { ok: true; onlineCountry: string }
    | { ok: false; result: OnlineCheckResult };

/**
 * Full offline validation (regex + check digit) before spending VIES / ABN quota, and the
 * privacy gate: only a value whose *matched entry* is online-capable may reach a registry.
 * A valid IT Codice Fiscale or AU TFN passes regex + checksum, but it is personal data and
 * not a VAT number / ABN, so it gets `not_supported` and is never sent upstream.
 */
function localDecision(countryCode: string, taxId: string): LocalDecision {
    // Territory aliases cover the VIES prefixes (EL → GR, XI → GB).
    const local = matchTaxId(countryCode, taxId.toUpperCase());
    if (!local || !local.regexValid) return { ok: false, result: { status: 'invalid', reason: 'LOCAL_FORMAT_MISMATCH' } };
    if (local.checkSumCheckPresent && !local.checkSum) {
        return { ok: false, result: { status: 'invalid', reason: 'LOCAL_CHECKSUM_MISMATCH' } };
    }
    if (!local.onlineCheckPresent || !local.onlineCountry) return { ok: false, result: { status: 'not_supported' } };
    return { ok: true, onlineCountry: local.onlineCountry };
}

export interface Env {
    /** Comma-separated list of allowed origins, or "*". */
    ALLOWED_ORIGINS?: string;
    /** ABN Lookup GUID (secret): `wrangler secret put ABR_GUID` */
    ABR_GUID?: string;
    /** Optional UK HMRC OAuth bearer access token (secret): `wrangler secret put HMRC_ACCESS_TOKEN` */
    HMRC_ACCESS_TOKEN?: string;
    /**
     * Optional shared secret. When set, requests must send it as
     * `Authorization: Bearer <token>` or `X-API-Token: <token>`.
     * `wrangler secret put API_TOKEN`
     */
    API_TOKEN?: string;
    /**
     * Only for deployments behind another proxy (not Cloudflare): the header that proxy sets
     * to the client IP, e.g. "X-Forwarded-For". Leave unset on Cloudflare, where only
     * CF-Connecting-IP is trusted: anyone can send X-Forwarded-For and pick their own
     * rate-limit bucket.
     */
    TRUSTED_IP_HEADER?: string;
    /** Workers Rate Limiting binding (see wrangler.jsonc). Optional. */
    RATE_LIMITER?: { limit(opts: { key: string }): Promise<{ success: boolean }> };
}

const VALID_TTL = 60 * 60 * 24; // registered numbers rarely get deregistered within a day
const INVALID_TTL = 60 * 60;    // short, so a newly registered number shows up quickly
const MAX_BODY = 1024;

function corsHeaders(req: Request, env: Env): Record<string, string> {
    const origin = req.headers.get('Origin') || '';
    const allowed = (env.ALLOWED_ORIGINS || '').split(',').map((s) => s.trim()).filter(Boolean);
    const allow = allowed.includes('*') ? '*' : allowed.includes(origin) ? origin : '';
    const h: Record<string, string> = { Vary: 'Origin' };
    if (allow) {
        h['Access-Control-Allow-Origin'] = allow;
        h['Access-Control-Allow-Methods'] = 'POST, OPTIONS';
        h['Access-Control-Allow-Headers'] = 'Content-Type, Accept, Authorization, X-API-Token';
        h['Access-Control-Max-Age'] = '86400';
    }
    return h;
}

function json(body: unknown, status: number, headers: Record<string, string>, extra: Record<string, string> = {}): Response {
    return new Response(JSON.stringify(body), {
        status,
        headers: {
            'Content-Type': 'application/json',
            'X-Content-Type-Options': 'nosniff',
            ...headers,
            ...extra,
        },
    });
}

/**
 * Reads the request body, aborting as soon as it exceeds `limit` bytes.
 * A whole-body `req.text()` would buffer an oversized upload before the size check,
 * so concurrent large POSTs could exhaust isolate memory before returning 413.
 * `Content-Length` is only a fast path — the streamed byte count is authoritative.
 */
async function readBodyWithLimit(req: Request, limit: number): Promise<string | null> {
    const declared = Number(req.headers.get('content-length'));
    if (Number.isFinite(declared) && declared > limit) return null;
    if (!req.body) return '';

    const reader = req.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > limit) {
                reader.cancel().catch(() => undefined); // not awaited: it may never settle
                return null;
            }
            text += decoder.decode(value, { stream: true });
        }
        text += decoder.decode();
        return text;
    } finally {
        try { reader.releaseLock(); } catch { /* already released by cancel */ }
    }
}

/**
 * Cache key per registry lookup. `onlineCountry` is the registry country (GR for Greece
 * whether the caller sent GR or EL, XI for Northern Ireland whether it sent XI or GB).
 */
export function cacheKey(onlineCountry: string, taxId: string): Request {
    const provider = getOnlineProvider(onlineCountry);
    let id: string;
    if (provider === 'abr') {
        id = taxId.replace(/\D/g, '');
    } else if (provider === 'brreg') {
        id = taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/^NO/, '').replace(/MVA$/, '');
    } else if (provider === 'swiss_uid') {
        id = taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/(MWST|TVA|IVA|TPV)$/, '');
    } else if (provider === 'hmrc') {
        id = taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/^GB/, '');
    } else {
        id = normalizeForVies(onlineCountry, taxId);
    }
    return new Request(`https://online-check.cache/${onlineCountry}/${encodeURIComponent(id)}`);
}

/**
 * Rate-limit key. The two ingress modes are exclusive: with TRUSTED_IP_HEADER set, only
 * that header (which the deployment's own proxy must overwrite, and which must be the
 * Worker's only ingress) is read; otherwise only CF-Connecting-IP, which Cloudflare sets.
 */
function clientKey(req: Request, env: Env): string {
    const header = env.TRUSTED_IP_HEADER || 'CF-Connecting-IP';
    const value = req.headers.get(header)?.split(',')[0]?.trim();
    return value || 'unknown';
}

/** Only JSON bodies: a CORS-simple text/plain POST from any site must not trigger lookups. */
function isJsonRequest(req: Request): boolean {
    const type = (req.headers.get('Content-Type') || '').split(';')[0].trim().toLowerCase();
    return type === 'application/json';
}

function requestToken(req: Request): string {
    const auth = req.headers.get('Authorization') || '';
    if (auth.toLowerCase().startsWith('bearer ')) return auth.slice('bearer '.length).trim();
    return req.headers.get('X-API-Token')?.trim() || '';
}

/** Constant-time comparison so a wrong token cannot be guessed byte by byte. */
function tokensEqual(a: string, b: string): boolean {
    if (a.length !== b.length) return false;
    let diff = 0;
    for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
    return diff === 0;
}

export async function handle(req: Request, env: Env, ctx?: { waitUntil(p: Promise<unknown>): void }): Promise<Response> {
    const cors = corsHeaders(req, env);
    const url = new URL(req.url);

    if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: { ...cors, 'X-Content-Type-Options': 'nosniff' } });
    // "/check" on workers.dev, "/api/check" when routed on the demo's own hostname
    if (url.pathname !== '/check' && url.pathname !== '/api/check') return json({ error: 'not_found' }, 404, cors);
    if (req.method !== 'POST') return json({ error: 'method_not_allowed' }, 405, cors, { Allow: 'POST, OPTIONS' });

    // Fail closed: without the binding there is no rate limit at all.
    if (!env.RATE_LIMITER) {
        return json({ status: 'unavailable', reason: 'RATE_LIMITER_NOT_CONFIGURED' }, 503, cors);
    }
    const { success } = await env.RATE_LIMITER.limit({ key: clientKey(req, env) });
    if (!success) return json({ status: 'unavailable', reason: 'RATE_LIMITED' }, 429, cors, { 'Retry-After': '60' });

    // Optional shared secret, for when CORS is not enough (non-browser clients).
    if (env.API_TOKEN && !tokensEqual(requestToken(req), env.API_TOKEN)) {
        return json({ status: 'unavailable', reason: 'UNAUTHORIZED' } satisfies OnlineCheckResult, 401, cors);
    }

    if (!isJsonRequest(req)) return json({ error: 'unsupported_media_type' }, 415, cors);

    const raw = await readBodyWithLimit(req, MAX_BODY);
    if (raw === null) return json({ error: 'payload_too_large' }, 413, cors);
    let body: any;
    try {
        body = JSON.parse(raw);
    } catch {
        return json({ error: 'invalid_json' }, 400, cors);
    }

    const countryCode = typeof body?.countryCode === 'string' ? body.countryCode.toUpperCase() : '';
    const taxId = typeof body?.taxId === 'string' ? body.taxId.trim() : '';
    if (!/^[A-Z]{2}$/.test(countryCode) || !/^[A-Za-z0-9 . /-]{2,24}$/.test(taxId)) {
        return json({ error: 'invalid_input' }, 400, cors);
    }
    if (!countryHasOnlineEntry(countryCode)) {
        return json({ status: 'not_supported' } satisfies OnlineCheckResult, 200, cors);
    }
    const decision = localDecision(countryCode, taxId);
    if (!decision.ok) {
        // Do not spend registry quota (or send an empty ABN, or a personal ID) on a value
        // that is not that registry's ID.
        return json(decision.result, 200, cors);
    }
    const { onlineCountry } = decision;

    const hasHmrcRequester = body?.hmrcRequesterVrn !== undefined && getOnlineProvider(onlineCountry) === 'hmrc';
    let hmrcRequesterVrn: string | undefined;
    if (hasHmrcRequester) {
        const rawReqVrn = typeof body?.hmrcRequesterVrn === 'string' ? body.hmrcRequesterVrn.trim() : '';
        const reqDecision = rawReqVrn ? localDecision('GB', rawReqVrn) : null;
        if (!reqDecision || !reqDecision.ok || getOnlineProvider(reqDecision.onlineCountry) !== 'hmrc') {
            return json({ status: 'invalid', provider: 'hmrc', reason: 'INVALID_REQUESTER_VRN' } satisfies OnlineCheckResult, 200, cors);
        }
        hmrcRequesterVrn = rawReqVrn;
    }


    const hasRequester = body?.requesterCountryCode !== undefined || body?.requesterVatNumber !== undefined;
    let requesterCountryCode: string | undefined;
    let requesterVatNumber: string | undefined;
    if (hasRequester) {
        const rawReqCountry = typeof body?.requesterCountryCode === 'string' ? body.requesterCountryCode.trim().toUpperCase() : '';
        const rawReqVat = typeof body?.requesterVatNumber === 'string' ? body.requesterVatNumber.trim() : '';
        if (!/^[A-Z]{2}$/.test(rawReqCountry) || !/^[A-Za-z0-9 . /-]{2,24}$/.test(rawReqVat)) {
            return json({ status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' } satisfies OnlineCheckResult, 200, cors);
        }
        const reqDecision = localDecision(rawReqCountry, rawReqVat);
        if (!reqDecision.ok || getOnlineProvider(reqDecision.onlineCountry) !== 'vies') {
            return json({ status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' } satisfies OnlineCheckResult, 200, cors);
        }
        requesterCountryCode = reqDecision.onlineCountry;
        requesterVatNumber = rawReqVat;
    }

    // Consultation numbers are per request (audit proof), so never read or store them in edge cache.
    const bypassCache = hasRequester || hasHmrcRequester;
    const cache = !bypassCache && typeof caches !== 'undefined' ? (caches as any).default as Cache : undefined;
    const key = cache ? cacheKey(onlineCountry, taxId) : undefined;
    if (cache && key) {
        const hit = await cache.match(key);
        if (hit) return json(await hit.json(), 200, cors, { 'X-Cache': 'HIT' });
    }

    const result = await checkOnline(onlineCountry, taxId, {
        abrGuid: env.ABR_GUID,
        hmrcAccessToken: env.HMRC_ACCESS_TOKEN,
        hmrcRequesterVrn,
        timeoutMs: 8000,
        retries: 1,
        requesterCountryCode,
        requesterVatNumber,
    });

    // Never cache "unavailable": the next request should try the registry again
    const ttl = result.status === 'valid' ? VALID_TTL : result.status === 'invalid' ? INVALID_TTL : 0;
    if (cache && key && ttl > 0) {
        const put = cache.put(key, new Response(JSON.stringify(result), {
            headers: { 'Content-Type': 'application/json', 'Cache-Control': `public, max-age=${ttl}` },
        }));
        if (ctx) ctx.waitUntil(put); else await put;
    }

    return json(result, 200, cors, { 'X-Cache': bypassCache ? 'BYPASS' : 'MISS' });
}

export default {
    fetch(req: Request, env: Env, ctx: { waitUntil(p: Promise<unknown>): void }) {
        return handle(req, env, ctx);
    },
};
