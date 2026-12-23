/**
 * German Steuernummer check digits and Bundesfinanzamtsnummer validation.
 * Valid samples combine real Finanzamt codes from the official BZSt GemFA 2.0 XML export
 * (`GemFA_Export_20261216_0631.xml`) with check digits computed per the ELSTER specification
 * "Prüfung der Steuer- und Steueridentifikationsnummer" (Stand 16. November 2026).
 */
import validateTaxId from '../src/index';
import { validate_de_stnr } from '../src/validators/DE';

// [state, ELSTER 13-digit format, format printed on tax notices]
const REAL_OFFICE_EXAMPLES: Array<[string, string, string]> = [
    ['Baden-Württemberg (2er)', '2801081508159', '01815/08159'],
    ['Bayern München (11er)', '9143081508154', '143/815/08154'],
    ['Bayern Nürnberg (11er)', '9238081508168', '238/815/08168'],
    ['Berlin Charlottenburg (11er A)', '1113081508150', '13/815/08150'],
    ['Brandenburg Potsdam (11er)', '3046081508150', '046/815/08150'],
    ['Bremen (11er)', '2460012301233', '60 123 01233'],
    ['Hamburg (11er)', '2241081508154', '41/815/08154'],
    ['Hessen (2er)', '2614081508159', '014 815 08159'],
    ['Mecklenburg-Vorpommern (11er)', '4090081508159', '090/815/08159'],
    ['Niedersachsen (11er)', '2324081508151', '24/815/08151'],
    ['NRW 51 (11er NRW)', '5101081508151', '101/8150/8151'],
    ['NRW 52 (11er NRW)', '5201081508154', '201/8150/8154'],
    ['NRW 53 (11er NRW)', '5301081508157', '301/8150/8157'],
    ['Rheinland-Pfalz (mod. 11er)', '2701081508158', '01/815/08158'],
    ['Saarland (11er)', '1010081508182', '010/815/08182'],
    ['Sachsen (11er)', '3202081508157', '202/815/08157'],
    ['Sachsen-Anhalt (11er)', '3102081508151', '102/815/08151'],
    ['Schleswig-Holstein (2er)', '2111081508158', '11/815/08158'],
    ['Thüringen (11er)', '4151081508156', '151/815/08156'],
];

describe('DE Steuernummer check digit and office list (ELSTER + BZSt GemFA)', () => {
    test.each(REAL_OFFICE_EXAMPLES)('%s: ELSTER format %s is valid', (_state, elster) => {
        expect(validate_de_stnr(elster)).toBe(true);
    });

    test.each(REAL_OFFICE_EXAMPLES)('%s: printed format %s is valid', (_state, _elster, printed) => {
        expect(validate_de_stnr(printed)).toBe(true);
    });

    test.each(REAL_OFFICE_EXAMPLES)('%s: every other check digit is rejected', (_state, elster) => {
        for (let d = 0; d <= 9; d++) {
            if (String(d) === elster[12]) continue;
            expect(validate_de_stnr(elster.slice(0, 12) + d)).toBe(false);
        }
    });

    test('Hessen without the leading 0 is accepted', () => {
        expect(validate_de_stnr('14 815 08159')).toBe(true);
    });

    test('non-existent tax offices are rejected even when the check digit matches', () => {
        // NRW 5999 (audit example), plus synthetic ELSTER spec test offices (5400, 9198, 2866)
        for (const v of [
            '99999999999',
            '999/9999/9999',
            '99999999998',
            '9999999999',
            '5400081508159',
            '9198081508152',
            '2866081508156',
            '198/815/08152',
            '66815/08156',
        ]) {
            expect(validate_de_stnr(v)).toBe(false);
        }
    });

    test('Berlin uses variant A or B per Finanzamt and Bezirk (spec 7.2)', () => {
        const check = (first12: string, f: number[]) =>
            (11 - (f.reduce((acc, w, i) => acc + w * Number(first12[i]), 0) % 11)) % 11;
        const A = [0, 0, 0, 0, 0, 7, 6, 5, 8, 4, 3, 2];
        const B = [0, 0, 2, 9, 0, 8, 7, 6, 5, 4, 3, 2];
        // [first 12 ELSTER digits, variant the table prescribes] — all real Berlin GemFA offices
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
        expect(validate_de_stnr('9143099908152')).toBe(false);
        expect(validate_de_stnr('9143009908150')).toBe(false);
        expect(validate_de_stnr('5101081500001')).toBe(false);
        expect(validate_de_stnr('2801181508159')).toBe(false); // 5th digit must be 0
    });

    test('wrong lengths and characters are rejected', () => {
        for (const v of ['', '123456789', '123456789012', '12345678901234', '2801O81508159']) {
            expect(validate_de_stnr(v)).toBe(false);
        }
    });

    test('through validateTaxId: valid, wrong check digit, and non-existent office', async () => {
        const ok = await validateTaxId('DE', '143/815/08154');
        expect(ok).toMatchObject({ isValid: true, regexValid: true, checkSumCheckPresent: true, checkSum: true });
        const bad = await validateTaxId('DE', '143/815/08153');
        expect(bad).toMatchObject({ isValid: false, regexValid: true, checkSum: false });
        const wrongOffice = await validateTaxId('DE', '999/9999/9999');
        expect(wrongOffice).toMatchObject({ isValid: false, regexValid: true, checkSum: false });
    });

    test('slashes only in the published group layouts (2/3/5, 3/3/5, NRW 3/4/4)', async () => {
        expect(await validateTaxId('DE', '14/3815/08154')).toMatchObject({ isValid: false, regexValid: false });
        expect(await validateTaxId('DE', '1438/15/08154')).toMatchObject({ isValid: false, regexValid: false });
        expect(await validateTaxId('DE', '01/815/08158')).toMatchObject({ regexValid: true });
    });

    test('Rheinland-Pfalz: a sum ending in 0 has no issuable check digit (ELSTER 6.1, 6.4)', () => {
        // Real office 2701 (Bad Neuenahr-Ahrweiler): find a prefix whose RP weighted sum ends in 0
        expect(validate_de_stnr('2701081508158')).toBe(true);
        const rpFactors = [0, 0, 1, 2, 0, 1, 2, 1, 2, 1, 2, 1];
        const rpSum = (s12: string) =>
            s12.split('').reduce((acc, ch, i) => {
                const prod = Number(ch) * rpFactors[i];
                return acc + (prod >= 10 ? (prod % 10) + 1 : prod);
            }, 0);
        let zeroSumPrefix = '';
        for (let i = 0; i < 10; i++) {
            const candidate = `27010815081${i}`;
            if (rpSum(candidate) % 10 === 0) {
                zeroSumPrefix = candidate;
                break;
            }
        }
        expect(zeroSumPrefix).not.toBe('');
        for (let p = 0; p <= 9; p++) {
            expect(validate_de_stnr(`${zeroSumPrefix}${p}`)).toBe(false);
        }
    });
});
