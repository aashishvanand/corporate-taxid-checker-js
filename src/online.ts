/**
 * Online verification against official registries.
 *
 * - EU member states: VIES (VAT Information Exchange System), which confirms the
 *   number is a *registered, active* VAT number and returns the trader name/address.
 * - Australia: ABN Lookup JSON web service (requires a free GUID from
 *   https://abr.business.gov.au/Tools/WebServices).
 *
 * Uses the global `fetch` (Node 18+, browsers, Cloudflare Workers, Deno, Bun),
 * so there are no runtime dependencies. Browsers cannot call these registries
 * directly (no CORS headers) — pass `endpoint` to route through a proxy such as
 * the Cloudflare Worker in `worker/`.
 */

/**
 * Outcome of an online check.
 *
 * - `valid`         — the registry confirmed the number is registered/active
 * - `invalid`       — the registry says the number is not registered (or inactive)
 * - `unavailable`   — the registry could not answer (down, rate-limited, timeout, misconfigured)
 * - `not_supported` — no online registry is wired up for this country / ID type
 * - `skipped`       — online check requested but not performed because regex/checksum already failed
 * - `not_requested` — online check was not requested
 */
export type OnlineStatus = 'valid' | 'invalid' | 'unavailable' | 'not_supported' | 'skipped' | 'not_requested';

/** Registry details returned on a successful lookup, when the registry provides them. */
export interface OnlineDetails {
    name?: string;
    address?: string;
    /** Registry-specific status text (e.g. ABR "Active" / "Cancelled", Swiss UID VAT status) */
    status?: string;
    /** Consultation number returned when the requester's VAT/VRN is supplied (VIES `requestIdentifier`, HMRC) */
    consultationNumber?: string;
    /** Timestamp returned by the registry for the consultation */
    requestDate?: string;
}

/** Result of {@link checkOnline}. */
export interface OnlineCheckResult {
    status: OnlineStatus;
    /** Which registry answered (e.g. "vies", "abr", "hmrc", "brreg", "swiss_uid") */
    provider?: string;
    details?: OnlineDetails;
    /** Machine-readable reason for `unavailable` / `invalid` (e.g. "MS_UNAVAILABLE", "TIMEOUT") */
    reason?: string;
}

/** Explicit contract implemented by built-in and custom online registries. */
export interface OnlineProvider {
    readonly id: string;
    /** Whether this provider handles the given country (and optional matched entry type). */
    supports(countryCode: string, matchedType?: string): boolean;
    /**
     * Optional discriminator for cache/dedupe keys. Providers that can share an `id` but give
     * different answers (another endpoint, tenant, ...) must return different scopes. It is
     * hashed before use, so it may contain secrets.
     */
    cacheScope?(options: OnlineCheckOptions): string;
    /** Executes a single lookup attempt (retries are handled by `checkOnline`). */
    check(countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult>;
}

/** Isolated collection of online providers (no global mutable state). */
export interface OnlineProviderRegistry {
    readonly providers: readonly OnlineProvider[];
    resolve(countryCode: string, matchedType?: string): OnlineProvider | null;
}

/**
 * Pluggable TTL cache for {@link checkOnline}.
 * Keep caching opt-in because results may contain business or personal data.
 */
export interface OnlineCache {
    get(key: string): OnlineCheckResult | undefined | Promise<OnlineCheckResult | undefined>;
    set(key: string, value: OnlineCheckResult, ttlMs: number): void | Promise<void>;
}

/** Options controlling online verification. */
export interface OnlineCheckOptions {
    /** Per-request timeout in milliseconds. Default 10000. */
    timeoutMs?: number;
    /** Retries for transient registry errors (rate limits, member state down). Default 1. */
    retries?: number;
    /**
     * Proxy endpoint. When set, the library POSTs `{ countryCode, taxId }` as JSON to this URL
     * and expects an {@link OnlineCheckResult} back. Required in browsers.
     *
     * This must be the final URL: redirects are refused (`PROXY_REDIRECT`), so a 307 cannot
     * re-send the tax ID and `endpointHeaders` to another origin.
     */
    endpoint?: string;
    /**
     * Extra headers sent to a configured proxy `endpoint`, for example an auth token
     * (`{ Authorization: 'Bearer …' }`) when the proxy requires one.
     */
    endpointHeaders?: Record<string, string>;
    /** Custom fetch implementation (for testing, or runtimes without a global fetch). */
    fetch?: typeof fetch;
    /** Abort signal to cancel in-flight requests. */
    signal?: AbortSignal;
    /** ABN Lookup GUID for Australian checks. Falls back to the ABR_GUID environment variable. */
    abrGuid?: string;
    /** OAuth bearer access token for UK HMRC Check a UK VAT number API v2. Falls back to HMRC_ACCESS_TOKEN. */
    hmrcAccessToken?: string;
    /** Optional requester UK VRN so HMRC returns a `consultationNumber` (bypasses cache/dedupe). */
    hmrcRequesterVrn?: string;
    /** Isolated custom provider registry. Defaults to built-in registries (VIES, ABR, HMRC, Brønnøysund, Swiss UID). */
    registry?: OnlineProviderRegistry;
    /** Optional matched entry type passed to a custom registry's `supports()` check. */
    matchedType?: string;
    /**
     * Requester's EU/VIES member state code (e.g. `"DE"`, `"EL"`, `"XI"`). Must be paired with
     * `requesterVatNumber` so VIES returns a consultation number (`requestIdentifier`) for audit proof.
     * When set, caching and in-flight deduplication are bypassed because consultation numbers are per request.
     */
    requesterCountryCode?: string;
    /**
     * Requester's own VAT number (with or without country prefix). Must be paired with
     * `requesterCountryCode`.
     */
    requesterVatNumber?: string;
    /**
     * Share one registry request across identical concurrent in-flight lookups.
     * Opt-in (default `false`); bypassed when `signal` is provided so one caller's abort
     * cannot cancel another caller's request.
     */
    dedupe?: boolean;
    /**
     * Pluggable TTL cache for `valid` / `invalid` results. Opt-in (default `undefined`):
     * nothing is retained in memory unless you provide a cache.
     */
    cache?: OnlineCache;
    /**
     * TTL in milliseconds for cached results when `cache` is provided.
     * Defaults to 24 hours for `valid` and 1 hour for `invalid`.
     */
    cacheTtlMs?: number;
}

import { VIES_COUNTRIES, getOnlineProvider } from './providers-meta';
export { getOnlineProvider };

const VIES_URL = 'https://ec.europa.eu/taxation_customs/vies/rest-api/check-vat-number';
const ABR_URL = 'https://abr.business.gov.au/json/AbnDetails.aspx';
const HMRC_URL = 'https://api.service.hmrc.gov.uk/organisations/vat/check-vat-number/lookup';
const BRREG_URL = 'https://data.brreg.no/enhetsregisteret/api/enheter';
const SWISS_UID_URL = 'https://www.uid-wse.admin.ch/V5.0/PublicServices.svc';

const DEFAULT_TIMEOUT_MS = 10000;
/** Upper bound for `timeoutMs`, so a bulk-worker slot cannot be held indefinitely. */
export const MAX_TIMEOUT_MS = 60000;
/** Registry and proxy replies are a few hundred bytes; refuse to buffer anything huge. */
export const MAX_RESPONSE_BYTES = 64 * 1024;
/** Longest value kept from any registry field (trader names and addresses included). */
const MAX_FIELD_LENGTH = 512;
/** Longest tax ID sent upstream; the longest supported format is about 20 characters. */
const MAX_ONLINE_TAX_ID_LENGTH = 64;
const MAX_RETRIES = 5;
const RETRY_BASE_MS = 500;
const RETRY_MAX_MS = 8000;

/** Registry calls may carry a Retry-After hint alongside a transient error. */
type AttemptResult = OnlineCheckResult & { retryAfterMs?: number };

function resolveTimeout(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value) || value <= 0) return DEFAULT_TIMEOUT_MS;
    return Math.min(value, MAX_TIMEOUT_MS);
}

