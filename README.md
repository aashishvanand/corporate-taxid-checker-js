# corporate-taxid-checker-js

<!-- GENERATED:HERO_SUMMARY:START -->
Validate corporate tax identification numbers (TINs) across **155 countries** with three levels of verification: regex format checks, checksum algorithms, and online authority lookups.
<!-- GENERATED:HERO_SUMMARY:END -->

## Features

<!-- GENERATED:FEATURE_COUNTS:START -->
- **155 countries** with regex format validation
- **78 countries** with checksum verification (Luhn, MOD-97, ISO 7064, weighted sums, and more)
- **32 countries** with online registry lookup (EU VIES incl. Northern Ireland `XI`, Australian ABN Lookup, UK HMRC, Norwegian Brønnøysund, Swiss/Liechtenstein UID register) — returns the registered company name/address where the registry provides it
<!-- GENERATED:FEATURE_COUNTS:END -->
- Works in Node.js and browsers (UMD and web-targeted ESM bundles)
- **Sub-path entry points** — `./offline`, `./online`, and `./tools` for minimal bundles
- **Bulk validation** — parallel, streaming (`validateTaxIdsStream`), and aggregate summary (`summarizeBulkResults`)
- **Opt-in online deduplication and TTL cache** — `dedupe: true` and pluggable `OnlineCache` (`createMemoryOnlineCache`)
- **Helper utilities** — normalization, formatting, redaction, country/alias enumeration, and metadata lookup
- **Executable LLM tools** — OpenAI/Anthropic-compatible tool schemas and `executeTaxIdTool`
- Zero runtime dependencies — just call `validateTaxId(countryCode, taxId)`

## Requirements

- Node.js >= 22.0.0

## Installation

```bash
npm install corporate-taxid-checker-js
```

## Entry Points

| Import path | Purpose |
|---|---|
| `corporate-taxid-checker-js` | Full library (offline validation, online checks, bulk, helpers, `executeTaxIdTool`) |
| `corporate-taxid-checker-js/offline` | Zero-network synchronous validation (`validateTaxIdOffline`, `matchTaxId`, helpers) — no `fetch` or retry code |
| `corporate-taxid-checker-js/online` | Registry lookup helpers only (`checkOnline`, `createMemoryOnlineCache`, `getOnlineProvider`, `normalizeForVies`, constants) |
| `corporate-taxid-checker-js/tools` | LLM tool definitions (`taxIdTools`) and `createTaxIdToolExecutor` |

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
//   validationLevel: 'checksum',
//   matchedType: 'in_gst',
//   matchedLabel: 'Indian Goods and Services Tax Identification Number (GSTIN)'
// }

