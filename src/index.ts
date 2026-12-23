import { sanitize, maskTaxId } from './utils';
import { normalizeTaxId, formatTaxId, formatNormalizedTaxId } from './format';
import {
    checkOnline,
    createMemoryOnlineCache,
    getOnlineProvider,
    createOnlineProviderRegistry,
    createProxyProvider,
    defaultProviderRegistry,
    viesProvider,
    abrProvider,
    hmrcProvider,
    brregProvider,
    swissUidProvider,
} from './online';
import type { OnlineProviderId } from './providers-meta';
import { createTaxIdToolExecutor } from './tools';
import type { ToolExecutionOptions, TaxIdToolName, ToolExecutionError } from './tools';
import {
    countryMap, territoryAliases, MAX_TAX_ID_LENGTH, normalizeCountryCode, resolveCountry, entryOnlineCountry, matchTaxId,
} from './match';
import type { EntityKind } from './match';
import type {
    OnlineCache,
    OnlineCheckOptions,
    OnlineCheckResult,
    OnlineDetails,
    OnlineStatus,
    OnlineProvider,
    OnlineProviderRegistry,
} from './online';

export type {
    OnlineCache,
    OnlineCheckOptions,
    OnlineCheckResult,
    OnlineDetails,
    OnlineStatus,
    OnlineProvider,
    OnlineProviderRegistry,
    EntityKind,
    ToolExecutionOptions,
    TaxIdToolName,
    ToolExecutionError,
};

/**
 * Options for {@link validateTaxId} / {@link validateTaxIds}.
 * Passing `true` instead of an object is shorthand for `{ online: true }`.
 */
export interface ValidateOptions extends OnlineCheckOptions {
    /** Verify against the official registry (VIES / ABN Lookup). Default false. */
    online?: boolean;
    /**
     * Require a positive registry answer: `unavailable` / `not_supported` then make
     * `isValid` false. Default false (only an explicit `invalid` fails the ID).
     */
    strict?: boolean;
    /** Log validation steps to the console. */
    debug?: boolean;
    /** Max simultaneous registry lookups in {@link validateTaxIds}. Default 5, capped at 50. */
    concurrency?: number;
    /**
     * Largest batch {@link validateTaxIds} accepts. Larger batches reject with a RangeError
     * before any validation or registry call. Default: no limit.
     */
    maxItems?: number;
    /**
     * Opt-in country-aware normalization before matching (e.g. `"11222333000181"` →
     * `"11.222.333/0001-81"` for BR, `"33 102 417 032"` → `"33102417032"` for AU).
     * Default `'none'` preserves strict matching.
     */
    normalize?: 'none' | 'auto';
}

/** Upper bound for `concurrency`: VIES rate-limits aggressively, and so do most proxies. */
const MAX_CONCURRENCY = 50;

function resolveOptions(options: boolean | ValidateOptions | undefined, debug: boolean): ValidateOptions {
    if (typeof options === 'object' && options !== null) {
        return { ...options, debug: options.debug ?? debug };
    }
    return { online: options === true, debug };
}

/**
 * Result of validating a single tax ID.
 *
 * @example
 * ```typescript
 * const result = await validateTaxId('DE', '123456789');
 * if (typeof result !== 'string' && result.isValid) {
 *     console.log(`Matched: ${result.matchedLabel} (${result.matchedType})`);
 * }
 * ```
 */
/** Structured offline validation error codes. */
export type ValidationErrorCode =
    | 'COUNTRY_NOT_SUPPORTED'
    | 'INVALID_INPUT'
    | 'FORMAT_MISMATCH'
    | 'CHECKSUM_MISMATCH';

/** Highest validation tier that actually ran for a result. */
export type ValidationLevel = 'format' | 'checksum' | 'registry';

