# EDH Lite

**Offline-first, zero-dependency Magic: The Gathering Commander (EDH) deck builder.**

Live app: **[https://edhlite.app](https://edhlite.app)**

EDH Lite is a fast, local-browser brewing dashboard and companion to Moxfield, Archidekt, and ManaBox. No account, no login, no bundler, and works offline on desktop and mobile after your first load.

## Key Features

- **Offline-First PWA**: Cached card index, combo database, app shell, mana symbols, and recently viewed card art via IndexedDB and Service Worker.
- **Scryfall-Syntax Local Search**: Instant recursive-descent filtering across the Commander card pool.
- **Command Zone & Partner Rules**: Supports standard commanders, Partner / Partner with / Friends forever / Choose a Background / Time Lord Doctor + Doctor's companion, Vehicles & Spacecraft with printed P/T, and Rulebreaker (CR 903.5e) commanders.
- **Dec. 2026 Brackets & Game Changers**: Audits all 59 Game Changers (including Permanent Fast Mana rules), Mass Land Denial, extra-turn density, and 2-card combos (with accidental-combo ignore toggles).
- **Offline Combo Finder**: Built-in + Commander Spellbook combo indexing with live deck checks and 1-card-away suggestions; prose steps lazy-load on demand.
- **Land-Sculptor & Cut Aid**: Frank Karsten land formula, pip-aware color source counting (including fetchland virtual colors and MDFC back-face lands), budget-aware mana base builder, and Cut Aid ranking with selected candidates pinned to the top.
- **Stats & Sample Hands**: Hypergeometric draw odds, role tagging (with automatic detection and per-deck/global overrides), and London Mulligan tester.
- **Import, Export & Share**: Import URLs, text lists, or CSVs (with automatic typo healing) from Moxfield, Archidekt, ManaBox, TappedOut, Deckstats, MTGGoldfish, and EDHREC. Export text, backups, mass-entry lists, compact `#deck=z.…` share URLs, and **Deck Card Studio** PNGs.

## Architecture

- **Frontend (`main`)**: Pure vanilla HTML, CSS, and JavaScript (`index.html`, `offline-engine.js`, `sw.js`, `manifest.json`, SVG icons) — zero build step and zero runtime dependencies.
- **Card Data (`card-data` orphan branch)**: A scheduled GitHub Action runs `build-slim-cards.mjs` (Node 20 stdlib only) to compact Scryfall bulk data and Commander Spellbook combos into slim JSON files.
- **Storage**: IndexedDB (`edh_lite_offline_db`) for bulk data and unlimited deck storage, `localStorage` for instant frame-0 boot, and Cache Storage for the app shell and art.
- **Import Proxy (`cloudflare-worker/`)**: Optional Cloudflare Worker used to fetch decklists from supported external sites.

## Local Development

Serve the repository root with any static HTTP server (Service Workers require `http://localhost` or HTTPS):

```bash
python -m http.server 8080
```

Then open `http://localhost:8080`.

## Disclaimer

EDH Lite is unofficial Fan Content permitted under the Wizards of the Coast Fan Content Policy. Not approved/endorsed by Wizards. Portions of the materials used are property of Wizards of the Coast. ©Wizards of the Coast LLC. Card data powered by Scryfall. Card prices provided by TCGplayer (via Scryfall), Card Kingdom, Mana Pool, and Cardmarket. Combo data powered by Commander Spellbook. Not affiliated with or endorsed by Scryfall, TCGplayer, Card Kingdom, Mana Pool, Cardmarket, or Commander Spellbook.