// With online registry check (EU VIES here; see Online Checks for the other registries)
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
//   validationLevel: 'registry',
//   matchedType: 'be_vat',
//   matchedLabel: 'Belgian enterprise number'
// }
```

### Online Checks

Online checks confirm that a number is actually **registered**, not just well-formed:

| Region | Registry | Notes |
|---|---|---|
| EU (27 member states + Northern Ireland `XI`) | [VIES](https://ec.europa.eu/taxation_customs/vies/) | No key needed. Returns name/address where the member state publishes them. |
| Australia | [ABN Lookup](https://abr.business.gov.au/Tools/WebServices) | Needs a free GUID: pass `abrGuid` or set `ABR_GUID`. |
| United Kingdom | [HMRC Check a UK VAT number v2](https://developer.service.hmrc.gov.uk/api-documentation/docs/api/service/vat-registered-companies-api) | Needs an OAuth access token: pass `hmrcAccessToken` or set `HMRC_ACCESS_TOKEN`. Pass your own VRN as `hmrcRequesterVrn` to get a `consultationNumber` (never cached or shared). |
| Norway | [Brønnøysund Register Centre](https://data.brreg.no/enhetsregisteret/api/dokumentasjon/en/index.html) | No key needed. `valid` only when the organisation is in the VAT register (MVA). |
| Switzerland, Liechtenstein | [UID register](https://www.uid.admin.ch/) | No key needed. CH numbers must be VAT-registered; LI UIDs only have to exist. No name/address. |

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
const { validateTaxId, createMemoryOnlineCache } = require('corporate-taxid-checker-js');

const cache = createMemoryOnlineCache({ maxEntries: 500 });

await validateTaxId('DE', 'DE136695976', {
    online: true,
    strict: false,       // true: require onlineStatus === 'valid'
    timeoutMs: 10000,    // per request (capped at 60000)
    retries: 1,          // for transient VIES errors (MS_UNAVAILABLE, MS_MAX_CONCURRENT_REQ, ...)
    abrGuid: '...',      // Australian ABN Lookup GUID
    hmrcAccessToken: '...',  // UK HMRC OAuth access token
    endpoint: undefined, // proxy URL — required in browsers, see below
    endpointHeaders: {}, // extra headers for the proxy (e.g. an auth token)
    dedupe: true,        // opt-in: share one in-flight request across identical concurrent lookups
    cache,               // opt-in: pluggable TTL cache for 'valid' / 'invalid' results
    cacheTtlMs: 3600000, // override TTL (default: 24h for 'valid', 1h for 'invalid')
});
// Registry and proxy replies over 64 KiB resolve `unavailable` / `RESPONSE_TOO_LARGE`.

// Northern Ireland VAT numbers are checked with VIES as XI, under 'GB' or 'XI'
await validateTaxId('GB', 'XI123456782', true);
// The VIES prefix EL works as an alias for Greece
await validateTaxId('EL', 'EL094014201', true);

// Or call the registry directly
const { checkOnline } = require('corporate-taxid-checker-js');
await checkOnline('GR', 'EL094014201'); // { status: 'valid', provider: 'vies', details: { ... } }
```

Caching and in-flight deduplication are **off by default** so no tax IDs or registry responses are retained in memory unless you opt in. `dedupe` is bypassed whenever an `AbortSignal` is supplied so one caller's abort cannot cancel another caller's request. Cache keys partition by registry, normalized tax ID, proxy `endpoint`, and hashed `endpointHeaders` / `abrGuid` / `hmrcAccessToken`. Lookups through a proxy `endpoint` are keyed by the exact ID sent, so differently formatted copies of one ID are cached separately.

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

#### Custom Online Providers

Pass `registry` to replace the built-in registries for one call. Nothing is registered globally, and a registry that has no provider for an ID is final: the result is `not_supported` and nothing is sent, even if `endpoint` is set.

```javascript
const { createOnlineProviderRegistry, createProxyProvider, viesProvider } = require('corporate-taxid-checker-js');

const registry = createOnlineProviderRegistry([
    viesProvider,
    createProxyProvider({
        id: 'my-jp-proxy',
        endpoint: 'https://proxy.example/check',
        supportedCountries: ['JP'],  // without an allowlist the provider refuses everything
        supportedTypes: ['jp_cn'],
    }),
]);
await validateTaxId('JP', '5835678256246', { online: true, registry });
```

A provider is any object with `id`, `supports(countryCode, matchedType)` and `check(countryCode, taxId, options)`. If two providers can share an `id` but answer differently, implement `cacheScope(options)` so their cached results stay separate. Your allowlist decides which ID types are sent, so list `supportedTypes` to keep personal IDs out.

**Browsers:** VIES and ABN Lookup don't send CORS headers, so browsers can't call them directly. Deploy the Cloudflare Worker in [`worker/`](worker/) and pass its URL as `endpoint`:

```javascript
await validateTaxId('BE', 'BE0417497106', { online: true, endpoint: 'https://taxid-online-check.<you>.workers.dev/check' });
```

`endpoint` must be the final URL: redirects are refused (`onlineReason: 'PROXY_REDIRECT'`) so a 3xx can't
re-send the tax ID and `endpointHeaders` to another origin. `validateTaxId`, `validateTaxIds` and the Worker only ever send ID types with a registry (or ones your custom provider explicitly supports), with or
without an endpoint: personal IDs such as an Italian Codice Fiscale get `onlineStatus: 'not_supported'`.
A direct `checkOnline` call skips that check, so pass it only IDs of a registry type (VAT numbers, ABNs).

Online checks use the global `fetch`, so the library has **no runtime dependencies**.