export interface TaxIdValidationResult {
    /**
     * Overall validity: regex must match, checksum must pass (when one exists), and — when an
     * online check was requested — the registry must not have answered `invalid`
     * (with `strict: true`, it must have answered `valid`).
     */
    isValid: boolean;
    /** Whether the tax ID matched the country's regex pattern */
    regexValid: boolean;
    /** Whether a checksum algorithm exists for this tax ID type */
    checkSumCheckPresent: boolean;
    /** Result of the checksum validation (false if no checksum exists) */
    checkSum: boolean;
    /** Whether an online verification endpoint exists for this tax ID type */
    onlineCheckPresent: boolean;
    /** True only when the registry confirmed the ID (`onlineStatus === 'valid'`) */
    onlineCheck: boolean;
    /** Detailed outcome of the online check — distinguishes "not registered" from "registry down" */
    onlineStatus: OnlineStatus;
    /** Registered name/address returned by the registry, when available */
    onlineDetails?: OnlineDetails;
    /** Machine-readable reason for `invalid` / `unavailable` (e.g. "MS_UNAVAILABLE", "TIMEOUT") */
    onlineReason?: string;
    /** Tax ID type code that matched (e.g., "vat", "tin", "ein") */
    matchedType?: string;
    /** Human-readable label for the matched type (e.g., "Value Added Tax", "Employer Identification Number") */
    matchedLabel?: string;
    /** Highest validation level performed (`'format'`, `'checksum'`, or `'registry'`) */
    validationLevel: ValidationLevel;
    /** Structured offline error code when validation fails locally */
    errorCode?: ValidationErrorCode;
    /** Country-normalized value (present when `normalize: 'auto'` is enabled) */
    normalizedTaxId?: string;
    /** Human-display formatted value (present when `normalize: 'auto'` is enabled) */
    formattedTaxId?: string;
}

/**
 * Input item for bulk tax ID validation.
 *
 * @example
 * ```typescript
 * const items: BulkValidationItem[] = [
 *     { countryCode: 'DE', taxId: '123456789' },
 *     { countryCode: 'GB', taxId: '123456789' },
 * ];
 * ```
 */
export interface BulkValidationItem {
    /** ISO 3166-1 alpha-2 country code (e.g., "DE", "GB", "US") */
    countryCode: string;
    /** The tax identification number to validate */
    taxId: string;
}

/** Structured error attached to a bulk item when validation returns a string error. */
export interface BulkItemError {
    code: 'COUNTRY_NOT_SUPPORTED' | 'VALIDATION_FAILED';
    message: string;
}

/**
 * Result of a single item in a bulk validation batch.
 * Preserves caller metadata fields (e.g. `invoiceId`) via generic parameter `T`.
 */
export type BulkValidationResult<T extends BulkValidationItem = BulkValidationItem> = T & {
    /** Validation result, or an error string (e.g., "Country code not found") */
    result: TaxIdValidationResult | string;
    /** Structured error descriptor when `result` is a string error */
    error?: BulkItemError;
};

/** Aggregate counts returned by {@link summarizeBulkResults}. */
export interface BulkValidationSummary {
    total: number;
    valid: number;
    invalid: number;
    unavailable: number;
    unsupported: number;
    errors: number;
}

/**
 * Describes a tax ID type supported by a country.
 *
 * @example
 * ```typescript
 * const types = getTaxIdInfo('DE');
 * if (Array.isArray(types)) {
 *     types.forEach(t => console.log(`${t.label}: checksum=${t.hasChecksum}`));
 * }
 * ```
 */
export interface TaxIdTypeInfo {
    /** Human-readable name of the tax ID type (e.g., "Value Added Tax") */
    label: string;
    /** Short type code used internally (e.g., "vat", "tin") */
    type: string;
    /** Whether a checksum algorithm is available for this type */
    hasChecksum: boolean;
    /** Whether an online verification endpoint is available for this type */
    hasOnlineCheck: boolean;
    /** Regular expression pattern string used to match this tax ID type */
    pattern: string;
    /** Online registry provider handling this entry (`"vies"`, `"abr"`, `"hmrc"`, `"brreg"`, `"swiss_uid"`), or `null` */
    onlineProvider: OnlineProviderId | null;
    /** Optional representative example value */
    example?: string;
    /** Optional human-readable display format template */
    displayFormat?: string;
    /** Kind of entity the identifier applies to */
    entityKind?: EntityKind;
    /** Authoritative specification or registry source */
    source?: string;
    /** Additional caveats or notes for callers */
    notes?: string;
}

