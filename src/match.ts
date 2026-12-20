/**
 * Offline matching shared by the library (`validateTaxId`) and the online-check Worker.
 *
 * Keeping one implementation means both decide the same way whether a value may be sent to
 * a registry: only when the *matched entry* is online-capable, never just because its
 * country has a registry (an IT Codice Fiscale must never reach VIES as a VAT number).
 */
import rawData from './data.json';
import { getOnlineProvider } from './providers-meta';
import { validators } from './validators';
import type { ValidatorModule } from './validators';

export type EntityKind = 'individual' | 'business' | 'both' | 'unknown';

export interface CountryEntry {
    label: string;
    type: string;
    regex: string;
    checksum: boolean;
    online?: boolean;
    /**
     * Registry country code when it differs from the entry's country, e.g. "XI" for
     * Northern Ireland VAT numbers, which VIES checks although the data lives under GB.
     */
    onlineCountry?: string;
    example?: string;
    displayFormat?: string;
    entityKind?: EntityKind;
    source?: string;
    notes?: string;
}

export interface CountryData {
    Country: string;
    ISOCountryCode: string;
    data: CountryEntry[];
}

export const data = rawData as unknown as CountryData[];

/** Reject absurd input up front: the longest supported formats are ~20 characters. */
export const MAX_TAX_ID_LENGTH = 64;

/** Longest country-code string looked at before it is rejected (no uppercasing of huge input). */
const MAX_COUNTRY_CODE_INPUT = 8;

// Territory aliasing: map territories (and registry prefixes) to the parent country's rules
export const territoryAliases: Record<string, string> = {
    // French overseas territories → France
    GF: 'FR', // French Guiana
    GP: 'FR', // Guadeloupe
    MQ: 'FR', // Martinique
    RE: 'FR', // Réunion
    YT: 'FR', // Mayotte
    PM: 'FR', // Saint Pierre and Miquelon
    WF: 'FR', // Wallis and Futuna
    BL: 'FR', // Saint Barthélemy
    NC: 'FR', // New Caledonia
    PF: 'FR', // French Polynesia
    // British territories → United Kingdom
    JE: 'GB', // Jersey (if not already present)
    XI: 'GB', // Northern Ireland (VIES prefix); its VAT entry is checked with VIES as XI
    // Åland Islands → Finland
    AX: 'FI',
    // Dutch territories → Netherlands
    BQ: 'NL', // Bonaire, Sint Eustatius, Saba
    // VIES prefix for Greece
    EL: 'GR',
};

// Build a Map for O(1) country lookup instead of linear .find()
export const countryMap = new Map<string, CountryData>();
for (const item of data) {
    countryMap.set(item.ISOCountryCode, item);
}

/**
 * Trims and uppercases a country code. Returns null for non-strings and for anything that
 * is not two letters, without uppercasing oversized input first.
 */
export function normalizeCountryCode(countryCode: unknown): string | null {
    if (typeof countryCode !== 'string' || countryCode.length > MAX_COUNTRY_CODE_INPUT) return null;
    const code = countryCode.trim().toUpperCase();
    return /^[A-Z]{2}$/.test(code) ? code : null;
}

/** Resolves a (normalised) code through the territory aliases. */
export function resolveCountry(code: string): string {
    return territoryAliases[code] ?? code;
}

/** Registry country for an entry, or null when the entry has no online check. */
export function entryOnlineCountry(countryCode: string, entry: CountryEntry): string | null {
    if (!entry.online) return null;
    const target = entry.onlineCountry ?? countryCode;
    return getOnlineProvider(target) !== null ? target : null;
}

/**
 * Whether any of a country's entries (after aliasing) has a wired-up registry. GB counts,
 * because its Northern Ireland entry is checked with VIES as XI.
 */
export function countryHasOnlineEntry(countryCode: string): boolean {
    const normalized = normalizeCountryCode(countryCode);
    if (!normalized) return false;
    const code = resolveCountry(normalized);
    return !!countryMap.get(code)?.data.some((entry) => entryOnlineCountry(code, entry) !== null);
}

// Cache compiled RegExp objects and validator modules
const regexCache = new Map<string, RegExp>();
const moduleCache = new Map<string, ValidatorModule | null>();

function getCompiledRegex(pattern: string | undefined): RegExp | null {
    if (!pattern) return null;
    let cached = regexCache.get(pattern);
    if (!cached) {
        cached = new RegExp(pattern);
        regexCache.set(pattern, cached);
    }
    return cached;
}

function getValidatorModule(countryCode: string): ValidatorModule | null {
    const key = countryCode.toUpperCase();
    const cached = moduleCache.get(key);
    if (cached !== undefined) return cached;
    // Static registry (see `src/validators/index.ts`) so bundlers can tree-shake and
    // Workers/browsers can run the full offline validation without `require`.
    const mod = validators[key] ?? null;
    moduleCache.set(key, mod);
    return mod;
}

