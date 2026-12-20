/**
 * Tests for opt-in country-aware normalization and formatting (#170).
 */
import validateTaxId, { normalizeTaxId, formatTaxId } from '../src/index';

describe('opt-in normalization and formatting (#170)', () => {
    test.each([
        ['AU', '33 102 417 032', '33102417032', '33 102 417 032', 'au_abn'],
        ['BR', '11222333000181', '11.222.333/0001-81', '11.222.333/0001-81', 'br_cnpj'],
        ['BR', '12345678909', '123.456.789-09', '123.456.789-09', 'br_cpf'],
        ['US', '941577458', '94-1577458', '94-1577458', 'us_ein'],
        ['US', '912 75 1234', '912-75-1234', '912-75-1234', 'us_itin'],
        ['AR', '20267565393', '20-26756539-3', '20-26756539-3', 'ar_cuit'],
        ['CL', '123456785', '12.345.678-5', '12.345.678-5', 'cl_rut'],
        ['CO', '2131234321', '213.123.432-1', '213.123.432-1', 'co_nit'],
        ['FR', '0701987765486', '07 01 987 765 486', '07 01 987 765 486', 'fr_nif'],
        ['FR', 'FR 23 334175221', 'FR23334175221', 'FR23334175221', 'fr_vat'],
        ['HU', '12345676123', '12345676-1-23', '12345676-1-23', 'hu_anum'],
        ['ID', '012345674123456', '01.234.567.4-123.456', '01.234.567.4-123.456', 'id_npwp'],
        ['NZ', '49091850', '49-091-850', '49-091-850', 'nz_ird'],
        ['VE', 'J000063729', 'J-00006372-9', 'J-00006372-9', 've_rif'],
    ])('%s: normalize: "auto" converts "%s" -> "%s" (display "%s")', async (cc, raw, normalized, formatted, type) => {
        expect(normalizeTaxId(cc, raw)).toBe(normalized);
        expect(formatTaxId(cc, raw)).toBe(formatted);

        const res = await validateTaxId(cc, raw, { normalize: 'auto' });
        expect(res).toMatchObject({
            isValid: true,
            matchedType: type,
            normalizedTaxId: normalized,
            formattedTaxId: formatted,
        });
    });

    test('strict default behavior is unchanged without normalize: "auto"', async () => {
        const brStrict = await validateTaxId('BR', '11222333000181');
        expect(brStrict).toMatchObject({ isValid: false, regexValid: false });

        const auStrict = await validateTaxId('AU', '33 102 417 032');
        expect(auStrict).toMatchObject({ isValid: false, regexValid: false });

        const usStrict = await validateTaxId('US', '123456789');
        expect(usStrict).toMatchObject({ isValid: false, regexValid: false });

        const frStrict = await validateTaxId('FR', 'FR 23 334175221');
        expect(frStrict).toMatchObject({ isValid: false, regexValid: false });

        const huStrict = await validateTaxId('HU', '12345676123');
        expect(huStrict).toMatchObject({ isValid: false, regexValid: false });
    });

    test('does not indiscriminately strip unrelated punctuation or unknown countries', async () => {
        expect(normalizeTaxId('BR', '11*222*333*0001*81')).toBe('11*222*333*0001*81');
        expect(normalizeTaxId('US', '94/157/7458')).toBe('94/157/7458');
        expect(normalizeTaxId('DE', 'de 136-695.976')).toBe('DE 136-695.976');
        expect(formatTaxId('DE', 'DE136695976')).toBe('DE136695976');
    });

    test('resolves territory aliases during normalization', () => {
        expect(normalizeTaxId('GF', 'fr 23 334175221')).toBe('FR23334175221');
    });
});