/** Entry returned by {@link getSupportedCountriesDetailed}. */
export interface CountryDescriptor {
    /** ISO 3166-1 alpha-2 country/territory code or registry alias (e.g. `"DE"`, `"GF"`, `"EL"`, `"XI"`) */
    code: string;
    /** Country name of the canonical rule set */
    name: string;
    /** True for territory/registry aliases (e.g. `"GF"`, `"EL"`, `"XI"`) */
    isAlias: boolean;
    /** Canonical country code whose rules are applied */
    canonicalCode: string;
    /** True if any entry under the canonical country (or alias target) has an online provider */
    hasOnlineCheck: boolean;
}

/** Normal result for an unusable input (wrong type, oversized), never a thrown TypeError. */
function invalidInputResult(onlineRequested: boolean): TaxIdValidationResult {
    return {
        isValid: false,
        regexValid: false,
        checkSumCheckPresent: false,
        checkSum: false,
        onlineCheckPresent: false,
        onlineCheck: false,
        onlineStatus: onlineRequested ? 'skipped' : 'not_requested',
        validationLevel: 'format',
        errorCode: 'INVALID_INPUT',
    };
}

function unsupportedCountryResult(onlineRequested: boolean): TaxIdValidationResult {
    return {
        isValid: false,
        regexValid: false,
        checkSumCheckPresent: false,
        checkSum: false,
        onlineCheckPresent: false,
        onlineCheck: false,
        onlineStatus: onlineRequested ? 'skipped' : 'not_requested',
        validationLevel: 'format',
        errorCode: 'COUNTRY_NOT_SUPPORTED',
    };
}

/**
 * Validates a tax identification number for a given country.
 *
 * Performs regex pattern matching, optional checksum verification, and optional
 * online verification against government endpoints.
 *
 * @param countryCode - ISO 3166-1 alpha-2 country code (e.g., "DE", "US", "GB").
 *   Overseas territories are automatically resolved (e.g., "GF" → "FR").
 * @param taxId - The tax identification number to validate.
 * @param options - `true` to also verify against the country's registry (VIES for EU,
 *   ABN Lookup for AU), or a {@link ValidateOptions} object. Defaults to false.
 * @param debug - When true, logs detailed validation steps to the console. Defaults to false.
 * @returns The validation result, or "Country code not found" if the country is unsupported.
 *
 * @example
 * ```typescript
 * // Basic validation (regex + checksum)
 * const result = await validateTaxId('AT', 'ATU12345675');
 * console.log(result.isValid); // true
 *
 * // With online verification (VIES)
 * const r2 = await validateTaxId('BE', 'BE0417497106', true);
 * console.log(r2.onlineStatus, r2.onlineDetails?.name); // 'valid', 'NV Anheuser-Busch InBev'
 *
 * // In a browser, through a proxy, requiring a positive registry answer
 * await validateTaxId('BE', 'BE0417497106', { online: true, endpoint: 'https://proxy.example/check', strict: true });
 * ```
 */
