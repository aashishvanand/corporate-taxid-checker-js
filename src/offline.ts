/**
 * Offline-only entry point (`corporate-taxid-checker-js/offline`).
 * Performs regex and checksum validation with no network calls or online retry logic.
 */
import { sanitize, maskTaxId } from './utils';
import {
    countryMap,
    territoryAliases,
    MAX_TAX_ID_LENGTH,
    normalizeCountryCode,
    resolveCountry,
    entryOnlineCountry,
    matchTaxId,
} from './match';
import type { CountryData, CountryEntry, LocalMatch } from './match';

export type { CountryData, CountryEntry, LocalMatch };

export interface OfflineValidationResult {
    isValid: boolean;
    regexValid: boolean;
    checkSumCheckPresent: boolean;
    checkSum: boolean;
    onlineCheckPresent: boolean;
    matchedType?: string;
    matchedLabel?: string;
}

/**
 * Synchronously validates a tax ID using only local regex and checksum rules.
 * Returns `"Country code not found"` when the country is unsupported.
 */
export function validateTaxIdOffline(
    countryCode: string,
    taxId: string,
    debug: boolean = false
): OfflineValidationResult | string {
    if (typeof countryCode !== 'string' || typeof taxId !== 'string' || taxId.length > MAX_TAX_ID_LENGTH) {
        return {
            isValid: false,
            regexValid: false,
            checkSumCheckPresent: false,
            checkSum: false,
            onlineCheckPresent: false,
        };
    }
    const normalizedId = taxId.trim().toUpperCase();
    const match = matchTaxId(countryCode, normalizedId, debug);
    if (!match) return 'Country code not found';
    const isValid = match.regexValid && (!match.checkSumCheckPresent || match.checkSum);
    return {
        isValid,
        regexValid: match.regexValid,
        checkSumCheckPresent: match.checkSumCheckPresent,
        checkSum: match.checkSum,
        onlineCheckPresent: match.onlineCheckPresent,
        matchedType: match.matchedType,
        matchedLabel: match.matchedLabel,
    };
}

export function getSupportedCountries(): string[] {
    return Array.from(countryMap.keys()).sort();
}

export function isCountrySupported(countryCode: string): boolean {
    const code = normalizeCountryCode(countryCode);
    if (!code) return false;
    return countryMap.has(code) || code in territoryAliases;
}

export interface OfflineTaxIdTypeInfo {
    label: string;
    type: string;
    hasChecksum: boolean;
    hasOnlineCheck: boolean;
}

export function getTaxIdInfo(countryCode: string): OfflineTaxIdTypeInfo[] | string {
    const normalized = normalizeCountryCode(countryCode);
    if (!normalized) return 'Country code not found';
    const code = resolveCountry(normalized);
    const countryData = countryMap.get(code);
    if (!countryData) return 'Country code not found';
    return countryData.data.map((entry) => ({
        label: entry.label,
        type: entry.type,
        hasChecksum: entry.checksum,
        hasOnlineCheck: entryOnlineCountry(code, entry) !== null,
    }));
}

export { matchTaxId, sanitize, maskTaxId, normalizeCountryCode, resolveCountry };
export default validateTaxIdOffline;