### Bulk Validation

Validate multiple tax IDs in a single call. Offline validations run in parallel; online lookups are limited to `concurrency` (default 5, at most 50) at a time because VIES rate-limits. Set `maxItems` to reject larger batches with a `RangeError` before any work starts. Caller metadata properties on each input item are preserved on the corresponding output item. An item that fails unexpectedly gets an `error` object (`{ code, message }`) alongside `result: 'Validation failed'` without affecting the rest of the batch.

```javascript
const { validateTaxIds, validateTaxIdsStream, summarizeBulkResults } = require('corporate-taxid-checker-js');

const items = [
    { id: 'row-1', countryCode: 'US', taxId: '94-1577458' },
    { id: 'row-2', countryCode: 'IN', taxId: '36AAGCG6803L1ZD' },
    { id: 'row-3', countryCode: 'DE', taxId: '123456789' },
];
const results = await validateTaxIds(items);
// Returns: [{ id, countryCode, taxId, result, error? }, ...]

const summary = summarizeBulkResults(results);
// { total: 3, valid: ..., invalid: ..., unavailable: ..., unsupported: ..., errors: ... }

// Stream results from any iterable or async iterable as each finishes
for await (const item of validateTaxIdsStream(items, { concurrency: 5 })) {
    console.log(item.countryCode, item.result);
}
```

### Helper Utilities

```javascript
const {
    getSupportedCountries,
    getSupportedCountriesDetailed,
    getTerritoryAliases,
    isCountrySupported,
    getTaxIdInfo,
    normalizeTaxId,
    formatTaxId,
    sanitize,
    maskTaxId,
} = require('corporate-taxid-checker-js');

getSupportedCountries();                           // ['AD', 'AE', 'AG', ..., 'ZW']
getSupportedCountries({ includeAliases: true });   // includes territory/VIES aliases ('GF', 'EL', 'XI', ...)
getSupportedCountriesDetailed();                   // [{ code, name, isAlias, canonicalCode, hasOnlineCheck }, ...]
getTerritoryAliases();                             // { GF: 'FR', EL: 'GR', XI: 'GB', ... }

isCountrySupported('US');                          // true
isCountrySupported('XX');                          // false

getTaxIdInfo('IN');
// [{ label, type, hasChecksum, hasOnlineCheck, pattern, onlineProvider, example?, displayFormat?, entityKind?, source?, notes? }, ...]

normalizeTaxId('BR', '11.222.333/0001-81');        // '11.222.333/0001-81' (canonical form the validator expects)
formatTaxId('BR', '11222333000181');               // '11.222.333/0001-81'
const [clean, error] = sanitize('  be 0417.497.106 '); // ['BE0417497106', null]
maskTaxId('BE0417497106', 4);                      // 'XXXXXXXX7106'
```

### LLM Tools

`corporate-taxid-checker-js/tools` ships JSON-schema tool definitions (`taxIdTools`) for function-calling agents. Execute tool calls server-side with `executeTaxIdTool`, which keeps secrets and transport controls (`abrGuid`, `endpoint`, `endpointHeaders`, `fetch`, `signal`) strictly in server-side options rather than LLM-provided arguments:

```javascript
const { taxIdTools } = require('corporate-taxid-checker-js/tools');
const { executeTaxIdTool } = require('corporate-taxid-checker-js');

const output = await executeTaxIdTool('validateTaxId', { countryCode: 'BE', taxId: 'BE0417497106', online: true }, {
    endpoint: 'https://taxid-online-check.<you>.workers.dev/check',
});
```

### API Reference

#### `validateTaxId(countryCode, taxId, options?, debug?)`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `countryCode` | string | required | ISO 3166-1 alpha-2 country code (case-insensitive) |
| `taxId` | string | required | The tax ID to validate |
| `options` | `boolean \| ValidateOptions` | `false` | `true` for an online registry lookup, or an options object (`online`, `strict`, `normalize`, `timeoutMs`, `retries`, `endpoint`, `endpointHeaders`, `abrGuid`, `hmrcAccessToken`, `hmrcRequesterVrn`, `registry`, `fetch`, `signal`, `dedupe`, `cache`, `cacheTtlMs`) |
| `debug` | boolean | `false` | Enable debug logging to console |