async function validateTaxId(
    countryCode: string,
    taxId: string,
    options: boolean | ValidateOptions = false,
    debug: boolean = false
): Promise<TaxIdValidationResult | string> {
    const opts = resolveOptions(options, debug);
    debug = opts.debug ?? false;
    if (typeof countryCode !== 'string' || typeof taxId !== 'string' || taxId.length > MAX_TAX_ID_LENGTH) {
        if (debug) {
            console.log('Invalid input: country code and tax ID must be strings of at most', MAX_TAX_ID_LENGTH, 'characters');
        }
        return invalidInputResult(!!opts.online);
    }
    // User input is routinely lower-case, padded, or pasted with a trailing newline.
    // Normalise before the regex; checksum validators are case-insensitive by contract.
    const useAutoNormalize = opts.normalize === 'auto';
    taxId = useAutoNormalize ? normalizeTaxId(countryCode, taxId) : taxId.trim().toUpperCase();
    const formattedTaxId = useAutoNormalize ? formatNormalizedTaxId(countryCode, taxId) : undefined;

    const match = matchTaxId(countryCode, taxId, debug);
    if (!match) return 'Country code not found';
    const { regexValid, checkSumCheckPresent, onlineCheckPresent, matchedType, matchedLabel } = match;
    const checkSumValid = match.checkSum;

    const localValid = regexValid && (!checkSumCheckPresent || checkSumValid);

    let online: OnlineCheckResult = { status: 'not_requested' };
    if (opts.online) {
        const targetCountry = match.onlineCountry ?? match.country;
        let allowedByCustomRegistry = false;
        let resolveFailed = false;
        if (localValid && opts.registry) {
            try {
                const customProvider = opts.registry.resolve(targetCountry, matchedType);
                // Compare objects, not ids: built-ins never widen which ID types are sent, while a
                // custom provider that happens to be called "vies" is still explicitly allowlisted.
                allowedByCustomRegistry = customProvider !== null
                    && !defaultProviderRegistry.providers.includes(customProvider);
            } catch {
                resolveFailed = true;
            }
        }

        if (!localValid) {
            // Don't spend a registry round-trip on an ID that already failed locally
            online = { status: 'skipped' };
        } else if (resolveFailed) {
            online = { status: 'unavailable', reason: 'PROVIDER_ERROR' };
        } else if (!onlineCheckPresent && !allowedByCustomRegistry) {
            // `endpoint` is only a transport for browser use; it does not make an ID type
            // checkable. Otherwise a personal code (e.g. IT Codice Fiscale) would be sent to
            // VIES as a VAT number, come back "invalid", and wrongly fail validation.
            online = { status: 'not_supported' };
        } else if (
            (opts.requesterCountryCode !== undefined || opts.requesterVatNumber !== undefined)
            && getOnlineProvider(match.onlineCountry as string) === 'vies'
        ) {
            const reqCode = typeof opts.requesterCountryCode === 'string' ? opts.requesterCountryCode.trim().toUpperCase() : '';
            const reqVat = typeof opts.requesterVatNumber === 'string' ? opts.requesterVatNumber.trim().toUpperCase() : '';
            const reqMatch = reqCode && reqVat && reqVat.length <= MAX_TAX_ID_LENGTH
                ? matchTaxId(reqCode, reqVat, debug)
                : null;
            const reqValid = reqMatch
                && reqMatch.regexValid
                && (!reqMatch.checkSumCheckPresent || reqMatch.checkSum)
                && reqMatch.onlineCheckPresent
                && reqMatch.onlineCountry
                && getOnlineProvider(reqMatch.onlineCountry) === 'vies';
            if (!reqValid) {
                online = { status: 'invalid', provider: 'vies', reason: 'INVALID_REQUESTER_VAT' };
            } else {
                online = await checkOnline(match.onlineCountry as string, taxId, {
                    ...opts,
                    requesterCountryCode: reqMatch.onlineCountry,
                    requesterVatNumber: reqVat,
                    matchedType,
                });
            }
        } else {
            // The matched entry decides the registry (e.g. XI for a Northern Ireland number under GB)
            online = await checkOnline(targetCountry, taxId, { ...opts, matchedType });
        }
        if (debug) {
            // Do not print registry details: they contain the trader's name and address.
            console.log('Online Check Result:', online.status, online.reason ?? '');
        }
    }

    // Only checks that exist and ran count towards isValid. A registry that could not
    // answer (unavailable) or does not exist (not_supported) does not invalidate an ID
    // that passed regex + checksum — unless `strict` demands a positive confirmation.
    let isValid = localValid;
    if (opts.online && isValid) {
        if (online.status === 'invalid') isValid = false;
        else if (opts.strict && online.status !== 'valid') isValid = false;
    }

    const validationLevel: ValidationLevel =
        online.status === 'valid' || online.status === 'invalid'
            ? 'registry'
            : checkSumCheckPresent && regexValid
                ? 'checksum'
                : 'format';

    const result: TaxIdValidationResult = {
        isValid,
        regexValid,
        checkSumCheckPresent,
        checkSum: checkSumValid,
        onlineCheckPresent,
        onlineCheck: online.status === 'valid',
        onlineStatus: online.status,
        matchedType,
        matchedLabel,
        validationLevel,
    };
    if (!regexValid) result.errorCode = 'FORMAT_MISMATCH';
    else if (checkSumCheckPresent && !checkSumValid) result.errorCode = 'CHECKSUM_MISMATCH';
    if (useAutoNormalize) {
        result.normalizedTaxId = taxId;
        result.formattedTaxId = formattedTaxId;
    }
    if (online.details) result.onlineDetails = online.details;
    if (online.reason) result.onlineReason = online.reason;
    return result;
}

