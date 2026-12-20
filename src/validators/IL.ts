import { luhnChecksumValidate } from '../utils';

function validate_il_hp(input: string, debug: boolean = false): boolean {
  const value = input;

  // Checks if the input has the valid length of 8 or 9 digits
  if (value.length !== 8 && value.length !== 9) {
    if (debug) { console.log("Invalid Length"); }
    return false;
  }

  // Checks if the input is a digit
  if (!/^\d+$/.test(value)) {
    if (debug) { console.log("Invalid Format"); }
    return false;
  }

  // Israeli company numbers (HP) and personal IDs share the Luhn mod-10 check digit
  // (8-digit values are equivalent to left-padding with '0', which leaves Luhn unchanged).
  if (!luhnChecksumValidate(value)) {
    if (debug) { console.log("Invalid Checksum"); }
    return false;
  }

  return true;
}

export { validate_il_hp };
