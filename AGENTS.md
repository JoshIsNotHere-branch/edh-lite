# AGENTS.md — EDH Lite

Concise architectural map and rules for **EDH Lite** (`edhlite.app`), an offline-first, zero-dependency Magic: The Gathering Commander (EDH) deck builder PWA hosted on GitHub Pages.

> **Product Vision & Scope**: EDH Lite is an **offline-forward, local-browser brewing dashboard** and companion to Moxfield, Archidekt, and ManaBox. It is explicitly **not** a social deck-hosting site, a digital playmat/turn-by-turn goldfish simulator (beyond sample hands/mulligans), a card scanner, or a cloud-synced account platform. Do not propose or build features outside this scope.

---

## 1. Architecture Overview

- **Zero-Build Frontend (`main` branch)**: Pure vanilla HTML, CSS, and JavaScript (no bundler, framework, `package.json`, or third-party runtime dependencies). Deployed directly as static files to GitHub Pages (`edhlite.app`).
- **Orphan Data Branch (`card-data` branch)**: A daily/weekly GitHub Action runs `build-slim-cards.mjs` (Node 20 stdlib only) to stream and compact Scryfall bulk cards + Commander Spellbook combos, then force-pushes an orphan commit to `card-data` (`meta.json`, `sets-slim.json`, `cards-slim.json`, `combos-slim.json`) so `main` stays tiny with zero git history bloat.
- **Offline-First Client Storage**:
  - **IndexedDB** (`edh_lite_offline_db` v2, object store `kv`): Stores zero-gzip structurally slimmed JSON for ~100ms cold boot (`cards_json_v2` flat string, lazy `combos_json_v2` & `prices_json_v1` UTF-8 `Uint8Array`, `meta_v1`) plus unlimited user deck storage (`workspace_state_v3`).
  - **`localStorage`**: Synchronous frame-0 boot mirror of dehydrated decks (`edh_lite_state_v2`, ~2 KB per 100-card deck), full UI session + 20-card search preview (`edh_lite_ui_session_v1`), sets catalog (`edh_lite_sets_v1`), lazy-fetched combo steps (`edh_lite_combo_steps_v1`, capped at 120 entries), and background sync timestamp (`edh_lite_meta_checked_at`).
  - **Cache Storage (Service Worker)**: `edh-lite-shell-v<N>` (stale-while-revalidate app shell), `edh-lite-symbols-v1` (`svgs.scryfall.io` mana SVGs), and `edh-lite-art-v1` (`cards.scryfall.io` card art, FIFO-trimmed to `MAX_ART_ENTRIES = 350` every 25 writes; active deck art is auto-warmed online).

---

## 2. File Roles

| File | Role |
| :--- | :--- |
| `index.html` | Single-file UI, CSS design system (dark/light/high-contrast/UI-scale/reduce-motion), 3-pane desktop / 3-tab mobile workspace, deck state & dehydration, Dec 2026 Bracket/Game Changer auditing, role tagging, hypergeometric math, London Mulligan tester, URL/text/archive import & export, frame-0 session restore, and PWA update verifier. |
| `offline-engine.js` | Exposes `window.EDHLiteOffline` IIFE. Manages IndexedDB, background `card-data` sync (with direct Scryfall/Spellbook fallbacks and MTGO-set paper classic backfill), Scryfall-syntax recursive-descent query compiler & local search (`PAGE_SIZE = 175`), 112 instant `BUILTIN_COMBOS` + 40k+ Spellbook combo indexer, live deck combo checks, lazy step fetching, and topbar connection badge. |
| `sw.js` | Service Worker handling app-shell precaching, stale-while-revalidate shell updates (`SHELL_UPDATED` postMessage when `APP_SHELL_VERSION` increments), `SKIP_WAITING`, and Scryfall SVG/art caching. Never intercepts `*-slim.json`, `meta.json`, or `?_check=` probes. |
| `build-slim-cards.mjs` | Node 20 ESM data builder. Streams Scryfall `oracle_cards` + `default_cards` (swapping MTGO-only representative printings like VMA/ME1–ME4 to real paper printings & lowest paper USD prices) and custom character-streams `variants.json(.gz)` (>512 MB uncompressed) without exceeding V8's max string limit. Outputs to `./dist-data/`. |
| `.github/workflows/sync-cards.yml` | Runs daily at `06:17 UTC` (and via `workflow_dispatch` or `build-slim-cards.mjs` push). Skips rebuild if `schemaVersion === 4`, no new paper set released (`releasedSignature`), `combosCount >= 100`, and last sync `< 6.5` days ago (unless `FORCE_SYNC=true`). Force-pushes `./dist-data` to orphan branch `card-data`. |
| `manifest.json` | Standalone PWA manifest (`start_url: "./"`, dark slate theme colors, `icon.svg` + `icon-maskable.svg`). |
| `CNAME` | Custom domain binding (`edhlite.app`) for GitHub Pages. |
| `icon.svg`, `icon-maskable.svg` | App icons and offline card thumbnail/frame fallback graphic. |

