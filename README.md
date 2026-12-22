# Slab Toolkit

Reads graded cert numbers on eBay (`PSA`, `CGC`, `TAG`, `ACE`), highlights listings in your target PSA cert range, shows on-click market insights & recent sales, and overlays draggable front/back centering guides on PSA cert pages.

![Slab Toolkit demo](assets/demo.svg)

Tap any decoded cert number to open the grader's verification page directly (`psacard.com/cert/<cert>/psa` for PSA); `TAG`, `CGC`, and `ACE` pills can be enabled alongside `PSA`.

## Install

The userscript bundle lives at:
[slab-toolkit.user.js](https://raw.githubusercontent.com/jdmoorman/slab-toolkit/main/slab-toolkit.user.js)
(the GitHub repository must be **public** for raw install and auto-update links to work).

### Desktop: Chrome / Firefox + Tampermonkey or Violentmonkey

1. Install [Tampermonkey](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) (or [Violentmonkey](https://violentmonkey.github.io/get-it/)).
2. In Chrome with Tampermonkey, open `chrome://extensions`, open **Details** for Tampermonkey, and enable **Allow User Scripts** (older Chrome versions use the **Developer mode** toggle in the top-right corner).
3. Open the script link above and click **Install**.

### iPhone: Safari + Userscripts (free)

1. Install **Userscripts** (by Justin Wasack) from the App Store and open it once to pick a scripts folder (the default is fine).
2. Enable it under **Settings → Apps → Safari → Extensions → Userscripts** → On, and set **www.ebay.com** (or All Websites) to **Allow**.
3. In Safari, open the script link above, tap the **puzzle-piece / aA** button in the address bar → **Userscripts**, and tap **Install**.
4. Browse eBay **in Safari** (the native eBay app cannot run userscripts).

## Use

1. Open an eBay search, Watchlist, or listing page (for example `pokemon psa 9`) and tap **PSA Certs** in the bottom-right corner to configure graders, filters, or sizing.
2. Badges fill in as you scroll and are cached locally so revisiting a search doesn't re-download photos. If eBay triggers a verification check during listing-page checks, background checks pause—open any listing normally and reload.

## Features

- **Multi-Grader eBay Scanning (Search, Watchlist & `/itm/*`)**
  - Runs on `www.ebay.com` search/browse (`/sch/`, `/b/`), Watchlist (`/mye/myebay/watchlist*`, `/mye/myebay/v2/watchlist*`, `/myb/WatchList*`), and listing pages (`/itm/*`).
  - Extracts `PSA` (Code 128, ITF, QR), `CGC`, `TAG`, and `ACE` certs off-thread in a Blob Web Worker using [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (`v3.1.8`, SHA-256 verified and cached in IndexedDB), with automatic main-thread fallback.
  - Re-verifies narrow 1D PSA barcodes at 2×/3× Lanczos resolution to eliminate Code 128-C checksum collisions, and checks listing details + up to 5 extra gallery photos when a thumbnail has no readable barcode.
- **Filters, Links & Mobile UX**
  - **PSA from / PSA to** range filtering (shown when `PSA` is enabled), **English Only** title filter, **Hide viewed** cross-tab dimming, and **Badge size** / optional **Border size** (`0px` off by default) sliders.
  - Direct `psacard.com/cert/<cert>/psa` links bypass PSA's `/departments` disambiguation page; tap or long-press dimmed cards on mobile to reveal them.
- **Market Insights Popover (`$`)**
  - Click `$` on any badge for eBay Price Guide PSA 10 / 9 / 8 values, population counts, and expandable per-grade recent sales drawers.
  - Includes a 1-click **Card Ladder** deep link that auto-navigates Card Ladder Pro (`app.cardladder.com`) straight to the card's Population Report (or `?q=` search when no single cert is available).
- **PSA Cert Page Centering (`psacard.com/cert/*`)**
  - Replaces CloudFront slab thumbnails with full-resolution scans so inline and lightbox views match 1:1.
  - Overlays axis-aligned (0°) front & back centering guides (back hidden by default, toggleable via **Show/Hide**) with draggable outer/inner lines, live `L/R` & `T/B` percentages, estimated PSA centering grade, centered zoom loupe, synced inline/lightbox coordinates, and **Reset**.

## Development, Building & Testing

`src/` is the source of truth. The root [`slab-toolkit.user.js`](slab-toolkit.user.js) file is the committed `esbuild` bundle—keep it committed in sync with `src/` so raw GitHub install and `@downloadURL` / `@updateURL` auto-update URLs keep working.

### Source layout

| Path | Responsibility |
|---|---|
| `src/meta.txt` | Userscript metadata block (`@match`, `@grant`, `@connect`, `@require`, update URLs) |
| `src/index.js` | Page router (eBay Search/Watchlist, `/itm/*`, PSA cert pages, Card Ladder) |
| `src/features.js` | Compile-time feature flags (`__FEATURE_CL_*__`, stripped from production builds via DCE) |
| `src/config.js` | Constants, grader definitions, cert/URL parsers, and Card Ladder URL builders |
| `src/network.js` | `GM.xmlHttpRequest` / `fetchWithTimeout` wrappers, buffer helpers, and SHA-256 checks |
| `src/storage.js` | `GM`/`localStorage` persistence, IndexedDB decoder cache, queues, and shared runtime state |
| `src/ui/dom.js` | Trusted-Types-safe DOM/SVG helpers (`el`, `svgEl`) and injected CSS |
| `src/image/kernels.js` | Pure-JS pixel kernels (Lanczos-3 resample, 1D/2D unsharp, label detection, quiet-zone crop) |
| `src/barcode/pipeline.js` | Per-grader barcode/QR scan pipeline (`PSA`, `CGC`, `TAG`, `ACE`) with 2×/3× Lanczos re-verification |
| `src/barcode/worker.js` | Persistent Blob Web Worker host + automatic main-thread fallback |
| `src/ebay/dom.js` | eBay card discovery, title/item-specifics grader & cert parsing, and gallery image extraction |
| `src/ebay/ui.js` | Listing badges, floating `PSA Certs` panel, appearance scaling, and mobile touch reveal |
| `src/ebay/scanner.js` | Viewport-aware search & Watchlist scanner, deep-scan queue, and cross-tab viewed sync |
| `src/ebay/item-page.js` | Single-listing (`/itm/*`) cert scanner and badge injection |
| `src/market/api.js` | eBay Price Guide, population report, and per-grade recent sales API client |
| `src/market/popover.js` | Market Insights popover, expandable recent-sale drawers, and Card Ladder links |
| `src/cardladder/page.js` | Card Ladder Pro auto-navigation to full-page Population Report |
| `src/cardladder/collection-scanner.js` | Experimental Card Ladder `/collection` Cert CSV batch slab scanner (feature-flagged) |
| `src/cardladder/quick-comps-scanner.js` | Experimental Card Ladder `/sales-history` Quick Comps slab scanner (feature-flagged) |
| `src/scanner/*` | Experimental Shadow DOM multi-slab camera/video scanner modules (feature-flagged) |
| `src/centering/engine.js` | Pure-JS front & back slab/card border detection and centering analysis |
| `src/psa/cert-page.js` | PSA cert page full-res upgrade, inline/lightbox centering overlays, and zoom loupe |
| `scripts/build.mjs` | `esbuild` IIFE bundler (`src/` + `src/meta.txt` → `slab-toolkit.user.js`) and `--check` guard |
| `scripts/generate-demo.mjs` | Reproducible generator for the [`assets/demo.svg`](assets/demo.svg) README animation |

### Workflow (Node 22+)

```bash
npm install             # installs build & test devDependencies (esbuild, zxing-wasm); zero runtime dependencies
npm run build           # rebuilds slab-toolkit.user.js from src/
npm run build:check     # verifies committed bundle matches src/
npm run build:experimental # builds gitignored dist/slab-toolkit.experimental.user.js with scanner flags enabled
npm test                # runs the built-in node:test suite under test/
npm run verify          # runs build:check, node --check slab-toolkit.user.js, and npm test
```

`@version` is synced automatically from `package.json` on build—bump the version in `package.json` and run `npm run build` so userscript managers pull auto-updates. Experimental builds enable the Card Ladder slab scanner features into `dist/slab-toolkit.experimental.user.js` (with `@name` set to `Slab Toolkit (Experimental)` and auto-update URLs stripped), while production `slab-toolkit.user.js` dead-code-eliminates all experimental scanner modules.

### Architecture constraints

- **Pure browser JS, zero runtime dependencies**: `esbuild` is a build-time `devDependency` only; the only external runtime artifact is the SHA-256-verified `zxing-wasm` decoder cached in IndexedDB.
- **Trusted Types safe**: all UI nodes are built via `el()` and `svgEl()` without `innerHTML` or unsafe HTML sinks.
- **`scratch/` (gitignored)**: holds local browser test harnesses and saved page fixtures.

## Third-Party Attributions

- Pokémon, Pokémon TCG card names, and card artwork shown in the demo animation are the property of The Pokémon Company International, Nintendo, Creatures Inc., and GAME FREAK Inc.
- Slab Toolkit is an independent, unofficial project and is not affiliated with or endorsed by The Pokémon Company, Nintendo, Creatures Inc., GAME FREAK Inc., eBay, PSA, CGC, BGS, SGC, TAG, ACE, or Card Ladder.
- Barcode decoding is powered by [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (MIT) and icons are adapted from [Lucide](https://lucide.dev) (ISC); see [`THIRD_PARTY_LICENSES`](THIRD_PARTY_LICENSES).