async function runBulkItem<T extends BulkValidationItem>(
    item: T,
    opts: ValidateOptions
): Promise<BulkValidationResult<T>> {
    // A malformed item (or throwing getter) must not reject the whole batch.
    let countryCode = '';
    let taxId = '';
    let result: TaxIdValidationResult | string;
    const extras: Record<string, unknown> = {};
    if (item && typeof item === 'object') {
        for (const key of Object.keys(item)) {
            if (key === 'countryCode' || key === 'taxId' || key === 'result' || key === 'error') continue;
            try {
                extras[key] = (item as Record<string, unknown>)[key];
            } catch {
                // Skip unreadable metadata property.
            }
        }
    }
    try {
        countryCode = item && typeof item.countryCode === 'string' ? item.countryCode : '';
        taxId = item && typeof item.taxId === 'string' ? item.taxId : '';
        result = await validateTaxId(countryCode, taxId, opts);
    } catch {
        // One unexpected failure (a throwing custom fetch, a validator bug) costs only this
        // item: the rest of the batch still gets its results.
        result = 'Validation failed';
    }
    const out = { ...extras, countryCode, taxId, result } as BulkValidationResult<T>;
    if (typeof result === 'string') {
        out.error = {
            code: result === 'Country code not found' ? 'COUNTRY_NOT_SUPPORTED' : 'VALIDATION_FAILED',
            message: result,
        };
    }
    return out;
}

/**
 * Like {@link validateTaxId}, but always returns a {@link TaxIdValidationResult} object.
 * Unsupported countries resolve with `isValid: false` and `errorCode: 'COUNTRY_NOT_SUPPORTED'`
 * instead of the legacy `"Country code not found"` string.
 */
async function validateTaxIdSafe(
    countryCode: string,
    taxId: string,
    options: boolean | ValidateOptions = false,
    debug: boolean = false
): Promise<TaxIdValidationResult> {
    let onlineRequested = false;
    try {
        const opts = resolveOptions(options, debug);
        onlineRequested = !!opts.online;
        const res = await validateTaxId(countryCode, taxId, opts);
        if (typeof res === 'string') {
            return unsupportedCountryResult(onlineRequested);
        }
        return res;
    } catch {
        return invalidInputResult(onlineRequested);
    }
}

/**
 * Validates multiple tax IDs in parallel, preserving caller metadata fields on each item.
 *
 * @param items - Array of country code / tax ID pairs (optionally carrying caller metadata).
 * @param options - `true` or a {@link ValidateOptions} object to also perform online
 *   verification. Registry lookups are limited to `concurrency` (default 5) at a time,
 *   since VIES rate-limits aggressively.
 * @param debug - When true, logs detailed validation steps. Defaults to false.
 * @returns Array of results in the same order as the input items.
 *
 * @example
 * ```typescript
 * const results = await validateTaxIds([
 *     { invoiceId: 'inv-1', countryCode: 'DE', taxId: 'DE136695976' },
 *     { invoiceId: 'inv-2', countryCode: 'AT', taxId: 'ATU12345675' },
 * ]);
 * results.forEach(r => console.log(r.invoiceId, r.result));
 * ```
 */