function resolveRetries(value: number | undefined): number {
    if (typeof value !== 'number' || !Number.isFinite(value)) return 1;
    return Math.max(0, Math.min(Math.floor(value), MAX_RETRIES));
}

/** Parses a Retry-After header (delay-seconds or HTTP-date) into milliseconds, capped. */
function parseRetryAfter(value: string | null): number | undefined {
    if (!value) return undefined;
    const seconds = Number(value);
    if (Number.isFinite(seconds) && seconds >= 0) {
        return Math.min(Math.round(seconds * 1000), RETRY_MAX_MS);
    }
    const date = Date.parse(value);
    if (!Number.isNaN(date)) {
        return Math.min(Math.max(0, date - Date.now()), RETRY_MAX_MS);
    }
    return undefined;
}

function withRetryAfter(result: AttemptResult, header: string | null): AttemptResult {
    const retryAfterMs = parseRetryAfter(header);
    if (retryAfterMs !== undefined) result.retryAfterMs = retryAfterMs;
    return result;
}

/** VIES error codes that mean "try again later", not "this number is invalid". */
const VIES_TRANSIENT = new Set([
    'MS_UNAVAILABLE', 'MS_MAX_CONCURRENT_REQ', 'GLOBAL_MAX_CONCURRENT_REQ',
    'SERVICE_UNAVAILABLE', 'TIMEOUT', 'SERVER_BUSY',
]);

/**
 * Normalises a VAT number to the bare national part VIES expects:
 * uppercase, separators removed, country prefix (incl. EL for GR) removed.
 */
export function normalizeForVies(countryCode: string, taxId: string): string {
    const code = countryCode.toUpperCase();
    const viesCode = VIES_COUNTRIES[code] || code;
    let v = taxId.toUpperCase().replace(/[\s./-]/g, '');
    if (v.startsWith(viesCode)) v = v.substring(viesCode.length);
    else if (v.startsWith(code)) v = v.substring(code.length);
    // HU tax number "12345678-1-23": only the first 8 digits are the VAT core
    if (code === 'HU' && /^\d{11}$/.test(v)) v = v.substring(0, 8);
    return v;
}

class TimeoutError extends Error {}
class ResponseTooLargeError extends Error {}
class RedirectError extends Error {}

/**
 * Reads a response body as text, failing once it exceeds {@link MAX_RESPONSE_BYTES}.
 * `Content-Length` is only a fast path: the streamed byte count is authoritative.
 */
async function readLimitedText(res: Response): Promise<string> {
    const declared = Number(res.headers?.get?.('content-length'));
    if (Number.isFinite(declared) && declared > MAX_RESPONSE_BYTES) {
        // Tell the transport to stop reading; not awaited, so a body whose cancel()
        // never settles cannot hold the lookup past its timeout.
        try { res.body?.cancel?.().catch(() => undefined); } catch { /* locked or absent */ }
        throw new ResponseTooLargeError('too large');
    }
    if (!res.body || typeof res.body.getReader !== 'function') {
        // A custom fetch without a stream: the whole body is buffered by text(), so
        // only the size check itself can be bounded. Counted in UTF-8 bytes.
        const text = await res.text();
        if (new TextEncoder().encode(text).byteLength > MAX_RESPONSE_BYTES) throw new ResponseTooLargeError('too large');
        return text;
    }
    const reader = res.body.getReader();
    const decoder = new TextDecoder();
    let total = 0;
    let text = '';
    try {
        for (;;) {
            const { done, value } = await reader.read();
            if (done) break;
            total += value.byteLength;
            if (total > MAX_RESPONSE_BYTES) {
                reader.cancel().catch(() => undefined); // not awaited: see above
                throw new ResponseTooLargeError('too large');
            }
            text += decoder.decode(value, { stream: true });
        }
        return text + decoder.decode();
    } finally {
        try { reader.releaseLock(); } catch { /* released by cancel */ }
    }
}

/** Parses a size-limited JSON body; a non-JSON body (HTML maintenance page) throws SyntaxError. */
async function readLimitedJson(res: Response): Promise<unknown> {
    return JSON.parse(await readLimitedText(res));
}

/**
 * Runs `fetch` and `consume` inside one timeout/abort scope.
 *
 * The body must be read inside that scope: `fetch()` resolves as soon as the response
 * headers arrive, so clearing the timer there would let `res.json()` / `res.text()`
 * hang past `timeoutMs` — and a stalled lookup would hold its bulk-worker slot.
 */
async function withTimeout<T>(
    url: string,
    init: RequestInit,
    opts: OnlineCheckOptions,
    consume: (res: Response) => Promise<T>
): Promise<T> {
    const doFetch = opts.fetch || (typeof fetch !== 'undefined' ? fetch : undefined);
    if (!doFetch) throw new Error('No fetch implementation available; pass options.fetch');

    const controller = new AbortController();
    let timedOut = false;
    const timer = setTimeout(() => { timedOut = true; controller.abort(); }, resolveTimeout(opts.timeoutMs));
    const onAbort = () => controller.abort();
    if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    try {
        const res = await doFetch(url, { ...init, signal: controller.signal });
        // `redirect: 'error'` makes spec-compliant fetches reject; this also covers custom
        // fetch implementations that hand back the 3xx (or an opaque redirect) instead.
        if (init.redirect === 'error' && (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400))) {
            throw new RedirectError('redirect');
        }
        return await consume(res);
    } catch (err) {
        if (timedOut) throw new TimeoutError('timeout');
        throw err;
    } finally {
        clearTimeout(timer);
        opts.signal?.removeEventListener('abort', onAbort);
    }
}

