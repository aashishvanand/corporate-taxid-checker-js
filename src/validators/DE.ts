

function iso7064mod10x11validate(value: string): boolean {
    var check = value
        .split('')
        .map(function(v) { return parseInt(v, 10); })
        .reduce(function(acc, v) { 
            return ((((acc === 0 ? 10 : acc) * 2) % 11) + v) % 10; 
        }, 5);

    return check === 1;
}

function validate_de_vat(vat: string, debug: boolean = false): boolean {

    // Strip the DE prefix if present, checksum applies to the 9-digit numeric part only
    const numericPart = vat.toUpperCase().startsWith('DE') ? vat.substring(2) : vat;

    if (!iso7064mod10x11validate(numericPart)) {
        if (debug) { 
            console.log("Invalid checksum");
        }
        return false;
    }

    return true;
}

/*
 * German Steuernummer, per ELSTER "Prüfung der Steuer- und Steueridentifikationsnummer"
 * (Stand 16. November 2026), sections 3-7.
 *
 * Every number is first brought into the 13-digit ELSTER format FFFF0BBBUUUUP (NRW:
 * FFFF0BBBBUUUP). Printed 10/11-digit numbers do not say which state issued them and
 * several states share a layout, so every state whose layout matches is tried: the
 * number is valid if it is well formed and its check digit is right for at least one.
 */
type StnrMethod = 'elf' | 'elfNRW' | 'zwei' | 'modElfRP' | 'berlin';

interface StnrState {
    /** ELSTER prefix: the leading digit(s) of the 4-digit Bundesfinanzamtsnummer. */
    prefix: string;
    /** Printed layouts, F/B/U/P as in the spec; fixed digits must match. */
    layouts: string[];
    method: StnrMethod;
    /** 11er-Verfahren factors for the first 12 ELSTER digits (spec 6.6.3). */
    factors?: number[];
    /** States of the bavarian programming group: Bezirk must be >= 100 (spec 5). */
    bavarianGroup?: boolean;
}

const BY_FACTORS = [0, 5, 4, 3, 0, 2, 7, 6, 5, 4, 3, 2];
const HB_HH_FACTORS = [0, 0, 4, 3, 0, 2, 7, 6, 5, 4, 3, 2];
const NI_FACTORS = [0, 0, 2, 9, 0, 8, 7, 6, 5, 4, 3, 2];
const BERLIN_A = [0, 0, 0, 0, 0, 7, 6, 5, 8, 4, 3, 2];
const BERLIN_B = [0, 0, 2, 9, 0, 8, 7, 6, 5, 4, 3, 2];
/**
 * 7.2: Berlin-A or Berlin-B by Finanzamt (last two BUFA digits) and Bezirk. Offices not in
 * the table (new or unknown) accept either variant.
 */
const BERLIN_B_RANGES = [[201, 693]];
const BERLIN_RULES: Record<string, 'A' | 'B' | number[][]> = {
    '13': BERLIN_B_RANGES, '14': BERLIN_B_RANGES, '17': BERLIN_B_RANGES, '20': BERLIN_B_RANGES,
    '21': BERLIN_B_RANGES, '23': BERLIN_B_RANGES, '24': BERLIN_B_RANGES, '25': BERLIN_B_RANGES,
    '16': [[1, 29], [201, 693], [875, 899]],
    '19': [[201, 639], [680, 680], [684, 684]],
    '27': 'A', '29': 'A', '30': 'A',
    '15': 'B', '18': 'B', '31': 'B', '32': 'B', '33': 'B', '34': 'B', '35': 'B', '36': 'B',
    '37': 'B', '38': 'B', '94': 'B', '95': 'B', '96': 'B', '97': 'B', '98': 'B',
};

function berlinVariants(elster: string): number[][] {
    const rule = BERLIN_RULES[elster.substring(2, 4)];
    if (rule === undefined) return [BERLIN_A, BERLIN_B];
    if (rule === 'A') return [BERLIN_A];
    if (rule === 'B') return [BERLIN_B];
    const bezirk = parseInt(elster.substring(5, 8), 10);
    return rule.some(([lo, hi]) => bezirk >= lo && bezirk <= hi) ? [BERLIN_B] : [BERLIN_A];
}

const NRW_FACTORS = [0, 3, 2, 1, 0, 7, 6, 5, 4, 3, 2, 1];
const ZWEI_SUMMANDS = [0, 0, 9, 8, 0, 7, 6, 5, 4, 3, 2, 1];
const ZWEI_FACTORS = [0, 0, 512, 256, 0, 128, 64, 32, 16, 8, 4, 2];
const RP_FACTORS = [0, 0, 1, 2, 0, 1, 2, 1, 2, 1, 2, 1];

