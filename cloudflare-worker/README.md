# EDH Lite — Deck Import Proxy (Cloudflare Worker)

This tiny, zero-maintenance Cloudflare Worker relays **read-only public deck imports** for `edhlite.app` from:
- Moxfield (`api2.moxfield.com`)
- Archidekt (`archidekt.com`)
- TappedOut (`tappedout.net`)

It has strict CORS (`edhlite.app` only), a strict host/path allowlist (cannot be abused as an open proxy), and a 5-minute edge cache so popular decks only hit the upstream site once.

> **Impact on GitHub Pages:** None. GitHub Pages serves `main` as static files and ignores this Worker config.

## Quick Setup (5 minutes, free tier)

1. **Create the Worker in Cloudflare Dashboard**
   - Sign in to Cloudflare (free account) → **Workers & Pages** → **Create** → **Create Worker**.
   - Name it `edh-lite-import-proxy` and click **Deploy**.
   - Click **Edit code**, paste the contents of `worker.js`, and click **Deploy**.
   - *(Optional)* Under **Settings → Triggers / Custom Domains**, bind `api.edhlite.app`.

2. **Add your Moxfield whitelisted User-Agent (once Moxfield approves you)**
   - In the Worker's **Settings → Variables and Secrets**, add a **Secret**:
     - Name: `MOXFIELD_USER_AGENT`
     - Value: the exact User-Agent string Moxfield gives you
   - Because it's stored as a Secret, it is never committed to GitHub.

3. **Connect EDH Lite to your Worker**
   - In `index.html`, set:
     ```js
     const IMPORT_PROXY_URL = 'https://edh-lite-import-proxy.<your-subdomain>.workers.dev';
     ```
     (or `'https://api.edhlite.app'` if you added a custom domain).
   - Bump `APP_SHELL_VERSION`, `appVersionLabel`, and `SHELL_CACHE` per `AGENTS.md`.
   - Leave `IMPORT_PROXY_URL = ''` until deployed — EDH Lite will automatically use its existing direct/relay fallback when empty.

## Limits & Scaling

- **Free tier:** 100,000 requests/day (~3M/month). Only triggered when a user clicks **Import from URL** (never during normal deckbuilding, search, stats, or paste/file import).
- **Paid tier (if you ever go mega-viral):** \$5/month for 10,000,000 requests/month.

## Moxfield Whitelist Email Template

```text
Subject: Community tool User-Agent whitelist request — EDH Lite (edhlite.app)

Hi Moxfield team,

I'm building EDH Lite (https://edhlite.app), a free, zero-account, offline-first Commander deck builder and Bracket analyzer. Players often want to import their public Moxfield decks by URL to test hands, check combos, and audit Brackets.

Because EDH Lite is static and doesn't crawl or store Moxfield data, we're routing single-deck URL imports through a tiny Cloudflare Worker with a 5-minute edge cache and strict CORS locked to edhlite.app.

Would it be possible to whitelist a User-Agent string for EDH Lite so public deck URL imports work reliably? Happy to follow any rate limits, caching requirements, or attribution guidelines you prefer.

Thanks so much!
[Your name]
```
