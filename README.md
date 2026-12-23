# corporate-taxid-checker-js

Validate corporate tax identification numbers (TINs) across **155 countries** with three levels of verification: regex format checks, checksum algorithms, and online authority lookups.

## Features

- **155 countries** with regex format validation
- **79 countries** with checksum verification (Luhn, MOD-97, ISO 7064, weighted sums, and more)
- **28 countries** with online registry lookup (EU VIES, Australian ABN Lookup) — returns the registered company name/address
- Works in Node.js and browsers (UMD bundle)
- **Bulk validation** — validate multiple tax IDs in one call
- **Helper utilities** — check supported countries and tax ID types
- Zero-config — just call `validateTaxId(countryCode, taxId)`

## Requirements

- Node.js >= 22.0.0

## Installation

```bash
npm install corporate-taxid-checker-js
```

## Usage

```javascript
const { validateTaxId, validateTaxIds, getSupportedCountries, isCountrySupported, getTaxIdInfo } = require('corporate-taxid-checker-js');

// CommonJS exposes a namespace object. The default export is also available:
// const validateTaxId = require('corporate-taxid-checker-js').default;

// Basic validation (regex + checksum)
const result = await validateTaxId('IN', '36AAGCG6803L1ZD');
console.log(result);
// {
//   isValid: true,
//   regexValid: true,
//   checkSumCheckPresent: true,
//   checkSum: true,
//   onlineCheckPresent: false,
//   onlineCheck: false,
//   onlineStatus: 'not_requested',
//   matchedType: 'in_gst',
//   matchedLabel: 'Indian Goods and Services Tax Identification Number (GSTIN)'
// }

// With online registry check (EU VIES / Australian ABN Lookup)
const result2 = await validateTaxId('BE', 'BE0417497106', true);
console.log(result2);
// {
//   isValid: true,
//   regexValid: true,
//   checkSumCheckPresent: true,
//   checkSum: true,
//   onlineCheckPresent: true,
//   onlineCheck: true,
//   onlineStatus: 'valid',
//   onlineDetails: { name: 'NV Anheuser-Busch InBev', address: 'Grote Markt 1\n1000 Brussel' },
//   matchedType: 'be_vat',
//   matchedLabel: 'Belgian enterprise number'
// }
```

### Online Checks

Online checks confirm that a number is actually **registered**, not just well-formed:

