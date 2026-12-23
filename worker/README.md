# Online-check proxy Worker

Browsers can't call registries such as VIES or ABN Lookup directly (they don't send CORS headers). This Cloudflare
Worker sits in between for the demo site. It reuses `src/online.ts` from the library, so the
Worker and the npm package always use the same registry logic.

```
browser ──POST /check {countryCode, taxId}──▶ Worker ──▶ VIES / ABN Lookup / HMRC / Brønnøysund / Swiss UID
        ◀── { status, provider, details } ───        (edge-cached)
```

What keeps it safe and cheap:

- **Not an open proxy:** it accepts only `{ countryCode, taxId }` (plus an optional requester VAT/VRN) with a strict character set, runs the full local validation (regex **and** check digit) first, and only calls the fixed registry URLs.
- **Only registry IDs leave the Worker:** the *matched* ID type must have a registry. A valid personal ID (IT Codice Fiscale, SE personnummer, AU TFN, …) gets `not_supported` and is never sent to VIES or ABN Lookup. Northern Ireland VAT numbers (`XI…`, sent as `XI` or `GB`) go to VIES as `XI`.
- **JSON only:** requests must have `Content-Type: application/json` (415 otherwise), so a third-party page can't trigger lookups with a CORS-simple `text/plain` form POST.
- **CORS allowlist:** only origins in `ALLOWED_ORIGINS` can read responses from a browser.
- **Optional shared secret:** set `API_TOKEN` and every request must send `Authorization: Bearer <token>` or `X-API-Token: <token>`. This stops non-browser clients that ignore CORS. The comparison is constant-time. A token shipped to browsers is visible to anyone who opens the page, so it is not real authorization there: for a public browser demo rely on the rate limit, or put Turnstile or a server-side session in front of the Worker.
- **Per-IP rate limit:** 20 requests a minute through the Workers Rate Limiting binding, which also stops the Worker's egress IPs from being throttled by VIES. The Worker fails closed (503) if the binding is missing. The key is `CF-Connecting-IP`; `X-Forwarded-For` is ignored because any client can set it. Only when deploying behind a different proxy, set `TRUSTED_IP_HEADER` to the header that proxy sets: then only that header is read (`CF-Connecting-IP` is ignored), so the proxy must overwrite it on every request and be the Worker's only ingress.
- **Edge cache:** `valid` results are cached for 24 h and `invalid` for 1 h. `unavailable` is never cached, so a registry outage clears up on its own. GR and EL share one cache entry, and so do XI and GB for Northern Ireland numbers.

## Deploy

```bash
cd worker
npm install
# set ALLOWED_ORIGINS in wrangler.jsonc to your demo's origin(s)
npx wrangler secret put ABR_GUID    # optional, enables Australian ABN checks
npx wrangler secret put HMRC_ACCESS_TOKEN  # optional, enables UK VAT checks; HMRC tokens expire, so refresh it
npx wrangler secret put API_TOKEN   # optional, requires Authorization/X-API-Token
npx wrangler deploy
```

Then, in the demo:

```javascript
validateTaxId(country, taxId, {
    online: true,
    endpoint: 'https://taxid-online-check.<account>.workers.dev/check',
    // Only when API_TOKEN is configured:
    endpointHeaders: { Authorization: 'Bearer <token>' },
});
```

### Same-origin option

`aashishvanand.me` is on Cloudflare, so the Worker can also run on the demo's own hostname.
Uncomment `routes` in `wrangler.jsonc`, deploy, and use `endpoint: '/api/check'`. Requests
are then same-origin and need no CORS. Make sure nothing else on the site already serves
`/api/check`.

## Local development

Development origins (like `http://localhost:5173`) are kept out of `wrangler.jsonc` so they
never reach production. Put them in `.dev.vars` instead. That file is gitignored, only
`wrangler dev` reads it, and its values override `wrangler.jsonc` locally:

```bash
cp .dev.vars.example .dev.vars
npx wrangler dev
curl -X POST http://localhost:8787/check -H 'Content-Type: application/json' \
  -d '{"countryCode":"BE","taxId":"BE0417497106"}'
```

If `API_TOKEN` is set locally, add `-H 'Authorization: Bearer <token>'` to the curl call.

For stronger abuse protection than a shared secret, put [Turnstile](https://developers.cloudflare.com/turnstile/) in front of `/check`.
