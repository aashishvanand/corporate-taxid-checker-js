#!/usr/bin/env node
/**
 * Regenerates the data-driven sections of `README.md` from `src/data.json`:
 *   - Feature count bullets (`FEATURE_COUNTS`)
 *   - Hero summary line (`HERO_SUMMARY`)
 *   - Supported Countries table (`COUNTRIES_TABLE`)
 *
 * Usage: node scripts/generate-readme.js [--check]
 *   --check  exit 1 if README.md is out of date (used by tests/CI)
 */
const fs = require('fs');
const path = require('path');

const rootDir = path.resolve(__dirname, '..');
const dataFile = path.join(rootDir, 'src', 'data.json');
const readmeFile = path.join(rootDir, 'README.md');

const data = JSON.parse(fs.readFileSync(dataFile, 'utf8'));

const totalCountries = data.length;
const checksumCountries = data.filter((c) => c.data.some((e) => e.checksum)).length;
const onlineCountries = data.filter((c) => c.data.some((e) => e.online)).length;

const sortedCountries = [...data].sort((a, b) =>
    a.ISOCountryCode.localeCompare(b.ISOCountryCode)
);

const heroBlock = [
    `Validate corporate tax identification numbers (TINs) across **${totalCountries} countries** with three levels of verification: regex format checks, checksum algorithms, and online authority lookups.`,
].join('\n');

const featuresBlock = [
    `- **${totalCountries} countries** with regex format validation`,
    `- **${checksumCountries} countries** with checksum verification (Luhn, MOD-97, ISO 7064, weighted sums, and more)`,
    `- **${onlineCountries} countries** with online registry lookup (EU VIES incl. Northern Ireland \`XI\`, Australian ABN Lookup, UK HMRC, Norwegian Brønnøysund, Swiss/Liechtenstein UID register) — returns the registered company name/address where the registry provides it`,
].join('\n');

const tableRows = [
    'Code | Country | Regex | Checksum | Online',
    '---|---|---|---|---',
];

for (const country of sortedCountries) {
    const hasRegex = country.data.some((e) => Boolean(e.regex));
    const hasChecksum = country.data.some((e) => e.checksum);
    const hasOnline = country.data.some((e) => e.online);
    const onlineMarker = hasOnline
        ? country.ISOCountryCode === 'GB'
            ? 'Y*'
            : 'Y'
        : '';
    tableRows.push(
        `${country.ISOCountryCode} | ${country.Country} | ${hasRegex ? 'Y' : ''} | ${hasChecksum ? 'Y' : ''} | ${onlineMarker}`
    );
}

tableRows.push(
    '',
    '*`GB` online lookup uses HMRC (needs an access token); Northern Ireland (`XI…`) VAT numbers use EU VIES.'
);

const tableBlock = tableRows.join('\n');

function replaceMarkerSection(content, name, replacement) {
    const startMarker = `<!-- GENERATED:${name}:START -->`;
    const endMarker = `<!-- GENERATED:${name}:END -->`;
    const startIdx = content.indexOf(startMarker);
    const endIdx = content.indexOf(endMarker);
    if (startIdx === -1 || endIdx === -1 || endIdx < startIdx) {
        throw new Error(`Missing or malformed markers for ${name} in README.md`);
    }
    const before = content.slice(0, startIdx + startMarker.length);
    const after = content.slice(endIdx);
    return `${before}\n${replacement}\n${after}`;
}

function generateReadme(current) {
    let next = current;
    next = replaceMarkerSection(next, 'HERO_SUMMARY', heroBlock);
    next = replaceMarkerSection(next, 'FEATURE_COUNTS', featuresBlock);
    next = replaceMarkerSection(next, 'COUNTRIES_TABLE', tableBlock);
    return next;
}

const current = fs.readFileSync(readmeFile, 'utf8');
const generated = generateReadme(current);

if (process.argv.includes('--check')) {
    if (current.replace(/\r\n/g, '\n') !== generated.replace(/\r\n/g, '\n')) {
        console.error('README.md generated sections are out of date. Run: node scripts/generate-readme.js');
        process.exit(1);
    }
    console.log(
        `README.md is up to date (${totalCountries} countries, ${checksumCountries} checksum, ${onlineCountries} online).`
    );
    process.exit(0);
}

fs.writeFileSync(readmeFile, generated);
console.log(
    `Updated ${path.relative(process.cwd(), readmeFile)} (${totalCountries} countries, ${checksumCountries} checksum, ${onlineCountries} online).`
);
