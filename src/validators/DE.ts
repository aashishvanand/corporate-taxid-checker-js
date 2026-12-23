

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

/**
 * Real German Finanzamt Bundesfinanzamtsnummern (BuFaNr, 594 offices) from the official
 * BZSt GemFA 2.0 XML export (`GemFA_Export_20261216_0631.xml`, published at
 * https://www.bzst.de/DE/Service/Behoerdenwegweiser/Finanzamtsuche/finanzamtsuche.html).
 * Grouped by 2-digit prefix to keep the bundle compact.
 */
const DE_TAX_OFFICE_TABLE: Record<string, string> = {
    // SL (10): 8
    '10': '10,20,30,40,55,60,75,85',
    // BE (11): 24
    '11': '13,14,15,16,17,18,19,20,21,23,24,25,27,29,30,31,32,33,34,35,36,37,38,91',
    // SH (21): 37
    '21': '11,13,15,16,17,18,20,22,24,25,26,27,28,29,30,31,37,71,72,73,75,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91',
    // HH (22): 20
    '22': '01,10,16,17,20,27,28,30,35,41,42,43,44,45,46,47,48,49,50,51',
    // NI (23): 61
    '23': '13,14,15,16,17,18,19,20,21,22,23,24,25,26,27,28,30,31,33,34,35,36,38,40,41,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,60,61,63,64,65,66,67,68,69,70,80,81,82,84,85,86,90,91,92,93',
    // HB (24): 6
    '24': '57,60,71,75,77,78',
    // HE (26): 40
    '26': '01,02,03,04,05,06,07,08,09,10,11,14,16,18,19,20,21,22,23,24,25,26,27,28,29,30,31,32,33,34,36,37,38,39,40,41,42,44,45,46',
    // RP (27): 24
    '27': '01,02,06,08,09,10,13,19,22,23,24,26,27,29,30,31,32,34,35,40,41,42,43,44',
    // BW (28): 81
    '28': '01,04,05,06,07,08,09,10,11,12,13,14,15,16,18,19,20,21,22,23,30,31,32,33,34,35,36,37,38,39,40,41,42,43,44,45,46,47,48,49,50,51,52,53,54,55,56,57,58,59,61,62,63,64,65,69,70,71,74,76,77,78,79,80,81,82,83,84,85,86,87,88,89,90,91,92,93,95,96,97,99',
    // BB (30): 13
    '30': '46,48,49,50,51,52,53,56,57,61,62,64,65',
    // ST (31): 14
    '31': '02,03,05,06,07,08,10,12,14,15,16,17,18,19',
    // SN (32): 24
    '32': '02,03,04,07,08,09,10,13,14,15,17,18,20,22,23,24,27,28,31,32,36,37,38,39',
    // MV (40): 12
    '40': '69,70,72,75,79,80,81,82,84,86,87,90',
    // TH (41): 12
    '41': '51,54,55,56,57,59,61,62,65,66,70,71',
    // NW (51): 36
    '51': '01,02,03,05,06,07,09,11,12,13,14,15,16,17,19,20,21,22,23,24,26,28,30,31,32,33,34,35,39,47,70,71,72,73,74,76',
    // NW (52): 28
    '52': '01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17,18,19,20,21,22,23,24,30,70,71,72',
    // NW (53): 56
    '53': '01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17,19,21,22,23,24,25,26,27,28,29,30,31,32,33,34,35,36,37,38,39,40,41,42,43,45,46,47,48,49,50,51,59,71,72,73,74,75,76,80',
    // BY (91): 61
    '91': '01,02,03,04,05,06,07,08,09,10,11,12,13,14,15,16,17,19,21,23,24,25,26,27,31,32,34,38,39,40,41,42,43,44,45,46,47,48,49,51,52,53,54,56,57,59,61,62,63,68,69,70,71,81,82,83,84,85,87,88,89',
    // BY (92): 37
    '92': '01,02,03,04,05,06,07,08,11,12,16,17,18,20,21,22,23,27,28,29,30,31,32,35,38,40,41,44,47,48,49,52,54,55,57,58,59',
};

const DE_TAX_OFFICES: Set<string> = new Set(
    Object.entries(DE_TAX_OFFICE_TABLE).flatMap(([prefix, list]) =>
        list.split(',').map((suffix) => prefix + suffix)
    )
);

/** Formal checks of spec section 5 plus known Bundesfinanzamtsnummer check, on the ELSTER format. */
function formallyValid(elster: string, state: StnrState, nrw: boolean): boolean {
    if (elster[4] !== '0') return false;
    if (!DE_TAX_OFFICES.has(elster.substring(0, 4))) return false;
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
