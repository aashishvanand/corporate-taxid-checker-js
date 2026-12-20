/**
 * Opt-in, country-aware tax ID normalization and display formatting.
 *
 * Unlike `sanitize()`, each country rule strips only separators actually used by
 * that country's official format (avoiding indiscriminate mutation of invalid input).
 */
import { normalizeCountryCode, resolveCountry } from './match';

function stripSeparators(value: string, pattern: RegExp): string {
    return value.replace(pattern, '');
}

function groupDigits(digits: string, pattern: RegExp, replacement: string): string {
    return digits.replace(pattern, replacement);
}

/**
 * Normalizes a tax ID into the canonical form expected by the country's validator regex.
 * For countries without a specific rule, only trims and uppercases (no indiscriminate stripping).
 */
export function normalizeTaxId(countryCode: string, taxId: string): string {
    if (typeof taxId !== 'string') return '';
    const trimmed = taxId.trim().toUpperCase();
    const rawCode = normalizeCountryCode(countryCode);
    if (!rawCode || !trimmed) return trimmed;
    const code = resolveCountry(rawCode);

    switch (code) {
        case 'AU': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            return /^\d{11,12}$/.test(stripped) ? stripped : trimmed;
        }
        case 'BR': {
            const stripped = stripSeparators(trimmed, /[\s./-]/g);
            if (/^\d{14}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{3})(\d{3})(\d{4})(\d{2})$/, '$1.$2.$3/$4-$5');
            }
            if (/^\d{11}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{3})(\d{3})(\d{3})(\d{2})$/, '$1.$2.$3-$4');
            }
            return trimmed;
        }
        case 'US': {
            if (/^\d{3}[\s-]\d{2}[\s-]\d{4}$/.test(trimmed)) {
                return stripSeparators(trimmed, /[\s-]/g).replace(/^(\d{3})(\d{2})(\d{4})$/, '$1-$2-$3');
            }
            if (/^\d{2}[\s-]\d{7}$/.test(trimmed)) {
                return stripSeparators(trimmed, /[\s-]/g).replace(/^(\d{2})(\d{7})$/, '$1-$2');
            }
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^\d{9}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{7})$/, '$1-$2');
            }
            return trimmed;
        }
        case 'AR': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^\d{11}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{8})(\d)$/, '$1-$2-$3');
            }
            return trimmed;
        }
        case 'CL': {
            const stripped = stripSeparators(trimmed, /[\s.-]/g);
            if (/^\d{8}[0-9K]$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{3})(\d{3})([0-9K])$/, '$1.$2.$3-$4');
            }
            if (/^\d{7}[0-9K]$/.test(stripped)) {
                return groupDigits(stripped, /^(\d)(\d{3})(\d{3})([0-9K])$/, '$1.$2.$3-$4');
            }
            return trimmed;
        }
        case 'CO': {
            const stripped = stripSeparators(trimmed, /[\s.-]/g);
            if (/^\d{10}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{3})(\d{3})(\d{3})(\d)$/, '$1.$2.$3-$4');
            }
            if (/^\d{9}$/.test(stripped)) return stripped;
            return trimmed;
        }
        case 'FR': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^[0-3]\d{12}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4 $5');
            }
            if (/^FR[A-Z0-9]{2}\d{9}$/.test(stripped)) {
                return stripped;
            }
            return trimmed;
        }
        case 'HU': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^\d{11}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{8})(\d)(\d{2})$/, '$1-$2-$3');
            }
            if (/^HU\d{8}$/.test(stripped)) return stripped;
            return trimmed;
        }
        case 'ID': {
            const stripped = stripSeparators(trimmed, /[\s.-]/g);
            if (/^\d{15}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{3})(\d{3})(\d)(\d{3})(\d{3})$/, '$1.$2.$3.$4-$5.$6');
            }
            if (/^\d{16}$/.test(stripped)) return stripped;
            return trimmed;
        }
        case 'NZ': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^\d{9}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{3})(\d{3})(\d{3})$/, '$1-$2-$3');
            }
            if (/^\d{8}$/.test(stripped)) {
                return groupDigits(stripped, /^(\d{2})(\d{3})(\d{3})$/, '$1-$2-$3');
            }
            return trimmed;
        }
        case 'VE': {
            const stripped = stripSeparators(trimmed, /[\s-]/g);
            if (/^[VEJPG]\d{9}$/.test(stripped)) {
                return groupDigits(stripped, /^([VEJPG])(\d{8})(\d)$/, '$1-$2-$3');
            }
            return trimmed;
        }
        default:
            return trimmed;
    }
}

/**
 * Formats an already-normalized tax ID for human display according to country conventions.
 * Returns the normalized string when no distinct display grouping applies.
 */
export function formatNormalizedTaxId(countryCode: string, normalized: string): string {
    const rawCode = normalizeCountryCode(countryCode);
    if (!rawCode || !normalized) return normalized;
    const code = resolveCountry(rawCode);

    if (code === 'AU' && /^\d{11}$/.test(normalized)) {
        return groupDigits(normalized, /^(\d{2})(\d{3})(\d{3})(\d{3})$/, '$1 $2 $3 $4');
    }
    return normalized;
}

/**
 * Formats a tax ID for human display according to country conventions.
 * Returns the normalized string when no distinct display grouping applies.
 */
export function formatTaxId(countryCode: string, taxId: string): string {
    return formatNormalizedTaxId(countryCode, normalizeTaxId(countryCode, taxId));
}