function cleanField(v: unknown): string | undefined {
    if (typeof v !== 'string') return undefined;
    const t = v.trim();
    if (!t || t === '---') return undefined;
    return t.length > MAX_FIELD_LENGTH ? t.substring(0, MAX_FIELD_LENGTH) : t;
}

/** Machine-readable codes only: anything else from a registry is replaced, never passed on. */
function cleanCode(v: unknown): string | undefined {
    return typeof v === 'string' && /^[A-Za-z0-9_.-]{1,64}$/.test(v) ? v : undefined;
}

/** True if `err` is a JSON syntax error (a non-JSON body), not an aborted or failed read. */
function isSyntaxError(err: unknown): boolean {
    return err instanceof SyntaxError || (err as Error)?.name === 'SyntaxError';
}

interface ResolvedRequester {
    countryCode: string;
    vatNumber: string;
}

function hasRequesterOption(opts: OnlineCheckOptions): boolean {
    return opts.requesterCountryCode !== undefined || opts.requesterVatNumber !== undefined;
}

function resolveViesRequester(opts: OnlineCheckOptions): ResolvedRequester | null | 'invalid' {
    if (!hasRequesterOption(opts)) return null;
    if (typeof opts.requesterCountryCode !== 'string' || typeof opts.requesterVatNumber !== 'string') {
        return 'invalid';
    }
    const rawCode = opts.requesterCountryCode.trim().toUpperCase();
    const rawNumber = opts.requesterVatNumber.trim();
    if (!rawCode || !rawNumber || rawCode.length > 8 || rawNumber.length > MAX_ONLINE_TAX_ID_LENGTH) {
        return 'invalid';
    }
    const viesCode = VIES_COUNTRIES[rawCode];
    if (!viesCode) return 'invalid';
    const vatNumber = normalizeForVies(rawCode, rawNumber);
    if (!/^[A-Z0-9]{2,24}$/.test(vatNumber)) return 'invalid';
    return { countryCode: viesCode, vatNumber };
}

async function checkVies(countryCode: string, taxId: string, opts: OnlineCheckOptions): Promise<OnlineCheckResult> {
    const viesCode = VIES_COUNTRIES[countryCode.toUpperCase()];
    const vatNumber = normalizeForVies(countryCode, taxId);
    const requester = resolveViesRequester(opts);
    if (requester === 'invalid') {
        return { status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' };
    }
    const payload: Record<string, string> = { countryCode: viesCode, vatNumber };
    if (requester) {
        payload.requesterMemberStateCode = requester.countryCode;
        payload.requesterNumber = requester.vatNumber;
    }
    return withTimeout(VIES_URL, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Accept: 'application/json' },
        body: JSON.stringify(payload),
    }, opts, async (res) => {
        if (!res.ok) return withRetryAfter({ status: 'unavailable', provider: 'vies', reason: `HTTP_${res.status}` }, res.headers.get('retry-after'));
        let body: any;
        try {
            body = await readLimitedJson(res);
        } catch (err) {
            // A 200 with an HTML maintenance page is not a network failure; an aborted
            // body read still is, and must surface as TIMEOUT.
            if (isSyntaxError(err)) {
                return { status: 'unavailable', provider: 'vies', reason: 'UNEXPECTED_RESPONSE' };
            }
            throw err;
        }

        if (body && body.actionSucceed === false) {
            const wrappers = Array.isArray(body.errorWrappers) ? body.errorWrappers : [];
            const code = cleanCode(wrappers[0]?.error) || 'UNKNOWN';
            if (code === 'INVALID_INPUT') return { status: 'invalid', provider: 'vies', reason: code };
            return { status: 'unavailable', provider: 'vies', reason: code };
        }

        const consultationNumber = cleanField(body?.requestIdentifier);
        const requestDate = cleanField(body?.requestDate);

        // POST returns `valid`; the GET variant returns `isValid`
        const valid = body?.valid ?? body?.isValid;
        if (valid === true) {
            const details: OnlineDetails = { name: cleanField(body.name), address: cleanField(body.address) };
            if (consultationNumber) details.consultationNumber = consultationNumber;
            if (requestDate) details.requestDate = requestDate;
            return {
                status: 'valid',
                provider: 'vies',
                details,
            };
        }
        if (valid === false) {
            const result: OnlineCheckResult = { status: 'invalid', provider: 'vies', reason: 'NOT_REGISTERED' };
            if (consultationNumber || requestDate) {
                const details: OnlineDetails = {};
                if (consultationNumber) details.consultationNumber = consultationNumber;
                if (requestDate) details.requestDate = requestDate;
                result.details = details;
            }
            return result;
        }
        return { status: 'unavailable', provider: 'vies', reason: 'UNEXPECTED_RESPONSE' };
    });
}

async function checkAbr(taxId: string, opts: OnlineCheckOptions): Promise<OnlineCheckResult> {
    const guid = opts.abrGuid
        || (typeof process !== 'undefined' && process.env ? process.env.ABR_GUID : undefined);
    if (!guid) return { status: 'unavailable', provider: 'abr', reason: 'ABR_GUID_NOT_CONFIGURED' };

    const abn = taxId.replace(/\D/g, '');
    const url = `${ABR_URL}?abn=${encodeURIComponent(abn)}&callback=c&guid=${encodeURIComponent(guid)}`;
    return withTimeout(url, { method: 'GET' }, opts, async (res) => {
        if (!res.ok) return withRetryAfter({ status: 'unavailable', provider: 'abr', reason: `HTTP_${res.status}` }, res.headers.get('retry-after'));

        // Response is JSONP: c({...})
        const text = await readLimitedText(res);
        const json = text.substring(text.indexOf('(') + 1, text.lastIndexOf(')'));
        let body: any;
        try {
            body = JSON.parse(json);
        } catch {
            return { status: 'unavailable', provider: 'abr', reason: 'UNEXPECTED_RESPONSE' };
        }
        if (!body || typeof body !== 'object') {
            return { status: 'unavailable', provider: 'abr', reason: 'UNEXPECTED_RESPONSE' };
        }

        if (!body.Abn) {
            const msg = cleanField(body.Message) ?? '';
            if (/GUID/i.test(msg)) return { status: 'unavailable', provider: 'abr', reason: 'ABR_GUID_INVALID' };
            return { status: 'invalid', provider: 'abr', reason: msg || 'NOT_FOUND' };
        }

        const details: OnlineDetails = {
            name: cleanField(body.EntityName),
            address: cleanField([body.AddressState, body.AddressPostcode].filter(Boolean).join(' ')),
            status: cleanField(body.AbnStatus),
        };
        if (body.AbnStatus === 'Active') return { status: 'valid', provider: 'abr', details };
        return { status: 'invalid', provider: 'abr', details, reason: 'NOT_ACTIVE' };
    });
}

