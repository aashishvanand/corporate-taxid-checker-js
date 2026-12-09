/**
 * German Steuernummer check digits. Every valid sample is an example number from the
 * ELSTER specification "Prüfung der Steuer- und Steueridentifikationsnummer"
 * (Stand 16. November 2026), Tabelle 4-1 and sections 6.4-6.6.
 */
import validateTaxId from '../src/index';
import { validate_de_stnr } from '../src/validators/DE';

// [state, ELSTER 13-digit format, format printed on tax notices]
const SPEC_EXAMPLES: Array<[string, string, string]> = [
    ['Baden-Württemberg (2er)', '2866081508156', '66815/08156'],
    ['Bayern München (11er)', '9198081508152', '198/815/08152'],
    ['Bayern Nürnberg (11er)', '9296081508153', '296/815/08153'],
    ['Berlin (11er A/B)', '1197081508154', '97/815/08154'],
    ['Brandenburg (11er)', '3098081508157', '098/815/08157'],
    ['Bremen (11er)', '2497012301233', '97 123 01233'],
    ['Hamburg (11er)', '2293081508150', '93/815/08150'],
    ['Hessen (2er)', '2653081508158', '053 815 08158'],
    ['Mecklenburg-Vorpommern (11er)', '4098081508157', '098/815/08157'],
    ['Niedersachsen (11er)', '2388081508158', '88/815/08158'],
    ['NRW 54 (11er NRW)', '5400081508159', '400/8150/8159'],
    ['NRW 55 (11er NRW)', '5500081508151', '500/8150/8151'],
    ['NRW 56 (11er NRW)', '5600081508154', '600/8150/8154'],
    ['Rheinland-Pfalz (mod. 11er)', '2799081508152', '99/815/08152'],
    ['Saarland (11er)', '1096081508187', '096/815/08187'],
    ['Sachsen (11er)', '3248081508156', '248/815/08156'],
    ['Sachsen-Anhalt (11er)', '3198081508152', '198/815/08152'],
    ['Schleswig-Holstein (2er)', '2138081508154', '38/815/08154'],
    ['Thüringen (11er)', '4198081508152', '198/815/08152'],
];

describe('DE Steuernummer check digit (ELSTER spec)', () => {
    test.each(SPEC_EXAMPLES)('%s: ELSTER format %s is valid', (_state, elster) => {
        expect(validate_de_stnr(elster)).toBe(true);
    });

    test.each(SPEC_EXAMPLES)('%s: printed format %s is valid', (_state, _elster, printed) => {
        expect(validate_de_stnr(printed)).toBe(true);
    });

    test.each(SPEC_EXAMPLES)('%s: every other check digit is rejected', (_state, elster) => {
        for (let d = 0; d <= 9; d++) {
            if (String(d) === elster[12]) continue;
            expect(validate_de_stnr(elster.slice(0, 12) + d)).toBe(false);
        }
    });

    test('Hessen without the leading 0 is accepted', () => {
        expect(validate_de_stnr('53 815 08158')).toBe(true);
    });

    test('the audit example 99999999999 only passes as NRW, whose maths it satisfies', () => {
        // As NRW FFF/BBBB/UUUP it is Finanzamt 5999, Bezirk 9999, check digit 9, which is
        // correct per 6.6. Rejecting it needs ELSTER's list of real tax offices.
        expect(validate_de_stnr('999/9999/9999')).toBe(true);
        expect(validate_de_stnr('99999999998')).toBe(false);
        expect(validate_de_stnr('9999999999')).toBe(false); // 10 digits: Bezirk 999
    });

    test('Berlin uses variant A or B per Finanzamt and Bezirk (spec 7.2)', () => {
        const check = (first12: string, f: number[]) =>
            (11 - (f.reduce((acc, w, i) => acc + w * Number(first12[i]), 0) % 11)) % 11;
        const A = [0, 0, 0, 0, 0, 7, 6, 5, 8, 4, 3, 2];
        const B = [0, 0, 2, 9, 0, 8, 7, 6, 5, 4, 3, 2];
        // [first 12 ELSTER digits, variant the table prescribes]
        const cases: Array<[string, 'A' | 'B']> = [
            ['111308150815', 'A'], // Charlottenburg, Bezirk 815: A
            ['111302150815', 'B'], // Charlottenburg, Bezirk 215 (201-693): B
            ['111608800815', 'B'], // Neukölln, Bezirk 880 (875-899): B
            ['111906800815', 'B'], // Spandau, Bezirk 680: B
            ['111906500815', 'A'], // Spandau, Bezirk 650 (outside 201-639): A
            ['113108150815', 'B'], // Prenzlauer Berg: always B
            ['112702150815', 'A'], // Körperschaften I: always A
        ];
        let compared = 0;
        for (const [first12, variant] of cases) {
            const right = check(first12, variant === 'A' ? A : B);
            const other = check(first12, variant === 'A' ? B : A);
            if (right <= 9) expect(validate_de_stnr(first12 + right)).toBe(true);
            if (other <= 9 && other !== right) {
                expect(validate_de_stnr(first12 + other)).toBe(false);
                compared++;
            }
        }
        expect(compared).toBeGreaterThan(3);
    });

    test('formal rules: Bezirk 000/998/999, bavarian group Bezirk < 100, NRW UUUP <= 0009', () => {
        // Same check-digit maths would apply, but the numbers are never issued.
        expect(validate_de_stnr('9198099908152')).toBe(false);
        expect(validate_de_stnr('9198009908150')).toBe(false);
        expect(validate_de_stnr('5400081500009')).toBe(false);
        expect(validate_de_stnr('2866181508156')).toBe(false); // 5th digit must be 0
    });

    test('wrong lengths and characters are rejected', () => {
        for (const v of ['', '123456789', '123456789012', '12345678901234', '2866O81508156']) {
            expect(validate_de_stnr(v)).toBe(false);
        }
    });

    test('through validateTaxId: valid, wrong check digit, and slashes', async () => {
        const ok = await validateTaxId('DE', '198/815/08152');
        expect(ok).toMatchObject({ isValid: true, regexValid: true, checkSumCheckPresent: true, checkSum: true });
        const bad = await validateTaxId('DE', '198/815/08153');
        expect(bad).toMatchObject({ isValid: false, regexValid: true, checkSum: false });
        const wrong = await validateTaxId('DE', '99999999998');
        expect(wrong).toMatchObject({ isValid: false });
    });

    test('slashes only in the published group layouts (2/3/5, 3/3/5, NRW 3/4/4)', async () => {
        expect(await validateTaxId('DE', '19/8815/08152')).toMatchObject({ isValid: false, regexValid: false });
        expect(await validateTaxId('DE', '1988/15/08152')).toMatchObject({ isValid: false, regexValid: false });
        expect(await validateTaxId('DE', '99/815/08152')).toMatchObject({ regexValid: true });
    });

    test('Rheinland-Pfalz: a sum ending in 0 has no issuable check digit (ELSTER 6.1, 6.4)', () => {
        expect(validate_de_stnr('2799081508152')).toBe(true);   // sum 48 -> 2
        for (let p = 0; p <= 9; p++) expect(validate_de_stnr(`279908150817${p}`)).toBe(false); // sum 50
    });
});
