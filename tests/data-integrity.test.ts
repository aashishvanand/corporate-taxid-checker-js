/**
 * Consistency checks for src/data.json against the validator registry and online providers.
 */
import { data, entryOnlineCountry } from '../src/match';
import { validators } from '../src/validators';

/** Splits a pattern on top-level `|` (outside groups, character classes and escapes). */
function topLevelAlternatives(pattern: string): string[] {
    const parts: string[] = [];
    let depth = 0;
    let inClass = false;
    let current = '';
    for (let i = 0; i < pattern.length; i++) {
        const ch = pattern[i];
        if (ch === '\\') { current += ch + (pattern[i + 1] ?? ''); i++; continue; }
        if (inClass) { if (ch === ']') inClass = false; current += ch; continue; }
        if (ch === '[') inClass = true;
        else if (ch === '(') depth++;
        else if (ch === ')') depth--;
        else if (ch === '|' && depth === 0) { parts.push(current); current = ''; continue; }
        current += ch;
    }
    parts.push(current);
    return parts;
}

describe('data.json integrity', () => {
    test('country codes are unique two-letter ISO codes', () => {
        const codes = data.map((c) => c.ISOCountryCode);
        expect(new Set(codes).size).toBe(codes.length);
        for (const code of codes) expect(code).toMatch(/^[A-Z]{2}$/);
    });

    test('type codes are unique within each country', () => {
        for (const c of data) {
            const types = c.data.map((e) => e.type);
            expect({ country: c.ISOCountryCode, dupes: types.filter((t, i) => types.indexOf(t) !== i) })
                .toEqual({ country: c.ISOCountryCode, dupes: [] });
        }
    });

    test('every regex compiles, is anchored, and stays fast on adversarial input', () => {
        const adversarial = ['A', '1', '-', ' ', '.'].map((ch) => ch.repeat(50_000));
        for (const c of data) {
            for (const e of c.data) {
                const re = new RegExp(e.regex);
                const anchored = topLevelAlternatives(e.regex).every((alt) => alt.startsWith('^') && alt.endsWith('$') && !alt.endsWith('\\$'));
                expect({ id: `${c.ISOCountryCode}/${e.type}`, anchored }).toEqual({ id: `${c.ISOCountryCode}/${e.type}`, anchored: true });
                const start = Date.now();
                for (const s of adversarial) re.test(s);
                expect(Date.now() - start).toBeLessThan(200);
            }
        }
    });

    test('every checksum-enabled entry has a validator function', () => {
        const missing: string[] = [];
        for (const c of data) {
            for (const e of c.data) {
                if (!e.checksum) continue;
                const mod = validators[c.ISOCountryCode];
                if (!mod || typeof mod[`validate_${e.type}`] !== 'function') missing.push(`${c.ISOCountryCode}/${e.type}`);
            }
        }
        expect(missing).toEqual([]);
    });

    test('every online entry resolves to a registry, and onlineCountry is only used with online', () => {
        for (const c of data) {
            for (const e of c.data) {
                const id = `${c.ISOCountryCode}/${e.type}`;
                if (e.online) expect({ id, provider: entryOnlineCountry(c.ISOCountryCode, e) !== null }).toEqual({ id, provider: true });
                if (e.onlineCountry) expect({ id, online: e.online }).toEqual({ id, online: true });
            }
        }
    });
});