---

## 3. Data Contracts & Bridge API

### `window.EDHLiteOffline` Bridge
`index.html` initializes `window.EDHLiteOffline.init(bridge)` passing state accessors and UI callbacks (`ui`, `els`, `appState`, `activeDeck`, `saveState`, `adoptWorkspaceFromIDB`, `onDatabaseHydrated`, `slimCard`, `isCommanderEligible`, `getGameChangerInfo`, `isMLDCard`, `runSearch`, `refreshAllViews`, etc.). Do not rename bridge methods without updating both files.

### Compact Schemas (`schemaVersion: 4`)
- **`cards-slim.json`**: `{ meta, cards }` where each card uses short keys: `i` (id), `n` (name), `m` (mana_cost), `v` (cmc, omitted if `0`), `t` (type_line), `o` (oracle_text), `c` (colors string), `d` (color_identity string), `p` (produced_mana string), `r` (1-char rarity, omitted if `'c'`), `s` (primary set), `ss` (comma-joined paper set codes, omitted if `=== s`), `sn` (set_name, omitted if matches `sets-slim.json`), `rd` (released_at), `er` (edhrec_rank), `pw`/`to`/`ly` (stats), `ar` (artist), `u` (USD number), `gc` (`1` if Scryfall game_changer), `ia`/`ig` (art/grid URIs with `https://cards.scryfall.io/` replaced by `~` and `?timestamp` stripped; omitted on standard single-face UUID cards where client synthesizes `~art|grid/front/{i[0]}/{i[1]}/{i}.webp`), `f` (faces array).
- **`combos-slim.json`**: `{ meta, cards: string[], features: string[], combos: [...] }`. Each combo is a compact tuple `[id, u, p, b4, pop, tc, m, rq]` (with trailing falsy slots trimmed; `v128+` also reads legacy `{id,u,p,...}` objects) referencing integer indices into `cards` (`u`) and `features` (`p`), `b4` (`1` if 2-card Bracket 4+ floor), `pop` (popularity), `tc` (total pieces, `0` when `=== u.length`), `m` (mana), and `rq` (extra templates). Prose steps (`d`, `pr`) are omitted and lazy-fetched from `backend.commanderspellbook.com/variants/<id>/` when `<details data-lazy-combo>` opens.
- **Share URLs (`#deck=z.<base64url>`)**: Raw deflate (`CompressionStream('deflate-raw')`) JSON payload `{ v:1, n, b, g, c, m, s, r, t, ig }` with `u.` uncompressed fallback.

---

## 4. Domain Rules (Commander & Brackets)

- **Commander Eligibility (`isCommanderEligible`)**: Legendary Creatures, Legendary Vehicles & Spacecraft with printed Power/Toughness (Edge of Eternities rule), cards with `"can be your commander"`, and Legendary Background Enchantments.
- **Partner Pairing (`canPairCommanders` / `getPartnerInfo`)**: Supports plain `Partner`, `Partner with <Name>`, `Partner — <Designator>`, `Friends forever`, `Choose a Background` + `Background`, and `Time Lord Doctor` (exact subtype) + `Doctor's companion`.
- **Singleton & Deck Size**: 100 cards total (1 Commander + 99 Main, or 2 Partner Commanders + 98 Main). Only Basic lands and oracle `"a deck can have any number / up to X cards named"` bypass singleton (`isUnlimitedCard`).
- **Dec 14, 2026 Commander Brackets & Game Changers (59 cards in `GAME_CHANGERS_RAW`)**:
  - **Categories**: Permanent Fast Mana (12), Disruption (17), Tutors (15), Resource Advantage (11), Combo Pieces (4).
  - **B1 / B2**: 0 Game Changers, 0 active 2-card combos, ≤1 extra-turn card (and not 1 extra-turn + ≥2 spell-recursion cards), 0 Mass Land Denial (`MLD_NAMES` + oracle regex).
  - **B3**: ≤3 Game Changers, **0 Permanent Fast Mana GCs**, 0 active 2-card combos, no repeated extra-turn intent, 0 MLD.
  - **B4**: ≤6 Game Changers, **≤3 Permanent Fast Mana GCs**, 2-card combos & extra turns allowed, 0 MLD.
  - **B5**: Unlimited GCs, Fast Mana, combos, and MLD.
  - Users can mark a 2-card combo as accidental (`deck.ignoredCombos`) so it doesn't force a B4 floor.
