# Slab Toolkit

Reads graded cert numbers on eBay (`PSA`, `CGC`, `TAG`, `ACE`), highlights listings in your target PSA cert range, shows on-click market insights & recent sales, and overlays draggable front/back centering guides on PSA cert pages.

Most sellers never type the cert number into the listing, but it is printed as a barcode or QR code on the slab label in the photo. This script fetches each listing's full-size photo, decodes the barcode off-thread, and puts a badge on the listing:

| Badge | Meaning |
|---|---|
| **PSA: 172444951** (green badge; optional green card border) | Cert is inside your PSA range |
| **Out of range: 105298234** (dimmed card) | PSA cert found, but outside your range |
| **PSA: 144635724** (blue badge; optional blue card border) | Cert found, no PSA range set |
| **TAG: L9508027** / **CGC: …** / **ACE: …** | Cert decoded from an enabled non-PSA grader |
| **No cert in photo · tap to check listing** (dimmed card) | Main photo had no readable barcode; tap to queue a listing-page check |
| **No cert found** (dimmed card) | Not found in listing details or additional photos |

Tap the cert number on any badge to open the grader's verification page (PSA links go straight to `/cert/<cert>/psa`).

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

1. Open an eBay search, Watchlist, or listing page (for example `pokemon psa 9`).
2. Tap the **PSA Certs** button in the bottom-right corner to toggle graders (`PSA`, `TAG`, `CGC`, `ACE`), set **PSA from / PSA to** (leave one side open for `<` or `>`, or leave both blank to show all certs), or adjust filters, badge size, and optional card border size.
3. Badges fill in as you scroll. Results are cached locally so revisiting a search doesn't re-download photos. If eBay ever triggers a verification check during deep listing checks, those background checks pause for that page—open any listing normally and reload.

## Features

- **Multi-Grader eBay Scanning (Search, Watchlist & `/itm/*`)**
  - Runs on `www.ebay.com` search/browse (`/sch/`, `/b/`), Watchlist (`/mye/myebay/watchlist*`, `/mye/myebay/v2/watchlist*`, `/myb/WatchList*`), and listing pages (`/itm/*`).
  - Extracts `PSA` (Code 128, ITF, QR), `CGC`, `TAG`, and `ACE` certs using [zxing-wasm](https://github.com/Sec-ant/zxing-wasm) (`v3.1.8`, SHA-256 verified and cached in IndexedDB).
  - Runs pixel preprocessing and barcode decoding in a persistent Blob Web Worker off the main thread, with automatic main-thread fallback if page CSP blocks workers.
  - Re-verifies narrow or low-scanline 1D PSA barcodes at 2×/3× Lanczos resolution to eliminate Code 128-C checksum collisions, and politely queues listing-page checks (item specifics + up to 5 extra gallery photos) when the main thumbnail has no readable barcode.
- **Filters, Links & Mobile UX**
  - **PSA from / PSA to** cert range filtering, per-grader pill toggles, **English Only** title filter, **Hide viewed** (cross-tab synced dimming), and **Badge size** / **Border size** sliders (card border defaults to `0px` / off).
  - Direct `psacard.com/cert/<cert>/psa` links bypass PSA's `/departments` disambiguation page.
  - Mobile touch reveal: tap or long-press dimmed cards to temporarily reveal them.
- **Market Insights Popover (`$`)**
  - Click the `$` button on a badge for eBay Price Guide PSA 10 / 9 / 8 values, population counts, and expandable per-grade recent sales drawers.
  - Includes a 1-click **Card Ladder** deep link that auto-navigates Card Ladder Pro (`app.cardladder.com`) straight to the card's full-page Population Report, falling back to a `?q=` query search when no single cert is available.
- **PSA Cert Page Centering (`psacard.com/cert/*`)**
  - Replaces CloudFront slab thumbnails with full-resolution scans so inline and lightbox views match 1:1.
  - Overlays axis-aligned (0°) front & back centering guides (back hidden by default, toggleable via **Show/Hide**) with draggable outer/inner lines, live `L/R` & `T/B` centering percentages, estimated PSA centering grade, and **Reset**.
  - Centered zoom loupe on hover/drag for both front and back, synced inline/lightbox guide coordinates, and a `/departments` page guard.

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

### Workflow (Node 22+)

```bash
npm install             # installs esbuild devDependency only (zero runtime dependencies)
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