`countryCode` and `taxId` are trimmed and upper-cased before matching, and non-string or
over-64-character input returns an invalid result instead of throwing. Formatting
separators are **not** removed unless you opt in with `normalize: 'auto'`.

Returns `TaxIdValidationResult` (or `'Country code not found'` for unsupported countries):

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
| `validationLevel` | string | Highest completed tier: `'format'`, `'checksum'`, or `'registry'`. Reports `'registry'` when `onlineStatus` is `'valid'` or `'invalid'`; if a lookup fails or times out (`'unavailable'`), it remains at the highest completed local level (`'checksum'` or `'format'`). It does not prove that a request was sent: the answer may come from your `cache`, and a rejected requester VAT gives `'invalid'` with `onlineReason: 'INVALID_REQUESTER_VAT'` without contacting the registry. |
| `errorCode` | string? | Structured offline failure code (`COUNTRY_NOT_SUPPORTED`, `INVALID_INPUT`, `FORMAT_MISMATCH`, `CHECKSUM_MISMATCH`) |
| `normalizedTaxId` | string? | Country-normalized value when `normalize: 'auto'` is enabled |
| `formattedTaxId` | string? | Display-formatted value when `normalize: 'auto'` is enabled |

#### `validateTaxIdSafe(countryCode, taxId, options?, debug?)`

Same arguments as `validateTaxId`, but **never** returns a string or throws: unsupported countries return a `TaxIdValidationResult` with `isValid: false`, `errorCode: 'COUNTRY_NOT_SUPPORTED'`.

#### `validateTaxIds(items, options?, debug?)`

| Parameter | Type | Default | Description |
|---|---|---|---|
| `items` | `Array<BulkValidationItem>` | required | Array of `{ countryCode, taxId, ...metadata }` items |
| `options` | `boolean \| ValidateOptions` | `false` | As above, plus `concurrency` (default 5, max 50) for online lookups and `maxItems` (no default) |
| `debug` | boolean | `false` | Enable debug logging to console |

Returns `Array<BulkValidationResult<T>>` preserving caller metadata fields, with `result` (`TaxIdValidationResult | string`) and optional `error` (`{ code, message }`).

#### `validateTaxIdsStream(items, options?, debug?)`

Async generator accepting any `Iterable` or `AsyncIterable` of `BulkValidationItem`s and yielding `BulkValidationResult<T>` values as lookups complete (bounded by `concurrency` and `maxItems`, abort-safe).

#### `summarizeBulkResults(results)`

Aggregates an array of `BulkValidationResult` into `{ total, valid, invalid, unavailable, unsupported, errors }`.

#### `checkOnline(countryCode, taxId, options?)`

Queries the registry directly, without regex/checksum. Never throws; returns `{ status, provider?, details?, reason? }`. Also exported from `corporate-taxid-checker-js/online`.

#### `createMemoryOnlineCache(options?)`

Creates an opt-in bounded in-memory TTL cache implementing `OnlineCache` (`{ maxEntries? }`). Pass it as `cache` in `checkOnline` / `validateTaxId` options. Also exported from `corporate-taxid-checker-js/online`.

#### `createOnlineProviderRegistry(providers?)`

Returns an isolated `OnlineProviderRegistry` to pass as `registry`. The first provider whose `supports()` returns true is used. Also exported from `corporate-taxid-checker-js/online`.

#### `createProxyProvider(config)`

Wraps a proxy endpoint as a provider: `{ id?, endpoint, headers?, supportedCountries?, supportedTypes? }`. At least one allowlist is required for it to accept any lookup.

#### Built-in providers

`viesProvider`, `abrProvider`, `hmrcProvider`, `brregProvider` and `swissUidProvider` can be reused in a custom registry; `defaultProviderRegistry` contains all five.

#### `getSupportedCountries(options?)`

Returns a sorted `string[]` of supported ISO 3166-1 alpha-2 country codes. Pass `{ includeAliases: true }` to include territory and registry aliases (`GF`, `EL`, `XI`, etc.).

