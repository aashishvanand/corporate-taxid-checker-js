/**
 * Checksum mutation tests for all checksum-enabled entries (#177)
 * plus deterministic fuzz/property tests verifying public APIs never throw or hang.
 */
import validateTaxId, {
    validateTaxIds,
    checkOnline,
    getTaxIdInfo,
    isCountrySupported,
    maskTaxId,
} from '../src/index';
import { data } from '../src/match';

/**
 * Entries with `checksum: true` that perform structural/prefix validation only
 * (no published check-digit algorithm exists).
 */
const STRUCTURAL_ONLY_ENTRIES = new Set([
    'AD:ad_nrt',
    'AZ:az_vat',
    'BZ:bz_vat',
    'CR:cr_cpj',
    'FR:fr_nif',
    'IN:in_pan',
    'SM:sm_coe',
    'TN:tn_mf',
    'US:us_ein',
]);

/**
 * Entries fixed in PR #179 (#165): EC/IL/GH checksum fixes and EG/MA:ma_ice9
 * changed to `checksum: false`. Included in the completeness check so they are
 * moved into MUTATION_CASES (or removed) once #179 merges.
 */
const PENDING_PR_179 = new Set([
    'EC:ec_ruc',
    'EG:eg_tn',
    'GH:gh_tin',
    'IL:il_hp',
    'MA:ma_ice9',
]);

/**
 * [countryCode, matchedType, validId, checkDigitIndex]
 * Every entry computes a real checksum and must reject a corrupted check digit.
 */
const MUTATION_CASES: Array<[string, string, string, number]> = [
    ['AR', 'ar_cuit', '20-26756539-3', 12],
    ['AT', 'at_abn', 'ATU12345675', 10],
    ['AU', 'au_abn', '33102417032', 10],
    ['AU', 'au_tfn', '123456782000', 11],
    ['BE', 'be_vat', 'BE0477472701', 11],
    ['BG', 'bg_vat', 'BG175074752', 10],
    ['BR', 'br_cnpj', '11.222.333/0001-81', 17],
    ['BR', 'br_cpf', '123.456.789-09', 13],
    ['BY', 'by_vat', '100000007', 8],
    ['CA', 'ca_bn', '123456782', 8],
    ['CA', 'ca_qst', '1226728291TQ0001', 8],
    ['CH', 'ch_vat', 'CHE-100.155.212 MWST', 12],
    ['CL', 'cl_rut', '12.345.678-5', 11],
    ['CN', 'cn_uscc', '123456789012345678', 17],
    ['CO', 'co_nit', '213.123.432-1', 12],
    ['CY', 'cy_vat', 'CY10259033P', 10],
    ['CZ', 'cz_dic', 'CZ25123891', 9],
    ['DE', 'de_stnr', '9198081508152', 12],
    ['DE', 'de_vat', 'DE136695976', 10],
    ['DK', 'dk_cvr', 'DK86397250', 9],
    ['DO', 'do_rnc', '101850043', 8],
    ['EE', 'ee_vat', 'EE100594102', 10],
    ['ES', 'es_cif', 'A28015865', 8],
    ['ES', 'es_vat', 'ESB64717838', 10],
    ['FI', 'fi_alv', 'FI20774740', 9],
    ['FR', 'fr_vat', 'FR23334175221', 3],
    ['GB', 'eu_vat', 'XI123456782', 10],
    ['GB', 'gb_vat', '123456782', 8],
    ['GN', 'gn_nifp', '123-456-782', 10],
    ['GR', 'gr_vat', 'EL094014201', 10],
    ['GT', 'gt_nit', '576937-K', 7],
    ['HR', 'hr_oib', '55555555551', 10],
    ['HU', 'hu_anum', '12345676-1-23', 7],
    ['ID', 'id_npwp', '01.234.567.4-123.456', 11],
    ['IE', 'ie_vat', 'IE1234567T', 9],
    ['IN', 'in_gst', '36AAGCG6803L1ZD', 14],
    ['IS', 'is_kt', '450401-3150', 9],
    ['IT', 'it_iva', 'IT00743110157', 12],
    ['JP', 'jp_cn', '5835678256246', 0],
    ['KR', 'kr_brn', '116-82-00276', 11],
    ['KZ', 'kz_tin', '971240001315', 11],
    ['LT', 'lt_pvm', 'LT119511515', 10],
    ['LU', 'lu_tva', 'LU26375245', 9],
    ['LV', 'lv_pvn', 'LV40003521600', 12],
    ['MA', 'ma_ice', '001561191000066', 14],
    ['MC', 'mc_vat', 'FR53000004605', 3],
    ['MD', 'md_idno', '1008600038413', 12],
    ['ME', 'me_pib', '02010534', 7],
    ['MK', 'mk_edb', '4030000375870', 12],
    ['MT', 'mt_vat', 'MT12894031', 9],
    ['MX', 'mx_rfc', 'MXA010203AB6', 11],
    ['NL', 'nl_btw', 'NL004495445B01', 10],
    ['NO', 'no_mva', '974760673MVA', 8],
    ['NZ', 'nz_ird', '49-091-850', 9],
    ['PE', 'pe_ruc', '20100047218', 10],
    ['PL', 'pl_nip', 'PL7740001454', 11],
    ['PT', 'pt_nif', 'PT123456789', 10],
    ['PY', 'py_ruc', '12345678-9', 9],
    ['RO', 'ro_cif', 'RO16109528', 9],
    ['RS', 'rs_pib', '101134702', 8],
    ['RU', 'ru_inn', '7707083893', 9],
    ['SE', 'se_tin', '811218-9876', 10],
    ['SE', 'se_vat', 'SE556016068001', 11],
    ['SG', 'sg_uen', '200817984R', 9],
    ['SI', 'si_ddv', 'SI50223054', 9],
    ['SK', 'sk_dph', 'SK2022749619', 9],
    ['SV', 'sv_nit', '0614-310506-103-7', 16],
    ['TH', 'th_tin', '0105541000431', 12],
    ['TR', 'tr_vkn', '4300537632', 9],
    ['TW', 'tw_ubn', '04595257', 7],
    ['UA', 'ua_edrpou', '32855961', 7],
    ['UY', 'uy_rut', '211406340011', 11],
    ['VE', 've_rif', 'J-00006372-9', 11],
    ['VN', 'vn_mst', '0101916423', 9],
    ['ZA', 'za_tin', '9123456783', 9],
];