| Region | Registry | Notes |
|---|---|---|
| EU (27 member states) | [VIES](https://ec.europa.eu/taxation_customs/vies/) | No key needed. Returns name/address where the member state publishes them. |
| Australia | [ABN Lookup](https://abr.business.gov.au/Tools/WebServices) | Needs a free GUID: pass `abrGuid` or set `ABR_GUID`. |

`onlineStatus` tells you what happened:

| `onlineStatus` | Meaning | Effect on `isValid` |
|---|---|---|
| `valid` | Registry confirmed the number | — |
| `invalid` | Registry says not registered / inactive | `false` |
| `unavailable` | Registry down, rate-limited, timed out (see `onlineReason`) | unchanged (`false` with `strict`) |
| `not_supported` | No registry for this country / ID type | unchanged (`false` with `strict`) |
| `skipped` | Regex or checksum already failed — no request made | already `false` |
| `not_requested` | Online check not requested | — |

Pass an options object instead of `true` for more control:

```javascript
await validateTaxId('DE', 'DE136695976', {
    online: true,
    strict: false,      // true: require onlineStatus === 'valid'
    timeoutMs: 10000,   // per request
    retries: 1,         // for transient VIES errors (MS_UNAVAILABLE, MS_MAX_CONCURRENT_REQ, ...)
    abrGuid: '...',     // Australian ABN Lookup GUID
    endpoint: undefined, // proxy URL — required in browsers, see below
    endpointHeaders: {}  // extra headers for the proxy (e.g. an auth token)
});
// timeoutMs is capped at 60000. Registry and proxy replies over 64 KiB resolve
// `unavailable` / `RESPONSE_TOO_LARGE`.

// Northern Ireland VAT numbers are checked with VIES as XI, under 'GB' or 'XI'
await validateTaxId('GB', 'XI123456782', true);
// The VIES prefix EL works as an alias for Greece
await validateTaxId('EL', 'EL094014201', true);

// Or call the registry directly
const { checkOnline } = require('corporate-taxid-checker-js');
await checkOnline('GR', 'EL094014201'); // { status: 'valid', provider: 'vies', details: { ... } }
```

#### VIES Consultation Numbers (Audit Proof)

For intra-EU B2B reverse-charge sales, supply your own VAT number so VIES returns a `consultationNumber` (`requestIdentifier`) and `requestDate` to archive alongside the invoice. The requester ID is validated offline (format + checksum + VIES eligibility) before any request is sent, and caching/deduplication are bypassed because every consultation number is per request:

```javascript
const res = await validateTaxId('BE', 'BE0417497106', {
    online: true,
    requesterCountryCode: 'DE',
    requesterVatNumber: 'DE136695976',
});
// res.onlineDetails: { name, address, consultationNumber: 'WAPI...', requestDate: '2026-12-21T...' }
```

The Cloudflare Worker accepts and forwards `requesterCountryCode` and `requesterVatNumber`, skipping edge cache reads and writes (`X-Cache: BYPASS`).

**Browsers:** VIES and ABN Lookup don't send CORS headers, so browsers can't call them directly. Deploy the Cloudflare Worker in [`worker/`](worker/) and pass its URL as `endpoint`:

```javascript
await validateTaxId('BE', 'BE0417497106', { online: true, endpoint: 'https://taxid-online-check.<you>.workers.dev/check' });
```

`endpoint` must be the final URL: redirects are refused (`onlineReason: 'PROXY_REDIRECT'`) so a 3xx can't
re-send the tax ID and `endpointHeaders` to another origin. `validateTaxId`, `validateTaxIds` and the Worker only ever send ID types with a registry, with or
without an endpoint: personal IDs such as an Italian Codice Fiscale get `onlineStatus: 'not_supported'`.
A direct `checkOnline` call skips that check, so pass it only IDs of a registry type (VAT numbers, ABNs).

Online checks use the global `fetch`, so the library has **no runtime dependencies**.

### Bulk Validation

Validate multiple tax IDs in a single call. Offline validations run in parallel; online lookups are limited to `concurrency` (default 5, at most 50) at a time because VIES rate-limits. Set `maxItems` to reject larger batches with a `RangeError` before any work starts. An item that fails unexpectedly gets `result: 'Validation failed'` without affecting the rest of the batch.

```javascript
const results = await validateTaxIds([
    { countryCode: 'US', taxId: '94-1577458' },
    { countryCode: 'IN', taxId: '36AAGCG6803L1ZD' },
    { countryCode: 'DE', taxId: '123456789' },
]);
// Returns: [{ countryCode, taxId, result }, ...]
```

### Helper Utilities

```javascript
// Get all supported country codes
const countries = getSupportedCountries();
// ['AD', 'AE', 'AG', ..., 'ZA']

// Check if a country is supported
isCountrySupported('US'); // true
isCountrySupported('XX'); // false

// Get tax ID types for a country
const info = getTaxIdInfo('IN');
// [{ label: 'GSTIN', type: 'GSTIN', hasChecksum: true, hasOnlineCheck: false }, ...]
```

### API Reference

#### `validateTaxId(countryCode, taxId, options?, debug?)`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `countryCode` | string | required | ISO 3166-1 alpha-2 country code (case-insensitive) |
| `taxId` | string | required | The tax ID to validate |
| `options` | `boolean \| ValidateOptions` | `false` | `true` for an online registry lookup, or an options object (`online`, `strict`, `timeoutMs`, `retries`, `endpoint`, `endpointHeaders`, `abrGuid`, `fetch`, `signal`) |
| `debug` | boolean | `false` | Enable debug logging to console |

`countryCode` and `taxId` are trimmed and upper-cased before matching, and non-string or
over-64-character input returns an invalid result instead of throwing. Formatting
separators are **not** removed: formats whose pattern requires them (BR CNPJ/CPF, US EIN,
FR NIF) must be supplied in that form.

Returns `TaxIdValidationResult`:

| Field | Type | Description |
|---|---|---|
| `isValid` | boolean | Regex matches, checksum passes (if any), and the registry didn't answer `invalid` (with `strict`: answered `valid`) |
| `regexValid` | boolean | Whether the format matches the expected pattern |
| `checkSumCheckPresent` | boolean | Whether checksum validation is available for this tax ID type |
| `checkSum` | boolean | Checksum validation result |
| `onlineCheckPresent` | boolean | Whether online validation is available |
| `onlineCheck` | boolean | `true` only when the registry confirmed the number |
| `onlineStatus` | string | `valid` / `invalid` / `unavailable` / `not_supported` / `skipped` / `not_requested` |
| `onlineDetails` | object? | `{ name, address, status }` from the registry, when available |
| `onlineReason` | string? | Why a check was `invalid` / `unavailable` (e.g. `MS_UNAVAILABLE`, `TIMEOUT`) |

#### `validateTaxIds(items, options?, debug?)`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `items` | `Array<{countryCode, taxId}>` | required | Array of tax IDs to validate |
| `options` | `boolean \| ValidateOptions` | `false` | As above, plus `concurrency` (default 5, max 50) for online lookups and `maxItems` (no default) |
| `debug` | boolean | `false` | Enable debug logging to console |

Returns `Array<{ countryCode, taxId, result }>` where `result` is a `TaxIdValidationResult` or an error string.

#### `checkOnline(countryCode, taxId, options?)`

Queries the registry directly, without regex/checksum. Never throws; returns `{ status, provider?, details?, reason? }`.

#### `getSupportedCountries()`

Returns a sorted `string[]` of all supported ISO 3166-1 alpha-2 country codes.

#### `isCountrySupported(countryCode)`

Returns `boolean` — whether the given country code is supported.

#### `getTaxIdInfo(countryCode)`

Returns `TaxIdTypeInfo[]` with `{ label, type, hasChecksum, hasOnlineCheck }` for each tax ID type, or an error string if the country is not supported.

### Validation Levels

1. **Regex Check** — Validates the TIN format against known patterns
2. **Checksum Validation** — Verifies the TIN's check digit using the appropriate algorithm (based on [OECD guidelines](https://www.oecd.org/tax/automatic-exchange/crs-implementation-and-assistance/tax-identification-numbers/))
3. **Online Registry Lookup** — Confirms the number is actually registered by querying the official registry (EU countries via VIES, Australia via ABN Lookup)

## Supported Countries

Code | Country | Regex | Checksum | Online
---|---|---|---|---
AD | Andorra | Y | Y |
AE | United Arab Emirates | Y |  |
AG | Antigua and Barbuda | Y |  |
AI | Anguilla | Y |  |
AL | Albania | Y |  |
AM | Armenia | Y |  |
AO | Angola | Y |  |
AR | Argentina | Y | Y |
AT | Austria | Y | Y | Y
AU | Australia | Y | Y | Y
AW | Aruba | Y |  |
AZ | Azerbaijan | Y | Y |
BA | Bosnia and Herzegovina | Y |  |
BB | Barbados | Y |  |
BD | Bangladesh | Y |  |
BE | Belgium | Y | Y | Y
BF | Burkina Faso | Y |  |
BG | Bulgaria | Y | Y | Y
BH | Bahrain | Y |  |
BJ | Benin | Y |  |
BN | Brunei Darussalam | Y |  |
BO | Bolivia | Y |  |
BR | Brazil | Y | Y |
BS | Bahamas | Y |  |
BW | Botswana | Y |  |
BY | Belarus | Y | Y |
BZ | Belize | Y | Y |
CA | Canada | Y | Y |
CD | Congo (DR) | Y |  |
CH | Switzerland | Y | Y |
CI | Cote d'Ivoire | Y |  |
CL | Chile | Y | Y |
CM | Cameroon | Y |  |
CN | China | Y | Y |
CO | Colombia | Y | Y |
CR | Costa Rica | Y | Y |
CU | Cuba | Y |  |
CV | Cape Verde | Y |  |
CW | Curacao | Y |  |
CY | Cyprus | Y | Y | Y
CZ | Czech Republic | Y | Y | Y
DE | Germany | Y | Y | Y
DK | Denmark | Y | Y | Y
DO | Dominican Republic | Y | Y |
DZ | Algeria | Y |  |
EC | Ecuador | Y | Y |
EE | Estonia | Y | Y | Y
EG | Egypt | Y | Y |
ES | Spain | Y | Y | Y
ET | Ethiopia | Y |  |
FI | Finland | Y | Y | Y
FO | Faroe Islands | Y |  |
FR | France | Y | Y | Y
GB | United Kingdom | Y | Y |
GE | Georgia | Y |  |
GG | Guernsey | Y |  |
GH | Ghana | Y | Y |
GI | Gibraltar | Y |  |
GN | Guinea | Y | Y |
GR | Greece | Y |  | Y
GT | Guatemala | Y | Y |
HK | Hong Kong | Y |  |
HN | Honduras | Y |  |
HR | Croatia | Y | Y | Y
HU | Hungary | Y | Y | Y
ID | Indonesia | Y | Y |
IE | Ireland | Y | Y | Y
IL | Israel | Y | Y |
IM | Isle of Man | Y |  |
IN | India | Y | Y |
IS | Iceland | Y | Y |
IT | Italy | Y |  | Y
JM | Jamaica | Y |  |
JO | Jordan | Y |  |
JP | Japan | Y | Y |
KE | Kenya | Y |  |
KG | Kyrgyzstan | Y |  |
KH | Cambodia | Y |  |
KN | St. Kitts and Nevis | Y |  |
KR | South Korea | Y | Y |
KW | Kuwait | Y |  |
KZ | Kazakhstan | Y | Y |
LA | Laos | Y |  |
LB | Lebanon | Y |  |
LI | Liechtenstein | Y |  |
LK | Sri Lanka | Y |  |
LT | Lithuania | Y | Y | Y
LU | Luxembourg | Y | Y | Y
LV | Latvia | Y | Y | Y
MA | Morocco | Y | Y |
MC | Monaco | Y | Y |
MD | Moldova | Y | Y |
ME | Montenegro | Y | Y |
MH | Marshall Islands | Y |  |
MK | North Macedonia | Y | Y |
MM | Myanmar | Y |  |
MN | Mongolia | Y |  |
MR | Mauritania | Y |  |
MT | Malta | Y | Y | Y
MU | Mauritius | Y |  |
MV | Maldives | Y |  |
MX | Mexico | Y | Y |
MY | Malaysia | Y |  |
MZ | Mozambique | Y |  |
NA | Namibia | Y |  |
NG | Nigeria | Y |  |
NI | Nicaragua | Y |  |
NL | Netherlands | Y | Y | Y
NO | Norway | Y | Y |
NP | Nepal | Y |  |
NZ | New Zealand | Y | Y |
OM | Oman | Y |  |
PA | Panama | Y |  |
PE | Peru | Y | Y |
PH | Philippines | Y |  |
PK | Pakistan | Y |  |
PL | Poland | Y | Y | Y
PT | Portugal | Y | Y | Y
PY | Paraguay | Y | Y |
QA | Qatar | Y |  |
RO | Romania | Y | Y | Y
RS | Serbia | Y | Y |
RU | Russia | Y | Y |
RW | Rwanda | Y |  |
SA | Saudi Arabia | Y |  |
SC | Seychelles | Y |  |
SE | Sweden | Y | Y | Y
SG | Singapore | Y | Y |
SI | Slovenia | Y | Y | Y
SK | Slovakia | Y | Y | Y
SM | San Marino | Y | Y |
SN | Senegal | Y |  |
SR | Suriname | Y |  |
SV | El Salvador | Y | Y |
SX | Sint Maarten | Y |  |
TH | Thailand | Y | Y |
TJ | Tajikistan | Y |  |
TM | Turkmenistan | Y |  |
TN | Tunisia | Y | Y |
TR | Turkey | Y | Y |
TT | Trinidad and Tobago | Y |  |
TW | Taiwan | Y | Y |
TZ | Tanzania | Y |  |
UA | Ukraine | Y | Y |
UG | Uganda | Y |  |
US | United States | Y | Y |
UY | Uruguay | Y | Y |
UZ | Uzbekistan | Y |  |
VE | Venezuela | Y | Y |
VN | Vietnam | Y | Y |
WS | Samoa | Y |  |
XK | Kosovo | Y |  |
ZA | South Africa | Y | Y |
ZM | Zambia | Y |  |
ZW | Zimbabwe | Y |  |

## v3.0.0 Breaking Changes

- **Node.js >= 22** — Node 18 and 20 are end-of-life.
- **`mc_tva` removed** — Monaco's legacy French NIF pattern is gone; use `mc_vat`.
- **`isValid` with online checks** — a registry outage (`unavailable`) or an ID type with no registry no longer makes an otherwise valid ID fail. Pass `strict: true` to require registry confirmation.
- **CommonJS shape** — `require('corporate-taxid-checker-js')` returns a namespace object; use `require('...').validateTaxId` (or destructure) rather than calling the module directly.

## v2.0.0 Breaking Changes

- **`onlineCheckPresent`** — The return field was previously misspelled as `onnlineCheckPresent`. Update your code if you reference this field.
- **`debug` default changed** — The `debug` parameter now defaults to `false` (was `true`). Pass `true` explicitly if you need console logging.
- **Node.js >= 18** — Dropped support for Node.js 14 and 16.

## Testing

```bash
npm run build
npm test
```

1,895 tests covering all 155 supported countries plus utility functions. Run `npm run test:coverage` to enforce the coverage thresholds.

## Contributing

Contributions are welcome! Please fork the repository and submit a pull request with your changes. Areas where help is especially appreciated:

- Adding checksum validation for countries that currently only have regex
- Improving regex patterns to better match official formats
- Adding online validation endpoints for non-EU countries
- Adding new countries

## License

This project is dual-licensed:

### Open Source — GPLv3

This project is licensed under the [GNU General Public License v3.0 or later](LICENSE) for open-source use. You are free to use, modify, and distribute this software under the terms of the GPLv3, which requires that any derivative works or projects incorporating this library also be open-sourced under the same license.

### Commercial License

If you wish to use this library in a **closed-source, proprietary, or commercial product** without the obligations of the GPLv3, a commercial license is available.

To obtain a commercial license, please contact: **aashish@aashishvanand.me** with your proposal.