/**
 * Inputs a checksum validator may accept for a matched entry.
 *
 * Most validators expect the bare national payload, but the country regex often allows an
 * explicit prefix (e.g. "DE136695976"). Stripping is only safe when the prefix really is
 * part of the format: an ID such as the Indian PAN "INAPL1234C" also starts with its
 * country code, and blindly removing "IN" turns a valid PAN into a failed one. Try the
 * stripped value first (the historical behaviour, needed by validators that do not strip
 * the prefix themselves) and fall back to the value as matched.
 */
function getChecksumCandidates(countryCode: string, taxId: string): string[] {
    // CH handles its own "CHE-" prefix, which is not the ISO code
    if (countryCode === 'CH') return [taxId];
    const separators = /[\s./-]/g;
    const full = taxId.replace(separators, '');
    if (taxId.toUpperCase().startsWith(countryCode)) {
        const stripped = taxId.substring(countryCode.length).replace(separators, '');
        if (stripped && stripped !== full) return [stripped, full];
    }
    return [full];
}

/** Runs an entry's checksum over every candidate input; true if any candidate passes. */
function runEntryChecksum(countryCode: string, entry: CountryEntry, taxId: string, debug: boolean): boolean {
    const countryModule = getValidatorModule(countryCode);
    if (!countryModule) {
        if (debug) console.error('Error loading validator module for', countryCode);
        return false;
    }
    const functionName = `validate_${entry.type}`;
    if (typeof countryModule[functionName] !== 'function') {
        if (debug) console.error('Checksum function not found:', functionName);
        return false;
    }
    for (const candidate of getChecksumCandidates(countryCode, taxId)) {
        try {
            if (countryModule[functionName](candidate, debug) === true) {
                // The candidate itself is the tax ID: never print it.
                if (debug) console.log('Checksum Validation Result:', true);
                return true;
            }
        } catch (err) {
            if (debug) console.error('Error in checksum validation', err);
        }
    }
    if (debug) console.log('Checksum Validation Result:', false);
    return false;
}

/** Outcome of the offline part of validation for one value. */
export interface LocalMatch {
    /** Country whose rules were applied (after territory aliasing) */
    country: string;
    regexValid: boolean;
    checkSumCheckPresent: boolean;
    checkSum: boolean;
    /** True only when the matched entry has a wired-up registry */
    onlineCheckPresent: boolean;
    /** Registry country code for the matched entry (e.g. "XI"), when `onlineCheckPresent` */
    onlineCountry?: string;
    matchedType?: string;
    matchedLabel?: string;
}

/**
 * Regex + checksum matching for a value that was already trimmed and uppercased.
 * Returns null when the country is not supported.
 */
export function matchTaxId(countryCode: string, taxId: string, debug: boolean = false): LocalMatch | null {
    const normalized = normalizeCountryCode(countryCode);
    if (!normalized) return null;
    const code = resolveCountry(normalized);
    if (debug && code !== normalized) console.log(`Territory alias: ${normalized} → ${code}`);

    const countryData = countryMap.get(code);
    if (!countryData) {
        if (debug) console.log('No entries found for country');
        return null;
    }

    // Several entries can match one value (GB historically had a bare-digit eu_vat entry
    // alongside gb_vat). Keep the first match, but prefer a later entry whose checksum
    // passes instead of letting a checksum-less or failing entry short-circuit the loop.
    const matches: Array<{ entry: CountryEntry; checkSumCheckPresent: boolean; checkSumValid: boolean }> = [];
    for (const entry of countryData.data) {
        const regex = getCompiledRegex(entry.regex);
        if (!regex || !regex.test(taxId)) continue;

        const hasChecksum = entry.checksum;
        const checksumPassed = hasChecksum ? runEntryChecksum(code, entry, taxId, debug) : false;
        if (debug) {
            console.log('Entity Type', entry.type);
            console.log('Regex Match:', true);
            console.log('Checksum Validation Required:', hasChecksum);
        }
        matches.push({ entry, checkSumCheckPresent: hasChecksum, checkSumValid: checksumPassed });

        // A passing checksum is the best possible outcome. Otherwise keep looking: an
        // overlapping entry may carry the checksum this one lacks.
        if (checksumPassed) break;
    }

    // Prefer a match that actually proves the check digit; then a match with no checksum
    // to run; only then a failed checksum (which leaves the ID invalid).
    const chosen = matches.find((m) => m.checkSumCheckPresent && m.checkSumValid)
        ?? matches.find((m) => !m.checkSumCheckPresent)
        ?? matches[0];
    if (!chosen) {
        return { country: code, regexValid: false, checkSumCheckPresent: false, checkSum: false, onlineCheckPresent: false };
    }
    const onlineCountry = entryOnlineCountry(code, chosen.entry);
    const result: LocalMatch = {
        country: code,
        regexValid: true,
        checkSumCheckPresent: chosen.checkSumCheckPresent,
        checkSum: chosen.checkSumValid,
        onlineCheckPresent: onlineCountry !== null,
        matchedType: chosen.entry.type,
        matchedLabel: chosen.entry.label,
    };
    if (onlineCountry) result.onlineCountry = onlineCountry;
    return result;
}