const STNR_STATES: Record<string, StnrState> = {
    'DE-BW': { prefix: '28', layouts: ['FFBBBUUUUP'], method: 'zwei' },
    'DE-BY': { prefix: '9', layouts: ['FFFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-BE': { prefix: '11', layouts: ['FFBBBUUUUP'], method: 'berlin' },
    'DE-BB': { prefix: '30', layouts: ['0FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-HB': { prefix: '24', layouts: ['FFBBBUUUUP'], method: 'elf', factors: HB_HH_FACTORS },
    'DE-HH': { prefix: '22', layouts: ['FFBBBUUUUP'], method: 'elf', factors: HB_HH_FACTORS },
    // The leading 0 is often left out in Hessen (spec 4), so accept both.
    'DE-HE': { prefix: '26', layouts: ['0FFBBBUUUUP', 'FFBBBUUUUP'], method: 'zwei' },
    'DE-MV': { prefix: '40', layouts: ['0FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-NI': { prefix: '23', layouts: ['FFBBBUUUUP'], method: 'elf', factors: NI_FACTORS },
    'DE-NW': { prefix: '5', layouts: ['FFFBBBBUUUP'], method: 'elfNRW' },
    'DE-RP': { prefix: '27', layouts: ['FFBBBUUUUP'], method: 'modElfRP' },
    'DE-SL': { prefix: '10', layouts: ['0FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-SN': { prefix: '32', layouts: ['2FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-ST': { prefix: '31', layouts: ['1FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
    'DE-SH': { prefix: '21', layouts: ['FFBBBUUUUP'], method: 'zwei' },
    'DE-TH': { prefix: '41', layouts: ['1FFBBBUUUUP'], method: 'elf', factors: BY_FACTORS, bavarianGroup: true },
};

/** Printed number -> ELSTER format for one layout, or null if the layout does not fit. */
function toElster(value: string, prefix: string, layout: string): string | null {
    if (value.length !== layout.length) return null;
    let f = '', b = '', u = '', p = '';
    for (let i = 0; i < layout.length; i++) {
        const c = layout[i], d = value[i];
        if (c === 'F') f += d;
        else if (c === 'B') b += d;
        else if (c === 'U') u += d;
        else if (c === 'P') p += d;
        else if (c !== d) return null; // fixed digit of the layout
    }
    // ELSTER: 4-digit Finanzamt (prefix + F), the format digit 0, then B U P.
    const elster = prefix + f + '0' + b + u + p;
    return elster.length === 13 ? elster : null;
}

/** Repeated digit sum down to one digit (0 stays 0). */
function digitalRoot(n: number): number {
    return n === 0 ? 0 : 1 + ((n - 1) % 9);
}

function weightedSum(digits: number[], factors: number[]): number {
    return factors.reduce((acc, f, i) => acc + f * digits[i], 0);
}

/** Expected check digit for the first 12 ELSTER digits, or null if none is issued. */
function checkDigit(digits: number[], method: StnrMethod, factors?: number[]): number | null {
    let check: number;
    switch (method) {
        case 'elf': // 6.6: difference to the next multiple of 11 (0 if already divisible)
            check = (11 - (weightedSum(digits, factors!) % 11)) % 11;
            break;
        case 'elfNRW': // 6.6, NRW: the remainder itself
            check = weightedSum(digits, NRW_FACTORS) % 11;
            break;
        case 'zwei': { // 6.5: (digit + summand) mod 10, times factor, digit root, summed
            const sum = digits.reduce((acc, d, i) =>
                acc + digitalRoot(((d + ZWEI_SUMMANDS[i]) % 10) * ZWEI_FACTORS[i]), 0);
            check = (10 - (sum % 10)) % 10;
            break;
        }
        case 'modElfRP': { // 6.4: products >= 10 count as last digit + 1
            const sum = digits.reduce((acc, d, i) => {
                const prod = d * RP_FACTORS[i];
                return acc + (prod >= 10 ? (prod % 10) + 1 : prod);
            }, 0);
            // Difference to the next *higher* multiple of 10, with no zero exception
            // (unlike 6.5/6.6): a sum ending in 0 gives 10, which 6.1 says is never issued.
            check = 10 - (sum % 10);
            break;
        }
        default:
            return null;
    }
    // 6.1: numbers whose check digit would have two digits are never issued.
    return check <= 9 ? check : null;
}

/** Formal checks of spec section 5, on the ELSTER format. */
function formallyValid(elster: string, state: StnrState, nrw: boolean): boolean {
    if (elster[4] !== '0') return false;
    if (nrw) {
        const bezirk = elster.substring(5, 9);
        if (bezirk === '0000' || bezirk === '0998' || bezirk === '0999') return false;
        if (parseInt(elster.substring(9), 10) <= 9) return false; // UUUP > 0009
        return true;
    }
    const bezirk = elster.substring(5, 8);
    if (bezirk === '000' || bezirk === '998' || bezirk === '999') return false;
    if (state.bavarianGroup && parseInt(bezirk, 10) < 100) return false;
    return true;
}

function stnrValidFor(elster: string, state: StnrState): boolean {
    if (!formallyValid(elster, state, state.method === 'elfNRW')) return false;
    const digits = elster.split('').map(Number);
    const given = digits[12];
    const first12 = digits.slice(0, 12);
    if (state.method === 'berlin') {
        return berlinVariants(elster).some((factors) => checkDigit(first12, 'elf', factors) === given);
    }
    return checkDigit(first12, state.method, state.factors) === given;
}

function validate_de_stnr(stnr: string, debug: boolean = false): boolean {
    const value = stnr.replace(/[\s/.-]/g, '');
    if (!/^\d{10,13}$/.test(value)) {
        if (debug) console.log("Invalid format");
        return false;
    }
    let formatMatched = false;
    for (const state of Object.values(STNR_STATES)) {
        const candidates = value.length === 13
            ? (value.startsWith(state.prefix) ? [value] : [])
            : state.layouts.map((layout) => toElster(value, state.prefix, layout));
        for (const elster of candidates) {
            if (!elster) continue;
            formatMatched = true;
            if (stnrValidFor(elster, state)) return true;
        }
    }
    if (debug) console.log(formatMatched ? "Invalid checksum" : "Invalid format");
    return false;
}

export { validate_de_stnr, validate_de_vat };
