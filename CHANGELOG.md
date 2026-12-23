# Changelog

## [Unreleased]

### License

- **Relicensed from GPL-3.0-or-later to MIT.** Versions already on npm (3.0.0 and earlier) keep the license they were published under; the MIT license applies from the next release. The separate commercial license is no longer needed.

## [3.1.0] - 2026-12-21

### Security and privacy

- **Personal IDs are never sent to a registry by `validateTaxId`, `validateTaxIds` or the Worker.** The online decision is made per *matched entry* in those entry points (shared in `src/match.ts`). A direct `checkOnline` call skips that check: pass it only IDs of a registry type. A valid IT Codice Fiscale, SE personnummer, DE Steuernummer, AU TFN and similar get `not_supported` from the Worker instead of reaching VIES/ABR (extended privacy-gate test coverage in [#180](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/180)).
- **Proxy redirects are refused** (`redirect: 'error'`, reason `PROXY_REDIRECT`), so a 307 can no longer re-send the tax ID and `endpointHeaders` to another origin.
- **Registry replies are capped at 64 KiB** (`RESPONSE_TOO_LARGE`), fields (including the proxy `reason`) at 512 characters, and the proxy `provider` must be a short code. A non-string VIES `errorWrappers[0].error` or ABR `Message` no longer throws.
- **Debug output no longer prints the tax ID** that passed the checksum.
- **`maskTaxId` is safe for redaction:** masks astral (non-BMP) letters/digits, fully masks a value no longer than `visibleCount`, requires a single-character `maskChar` (falls back to `X`), and returns `''` for input over 256 characters.
- **Worker:** requires `Content-Type: application/json` (415 otherwise) and keys the rate limit on `CF-Connecting-IP` only, or, when `TRUSTED_IP_HEADER` is set, on that header only (the two modes are exclusive).

### New features

- **Northern Ireland online checks:** `XI…` numbers are checked with VIES as `XI`, whether passed with `GB` or `XI`.
- **`EL` alias for Greece** (the VIES prefix) in validation and discovery.
- **`maxItems`** for `validateTaxIds`: larger batches reject with a `RangeError` before any work.
- **Opt-in in-flight deduplication and pluggable TTL cache** (`dedupe`, `cache`, `cacheTtlMs`, `createMemoryOnlineCache`) for online lookups ([#183](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/183)). Cache keys partition by registry, normalized ID, proxy endpoint, and hashed `endpointHeaders` / `abrGuid` (proxy lookups use the exact ID sent, not the normalized one); deduplication is bypassed when an `AbortSignal` is passed.
- **Executable LLM tools** with nested bulk schema (`executeTaxIdTool`, `createTaxIdToolExecutor`) keeping secrets and transport options strictly server-side ([#184](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/184)).
- **Enriched metadata and country/alias enumeration:** expanded `getTaxIdInfo`, added `getSupportedCountriesDetailed()`, `getTerritoryAliases()`, and `{ includeAliases }` on `getSupportedCountries()` ([#185](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/185)).
- **Structured offline errors, `validationLevel`, and `validateTaxIdSafe`** — results now expose `validationLevel` (`'format' | 'checksum' | 'registry'`) and `errorCode`, and `validateTaxIdSafe` always returns a `TaxIdValidationResult` object ([#186](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/186)).
- **Opt-in country-aware normalization and formatting:** `normalize: 'auto'` option on `validateTaxId`, plus `normalizeTaxId` and `formatTaxId` helpers ([#187](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/187)).
- **Bulk ergonomics and streaming:** `validateTaxIds` preserves caller metadata and returns structured item `error` objects; added `summarizeBulkResults()` and async iterator `validateTaxIdsStream()` ([#189](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/189)).
- **Sub-path entry points and web-targeted browser ESM:** added `./offline` (zero-network, decoupled via `src/providers-meta.ts`), `./online`, and web-targeted browser ESM bundles ([#190](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/190)).

- **UK, Norwegian, Swiss and Liechtenstein online checks** through HMRC (needs `hmrcAccessToken`), Brønnøysund and the Swiss UID register ([#188](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/188)). With `online: true`, `gb_vat`, `no_mva`, `ch_vat` and `li_uid` are now sent to these registries instead of returning `not_supported`.
- **Custom online providers:** `OnlineProvider`, `createOnlineProviderRegistry()` and `createProxyProvider()` with explicit country/type allowlists and no global state ([#188](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/188)).
- **VIES consultation numbers:** `requesterCountryCode` / `requesterVatNumber` return a `consultationNumber` for audit proof ([#201](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/201)).

### Bug fixes

- **One failing bulk item no longer rejects the whole batch**; it gets `result: 'Validation failed'`.
- **`checkOnline` validates its input:** non-string or malformed country codes resolve `not_supported`; non-string, empty or over-64-character tax IDs resolve `invalid` / `INVALID_INPUT` without a request.
- **Country codes are trimmed** in `validateTaxId`, `isCountrySupported` and `getTaxIdInfo` (as the README already said), and oversized ones are rejected before uppercasing.
- **`timeoutMs` is capped at 60 s** and `concurrency` at 50.
- **CH VAT checksum works again.** The parser rejected every form the regex accepts (`CHE-123456789MWST`, `CHE-123.456.789 MWST`); it now drops separators, splits the UID from the suffix, and accepts the Romansh `TPV` suffix. The regex no longer accepts arbitrary suffixes.
- **DE Steuernummer check digits are verified** with the official ELSTER algorithms (2er-Verfahren for BW/HE/SH, modified 11er for RP, 11er for the other states incl. NRW and Berlin A/B), plus ELSTER's formal rules (Bezirk 000/998/999, NRW UUUP > 0009). Before, any number with a valid regional layout passed with `checkSum: true`. Printed forms with slashes or spaces (`143/815/08154`, `014 815 08159`) and Hessen numbers without the leading 0 are accepted. The 13-digit ELSTER form is checked exactly. A printed 10/11-digit number does not say which state issued it, so it passes if any state with that layout accepts it; on the spec's examples that still lets about 20% of wrong check digits through. The office code must be one of the 594 Bundesfinanzamtsnummern in the BZSt GemFA export of 2026-12-16, so e.g. `99999999999` is rejected although its check digit is correct for NRW. Numbers from offices missing from that list (such as closed offices) are rejected too.
- **FR VAT alphanumeric keys are verified** (python-stdnum's algorithm) instead of being accepted unchecked: `FRZZ123456789` is no longer `checkSum: true`.
- **EC/IL checksums implemented and GH weights fixed** ([#179](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/179)).

### Testing and tooling

- **Checksum mutation and deterministic fuzz/property tests** ([#181](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/181)).
- **Packed-artifact smoke test, Dependabot config for `worker/`, and semver advisory fix** ([#182](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/182)).
- **TypeScript config updated** to `module: "ES2020"` with `moduleResolution: "bundler"` and deprecated flags removed ([#191](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/191)).
- **GitHub Actions updates:** bumped `codeql-action` group ([#192](https://github.com/aashishvanand/corporate-taxid-checker-js/pull/192)).

## [3.0.0] - 2026-11-17

### Breaking Changes

- **Removed Monaco `mc_tva`** — the legacy format (`NN NN NNN NNN NNN`) was a French individual NIF pattern, not a Monegasque tax ID. Use `mc_vat` (`FR` + 2 digits + `000` + 6 digits, with checksum).

### New Features

- **`onlineStatus`, `onlineDetails`, `onlineReason`** result fields. `onlineStatus` is one of `valid`, `invalid`, `unavailable`, `not_supported`, `skipped`, or `not_requested`; `onlineCheck` stays a boolean that is true only when the registry confirms.
- **Options object** for `validateTaxId` / `validateTaxIds` — `online`, `strict`, `timeoutMs`, `retries`, `endpoint`, `endpointHeaders`, `fetch`, `signal`, `abrGuid`, `concurrency`. Passing `true` still works.
- **`checkOnline()`** is exported for direct registry lookups.
- **Cloudflare Worker proxy** in [`worker/`](worker/) so browsers can use online checks (VIES and ABN Lookup send no CORS headers). Includes a CORS allowlist, per-IP rate limiting, edge caching, and input validation, and reuses `src/online.ts`.
- **Static validator registry** — `src/validators/index.ts` lists every per-country checksum module, so bundlers and Cloudflare Workers can run the full offline validation without the dynamic `require()` that broke non-Node targets. `scripts/generate-validators-index.js` keeps it in sync and a test fails if a module is missing.
- **5 new countries** (regex only; no published check-digit algorithm could be confirmed): Botswana (BW, `bw_tin`), Honduras (HN, `hn_rtn`), Jordan (JO, `jo_tin`), Mozambique (MZ, `mz_nuit`), and Kosovo (XK, `xk_nui`). Expanded from 150 to 155 supported countries.

### Bug Fixes

- **GB bare-digit VAT numbers no longer skip the checksum** — the `eu_vat` entry accepted any 9/12-digit value before `gb_vat` and had no checksum, so `123456789` validated. It is now `XI`-only and uses the GB check digit.
- **Overlapping ID formats prefer a checksum that passes** instead of stopping at the first regex match.
- **Country-code stripping no longer rejects valid IDs** that happen to start with their ISO code (e.g. Indian PAN `INAPL1234C`, Mexican RFCs starting with `MX`).
- **`maskTaxId` no longer leaks the full ID for `NaN`/non-integer `visibleCount`**, and now masks non-ASCII letters.
- **Proxy replies are validated** — unknown `status` values and unexpected `details` fields are rejected instead of flowing into `isValid`.
- **`validateTaxIds` validates `concurrency`** (`NaN`/non-integer falls back to 5) and survives malformed items.
- **Input hardening** — non-string or over-64-character input returns an invalid result instead of throwing, and IDs are trimmed/upper-cased before matching.
- **Retry handling** — bounded retries, validated timeouts, jittered/capped backoff, abort-aware waits, and `Retry-After` support.
- **Registry parsing** — ABR `null` bodies and VIES HTML maintenance pages report `UNEXPECTED_RESPONSE` instead of a retried `NETWORK_ERROR`.
- **US ITIN** — removed a stray comma from the character class (`9[0-2,4-9]` accepted punctuation).
- **MX RFC** — the embedded date is now validated (month/day, leap year, future dates in strict mode).
- **Checksums enabled** for GR, IT, LT, LU, LV, MD, and MT, each with a real ID and a corrupted-check-digit regression test.
- **Worker** — fails closed without a rate limiter, adds `X-Content-Type-Options: nosniff`, runs the full offline validation (regex and check digit) before spending registry quota, supports an optional constant-time `API_TOKEN` for non-browser clients, and no longer caches GR and EL separately.
- **Packaging** — the CJS bundle exports a namespace (`require(...).validateTaxId`); the dead `module.exports` overrides were removed, `esm/` no longer ships stale declarations, and `./tools` has an ESM entry point. The tarball is down to 14 files because generated ESM declarations and the internal `types/validators/` folder are no longer included.
- **Node 22+** is required (Node 18 and 20 are end-of-life).
- **Online checks now use VIES** — they actually confirm EU VAT registration and return the trader name/address. The previous EC TIN endpoint only checked the syntax of personal TINs and rejected VAT numbers, so the "online authority lookup" mostly returned false negatives. Greece is sent as `EL`, and HU 11-digit numbers are reduced to the 8-digit VAT core.
- **`isValid` with online checks** — no longer `false` for countries without a registry, ID types without a checksum, or registry outages. Only an explicit `invalid` answer fails an ID; use `strict: true` for the old "must be confirmed" behaviour.
- **Australia** — replaced the broken ABR HTML scrape (the page now returns a 302) with the official ABN Lookup JSON service (`abrGuid` / `ABR_GUID`).
- **Fewer wasted calls** — no network request after a regex or checksum failure, transient VIES errors (`MS_UNAVAILABLE`, `MS_MAX_CONCURRENT_REQ`, ...) are retried with backoff, requests time out, and bulk lookups are capped at 5 concurrent.
- **Fixed checksum validation rejecting valid IDs** for PL, JP, RS, MA, BG, TH, PY, and MK ([#141](https://github.com/aashishvanand/corporate-taxid-checker-js/issues/141)).

### Dependencies

- **Removed `axios` and `cheerio`** — the package now has zero runtime dependencies and uses the global `fetch`.

## [2.2.0] - 2026-09-13

### New Features

- **5 new countries** — Brunei Darussalam (BN), Côte d'Ivoire (CI), Myanmar (MM), Mongolia (MN), and Namibia (NA), sourced from OECD TIN documentation and official tax authority guidance. Expanded from 145 to 150 supported countries.
- **Swedish TIN corrected** — Sweden previously only exposed a VAT-number check under the generic TIN entry. Added the actual TIN (personnummer / samordningsnummer / organisationsnummer per the OECD spec), keeping VAT validation available separately (`se_vat`).
- **New tax ID types for existing countries**, found by cross-checking every entry against Stripe's published tax-ID reference and OECD source documents:
  - Croatia (`hr_oib`) and Poland (`pl_nip`) now accept the bare domestic form, not just the EU-VAT-prefixed one.
  - Italy: added Codice Fiscale (`it_cf`).
  - Nigeria (`ng_tin`): added the JTB 10-digit format alongside the existing FIRS 8-hyphen-4 format.
  - Sri Lanka: added VAT registration number (`lk_vat`).
  - Armenia: added the general 8-digit TIN (`am_tin`).
  - Uzbekistan: corrected the mislabeled 9-digit `uz_vat` to `uz_tin`, and added the real 12-digit `uz_vat`.
  - Faroe Islands: replaced a format with no basis in any source with the real P-number (individual) and V-number (business) formats.

### Bug Fixes

- **Fixed a two-part bug in the shared Luhn checksum helper** (`luhnChecksumValidate`) — an operator-precedence error and a mod-9 shortcut that conflated digit `0` with `9` — that silently mis-validated checksums for Canada, Guinea, Indonesia, South Africa, and Sweden (VAT) whenever certain digits landed in a doubled position.
- **Fixed checksum-unreachable formats** in Guinea, Indonesia, and Hungary, where the regex accepted separators (hyphens/dots) that the checksum function then rejected outright, so valid IDs in that form could never pass.
- **Fixed online-check prefix corruption** in Austria, Germany, Spain, Croatia, Hungary, Poland, and Sweden — `online_check` unconditionally stripped a 2-character country-code prefix before querying the EU VIES endpoint, corrupting input for any format that also allows a bare/domestic (unprefixed) form.
- **Removed a semantic bug** where Germany's domestic Steuernummer (`de_stnr`) was marked as online-checkable even though it isn't an EU VAT number and can never be verified via VIES.

### Performance

- **Removed the `jsonpack` dependency** — country/type data is now imported directly as JSON (`src/data.json`) instead of being packed at build time and unpacked at every module load. One less dependency, no runtime decompression cost.
- **Removed the unused `data/data.compressed` artifact** — it was written by the build script but never read by anything; `data/data.json` is now the single source of truth, copied into `src/` for bundling.

### Testing

- **New `tests/validators/onlineCheck.test.ts`** — a data-driven suite (with axios mocked) that locks in the exact `{ msCode, tinNumber }` payload sent to the VIES endpoint for all 26 EU-VAT-style validators with online checks, covering both prefixed and bare-domestic input where applicable. This is the regression guard for the online-check prefix bug above.
- Added real, checksum-verified test cases (not just regex-shape checks) for every country touched by the Luhn fix and the new/corrected formats above.
- **502 tests**, up from 280.

## [2.1.0] - 2026-09-10

### Infrastructure

- **Migrated build and test tooling to SWC** — replaced `ts-loader`/`ts-jest` with `swc-loader`/`@swc/jest` across all four webpack configs and the Jest config for faster builds and test runs.

## [2.0.0] - 2026-04-02

### Breaking Changes

- **Full TypeScript rewrite** — All source files migrated from JavaScript to TypeScript. Consumers importing internal file paths will need to update.
- **Renamed `onnlineCheckPresent` to `onlineCheckPresent`** — Fixed typo in the validation result field. Update any code referencing the old name.
- **`debug` parameter defaults to `false`** — Was `true` in v1. Pass `true` explicitly if you need console logging.
- **`main` entry point changed** — Now points to `lib/index.js` (CJS). Browser bundle available via the `browser` field.
- **Node.js >= 18 required** — Dropped support for Node.js 14 and 16.
- **`cheerio` moved to `optionalDependencies`** — Online check features degrade gracefully if cheerio is not installed.
- **Babel removed** — Replaced entirely by TypeScript (`ts-loader`, `ts-jest`).
- **`.npmignore` replaced** — Now using explicit `"files"` array in `package.json`.

### New Features

- **51 new countries** — Expanded from 94 to 145 supported countries: AG, AI, AO, AW, BA, BB, BF, BH, BJ, BS, CD, CM, CU, CV, CW, ET, GG, GI, IM, JM, KG, KN, KW, KZ, LA, LB, LK, MC, MH, MR, MU, MV, NI, NP, OM, PA, PK, QA, SC, SN, SR, SX, TJ, TM, TT, TZ, UG, UZ, WS, ZM, ZW.
- **Bulk validation** — New `validateTaxIds()` function to validate multiple tax IDs in a single call with parallel execution.
- **Helper utilities** — New `getSupportedCountries()`, `isCountrySupported()`, and `getTaxIdInfo()` functions.
- **Input utilities** — New `sanitize()` for cleaning user input and `maskTaxId()` for display masking.
- **Shared checksum helpers** — Reusable `weightedSum()`, `luhnChecksumValidate()`, and `clean()` utilities.
- **Territory alias support** — Overseas territories automatically map to parent country validation (e.g., GF/GP/MQ/RE -> FR, JE -> GB, AX -> FI).
- **Enriched result object** — Validation results now include `matchedType` and `matchedLabel` fields.
- **TypeScript declarations** — Full type definitions shipped (`types/index.d.ts`, `types/utils.d.ts`).
- **ESM module output** — New `esm/index.mjs` build with proper conditional exports via `package.json` exports map.

### Bug Fixes

- **Country-code prefix stripping** — Tax IDs with ISO country-code prefixes (e.g., `ATU62123456`) now have the prefix stripped before checksum validation.
- **`compressJson.js` path resolution** — Fixed relative paths to use `path.join(__dirname, ...)` for correct execution from any directory.
- **`compressJson.js` log message** — Fixed copy-paste error that referenced `airports.compressed`.
- **`localTest.js` import path** — Fixed to use built output (`lib/index.js`) instead of source.
- **Removed `fs-extra` dependency** — Replaced with Node.js built-in `fs` and `path`.
- **Duplicate France entry** — Deduplicated `FR` entry in data.json.

### Performance

- **O(1) country lookup** — Replaced `Array.find()` with a pre-built `Map` keyed by ISO country code.
- **Regex compilation cache** — `RegExp` objects compiled once and cached instead of re-created per call.
- **Validator module cache** — Country validators loaded once and cached instead of re-imported per call.
- **Webpack externals** — `axios`, `cheerio`, and `jsonpack` externalized in all webpack configs to reduce bundle size.

### Infrastructure

- **Triple output targets** — CJS (`lib/`), UMD (`dist/`), and ESM (`esm/`) builds.
- **Package.json conditional exports** — Proper `exports` map for `types`, `import`, `require`, and `default`.
- **CI/CD overhaul** — Separated build/test from publish, updated to `actions/checkout@v4` and `actions/setup-node@v4`, added `--provenance` for supply-chain attestation.
- **New `typecheck` script** — `npm run typecheck` runs `tsc --noEmit`.
- **GitHub Actions environment** — Publish job uses `environment: release` with OIDC permissions.

### Testing

- **Comprehensive test suite** — Expanded from ~63 lines to ~2,400 lines covering all 145 countries with valid/invalid cases.
- **280 tests** — Full coverage of all validators, bulk validation, helper utilities, and input sanitization.
- **Jest config updated** — Switched from `babel-jest` to `ts-jest` with custom raw transform for `.compressed` files.

## [1.0.0] - 2023-11-14

- Initial release with 94 country validators, regex and checksum validation, and online authority lookup support.
