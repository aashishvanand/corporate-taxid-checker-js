
function sumAllDigits(number: number): number {
    return number.toString().split('').reduce((sum: number, digit: string) => sum + parseInt(digit, 10), 0);
}

function weightedSum(value: string, { alphabet = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZ', reverse = false, weights = [1], modulus = 0, sumByDigit = false }: { alphabet?: string; reverse?: boolean; weights?: number[]; modulus?: number; sumByDigit?: boolean }): number {
    const wlen = weights.length;
    const numbers = value.split('').map((v: string) => alphabet.indexOf(v));
    const weighted = (reverse ? numbers.reverse() : numbers).map((v: number, idx: number) => v * weights[idx % wlen]);

    return weighted.reduce((acc: number, v: number) => {
        let vv = v;
        while (vv < 0) {
            vv += modulus;
        }

        if (sumByDigit && vv > 9) {
            return (acc + sumAllDigits(vv)) % modulus;
        }

        return (acc + vv) % modulus;
    }, 0);
}

/** Language suffixes of a Swiss VAT number: German, French, Italian, Romansh. */
const CH_VAT_SUFFIXES = ['MWST', 'TVA', 'IVA', 'TPV'];

/**
 * Swiss VAT number: the UID (CHE + 8 digits + check digit) plus a language suffix.
 * Accepts every form the regex allows ("CHE-123456789MWST", "CHE-123.456.789 MWST",
 * "CHE123456789TVA"): separators are dropped before the UID and suffix are split.
 */
function validate_ch_vat(vat: string, debug: boolean = false): boolean {
    const value = vat.toUpperCase().replace(/[\s.-]/g, '');
    const m = /^(CHE\d{9})([A-Z]+)$/.exec(value);
    if (!m) {
        if (debug) { console.log("Invalid Format"); }
        return false;
    }
    if (!CH_VAT_SUFFIXES.includes(m[2])) {
        if (debug) { console.log("Invalid Component"); }
        return false;
    }
    return uidValidate(m[1], debug);
}

function uidValidate(uid: string, debug: boolean = false): boolean {
    if (uid.length !== 12) {
        if (debug) { console.log("Invalid length"); }
        return false;
    }
    if (!/^CHE\d{9}$/.test(uid)) {
        if (debug) { console.log("Invalid Format"); }
        return false;
    }

    const front = uid.slice(3, -1);
    const check = uid.slice(-1);

    const sum = weightedSum(front, {
        modulus: 11,
        weights: [5, 4, 3, 2, 7, 6, 5, 4],
    });

    if (String((11 - sum) % 11) !== check) {
        if (debug) { console.log("Invalid Checksum"); }
        return false;
    }

    return true;
}

export { validate_ch_vat };
