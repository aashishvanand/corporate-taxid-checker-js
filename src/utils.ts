/**
 * Shared utility functions for tax ID validators.
 */

interface WeightedSumConfig {
    weights: number[];
    modulus?: number;
}

/**
 * Calculate weighted sum of digits.
 * Supports two calling conventions:
 *   weightedSum(input, { weights, modulus })  — config object
 *   weightedSum(input, weights, modulus)      — positional args
 */
export function weightedSum(input: string, configOrWeights: WeightedSumConfig | number[], modulusArg?: number): number {
    let weights: number[];
    let modulus: number;
    if (Array.isArray(configOrWeights)) {
        weights = configOrWeights;
        modulus = modulusArg || 0;
    } else {
        weights = configOrWeights.weights;
        modulus = configOrWeights.modulus || 0;
    }
    let sum = 0;
    for (let i = 0; i < input.length; i++) {
        sum += parseInt(input[i], 10) * (weights[i % weights.length]);
    }
    return modulus ? sum % modulus : sum;
}

/**
 * Luhn checksum validation.
 * Returns true if the number passes the Luhn check.
 */
export function luhnChecksumValidate(number: string | number): boolean {
    const arr = (number + '')
        .split('')
        .reverse()
        .map((x) => parseInt(x, 10));
    const lastDigit = arr.splice(0, 1)[0];
    let sum = arr.reduce(
        (acc, value, index) => {
            if (index % 2 !== 0) return acc + value;
            const doubled = value * 2;
            return acc + (doubled > 9 ? doubled - 9 : doubled);
        },
        0
    );
    sum += lastDigit;
    return sum % 10 === 0;
}

/**
 * Clean input: uppercase, strip whitespace.
 * Returns [cleanedValue, errorOrNull].
 */
export function clean(input: string): [string, string | null] {
    if (typeof input !== 'string') {
        return ['', 'Input must be a string'];
    }
    const value = input.toUpperCase().replace(/\s/g, '');
    if (!value) {
        return ['', 'Input is empty after cleanup'];
    }
    return [value, null];
}

/**
 * Sanitize a tax ID by stripping common separators (spaces, dashes, dots, slashes)
 * and normalizing to uppercase. More aggressive than clean() for user input.
 */
export function sanitize(input: string): [string, string | null] {
    if (typeof input !== 'string') {
        return ['', 'Input must be a string'];
    }
    const value = input.toUpperCase().replace(/[\s./-]/g, '');
    if (!value) {
        return ['', 'Input is empty after sanitization'];
    }
    return [value, null];
}

/** Longest input {@link maskTaxId} will process (in code points). */
const MAX_MASK_INPUT = 256;

/**
 * Mask a tax ID for display, showing only the last `visibleCount` characters.
 * Non-alphanumeric characters (separators) are preserved in place.
 * Example: maskTaxId('ATU62123456', 4) => 'XXXXXXX3456'
 * Example: maskTaxId('20-1234567-01', 4) => 'XX-XXXXX67-01' (preserving dashes, last 4 alnum)
 *
 * Safe for redaction:
 * - works on Unicode code points, so astral letters/digits are masked like any other;
 * - when `visibleCount` would reveal every letter/digit (a short value), everything is masked;
 * - `maskChar` must be a single character (code point), otherwise 'X' is used;
 * - input longer than 256 characters returns '' rather than a partially masked value.
 */
export function maskTaxId(taxId: string, visibleCount: number = 4, maskChar: string = 'X'): string {
    if (typeof taxId !== 'string' || !taxId) return '';
    // At most 2 UTF-16 units per code point: longer input is rejected before any
    // per-character work, and the array is only built for accepted input.
    if (taxId.length > 2 * MAX_MASK_INPUT) return '';
    const chars = Array.from(taxId);
    if (chars.length > MAX_MASK_INPUT) return '';
    // A non-integer count (NaN, Infinity, 2.5) used to leak the whole ID: the slice below
    // silently became empty. Fall back to the documented default.
    if (!Number.isInteger(visibleCount)) visibleCount = 4;
    if (visibleCount < 0) visibleCount = 0;
    if (typeof maskChar !== 'string' || maskChar.length > 2 || Array.from(maskChar).length !== 1) {
        maskChar = 'X';
    }

    // Letter/digit positions. Unicode-aware, so accented letters (Ä, Ñ, …) and astral
    // characters are masked instead of being treated as separators and left in the clear.
    const alnumPattern = /^[\p{L}\p{N}]$/u;
    const alnumPositions: number[] = [];
    for (let i = 0; i < chars.length; i++) {
        if (alnumPattern.test(chars[i])) alnumPositions.push(i);
    }

    // A value no longer than the visible part would otherwise be shown in full.
    const maskCount = visibleCount >= alnumPositions.length ? alnumPositions.length : alnumPositions.length - visibleCount;
    const maskedPositions = new Set(alnumPositions.slice(0, maskCount));

    let result = '';
    for (let i = 0; i < chars.length; i++) {
        result += maskedPositions.has(i) ? maskChar : chars[i];
    }
    return result;
}
