import { weightedSum } from '../utils';

function checkNatural(ruc: string): boolean {
    const weights = [2, 1, 2, 1, 2, 1, 2, 1, 2];
    let sum = 0;
    for (let i = 0; i < 9; i++) {
        let product = parseInt(ruc[i], 10) * weights[i];
        if (product >= 10) product -= 9;
        sum += product;
    }
    const check = (10 - (sum % 10)) % 10;
    return check === parseInt(ruc[9], 10);
}

function checkMod11(front: string, weights: number[], checkChar: string): boolean {
    const remainder = weightedSum(front, weights, 11);
    const check = remainder === 0 ? 0 : 11 - remainder;
    return check !== 10 && check === parseInt(checkChar, 10);
}

function validate_ec_ruc(ruc: string, debug: boolean = false): boolean {
    if (ruc.length !== 13 || !/^\d+$/.test(ruc)) {
        if (debug) {
            console.log("Invalid format");
        }
        return false;
    }

    // Validate province code (01-24, or 30 for Ecuadorians registered abroad)
    const provinceCode = parseInt(ruc.substring(0, 2), 10);
    if ((provinceCode < 1 || provinceCode > 24) && provinceCode !== 30) {
        if (debug) {
            console.log("Invalid component: province code");
        }
        return false;
    }

    // Validate third digit, establishment number, and SRI check digit by RUC type
    const thirdDigit = parseInt(ruc[2], 10);
    const establishmentNumber = ruc.substring(ruc.length - 3);

    if (thirdDigit < 6) {
        // Natural person RUC: 10-digit cédula (mod 10) + 3-digit establishment code
        if (establishmentNumber === '000') {
            if (debug) {
                console.log("Invalid component: establishment number");
            }
            return false;
        }
        if (!checkNatural(ruc)) {
            if (debug) {
                console.log("Invalid checksum");
            }
            return false;
        }
    } else if (thirdDigit === 6) {
        // Public entity RUC: mod 11 check digit at index 8 + 4-digit establishment code
        if (ruc.substring(9, 13) === '0000') {
            if (debug) {
                console.log("Invalid component: establishment number");
            }
            return false;
        }
        if (!checkMod11(ruc.substring(0, 8), [3, 2, 7, 6, 5, 4, 3, 2], ruc[8])) {
            if (debug) {
                console.log("Invalid checksum");
            }
            return false;
        }
    } else if (thirdDigit === 9) {
        // Private juridical entity RUC: mod 11 check digit at index 9 + 3-digit establishment code
        if (establishmentNumber === '000') {
            if (debug) {
                console.log("Invalid component: establishment number");
            }
            return false;
        }
        if (!checkMod11(ruc.substring(0, 9), [4, 3, 2, 7, 6, 5, 4, 3, 2], ruc[9])) {
            if (debug) {
                console.log("Invalid checksum");
            }
            return false;
        }
    } else {
        if (debug) {
            console.log("Invalid component: third digit");
        }
        return false;
    }

    return true;
}

export { validate_ec_ruc };
