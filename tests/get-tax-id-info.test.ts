/**
 * Tests for enriched getTaxIdInfo() and country/alias enumeration (#171).
 */
import {
    getTaxIdInfo,
    getSupportedCountries,
    getTerritoryAliases,
    getSupportedCountriesDetailed,
    type TaxIdTypeInfo,
} from '../src/index';

describe('getTaxIdInfo enrichment and country/alias enumeration (#171)', () => {
    test('getTaxIdInfo includes pattern and onlineProvider', () => {
        const de = getTaxIdInfo('DE') as TaxIdTypeInfo[];
        const deVat = de.find((t) => t.type === 'de_vat')!;
        expect(deVat.pattern).toBeTruthy();
        expect(new RegExp(deVat.pattern).test('DE136695976')).toBe(true);
        expect(deVat.onlineProvider).toBe('vies');

        const deStnr = de.find((t) => t.type === 'de_stnr')!;
        expect(deStnr.onlineProvider).toBeNull();

        const au = getTaxIdInfo('AU') as TaxIdTypeInfo[];
        expect(au.find((t) => t.type === 'au_abn')!.onlineProvider).toBe('abr');
        expect(au.find((t) => t.type === 'au_tfn')!.onlineProvider).toBeNull();

        const gb = getTaxIdInfo('GB') as TaxIdTypeInfo[];
        expect(gb.find((t) => t.type === 'eu_vat')!.onlineProvider).toBe('vies');
        expect(gb.find((t) => t.type === 'gb_vat')!.onlineProvider).toBe('hmrc');
    });

    test('getSupportedCountries preserves default and supports includeAliases', () => {
        const base = getSupportedCountries();
        const withAliases = getSupportedCountries({ includeAliases: true });
        expect(base).not.toContain('GF');
        expect(base).not.toContain('EL');
        expect(withAliases).toContain('GF');
        expect(withAliases).toContain('EL');
        expect(withAliases).toContain('XI');
        expect(withAliases.length).toBeGreaterThan(base.length);
        // Sorted and unique
        expect(withAliases).toEqual([...new Set(withAliases)].sort());
    });

    test('getTerritoryAliases returns a defensive copy', () => {
        const aliases = getTerritoryAliases();
        expect(aliases.GF).toBe('FR');
        expect(aliases.EL).toBe('GR');
        expect(aliases.XI).toBe('GB');
        aliases.ZZ = 'US';
        expect(getTerritoryAliases().ZZ).toBeUndefined();
    });

    test('getSupportedCountriesDetailed includes canonical countries and aliases', () => {
        const list = getSupportedCountriesDetailed();
        const de = list.find((c) => c.code === 'DE')!;
        expect(de).toMatchObject({ code: 'DE', isAlias: false, canonicalCode: 'DE', hasOnlineCheck: true });

        const gf = list.find((c) => c.code === 'GF')!;
        expect(gf).toMatchObject({ code: 'GF', isAlias: true, canonicalCode: 'FR', hasOnlineCheck: true });

        const xi = list.find((c) => c.code === 'XI')!;
        expect(xi).toMatchObject({ code: 'XI', isAlias: true, canonicalCode: 'GB', hasOnlineCheck: true });
    });
});
