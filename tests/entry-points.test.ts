/**
 * Tests for ./offline entry point and built entry-point artifacts (#167).
 */
import fs from 'node:fs';
import path from 'node:path';
import validateTaxIdOffline, {
    getSupportedCountries,
    getTaxIdInfo,
    isCountrySupported,
    maskTaxId,
} from '../src/offline';
import { checkOnline, getOnlineProvider } from '../src/online';

describe('offline and online entry points (#167)', () => {
    test('validateTaxIdOffline validates synchronously without network access', () => {
        expect(validateTaxIdOffline('DE', 'DE136695976')).toMatchObject({
            isValid: true,
            regexValid: true,
            checkSum: true,
            matchedType: 'de_vat',
        });
        expect(validateTaxIdOffline('DE', 'DE136695977')).toMatchObject({
            isValid: false,
            regexValid: true,
            checkSum: false,
        });
        expect(validateTaxIdOffline('ZZ', '12345')).toBe('Country code not found');
        expect(isCountrySupported('EL')).toBe(true);
        expect(getSupportedCountries()).toContain('DE');
        expect(Array.isArray(getTaxIdInfo('DE'))).toBe(true);
        expect(maskTaxId('DE136695976', 4)).toBe('XXXXXXX5976');
    });

    test('online entry exports registry lookup helpers independently', async () => {
        expect(getOnlineProvider('BE')).toBe('vies');
        const mockFetch = jest.fn(async () => new Response(JSON.stringify({ valid: true }), { status: 200 }));
        const res = await checkOnline('BE', 'BE0417497106', { fetch: mockFetch as unknown as typeof fetch });
        expect(res.status).toBe('valid');
    });

    test('built ./online bundle is small and excludes country regex data', () => {
        const onlinePath = path.resolve(__dirname, '../lib/online.js');
        if (!fs.existsSync(onlinePath)) return;
        const size = fs.statSync(onlinePath).size;
        // Budget includes the five built-in providers (VIES, ABR, HMRC, Brreg, Swiss UID);
        // country regex data would push this well past 100 KiB.
        expect(size).toBeLessThan(36 * 1024);
    });
});
