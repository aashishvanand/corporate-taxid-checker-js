/**
 * Regression tests for the checksum:true audit (#165).
 * Asserts isValid / checkSum (not only regexValid) with real IDs and corrupted check digits.
 */
import validateTaxId from '../src/index';

describe('checksum audit fixes (#165)', () => {
    describe('EC RUC (SRI check digits)', () => {
        test.each([
            ['natural person', '1710034065001'],
            ['public entity', '1760001550001'],
            ['private juridical', '1790016919001'],
        ])('accepts valid %s RUC (%s)', async (_kind, id) => {
            const result = await validateTaxId('EC', id);
            expect(result).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: true,
                matchedType: 'ec_ruc',
            });
        });

        test.each([
            ['natural person corrupted', '1710034064001'],
            ['public entity corrupted', '1760001540001'],
            ['private juridical corrupted', '1790016918001'],
            ['sequential placeholder', '1234567890001'],
        ])('rejects invalid %s RUC (%s)', async (_kind, id) => {
            const result = await validateTaxId('EC', id);
            expect(result).toMatchObject({
                isValid: false,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: false,
            });
        });
    });

    describe('IL HP (Luhn mod-10 check digit)', () => {
        test.each([
            '515188365',
            '520013954',
            '520031931',
        ])('accepts valid HP (%s)', async (id) => {
            const result = await validateTaxId('IL', id);
            expect(result).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: true,
                matchedType: 'il_hp',
            });
        });

        test.each([
            '515188364',
            '520013955',
            '520031930',
            '123456789',
            '510000000',
        ])('rejects invalid HP (%s)', async (id) => {
            const result = await validateTaxId('IL', id);
            expect(result).toMatchObject({
                isValid: false,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: false,
            });
        });
    });

    describe('GH TIN (weights [1..9] mod 11 with X check character)', () => {
        test.each([
            'C000278856X',
            'C000421160X',
            'C0003546357',
            'C0002864215',
            'C0000725633',
        ])('accepts valid GRA TIN (%s)', async (id) => {
            const result = await validateTaxId('GH', id);
            expect(result).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: true,
                matchedType: 'gh_tin',
            });
        });

        test.each([
            'C0002788560',
            'C0004211601',
            'C0003546356',
            'C0002864214',
            'C0000725634',
        ])('rejects corrupted check digit (%s)', async (id) => {
            const result = await validateTaxId('GH', id);
            expect(result).toMatchObject({
                isValid: false,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: false,
            });
        });
    });

    describe('format-only entries no longer claim checksum: true', () => {
        test('EG eg_tn reports checkSumCheckPresent: false', async () => {
            const result = await validateTaxId('EG', '100-531-385');
            expect(result).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: false,
                matchedType: 'eg_tn',
            });
        });

        test('MA ma_ice9 reports checkSumCheckPresent: false while ma_ice keeps mod-97', async () => {
            const ice9 = await validateTaxId('MA', '123456789');
            expect(ice9).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: false,
                matchedType: 'ma_ice9',
            });

            const validIce = await validateTaxId('MA', '001561191000066');
            expect(validIce).toMatchObject({
                isValid: true,
                checkSumCheckPresent: true,
                checkSum: true,
                matchedType: 'ma_ice',
            });

            const badIce = await validateTaxId('MA', '001561191000067');
            expect(badIce).toMatchObject({
                isValid: false,
                checkSumCheckPresent: true,
                checkSum: false,
            });
        });
    });
});
