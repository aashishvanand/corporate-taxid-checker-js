/**
 * Zero-network online-provider lookup table shared by `src/match.ts` and `src/online.ts`.
 * Keeping this separate ensures `corporate-taxid-checker-js/offline` has zero transitive
 * dependency on `src/online.ts` (fetch / retry code).
 */

export type OnlineProviderId = 'vies' | 'abr' | 'hmrc' | 'brreg' | 'swiss_uid';

/** VIES uses EL for Greece and XI for Northern Ireland; everything else matches ISO 3166-1. */
export const VIES_COUNTRIES: Record<string, string> = {
    AT: 'AT', BE: 'BE', BG: 'BG', CY: 'CY', CZ: 'CZ', DE: 'DE', DK: 'DK', EE: 'EE',
    ES: 'ES', FI: 'FI', FR: 'FR', GR: 'EL', EL: 'EL', HR: 'HR', HU: 'HU', IE: 'IE',
    IT: 'IT', LT: 'LT', LU: 'LU', LV: 'LV', MT: 'MT', NL: 'NL', PL: 'PL', PT: 'PT',
    RO: 'RO', SE: 'SE', SI: 'SI', SK: 'SK', XI: 'XI',
};

/** Returns the registry that handles a country code, if any. */
export function getOnlineProvider(countryCode: string): OnlineProviderId | null {
    if (typeof countryCode !== 'string' || countryCode.length > 8) return null;
    const code = countryCode.trim().toUpperCase();
    if (VIES_COUNTRIES[code]) return 'vies';
    if (code === 'AU') return 'abr';
    if (code === 'GB') return 'hmrc';
    if (code === 'NO') return 'brreg';
    if (code === 'CH' || code === 'LI') return 'swiss_uid';
    return null;
}