async function validateTaxIds<T extends BulkValidationItem = BulkValidationItem>(
    items: T[],
    options: boolean | ValidateOptions = false,
    debug: boolean = false
): Promise<BulkValidationResult<T>[]> {
    const opts = resolveOptions(options, debug);
    if (!Array.isArray(items)) return [];
    // Reject an oversized batch from its length alone, before copying it.
    const maxItems = opts.maxItems;
    if (typeof maxItems === 'number' && Number.isFinite(maxItems) && maxItems >= 0 && items.length > maxItems) {
        throw new RangeError(`validateTaxIds: ${items.length} items exceeds maxItems (${maxItems})`);
    }
    // A fixed snapshot: a custom fetch that appends to the caller's array during a
    // lookup cannot add work past the maxItems check.
    items = items.slice();
    const run = (item: T) => runBulkItem(item, opts);

    if (!opts.online) return Promise.all(items.map(run));

    const results: BulkValidationResult<T>[] = [];
    let next = 0;
    const worker = async () => {
        while (next < items.length) {
            const i = next++;
            results[i] = await run(items[i]);
        }
    };
    const requested = opts.concurrency;
    const limit = typeof requested === 'number' && Number.isInteger(requested) && requested > 0
        ? Math.min(requested, MAX_CONCURRENCY) : 5;
    const n = Math.max(1, Math.min(limit, items.length));
    await Promise.all(Array.from({ length: n }, worker));
    return results;
}

/**
 * Streams bulk validation results as each item completes, bounding in-flight work
 * by `options.concurrency` (default 5, capped at 50) for large iterables.
 * Aborts in-flight lookups and closes the source iterator on early exit or abort.
 */
async function* validateTaxIdsStream<T extends BulkValidationItem = BulkValidationItem>(
    items: Iterable<T> | AsyncIterable<T>,
    options: boolean | ValidateOptions = false,
    debug: boolean = false
): AsyncGenerator<BulkValidationResult<T>, void, undefined> {
    const opts = resolveOptions(options, debug);
    const requested = opts.concurrency;
    const limit = typeof requested === 'number' && Number.isInteger(requested) && requested > 0
        ? Math.min(requested, MAX_CONCURRENCY) : 5;
    const maxItems = opts.maxItems;
    const hasMax = typeof maxItems === 'number' && Number.isFinite(maxItems) && maxItems >= 0;

    if (!items) return;
    const iterator: Iterator<T> | AsyncIterator<T> = Symbol.asyncIterator in items
        ? (items as AsyncIterable<T>)[Symbol.asyncIterator]()
        : (items as Iterable<T>)[Symbol.iterator]();

    let seen = 0;
    let activeCount = 0;
    let inputExhausted = false;
    let pulling = false;
    let generatorError: unknown = null;
    let hasError = false;
    const resultsQueue: BulkValidationResult<T>[] = [];
    let notify: (() => void) | null = null;
    const wake = () => {
        if (notify) {
            const fn = notify;
            notify = null;
            fn();
        }
    };

    const controller = new AbortController();
    const onAbort = () => {
        controller.abort();
        wake();
    };
    if (opts.signal) {
        if (opts.signal.aborted) controller.abort();
        else opts.signal.addEventListener('abort', onAbort, { once: true });
    }
    const streamOpts: ValidateOptions = { ...opts, signal: controller.signal };

    const pull = async () => {
        if (pulling || inputExhausted || controller.signal.aborted) return;
        pulling = true;
        try {
            while (!inputExhausted && activeCount < limit && !controller.signal.aborted) {
                const step = await iterator.next();
                if (step.done) {
                    inputExhausted = true;
                    break;
                }
                seen++;
                if (hasMax && seen > maxItems) {
                    generatorError = new RangeError(`validateTaxIdsStream: exceeded maxItems (${maxItems})`);
                    hasError = true;
                    inputExhausted = true;
                    break;
                }
                activeCount++;
                runBulkItem(step.value, streamOpts).then((result) => {
                    activeCount--;
                    if (!controller.signal.aborted) {
                        resultsQueue.push(result);
                    }
                    wake();
                    void pull();
                }).catch((err) => {
                    activeCount--;
                    if (!hasError) {
                        generatorError = err;
                        hasError = true;
                    }
                    wake();
                });
            }
        } catch (err) {
            if (!hasError) {
                generatorError = err;
                hasError = true;
            }
            inputExhausted = true;
        } finally {
            pulling = false;
            wake();
        }
    };

    void pull();

    try {
        while (resultsQueue.length > 0 || activeCount > 0 || pulling || !inputExhausted) {
            if (hasError) throw generatorError;
            if (controller.signal.aborted) break;
            if (resultsQueue.length > 0) {
                yield resultsQueue.shift()!;
                void pull();
            } else {
                await new Promise<void>((resolve) => { notify = resolve; });
            }
        }
    } finally {
        inputExhausted = true;
        controller.abort();
        if (opts.signal) opts.signal.removeEventListener('abort', onAbort);
        if (typeof iterator.return === 'function') {
            try {
                const returned = iterator.return();
                if (returned && typeof (returned as Promise<unknown>).catch === 'function') {
                    (returned as Promise<unknown>).catch(() => undefined);
                }
            } catch {
                // Ignore source iterator cleanup errors.
            }
        }
    }
}