- **Stats & Mana Math**:
  - Two-pass land source counter (`computeDeckStats`): maps basic land subtypes actually present in the deck (basics, shocks, duals, triomes, MDFC back-face lands) so fetchlands credit virtual colors accurately; clamps `"commander's color identity"` lands (e.g. Command Tower) to the active Commander's identity.
  - Frank Karsten 99-card land formula: `31.42 + 3.13 * avgSpellMV - 0.28 * cheapRampOrDraw`.
  - Exact log-factorial hypergeometric probabilities (`LOG_FACT`, `hypergeomRange`) with multiplayer T1 draw (`103.5c`) and free first mulligan toggles.

---

## 5. Rules & Guardrails for Future Changes

1. **Lockstep Cache & Version Bumping (CRITICAL)**:
   - Update detection in `sw.js` and `verifyLiveUpdateReady()` in `index.html` regex-matches `const APP_SHELL_VERSION = 'v<N>'` from `index.html` and verifies deployed assets before showing the Refresh pill.
   - Whenever modifying **any** app-shell file (`index.html`, `offline-engine.js`, `manifest.json`, icons, `sw.js`), increment `<N>` in **all three places**:
     1. `const APP_SHELL_VERSION = 'v<N>'` in `index.html`
     2. `<strong id="appVersionLabel"...>App Build: v<N></strong>` in `index.html`
     3. `const SHELL_CACHE = 'edh-lite-shell-v<N>'` in `sw.js`
   - Whenever modifying `offline-engine.js`, **also** bump `?v=<M>` in **both**:
     1. `<script src="./offline-engine.js?v=<M>"></script>` in `index.html`
     2. `'./offline-engine.js?v=<M>'` in `SHELL_FILES` inside `sw.js`
   - Keep `?v=` query strings on `manifest.json` and `icon*.svg` synchronized across `index.html`, `manifest.json`, and `sw.js`.
   - **Always update "What's New" (`#changelogModal`)**: Whenever bumping `APP_SHELL_VERSION`, prepend a concise `<li><strong>v&lt;N&gt;:</strong> ...</li>` entry to `.changelog-list` inside `#changelogModal` in `index.html`.
2. **Never Bloat `main` or Add Build Steps**:
   - Never commit `dist-data/`, `node_modules/`, or `*-slim.json` to `main`. Generated data belongs exclusively on the force-overwritten orphan `card-data` branch.
   - Keep `build-slim-cards.mjs` zero-dependency (Node built-in modules only) and preserve the streaming char-by-char parser for `variants.json(.gz)` (never buffer the full 512 MB+ string in V8).
3. **Preserve Responsive 3-Pane / 3-Tab Layout & Mobile UX**:
   - **Desktop (`> 720px`)**: Locked `grid-template-columns: repeat(3, minmax(0, 1fr))` — Pane 1 (Search & draggable/collapsible Filter Blind; never auto-tucks on desktop scroll), Pane 2 (Decklist + Command Zone + collapsible Sideboard tray), Pane 3 (`#pane3Col` with Card Viewer + optional lower-half Sample Hand dock, OR toggled `#statsPane`).
   - **Mobile (`<= 720px`)**: 3-tab switcher (`Search` | `Deck` | `Stats`), `font-size: 16px` on `<input>`/`<textarea>` (prevents iOS focus auto-zoom), Card Viewer & Sample Hand as modals, smooth downward-scroll Filter Blind auto-tuck, and `setupMobileBackGuard()` `popstate` stack.
4. **Preserve Frame-0 Boot & Zero-Flicker Art**:
   - Do not block initial render on IndexedDB or network. Synchronous `localStorage` state + `SESSION_KEY` preview must paint on frame 0; `offline-engine.js` loads cards first and defers combo indexing to `requestIdleCallback`.
   - In Card Viewer, never flash the `"Offline Card Frame"` fallback while `navigator.onLine` is true—use `BLANK_CARD_SVG` pulse until off-thread `Image.decode()` finishes.
5. **Security, Sanitization & API Etiquette**:
   - Always escape interpolated strings with `esc()` before `innerHTML`, or build DOM nodes directly.
   - Use `Object.create(null)` and `FORBIDDEN_PROTO_KEYS` (`__proto__`, `constructor`, `prototype`) on user/imported role maps.
   - Validate card and deck names through `isSafeCardNameSyntax` / `sanitizeDeckName` (blocks control chars, HTML, `#`, and spreadsheet formula prefixes `= + - @`).
   - Validate external URLs via `safeHttpUrl` (restrict card images to `scryfall.io`/`scryfall.com` over HTTPS); keep private/loopback IP blocking in `fetchDeckFromUrl` and the 512 KB decompression cap in `decodeDeckShareToken`.
   - Route all direct browser Scryfall API calls through `scryfallFetch` (enforces ≥550ms spacing and handles HTTP 429).
