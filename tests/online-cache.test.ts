/**
 * Tests for opt-in in-flight deduplication and pluggable TTL cache (#166).
 */
import validateTaxId, {
    validateTaxIds,
    checkOnline,
    createMemoryOnlineCache,
    type OnlineCache,
    type OnlineCheckResult,
} from '../src/index';

const VIES_VALID = { valid: true, name: 'Test Trader', address: '1 Main St' };
const jsonReply = (body: unknown, init: ResponseInit = {}) => new Response(JSON.stringify(body), { status: 200, ...init });

function deferred<T>() {
    let resolve!: (value: T) => void;
    let reject!: (reason?: unknown) => void;
    const promise = new Promise<T>((res, rej) => { resolve = res; reject = rej; });
    return { promise, resolve, reject };
}

describe('online in-flight deduplication and TTL cache (#166)', () => {
    afterEach(() => {
        jest.useRealTimers();
    });

    test('default behavior is unchanged (no dedupe, no caching)', async () => {
        const mockFetch = jest.fn(async () => jsonReply(VIES_VALID));
        const [r1, r2] = await Promise.all([
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch }),
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch }),
        ]);
        expect(r1.status).toBe('valid');
        expect(r2.status).toBe('valid');
        expect(mockFetch).toHaveBeenCalledTimes(2);

        await checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch });
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('dedupe: true shares one request across identical concurrent lookups', async () => {
        const gate = deferred<Response>();
        const mockFetch = jest.fn(() => gate.promise);
        const p1 = checkOnline('GR', 'EL094014201', { fetch: mockFetch as unknown as typeof fetch, dedupe: true });
        const p2 = checkOnline('EL', '094014201', { fetch: mockFetch as unknown as typeof fetch, dedupe: true });

        expect(mockFetch).toHaveBeenCalledTimes(1);
        gate.resolve(jsonReply(VIES_VALID));
        const [r1, r2] = await Promise.all([p1, p2]);
        expect(r1).toEqual(r2);
        expect(r1.status).toBe('valid');

        // Mutating one caller's result must not affect the other.
        if (r1.details) r1.details.name = 'MUTATED';
        expect(r2.details?.name).toBe('Test Trader');

        // After settlement, a subsequent call makes a fresh request.
        const mockFetch2 = jest.fn(async () => jsonReply(VIES_VALID));
        await checkOnline('GR', 'EL094014201', { fetch: mockFetch2 as unknown as typeof fetch, dedupe: true });
        expect(mockFetch2).toHaveBeenCalledTimes(1);
    });

    test('dedupe: true does not merge requests targeting different endpoints', async () => {
        const mockFetch = jest.fn(async () => jsonReply({ status: 'valid' }));
        await Promise.all([
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, endpoint: 'https://a.test/check', dedupe: true }),
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, endpoint: 'https://b.test/check', dedupe: true }),
        ]);
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    test('dedupe: true bypasses sharing when caller passes an AbortSignal', async () => {
        const c1 = new AbortController();
        const mockFetch = jest.fn(async (_url: string, init: RequestInit) => {
            if (init.signal?.aborted) throw new Error('aborted');
            return jsonReply(VIES_VALID);
        });
        c1.abort();
        const [r1, r2] = await Promise.all([
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, dedupe: true, signal: c1.signal }),
            checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, dedupe: true }),
        ]);
        expect(r1.status).toBe('unavailable');
        expect(r1.reason).toBe('ABORTED');
        expect(r2.status).toBe('valid');
    });

    test('createMemoryOnlineCache caches valid/invalid with TTL and never caches unavailable', async () => {
        jest.useFakeTimers();
        jest.setSystemTime(new Date('2026-01-01T00:00:00Z'));
        const cache = createMemoryOnlineCache();

        const validFetch = jest.fn(async () => jsonReply(VIES_VALID));
        const r1 = await checkOnline('BE', 'BE0417497106', { fetch: validFetch as unknown as typeof fetch, cache, cacheTtlMs: 5000 });
        expect(r1.status).toBe('valid');
        if (r1.details) r1.details.name = 'TAMPERED';

        const r2 = await checkOnline('BE', 'BE0417497106', { fetch: validFetch as unknown as typeof fetch, cache, cacheTtlMs: 5000 });
        expect(r2.details?.name).toBe('Test Trader');
        expect(validFetch).toHaveBeenCalledTimes(1);

        // Expires after TTL
        jest.advanceTimersByTime(5001);
        await checkOnline('BE', 'BE0417497106', { fetch: validFetch as unknown as typeof fetch, cache, cacheTtlMs: 5000 });
        expect(validFetch).toHaveBeenCalledTimes(2);

        // Invalid is cached (default 1h)
        const invalidFetch = jest.fn(async () => jsonReply({ valid: false }));
        await checkOnline('DE', 'DE136695976', { fetch: invalidFetch as unknown as typeof fetch, cache });
        await checkOnline('DE', 'DE136695976', { fetch: invalidFetch as unknown as typeof fetch, cache });
        expect(invalidFetch).toHaveBeenCalledTimes(1);
        jest.advanceTimersByTime(60 * 60 * 1000 + 1);
        await checkOnline('DE', 'DE136695976', { fetch: invalidFetch as unknown as typeof fetch, cache });
        expect(invalidFetch).toHaveBeenCalledTimes(2);

        // Unavailable is never cached
        const downFetch = jest.fn(async () => new Response('err', { status: 503 }));
        await checkOnline('FR', 'FR23334175221', { fetch: downFetch as unknown as typeof fetch, cache, retries: 0 });
        await checkOnline('FR', 'FR23334175221', { fetch: downFetch as unknown as typeof fetch, cache, retries: 0 });
        expect(downFetch).toHaveBeenCalledTimes(2);
    });

    test('createMemoryOnlineCache enforces maxEntries eviction', async () => {
        const cache = createMemoryOnlineCache({ maxEntries: 1 });
        const mockFetch = jest.fn(async () => jsonReply(VIES_VALID));
        await checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, cache });
        await checkOnline('DE', 'DE136695976', { fetch: mockFetch as unknown as typeof fetch, cache });
        // BE was evicted; DE is still cached.
        await checkOnline('DE', 'DE136695976', { fetch: mockFetch as unknown as typeof fetch, cache });
        expect(mockFetch).toHaveBeenCalledTimes(2);
        await checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, cache });
        expect(mockFetch).toHaveBeenCalledTimes(3);
    });

    test('supports async pluggable cache and tolerates cache errors', async () => {
        const backing = new Map<string, OnlineCheckResult>();
        const asyncCache: OnlineCache = {
            async get(k) { return backing.get(k); },
            async set(k, v) { backing.set(k, v); },
        };
        const mockFetch = jest.fn(async () => jsonReply(VIES_VALID));
        const r1 = await validateTaxId('BE', 'BE0417497106', { online: true, fetch: mockFetch as unknown as typeof fetch, cache: asyncCache });
        const r2 = await validateTaxIds([
            { countryCode: 'BE', taxId: 'BE0417497106' },
            { countryCode: 'BE', taxId: 'BE0417497106' },
        ], { online: true, fetch: mockFetch as unknown as typeof fetch, cache: asyncCache, dedupe: true });
        expect(typeof r1 === 'object' && r1.onlineStatus).toBe('valid');
        expect(r2.every((x) => typeof x.result === 'object' && x.result.onlineStatus === 'valid')).toBe(true);
        expect(mockFetch).toHaveBeenCalledTimes(1);

        const brokenCache: OnlineCache = {
            async get() { throw new Error('redis down'); },
            async set() { throw new Error('redis down'); },
        };
        const r3 = await checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, cache: brokenCache });
        expect(r3.status).toBe('valid');
        expect(mockFetch).toHaveBeenCalledTimes(2);
    });

    test('cache keys isolate different endpointHeaders and abrGuid without storing secrets verbatim', async () => {
        const keys: string[] = [];
        const backing = new Map<string, OnlineCheckResult>();
        const cache: OnlineCache = {
            get(k) { keys.push(k); return backing.get(k); },
            set(k, v) { backing.set(k, v); },
        };
        const proxyFetch = jest.fn(async () => jsonReply({ status: 'valid' }));
        await checkOnline('BE', 'BE0417497106', {
            endpoint: 'https://proxy.test/check',
            endpointHeaders: { Authorization: 'Bearer secret-token-A' },
            fetch: proxyFetch as unknown as typeof fetch,
            cache,
        });
        await checkOnline('BE', 'BE0417497106', {
            endpoint: 'https://proxy.test/check',
            endpointHeaders: { Authorization: 'Bearer secret-token-B' },
            fetch: proxyFetch as unknown as typeof fetch,
            cache,
        });
        expect(proxyFetch).toHaveBeenCalledTimes(2);
        expect(keys.join('\n')).not.toContain('secret-token-A');
        expect(keys.join('\n')).not.toContain('secret-token-B');

        const abrFetch = jest.fn(async () => new Response('c({"Abn":"33102417032","AbnStatus":"Active"})'));
        await checkOnline('AU', '33102417032', {
            abrGuid: 'guid-alpha',
            fetch: abrFetch as unknown as typeof fetch,
            cache,
        });
        await checkOnline('AU', '33102417032', {
            abrGuid: 'guid-beta',
            fetch: abrFetch as unknown as typeof fetch,
            cache,
        });
        expect(abrFetch).toHaveBeenCalledTimes(2);
        expect(keys.join('\n')).not.toContain('guid-alpha');
        expect(keys.join('\n')).not.toContain('guid-beta');
    });

    test('proxy cache keys preserve exact taxId formatting', async () => {
        const proxyFetch = jest.fn(async () => jsonReply({ status: 'valid' }));
        const cache = createMemoryOnlineCache();
        await checkOnline('BE', 'BE 0417.497.106', {
            endpoint: 'https://proxy.test/check',
            fetch: proxyFetch as unknown as typeof fetch,
            cache,
        });
        await checkOnline('BE', 'BE0417497106', {
            endpoint: 'https://proxy.test/check',
            fetch: proxyFetch as unknown as typeof fetch,
            cache,
        });
        expect(proxyFetch).toHaveBeenCalledTimes(2);
    });

    test('dedupe partitions by fetch transport and execution policy, and writes joiner cache', async () => {
        const gate = deferred<void>();
        const fetchA = jest.fn(async () => { await gate.promise; return jsonReply(VIES_VALID); });
        const fetchB = jest.fn(async () => jsonReply({ valid: false }));

        // Different fetch implementations must not share in-flight promises.
        const pA = checkOnline('BE', 'BE0417497106', { fetch: fetchA as unknown as typeof fetch, dedupe: true });
        const pB = checkOnline('BE', 'BE0417497106', { fetch: fetchB as unknown as typeof fetch, dedupe: true });

        // Joiner with same fetch + policy + its own cache must populate that cache after sharing.
        const joinerCache = createMemoryOnlineCache();
        const pJoin = checkOnline('BE', 'BE0417497106', {
            fetch: fetchA as unknown as typeof fetch,
            dedupe: true,
            cache: joinerCache,
        });

        // Different retry policy must not share the in-flight promise.
        const pDiffRetry = checkOnline('BE', 'BE0417497106', {
            fetch: fetchA as unknown as typeof fetch,
            dedupe: true,
            retries: 0,
        });

        gate.resolve();
        const [rA, rB, rJoin, rDiff] = await Promise.all([pA, pB, pJoin, pDiffRetry]);
        expect(rA.status).toBe('valid');
        expect(rB.status).toBe('invalid');
        expect(rJoin.status).toBe('valid');
        expect(rDiff.status).toBe('valid');
        expect(fetchA).toHaveBeenCalledTimes(2); // pA (+ pJoin) and pDiffRetry
        expect(fetchB).toHaveBeenCalledTimes(1);

        // Subsequent lookup using joinerCache must hit cache without calling fetchA again.
        const afterJoin = await checkOnline('BE', 'BE0417497106', {
            fetch: fetchA as unknown as typeof fetch,
            cache: joinerCache,
        });
        expect(afterJoin.status).toBe('valid');
        expect(fetchA).toHaveBeenCalledTimes(2);
    });
});