/** Summarizes counts across a bulk validation result array. */
function summarizeBulkResults<T extends BulkValidationItem = BulkValidationItem>(
    results: readonly BulkValidationResult<T>[]
): BulkValidationSummary {
    const summary: BulkValidationSummary = {
        total: results.length,
        valid: 0,
        invalid: 0,
        unavailable: 0,
        unsupported: 0,
        errors: 0,
    };
    for (const item of results) {
        if (typeof item.result === 'string') {
            if (item.error?.code === 'COUNTRY_NOT_SUPPORTED' || item.result === 'Country code not found') {
                summary.unsupported++;
            } else {
                summary.errors++;
            }
            continue;
        }
        if (item.result.onlineStatus === 'unavailable') summary.unavailable++;
        if (item.result.isValid) summary.valid++;
        else summary.invalid++;
    }
    return summary;
}

/**
 * Returns supported ISO 3166-1 alpha-2 country codes, sorted alphabetically.
 * Pass `{ includeAliases: true }` to also include territory and VIES prefix aliases
 * (e.g. `"GF"`, `"EL"`, `"XI"`).
 */
function getSupportedCountries(options?: { includeAliases?: boolean }): string[] {
    const codes = new Set<string>(countryMap.keys());
    if (options?.includeAliases) {
        for (const alias of Object.keys(territoryAliases)) codes.add(alias);
    }
    return Array.from(codes).sort();
}

/** Returns a shallow copy of the territory and registry alias map (e.g. `{ GF: 'FR', EL: 'GR', XI: 'GB' }`). */
function getTerritoryAliases(): Record<string, string> {
    return { ...territoryAliases };
}

/** Returns sorted descriptors for all supported countries and aliases. */
function getSupportedCountriesDetailed(): CountryDescriptor[] {
    const items: CountryDescriptor[] = [];
    for (const [code, entry] of countryMap.entries()) {
        items.push({
            code,
            name: entry.Country,
            isAlias: false,
            canonicalCode: code,
            hasOnlineCheck: entry.data.some((e) => entryOnlineCountry(code, e) !== null),
        });
    }
    for (const [alias, target] of Object.entries(territoryAliases)) {
        if (countryMap.has(alias)) continue;
        const entry = countryMap.get(target);
        if (!entry) continue;
        items.push({
            code: alias,
            name: entry.Country,
            isAlias: true,
            canonicalCode: target,
            hasOnlineCheck: entry.data.some((e) => entryOnlineCountry(target, e) !== null),
        });
    }
    return items.sort((a, b) => a.code.localeCompare(b.code));
}