const PROXY_STATUSES = new Set<OnlineStatus>(['valid', 'invalid', 'unavailable', 'not_supported']);

function normalizeHmrcVrn(taxId: string): string {
    return taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/^GB/, '');
}

async function checkHmrc(taxId: string, opts: OnlineCheckOptions): Promise<AttemptResult> {
    const token = opts.hmrcAccessToken
        || (typeof process !== 'undefined' && process.env ? process.env.HMRC_ACCESS_TOKEN : undefined);
    if (!token) return { status: 'unavailable', provider: 'hmrc', reason: 'HMRC_TOKEN_NOT_CONFIGURED' };

    const vrn = normalizeHmrcVrn(taxId);
    if (!/^\d{9}(\d{3})?$/.test(vrn)) return { status: 'invalid', provider: 'hmrc', reason: 'INVALID_INPUT' };

    let url = `${HMRC_URL}/${encodeURIComponent(vrn)}`;
    if (opts.hmrcRequesterVrn !== undefined) {
        const reqVrn = typeof opts.hmrcRequesterVrn === 'string' ? normalizeHmrcVrn(opts.hmrcRequesterVrn) : '';
        if (!/^\d{9}(\d{3})?$/.test(reqVrn)) {
            return { status: 'invalid', provider: 'hmrc', reason: 'INVALID_REQUESTER_VRN' };
        }
        url += `/${encodeURIComponent(reqVrn)}`;
    }

    return withTimeout(url, {
        method: 'GET',
        headers: {
            Accept: 'application/vnd.hmrc.2.0+json',
            Authorization: `Bearer ${token}`,
        },
        redirect: 'error',
    }, opts, async (res) => {
        if (res.status === 404) return { status: 'invalid', provider: 'hmrc', reason: 'NOT_REGISTERED' };
        if (res.status === 400) return { status: 'invalid', provider: 'hmrc', reason: 'INVALID_INPUT' };
        if (res.status === 401 || res.status === 403) return { status: 'unavailable', provider: 'hmrc', reason: 'HMRC_UNAUTHORIZED' };
        if (!res.ok) return withRetryAfter({ status: 'unavailable', provider: 'hmrc', reason: `HTTP_${res.status}` }, res.headers.get('retry-after'));

        let body: any;
        try {
            body = await readLimitedJson(res);
        } catch (err) {
            if (isSyntaxError(err)) return { status: 'unavailable', provider: 'hmrc', reason: 'UNEXPECTED_RESPONSE' };
            throw err;
        }
        if (!body?.target || typeof body.target !== 'object') {
            return { status: 'unavailable', provider: 'hmrc', reason: 'UNEXPECTED_RESPONSE' };
        }
        const addrObj = body.target.address && typeof body.target.address === 'object' ? body.target.address : null;
        const addrParts = addrObj
            ? [addrObj.line1, addrObj.line2, addrObj.line3, addrObj.line4, addrObj.postcode, addrObj.countryCode]
                .filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : [];
        const details: OnlineDetails = {};
        const name = cleanField(body.target.name);
        const address = cleanField(addrParts.join(', '));
        const consultationNumber = cleanField(body.consultationNumber);
        const requestDate = cleanField(body.processingDate);
        if (name) details.name = name;
        if (address) details.address = address;
        if (consultationNumber) details.consultationNumber = consultationNumber;
        if (requestDate) details.requestDate = requestDate;
        return {
            status: 'valid',
            provider: 'hmrc',
            ...(Object.keys(details).length > 0 ? { details } : {}),
        };
    });
}

function normalizeBrregOrgnr(taxId: string): string {
    return taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/^NO/, '').replace(/MVA$/, '');
}

async function checkBrreg(taxId: string, opts: OnlineCheckOptions): Promise<AttemptResult> {
    const orgnr = normalizeBrregOrgnr(taxId);
    if (!/^\d{9}$/.test(orgnr)) return { status: 'invalid', provider: 'brreg', reason: 'INVALID_INPUT' };

    return withTimeout(`${BRREG_URL}/${encodeURIComponent(orgnr)}`, {
        method: 'GET',
        headers: { Accept: 'application/json' },
        redirect: 'error',
    }, opts, async (res) => {
        if (res.status === 404) return { status: 'invalid', provider: 'brreg', reason: 'NOT_FOUND' };
        if (res.status === 400) return { status: 'invalid', provider: 'brreg', reason: 'INVALID_INPUT' };
        if (!res.ok) return withRetryAfter({ status: 'unavailable', provider: 'brreg', reason: `HTTP_${res.status}` }, res.headers.get('retry-after'));

        let body: any;
        try {
            body = await readLimitedJson(res);
        } catch (err) {
            if (isSyntaxError(err)) return { status: 'unavailable', provider: 'brreg', reason: 'UNEXPECTED_RESPONSE' };
            throw err;
        }
        if (!body || typeof body !== 'object') {
            return { status: 'unavailable', provider: 'brreg', reason: 'UNEXPECTED_RESPONSE' };
        }
        const addrObj = body.forretningsadresse || body.postadresse;
        const addrParts = addrObj && typeof addrObj === 'object'
            ? [
                ...(Array.isArray(addrObj.adresse) ? addrObj.adresse : []),
                [addrObj.postnummer, addrObj.poststed].filter(Boolean).join(' '),
                addrObj.land,
            ].filter((v): v is string => typeof v === 'string' && v.trim().length > 0)
            : [];
        const details: OnlineDetails = {};
        const name = cleanField(body.navn);
        const address = cleanField(addrParts.join(', '));
        if (name) details.name = name;
        if (address) details.address = address;

        if (body.slettedato || body.konkurs === true) {
            details.status = body.konkurs === true ? 'Bankrupt' : 'Deleted';
            return { status: 'invalid', provider: 'brreg', details, reason: 'NOT_ACTIVE' };
        }
        if (body.registrertIMvaregisteret === true) {
            details.status = 'MVA Registered';
            return { status: 'valid', provider: 'brreg', details };
        }
        if (body.registrertIMvaregisteret === false) {
            details.status = 'Not MVA Registered';
            return { status: 'invalid', provider: 'brreg', details, reason: 'NOT_MVA_REGISTERED' };
        }
        return { status: 'unavailable', provider: 'brreg', reason: 'UNEXPECTED_RESPONSE' };
    });
}

function normalizeSwissUid(taxId: string): string {
    return taxId.toUpperCase().replace(/[\s./-]/g, '').replace(/(MWST|TVA|IVA|TPV)$/, '');
}