function mutateChar(id: string, index: number): string {
    const ch = id[index];
    let replacement: string;
    if (/[0-9]/.test(ch)) {
        replacement = String((parseInt(ch, 10) + 1) % 10);
    } else if (/[A-Z]/.test(ch)) {
        replacement = ch === 'Z' ? 'A' : String.fromCharCode(ch.charCodeAt(0) + 1);
    } else {
        throw new Error(`Expected alphanumeric check char at index ${index} of "${id}", got "${ch}"`);
    }
    return id.slice(0, index) + replacement + id.slice(index + 1);
}

describe('checksum mutation tests (#177)', () => {
    test('every checksum:true entry in data.json is accounted for', () => {
        const covered = new Set(MUTATION_CASES.map(([cc, type]) => `${cc}:${type}`));
        const missing: string[] = [];
        for (const country of data) {
            for (const entry of country.data) {
                if (!entry.checksum) continue;
                const key = `${country.ISOCountryCode}:${entry.type}`;
                if (!covered.has(key) && !STRUCTURAL_ONLY_ENTRIES.has(key) && !PENDING_PR_179.has(key)) {
                    missing.push(key);
                }
            }
        }
        expect(missing).toEqual([]);
    });

    test.each(MUTATION_CASES)(
        '%s/%s (%s): valid ID passes and mutated check digit fails',
        async (countryCode, matchedType, validId, checkIdx) => {
            const ok = await validateTaxId(countryCode, validId);
            expect(ok).toMatchObject({
                isValid: true,
                regexValid: true,
                checkSumCheckPresent: true,
                checkSum: true,
                matchedType,
            });

            const mutated = mutateChar(validId, checkIdx);
            const bad = await validateTaxId(countryCode, mutated);
            if (typeof bad === 'string') {
                throw new Error(`Unexpected string result for ${countryCode}/${matchedType} (${mutated}): ${bad}`);
            }
            expect(bad.isValid).toBe(false);
            if (bad.regexValid) {
                expect(bad.checkSum).toBe(false);
            }
        },
    );
});

// ---------------------------------------------------------------------------
// Deterministic fuzz / property tests
// ---------------------------------------------------------------------------
function mulberry32(seed: number): () => number {
    let a = seed >>> 0;
    return () => {
        a |= 0;
        a = (a + 0x6d2b79f5) | 0;
        let t = Math.imul(a ^ (a >>> 15), 1 | a);
        t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
        return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
    };
}

