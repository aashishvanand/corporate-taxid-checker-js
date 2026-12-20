function validate_gh_tin(input: string, debug: boolean = false): boolean {
    const validRe = /^[PCGQV]00[A-Z0-9]{7}[0-9X]$/;
    const ALPHABET = '0123456789X';

    if (input.length !== 11) {
        if (debug) { console.log("Invalid Length"); }
        return false;
    }

    if (!validRe.test(input)) {
        if (debug) { console.log("Invalid Format"); }
        return false;
    }

    const front = input.substring(1, 10);
    const check = input.charAt(10);

    const weights = [1, 2, 3, 4, 5, 6, 7, 8, 9];
    const digits = front.split('').map(num => parseInt(num, 36));
    let sum = 0;
    for (let i = 0; i < weights.length; i++) {
        sum += weights[i] * digits[i];
    }
    sum %= 11;

    if (ALPHABET[sum] !== check) {
        if (debug) { console.log("Invalid Checksum"); }
        return false;
    }

    return true;
}

export { validate_gh_tin };