/**
 * CH entries are VAT numbers (`ValidateVatNumber`). The LI entry (`li_uid`) is a plain UID, which
 * companies without a VAT registration also hold, so it only has to exist (`ValidateUID`).
 */
async function checkSwissUid(countryCode: string, taxId: string, opts: OnlineCheckOptions): Promise<AttemptResult> {
    const uid = normalizeSwissUid(taxId);
    // Strict allowlist before interpolating into SOAP XML prevents any XML injection.
    if (!/^CHE\d{9}$/.test(uid)) return { status: 'invalid', provider: 'swiss_uid', reason: 'INVALID_INPUT' };

    const vatCheck = countryCode.trim().toUpperCase() !== 'LI';
    const operation = vatCheck ? 'ValidateVatNumber' : 'ValidateUID';
    const param = vatCheck ? 'vatNumber' : 'uid';
    const soapBody = [
        '<?xml version="1.0" encoding="utf-8"?>',
        '<soapenv:Envelope xmlns:soapenv="http://schemas.xmlsoap.org/soap/envelope/" xmlns:uid="http://www.uid.admin.ch/xmlns/uid-wse">',
        '<soapenv:Header/>',
        '<soapenv:Body>',
        `<uid:${operation}><uid:${param}>${uid}</uid:${param}></uid:${operation}>`,
        '</soapenv:Body>',
        '</soapenv:Envelope>',
    ].join('');

    return withTimeout(SWISS_UID_URL, {
        method: 'POST',
        headers: {
            'Content-Type': 'text/xml; charset=utf-8',
            SOAPAction: `"http://www.uid.admin.ch/xmlns/uid-wse/IPublicServices/${operation}"`,
        },
        body: soapBody,
        redirect: 'error',
    }, opts, async (res) => {
        if (!res.ok) return withRetryAfter({ status: 'unavailable', provider: 'swiss_uid', reason: `HTTP_${res.status}` }, res.headers.get('retry-after'));
        const xml = await readLimitedText(res);
        if (/Request_limit_exceeded/i.test(xml)) {
            return { status: 'unavailable', provider: 'swiss_uid', reason: 'RATE_LIMITED' };
        }
        const match = xml.match(vatCheck
            ? /<(?:[A-Za-z0-9_-]+:)?ValidateVatNumberResult>\s*(true|false)\s*</i
            : /<(?:[A-Za-z0-9_-]+:)?ValidateUIDResult>\s*(true|false)\s*</i);
        if (!match) {
            return { status: 'unavailable', provider: 'swiss_uid', reason: 'UNEXPECTED_RESPONSE' };
        }
        if (match[1].toLowerCase() === 'true') {
            return { status: 'valid', provider: 'swiss_uid', details: { status: 'Active' } };
        }
        return { status: 'invalid', provider: 'swiss_uid', details: { status: 'Inactive' }, reason: vatCheck ? 'NOT_VAT_REGISTERED' : 'NOT_REGISTERED' };
    });
}

/**
 * Validates a proxy's JSON reply instead of trusting it.
 *
 * The endpoint is caller-configured, but a compromised or buggy proxy must not be able to
 * inject an arbitrary `onlineStatus` (which flows into `isValid`) or extra `details` fields.
 */
function sanitizeProxyResponse(body: unknown): OnlineCheckResult {
    if (!body || typeof body !== 'object') {
        return { status: 'unavailable', reason: 'PROXY_UNEXPECTED_RESPONSE' };
    }
    const raw = body as Record<string, unknown>;
    if (typeof raw.status !== 'string' || !PROXY_STATUSES.has(raw.status as OnlineStatus)) {
        return { status: 'unavailable', reason: 'PROXY_UNEXPECTED_RESPONSE' };
    }

    const result: OnlineCheckResult = { status: raw.status as OnlineStatus };
    const provider = cleanCode(raw.provider);
    if (provider) result.provider = provider;

    if (raw.details && typeof raw.details === 'object') {
        const d = raw.details as Record<string, unknown>;
        const details: OnlineDetails = {};
        const name = cleanField(d.name);
        const address = cleanField(d.address);
        const status = cleanField(d.status);
        const consultationNumber = cleanField(d.consultationNumber);
        const requestDate = cleanField(d.requestDate);
        if (name) details.name = name;
        if (address) details.address = address;
        if (status) details.status = status;
        if (consultationNumber) details.consultationNumber = consultationNumber;
        if (requestDate) details.requestDate = requestDate;
        if (Object.keys(details).length > 0) result.details = details;
    }

    // Free text is allowed (ABR's "invalid" reasons are sentences); only strings, length-capped.
    const reason = cleanField(raw.reason);
    if (reason) result.reason = reason;
    return result;
}