/**
 * Checks whether a country code is supported for tax ID validation.
 * Also returns true for overseas territory codes (e.g., "GF" for French Guiana).
 *
 * @param countryCode - ISO 3166-1 alpha-2 country code.
 * @returns True if the country or territory is supported.
 *
 * @example
 * ```typescript
 * isCountrySupported('DE'); // true
 * isCountrySupported('GF'); // true (maps to France)
 * isCountrySupported('ZZ'); // false
 * ```
 */
function isCountrySupported(countryCode: string): boolean {
    const code = normalizeCountryCode(countryCode);
    if (!code) return false;
    return countryMap.has(code) || code in territoryAliases;
}

/**
 * Returns information about the tax ID types supported by a country.
 *
 * @param countryCode - ISO 3166-1 alpha-2 country code.
 * @returns Array of tax ID type descriptors, or "Country code not found" if unsupported.
 *
 * @example
 * ```typescript
 * const info = getTaxIdInfo('DE');
 * if (Array.isArray(info)) {
 *     info.forEach(t => console.log(`${t.label} (${t.type}): checksum=${t.hasChecksum}`));
 * }
 * ```
 */
function getTaxIdInfo(countryCode: string): TaxIdTypeInfo[] | string {
    const normalized = normalizeCountryCode(countryCode);
    if (!normalized) return 'Country code not found';
    const code = resolveCountry(normalized);
    const countryData = countryMap.get(code);
    if (!countryData) {
        return 'Country code not found';
    }
    return countryData.data.map((entry) => {
        const onlineCountry = entryOnlineCountry(code, entry);
        const info: TaxIdTypeInfo = {
            label: entry.label,
            type: entry.type,
            hasChecksum: entry.checksum,
            hasOnlineCheck: onlineCountry !== null,
            pattern: entry.regex,
            onlineProvider: onlineCountry ? getOnlineProvider(onlineCountry) : null,
        };
        if (entry.example !== undefined) info.example = entry.example;
        if (entry.displayFormat !== undefined) info.displayFormat = entry.displayFormat;
        if (entry.entityKind !== undefined) info.entityKind = entry.entityKind;
        if (entry.source !== undefined) info.source = entry.source;
        if (entry.notes !== undefined) info.notes = entry.notes;
        return info;
    });
}

/**
 * Executes one of the LLM tool definitions from `corporate-taxid-checker-js/tools`.
 * Secrets and transport controls (`abrGuid`, `endpoint`, `endpointHeaders`, `fetch`, `signal`)
 * are taken only from `options` (server-side), never from LLM-provided `args`.
 */
const executeTaxIdTool = createTaxIdToolExecutor({
    validateTaxId,
    validateTaxIds,
    getSupportedCountries,
    isCountrySupported,
    getTaxIdInfo,
    sanitize,
    maskTaxId,
});

export {
    validateTaxId,
    validateTaxIdSafe,
    validateTaxIds,
    validateTaxIdsStream,
    summarizeBulkResults,
    getSupportedCountries,
    getTerritoryAliases,
    getSupportedCountriesDetailed,
    isCountrySupported,
    getTaxIdInfo,
    sanitize,
    maskTaxId,
    normalizeTaxId,
    formatTaxId,
    checkOnline,
    createMemoryOnlineCache,
    createOnlineProviderRegistry,
    createProxyProvider,
    defaultProviderRegistry,
    viesProvider,
    abrProvider,
    hmrcProvider,
    brregProvider,
    swissUidProvider,
    executeTaxIdTool,
};
export default validateTaxId;