#### `getSupportedCountriesDetailed()`

Returns `CountryDescriptor[]` with `{ code, name, isAlias, canonicalCode, hasOnlineCheck }` for every supported country and alias.

#### `getTerritoryAliases()`

Returns a shallow copy of the alias map (`Record<string, string>`), e.g. `{ GF: 'FR', EL: 'GR', XI: 'GB', ... }`.

#### `isCountrySupported(countryCode)`

Returns `boolean` — whether the given country code (or alias) is supported.

#### `getTaxIdInfo(countryCode)`

Returns `TaxIdTypeInfo[]` with `{ label, type, hasChecksum, hasOnlineCheck, pattern, onlineProvider, example?, displayFormat?, entityKind?, source?, notes? }` for each tax ID type, or `'Country code not found'` if unsupported.

#### `normalizeTaxId(countryCode, taxId)`

Applies country-aware normalization (stripping separators and applying canonical casing/structure) for matching and display.

#### `formatTaxId(countryCode, taxId)`

Formats a tax ID into its canonical human-readable display format for countries that define one (e.g., `11.222.333/0001-81` for BR CNPJ).

#### `sanitize(input)`

Strips whitespace and common formatting noise from user input. Returns a `[value, errorOrNull]` tuple, so destructure it before passing the value to `validateTaxId`.

#### `maskTaxId(taxId, visibleCount?, maskChar?)`

Redacts a tax ID for logging/display, preserving only the trailing `visibleCount` characters (astral-safe, single-char `maskChar` defaulting to `'X'`, empty string for input > 256 chars).

#### `executeTaxIdTool(name, args, options?)`

Executes a tool defined in `taxIdTools` (`corporate-taxid-checker-js/tools`). Server-side `options` supply `abrGuid`, `endpoint`, `endpointHeaders`, `fetch`, `signal`, `maxItems`, etc.

### Validation Levels

1. **Regex Check** — Validates the TIN format against known patterns
2. **Checksum Validation** — Verifies the TIN's check digit using the appropriate algorithm (based on [OECD guidelines](https://www.oecd.org/tax/automatic-exchange/crs-implementation-and-assistance/tax-identification-numbers/))
3. **Online Registry Lookup** — Confirms the number is actually registered by querying the official registry (EU countries incl. Northern Ireland `XI` via VIES, Australia via ABN Lookup, UK via HMRC, Norway via Brønnøysund, Switzerland/Liechtenstein via the UID register)

## Supported Countries

<!-- GENERATED:COUNTRIES_TABLE:START -->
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
CH | Switzerland | Y | Y | Y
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
EG | Egypt | Y |  | 
ES | Spain | Y | Y | Y
ET | Ethiopia | Y |  | 
FI | Finland | Y | Y | Y
FO | Faroe Islands | Y |  | 
FR | France | Y | Y | Y
GB | United Kingdom | Y | Y | Y*
GE | Georgia | Y |  | 
GG | Guernsey | Y |  | 
GH | Ghana | Y | Y | 
GI | Gibraltar | Y |  | 
GN | Guinea | Y | Y | 
GR | Greece | Y | Y | Y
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
IT | Italy | Y | Y | Y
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
LI | Liechtenstein | Y |  | Y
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
NO | Norway | Y | Y | Y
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

*`GB` online lookup uses HMRC (needs an access token); Northern Ireland (`XI…`) VAT numbers use EU VIES.
<!-- GENERATED:COUNTRIES_TABLE:END -->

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

Run `npm run test:coverage` to execute the full suite and enforce coverage thresholds. Use `npm run generate:readme` after editing `src/data.json` to refresh the country counts and table.

## Contributing

Contributions are welcome! Please fork the repository and submit a pull request with your changes. Areas where help is especially appreciated:

- Adding checksum validation for countries that currently only have regex
- Improving regex patterns to better match official formats
- Adding online validation endpoints for non-EU countries
- Adding new countries

## License

[MIT](LICENSE) © Aashish Vivekanand

Releases up to and including 3.0.0 were published under GPL-3.0-or-later (with a separate commercial license). Starting with the next release, the library is MIT-licensed and free to use in closed-source and commercial products.