const FUZZ_CHARS = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz-./ _+*?^$()[]{}|\\😀ÄÑ٠١٢٣٤٥\u0000\n\t\u202e';

function randomString(rng: () => number, maxLen: number): string {
    const len = Math.floor(rng() * maxLen);
    let out = '';
    for (let i = 0; i < len; i++) {
        out += FUZZ_CHARS[Math.floor(rng() * FUZZ_CHARS.length)];
    }
    return out;
}

describe('public API fuzz/property tests (#177)', () => {
    const allCountries = data.map((c) => c.ISOCountryCode);
    const badValues: unknown[] = [
        null,
        undefined,
        0,
        42,
        NaN,
        Infinity,
        true,
        false,
        {},
        [],
        Symbol('x'),
        { toString() { throw new Error('boom'); } },
        '',
        '   ',
        'A'.repeat(100_000),
        '1-'.repeat(50_000),
        '😀'.repeat(1_000),
        '\u0000\u0001\u0002',
        'DE\n136695976',
    ];

    test('validateTaxId never throws or hangs on malformed or random input', async () => {
        const rng = mulberry32(0x177c0de);
        const start = Date.now();

        for (const bad of badValues) {
            const r1 = await validateTaxId(bad as string, '123456789');
            const r2 = await validateTaxId('DE', bad as string);
            expect(r1 === 'Country code not found' || typeof r1 === 'object').toBe(true);
            expect(typeof r2 === 'object').toBe(true);
        }

        for (let i = 0; i < 300; i++) {
            const cc = i % 5 === 0
                ? randomString(rng, 12)
                : allCountries[Math.floor(rng() * allCountries.length)];
            const id = randomString(rng, 80);
            const res = await validateTaxId(cc, id);
            expect(res === 'Country code not found' || typeof res === 'object').toBe(true);
        }

        expect(Date.now() - start).toBeLessThan(5_000);
    });

    test('discovery and masking helpers never throw on malformed or random input', () => {
        const rng = mulberry32(0xbeef177);
        const start = Date.now();

        for (const bad of badValues) {
            expect(typeof isCountrySupported(bad as string)).toBe('boolean');
            const info = getTaxIdInfo(bad as string);
            expect(info === 'Country code not found' || Array.isArray(info)).toBe(true);
            expect(typeof maskTaxId(bad as string, bad as number, bad as string)).toBe('string');
        }

        for (let i = 0; i < 300; i++) {
            const s = randomString(rng, 60);
            expect(typeof isCountrySupported(s)).toBe('boolean');
            const masked = maskTaxId(s, Math.floor(rng() * 10) - 2, i % 3 === 0 ? '*' : undefined);
            expect(typeof masked).toBe('string');
        }

        expect(Date.now() - start).toBeLessThan(2_000);
    });

    test('validateTaxIds survives mixed malformed items without rejecting', async () => {
        const items = [
            null,
            undefined,
            { countryCode: 'DE', taxId: 'DE136695976' },
            { countryCode: 123, taxId: {} },
            { get countryCode() { throw new Error('getter boom'); }, taxId: 'x' },
            { countryCode: 'BE', taxId: 'A'.repeat(10_000) },
        ];
        const results = await validateTaxIds(items as Array<{ countryCode: string; taxId: string }>);
        expect(results).toHaveLength(items.length);
    });

    test('checkOnline never throws on malformed input and skips invalid requests', async () => {
        const mockFetch = jest.fn(async () => new Response('{}', { status: 200 }));
        const invalidIds: unknown[] = [null, undefined, 42, {}, '', '   ', 'A'.repeat(100_000)];
        for (const bad of invalidIds) {
            const r = await checkOnline('BE', bad as string, { fetch: mockFetch as unknown as typeof fetch, retries: 0 });
            expect(r).toEqual({ status: 'invalid', reason: 'INVALID_INPUT' });
        }
        expect(mockFetch).not.toHaveBeenCalled();

        for (const bad of badValues) {
            const r1 = await checkOnline(bad as string, 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch, retries: 0 });
            const r2 = await checkOnline('BE', bad as string, { fetch: mockFetch as unknown as typeof fetch, retries: 0 });
            expect(['valid', 'invalid', 'unavailable', 'not_supported', 'skipped']).toContain(r1.status);
            expect(['valid', 'invalid', 'unavailable', 'not_supported', 'skipped']).toContain(r2.status);
        }
    });
});