async function checkViaEndpoint(countryCode: string, taxId: string, opts: OnlineCheckOptions): Promise<OnlineCheckResult> {
    const payload: Record<string, string> = { countryCode, taxId };
    if (hasRequesterOption(opts)) {
        const requester = resolveViesRequester(opts);
        if (requester === 'invalid') {
            return { status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' };
        }
        if (requester) {
            payload.requesterCountryCode = requester.countryCode;
            payload.requesterVatNumber = requester.vatNumber;
        }
    }
    if (opts.hmrcRequesterVrn !== undefined && getOnlineProvider(countryCode) === 'hmrc') {
        const requesterVrn = typeof opts.hmrcRequesterVrn === 'string' ? normalizeHmrcVrn(opts.hmrcRequesterVrn) : '';
        if (!/^\d{9}(\d{3})?$/.test(requesterVrn)) {
            return { status: 'invalid', provider: 'hmrc', reason: 'INVALID_REQUESTER_VRN' };
        }
        payload.hmrcRequesterVrn = requesterVrn;
    }
    return withTimeout<OnlineCheckResult>(opts.endpoint as string, {
        method: 'POST',
        headers: {
            'Content-Type': 'application/json',
            Accept: 'application/json',
            ...opts.endpointHeaders,
        },
        body: JSON.stringify(payload),
        // Never follow a redirect: it would re-send the tax ID and any auth header elsewhere.
        redirect: 'error',
    }, opts, async (res) => {
        if (!res.ok) return withRetryAfter({ status: 'unavailable', reason: `PROXY_HTTP_${res.status}` }, res.headers.get('retry-after'));
        let body: unknown;
        try {
            body = await readLimitedJson(res);
        } catch (err) {
            if (isSyntaxError(err)) return { status: 'unavailable', reason: 'PROXY_UNEXPECTED_RESPONSE' };
            throw err;
        }
        return sanitizeProxyResponse(body);
    }).catch((err: unknown) => {
        throw isRedirectRejection(err) ? new RedirectError('redirect') : err;
    });
}

const sleep = (ms: number, signal?: AbortSignal) => new Promise<void>((resolve) => {
    if (signal?.aborted) return resolve();
    if (!signal) {
        setTimeout(resolve, ms);
        return;
    }
    const done = () => {
        clearTimeout(timer);
        signal.removeEventListener('abort', done);
        resolve();
    };
    const timer = setTimeout(done, ms);
    signal.addEventListener('abort', done, { once: true });
});

/** Whether an `unavailable` answer is worth retrying. Only ever runs regexes on strings. */
function isTransient(result: OnlineCheckResult): boolean {
    if (result.status !== 'unavailable') return false;
    const reason = result.reason;
    if (reason === undefined) return true;
    if (typeof reason !== 'string') return false;
    return reason === 'TIMEOUT' || reason === 'NETWORK_ERROR' || reason === 'RATE_LIMITED'
        || VIES_TRANSIENT.has(reason) || /^(PROXY_)?HTTP_(429|5\d\d)$/.test(reason);
}

/** Node/undici rejects `redirect: 'error'` with a TypeError whose cause mentions the redirect. */
function isRedirectRejection(err: unknown): boolean {
    const e = err as { message?: unknown; cause?: { message?: unknown } } | null;
    const text = `${typeof e?.message === 'string' ? e.message : ''} ${typeof e?.cause?.message === 'string' ? e.cause.message : ''}`;
    return /redirect/i.test(text);
}

/** Exponential backoff (capped) with jitter, unless the registry sent Retry-After. */
function retryDelay(attempt: number, retryAfterMs: number | undefined): number {
    if (retryAfterMs !== undefined) return retryAfterMs;
    const backoff = Math.min(RETRY_MAX_MS, RETRY_BASE_MS * 2 ** (attempt - 1));
    return Math.round(backoff * (0.5 + Math.random() * 0.5));
}

/** Built-in EU VIES provider. */
export const viesProvider: OnlineProvider = {
    id: 'vies',
    supports(countryCode: string): boolean {
        return typeof countryCode === 'string' && !!VIES_COUNTRIES[countryCode.trim().toUpperCase()];
    },
    check(countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
        return checkVies(countryCode, taxId, options);
    },
};

/** Built-in Australian Business Register (ABN Lookup) provider. */
export const abrProvider: OnlineProvider = {
    id: 'abr',
    supports(countryCode: string): boolean {
        return typeof countryCode === 'string' && countryCode.trim().toUpperCase() === 'AU';
    },
    check(_countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
        return checkAbr(taxId, options);
    },
};

/** Built-in UK HMRC Check a UK VAT number API v2 provider (requires caller OAuth token). */
export const hmrcProvider: OnlineProvider = {
    id: 'hmrc',
    supports(countryCode: string, matchedType?: string): boolean {
        if (typeof countryCode !== 'string') return false;
        const code = countryCode.trim().toUpperCase();
        return code === 'GB' && (!matchedType || matchedType === 'gb_vat');
    },
    check(_countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
        return checkHmrc(taxId, options);
    },
};

/** Built-in Norway Brønnøysund Enhetsregisteret open API provider (verifies MVA flag). */
export const brregProvider: OnlineProvider = {
    id: 'brreg',
    supports(countryCode: string, matchedType?: string): boolean {
        if (typeof countryCode !== 'string') return false;
        const code = countryCode.trim().toUpperCase();
        return code === 'NO' && (!matchedType || matchedType === 'no_mva');
    },
    check(_countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
        return checkBrreg(taxId, options);
    },
};

/** Built-in Swiss/Liechtenstein UID register public SOAP web service (V5.0) provider. */
export const swissUidProvider: OnlineProvider = {
    id: 'swiss_uid',
    supports(countryCode: string, matchedType?: string): boolean {
        if (typeof countryCode !== 'string') return false;
        const code = countryCode.trim().toUpperCase();
        if (code === 'CH') return !matchedType || matchedType === 'ch_vat';
        if (code === 'LI') return !matchedType || matchedType === 'li_uid';
        return false;
    },
    check(countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
        return checkSwissUid(countryCode, taxId, options);
    },
};

/** Creates an isolated provider registry without modifying any global state. */
export function createOnlineProviderRegistry(
    providers: readonly OnlineProvider[] = []
): OnlineProviderRegistry {
    const list = Object.freeze(providers.slice());
    return {
        providers: list,
        resolve(countryCode: string, matchedType?: string): OnlineProvider | null {
            if (typeof countryCode !== 'string' || countryCode.length > 8) return null;
            const code = countryCode.trim().toUpperCase();
            if (!/^[A-Z]{2}$/.test(code)) return null;
            for (let i = 0; i < list.length; i++) {
                if (list[i].supports(code, matchedType)) return list[i];
            }
            return null;
        },
    };
}

/** Safe default registry containing VIES, ABR, HMRC, Brønnøysund, and Swiss UID. */
export const defaultProviderRegistry: OnlineProviderRegistry = createOnlineProviderRegistry([
    viesProvider,
    abrProvider,
    hmrcProvider,
    brregProvider,
    swissUidProvider,
]);

/**
 * Helper to wrap a proxy endpoint as an {@link OnlineProvider} with explicit
 * country/type allowlists so personal IDs are never forwarded unintentionally.
 */
export function createProxyProvider(config: {
    id?: string;
    endpoint: string;
    headers?: Record<string, string>;
    supportedCountries?: readonly string[];
    supportedTypes?: readonly string[];
}): OnlineProvider {
    const id = cleanCode(config.id) ?? 'proxy';
    const allowedCountries = config.supportedCountries
        ? new Set(config.supportedCountries.map((c) => c.trim().toUpperCase()))
        : null;
    const allowedTypes = config.supportedTypes
        ? new Set(config.supportedTypes)
        : null;
    return {
        id,
        supports(countryCode: string, matchedType?: string): boolean {
            const code = countryCode.trim().toUpperCase();
            if (allowedCountries && !allowedCountries.has(code)) return false;
            if (allowedTypes && (!matchedType || !allowedTypes.has(matchedType))) return false;
            return allowedCountries !== null || allowedTypes !== null;
        },
        cacheScope(): string {
            return JSON.stringify([config.endpoint, canonicalHeaders(config.headers)]);
        },
        check(countryCode: string, taxId: string, options: OnlineCheckOptions): Promise<AttemptResult> {
            return checkViaEndpoint(countryCode, taxId, {
                ...options,
                endpoint: config.endpoint,
                endpointHeaders: { ...config.headers, ...options.endpointHeaders },
            });
        },
    };
}

const DEFAULT_CACHE_TTL_VALID_MS = 24 * 60 * 60 * 1000;
const DEFAULT_CACHE_TTL_INVALID_MS = 60 * 60 * 1000;
const DEFAULT_CACHE_MAX_ENTRIES = 1000;

/** Shallow-clones an OnlineCheckResult (including `details`) so callers cannot mutate cached entries. */
function cloneResult(result: OnlineCheckResult): OnlineCheckResult {
    return result.details
        ? { ...result, details: { ...result.details } }
        : { ...result };
}

/**
 * Creates a bounded in-memory TTL cache implementing {@link OnlineCache}.
 * Opt-in only: pass the returned instance via `options.cache`.
 */
export function createMemoryOnlineCache(options: { maxEntries?: number } = {}): OnlineCache {
    const rawMax = options.maxEntries;
    const maxEntries = typeof rawMax === 'number' && Number.isInteger(rawMax) && rawMax > 0
        ? rawMax
        : DEFAULT_CACHE_MAX_ENTRIES;
    const store = new Map<string, { value: OnlineCheckResult; expiresAt: number }>();

    return {
        get(key: string): OnlineCheckResult | undefined {
            const entry = store.get(key);
            if (!entry) return undefined;
            if (Date.now() >= entry.expiresAt) {
                store.delete(key);
                return undefined;
            }
            return cloneResult(entry.value);
        },
        set(key: string, value: OnlineCheckResult, ttlMs: number): void {
            if (typeof ttlMs !== 'number' || !Number.isFinite(ttlMs) || ttlMs <= 0) return;
            if (store.has(key)) store.delete(key);
            else if (store.size >= maxEntries) {
                const oldestKey = store.keys().next().value;
                if (oldestKey !== undefined) store.delete(oldestKey);
            }
            store.set(key, { value: cloneResult(value), expiresAt: Date.now() + ttlMs });
        },
    };
}

/**
 * Synchronously hashes sensitive cache-key discriminators (auth headers, ABR GUID)
 * into a 128-bit hex digest so secrets are never stored verbatim in cache keys
 * while keeping `dedupe: true` free of extra async microtask hops.
 */
function digestScope(raw: string): string {
    let h1 = 0x811c9dc5;
    let h2 = 0x9e3779b1;
    let h3 = 0x85ebca6b;
    let h4 = 0xc2b2ae35;
    for (let i = 0; i < raw.length; i++) {
        const ch = raw.charCodeAt(i);
        h1 = Math.imul(h1 ^ ch, 0x01000193);
        h2 = Math.imul(h2 ^ (ch + i), 0x85ebca6b);
        h3 = Math.imul(h3 ^ (ch * 31), 0xc2b2ae35);
        h4 = Math.imul(h4 ^ (ch ^ (i << 3)), 0x27d4eb2f);
    }
    return [h1, h2, h3, h4].map((h) => (h >>> 0).toString(16).padStart(8, '0')).join('');
}

/** Order- and case-insensitive serialization of request headers. */
function canonicalHeaders(headers: Record<string, string> | undefined): string {
    return JSON.stringify(
        Object.entries(headers ?? {})
            .map(([k, v]) => [k.toLowerCase(), String(v)] as const)
            .sort((a, b) => a[0].localeCompare(b[0]) || a[1].localeCompare(b[1]))
    );
}

/** Canonical cache/dedupe key scoped by provider/endpoint and hashed credentials. */
function onlineCacheKey(
    code: string,
    taxId: string,
    selectedProvider: OnlineProvider | null,
    options: OnlineCheckOptions
): string {
    const { endpoint, endpointHeaders, abrGuid, registry, matchedType } = options;
    if (registry && selectedProvider && !defaultProviderRegistry.providers.includes(selectedProvider)) {
        const typePart = matchedType ? `:${matchedType}` : '';
        const scope = digestScope(JSON.stringify([
            selectedProvider.cacheScope?.(options) ?? '',
            endpoint ?? '',
            canonicalHeaders(endpointHeaders),
            abrGuid ?? '',
            options.hmrcAccessToken ?? '',
        ]));
        return `custom:${selectedProvider.id}:${scope}${typePart}:${code}:${taxId}`;
    }
    if (endpoint && !selectedProvider) {
        const headerScope = endpointHeaders && Object.keys(endpointHeaders).length > 0
            ? `:${digestScope(canonicalHeaders(endpointHeaders))}`
            : '';
        // Use the exact taxId sent in the outgoing JSON payload so differently formatted inputs stay distinct.
        return `proxy:${endpoint}${headerScope}:${code}:${taxId}`;
    }
    const providerId = selectedProvider?.id;
    if (providerId === 'vies') {
        return `vies:${VIES_COUNTRIES[code] ?? code}:${normalizeForVies(code, taxId)}`;
    }
    if (providerId === 'abr') {
        const effectiveGuid = abrGuid
            || (typeof process !== 'undefined' && process.env ? process.env.ABR_GUID : undefined);
        const guidScope = effectiveGuid ? `:${digestScope(effectiveGuid)}` : '';
        return `abr${guidScope}:${code}:${taxId.replace(/\D/g, '')}`;
    }
    if (providerId === 'hmrc') {
        const effectiveToken = options.hmrcAccessToken
            || (typeof process !== 'undefined' && process.env ? process.env.HMRC_ACCESS_TOKEN : undefined);
        const tokenScope = effectiveToken ? `:${digestScope(effectiveToken)}` : '';
        return `hmrc${tokenScope}:${code}:${normalizeHmrcVrn(taxId)}`;
    }
    if (providerId === 'brreg') {
        return `brreg:${code}:${normalizeBrregOrgnr(taxId)}`;
    }
    if (providerId === 'swiss_uid') {
        return `swiss_uid:${code}:${normalizeSwissUid(taxId)}`;
    }
    return `${code}:${taxId.trim().toUpperCase().replace(/[\s./-]/g, '')}`;
}

function resolveCacheTtl(status: OnlineStatus, configuredTtlMs: number | undefined): number | null {
    if (status !== 'valid' && status !== 'invalid') return null;
    if (typeof configuredTtlMs === 'number' && Number.isFinite(configuredTtlMs) && configuredTtlMs > 0) {
        return configuredTtlMs;
    }
    return status === 'valid' ? DEFAULT_CACHE_TTL_VALID_MS : DEFAULT_CACHE_TTL_INVALID_MS;
}

/** Sentinel key used when callers rely on the global fetch implementation. */
const DEFAULT_FETCH_KEY = {};
/** Active in-flight promises partitioned by effective fetch transport; entries are deleted on settlement. */
const inFlightByFetch = new WeakMap<object, Map<string, Promise<OnlineCheckResult>>>();

function getInFlightMap(fetchFn: typeof fetch | undefined): Map<string, Promise<OnlineCheckResult>> {
    const bucketKey = (fetchFn ?? DEFAULT_FETCH_KEY) as object;
    let map = inFlightByFetch.get(bucketKey);
    if (!map) {
        map = new Map();
        inFlightByFetch.set(bucketKey, map);
    }
    return map;
}

async function executeOnlineLookup(
    code: string,
    taxId: string,
    selectedProvider: OnlineProvider | null,
    providerId: string | undefined,
    options: OnlineCheckOptions
): Promise<OnlineCheckResult> {
    const retries = resolveRetries(options.retries);
    let last: AttemptResult = { status: 'unavailable', provider: providerId };
    let retryAfterMs: number | undefined;

    for (let attempt = 0; attempt <= retries; attempt++) {
        if (attempt > 0) {
            await sleep(retryDelay(attempt, retryAfterMs), options.signal);
            if (options.signal?.aborted) return { status: 'unavailable', provider: providerId, reason: 'ABORTED' };
        }
        retryAfterMs = undefined;
        try {
            if (selectedProvider) {
                const raw = await selectedProvider.check(code, taxId, options);
                if (options.registry) {
                    const sanitized: AttemptResult = {
                        ...sanitizeProxyResponse(raw),
                        provider: cleanCode(raw?.provider) ?? selectedProvider.id,
                    };
                    if (typeof raw?.retryAfterMs === 'number' && Number.isFinite(raw.retryAfterMs) && raw.retryAfterMs >= 0) {
                        sanitized.retryAfterMs = Math.min(raw.retryAfterMs, RETRY_MAX_MS);
                    }
                    last = sanitized;
                } else {
                    last = raw;
                }
            } else {
                last = await checkViaEndpoint(code, taxId, options);
            }
        } catch (err) {
            if (options.signal?.aborted) return { status: 'unavailable', provider: providerId, reason: 'ABORTED' };
            const reason = err instanceof TimeoutError ? 'TIMEOUT'
                : err instanceof ResponseTooLargeError ? 'RESPONSE_TOO_LARGE'
                : err instanceof RedirectError ? 'PROXY_REDIRECT'
                : 'NETWORK_ERROR';
            last = { status: 'unavailable', provider: providerId, reason };
        }
        retryAfterMs = last.retryAfterMs;
        if (!isTransient(last)) break;
    }
    const { retryAfterMs: _retryAfterMs, ...result } = last;
    return result;
}

/**
 * Verifies a tax ID against the country's official registry.
 * Never throws: network failures and registry errors resolve to `status: 'unavailable'`.
 *
 * @example
 * ```typescript
 * const r = await checkOnline('BE', 'BE0417497106');
 * // { status: 'valid', provider: 'vies', details: { name: 'NV Anheuser-Busch InBev', ... } }
 * ```
 */
export async function checkOnline(
    countryCode: string,
    taxId: string,
    options: OnlineCheckOptions = {}
): Promise<OnlineCheckResult> {
    if (typeof countryCode !== 'string' || countryCode.length > 8) return { status: 'not_supported' };
    if (typeof taxId !== 'string' || taxId.length > MAX_ONLINE_TAX_ID_LENGTH || !taxId.trim()) {
        return { status: 'invalid', reason: 'INVALID_INPUT' };
    }
    if (!options || typeof options !== 'object') options = {};
    const code = countryCode.trim().toUpperCase();
    if (!/^[A-Z]{2}$/.test(code)) return { status: 'not_supported' };
    const snapshot: OnlineCheckOptions = {
        ...options,
        endpointHeaders: options.endpointHeaders ? { ...options.endpointHeaders } : undefined,
    };
    let selectedProvider: OnlineProvider | null = null;
    if (snapshot.registry || !snapshot.endpoint) {
        try {
            selectedProvider = (snapshot.registry ?? defaultProviderRegistry).resolve(code, snapshot.matchedType);
        } catch {
            // Custom resolve()/supports() code must not break the "never throws" contract.
            return { status: 'unavailable', reason: 'PROVIDER_ERROR' };
        }
        // An explicit registry that refuses the lookup is final: never fall back to `endpoint`.
        if (!selectedProvider) return { status: 'not_supported' };
    }
    const providerId = selectedProvider?.id ?? getOnlineProvider(code) ?? undefined;

    // Consultation numbers are per request, so those lookups are never cached or shared.
    const hasRequester = hasRequesterOption(snapshot) || snapshot.hmrcRequesterVrn !== undefined;
    const useCache = !!snapshot.cache && !hasRequester;
    const useDedupe = snapshot.dedupe === true && !snapshot.signal && !hasRequester;
    if (!useCache && !useDedupe) {
        return executeOnlineLookup(code, taxId, selectedProvider, providerId, snapshot);
    }

    let key: string;
    try {
        key = onlineCacheKey(code, taxId, selectedProvider, snapshot);
    } catch {
        // A throwing cacheScope() must not reject the lookup; without a safe key, do not share it.
        return executeOnlineLookup(code, taxId, selectedProvider, providerId, snapshot);
    }
    if (useCache && snapshot.cache) {
        try {
            const cached = await snapshot.cache.get(key);
            if (cached && typeof cached === 'object' && typeof cached.status === 'string') {
                return cloneResult(cached);
            }
        } catch {
            // A failing cache must not block or reject the lookup.
        }
    }

    let result: OnlineCheckResult;
    if (useDedupe) {
        const inFlightLookups = getInFlightMap(snapshot.fetch);
        const dedupeKey = `${key}|timeout=${resolveTimeout(snapshot.timeoutMs)}|retries=${resolveRetries(snapshot.retries)}`;
        const existing = inFlightLookups.get(dedupeKey);
        if (existing) {
            result = await existing;
        } else {
            const lookupPromise = executeOnlineLookup(code, taxId, selectedProvider, providerId, snapshot);
            inFlightLookups.set(dedupeKey, lookupPromise);
            lookupPromise.finally(() => {
                if (inFlightLookups.get(dedupeKey) === lookupPromise) {
                    inFlightLookups.delete(dedupeKey);
                    if (inFlightLookups.size === 0) {
                        inFlightByFetch.delete((snapshot.fetch ?? DEFAULT_FETCH_KEY) as object);
                    }
                }
            });
            result = await lookupPromise;
        }
    } else {
        result = await executeOnlineLookup(code, taxId, selectedProvider, providerId, snapshot);
    }

    if (useCache && snapshot.cache) {
        const ttlMs = resolveCacheTtl(result.status, snapshot.cacheTtlMs);
        if (ttlMs !== null) {
            try {
                await snapshot.cache.set(key, cloneResult(result), ttlMs);
            } catch {
                // Ignore cache write errors.
            }
        }
    }
    return cloneResult(result);
}
