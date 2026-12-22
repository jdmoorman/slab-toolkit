# Slab Toolkit

Reads slab cert numbers on eBay. Tap/click one to open the grader's page. Currently PSA, CGC, TAG, and ACE are supported.

![Slab Toolkit demo](assets/demo.svg)

## Install

The userscript bundle lives at:
[slab-toolkit.user.js](https://raw.githubusercontent.com/jdmoorman/slab-toolkit/main/slab-toolkit.user.js)

### Desktop: Chrome / Firefox + Tampermonkey or Violentmonkey

1. Install [Tampermonkey](https://chromewebstore.google.com/detail/tampermonkey/dhdgffkkebhmkfjojejmpbldmpobfkfo) (or [Violentmonkey](https://violentmonkey.github.io/get-it/)).
2. In Chrome with Tampermonkey, open `chrome://extensions`, open **Details** for Tampermonkey, and enable **Allow User Scripts** (older Chrome versions use the **Developer mode** toggle in the top-right corner).
3. Open the script link above and click **Install**.

### iPhone: Safari + Userscripts (free)

1. Install **Userscripts** (by Justin Wasack) from the App Store and open it once to pick a scripts folder (the default is fine).
2. Enable it under **Settings → Apps → Safari → Extensions → Userscripts** → On, and set **www.ebay.com** (or All Websites) to **Allow**.
3. In Safari, open the script link above, tap the **puzzle-piece / aA** button in the address bar → **Userscripts**, and tap **Install**.
4. Browse eBay **in Safari** (the native eBay app cannot run userscripts).

## Features

- **Market Insights (`$`)**: Click `$` on any badge for eBay Price Guide PSA 10 / 9 / 8 values, population counts, and expandable per-grade recent sales drawers.
- **PSA Cert Page (`psacard.com/cert/*`)**: Hover over slab images for a centered zoom loupe by default. Enable **PSA centering guides** in settings for draggable centering guides that calculate `L/R` & `T/B` percentages and show the approximate PSA centering grade.

## Development, Building & Testing

`src/` is the source of truth. The root [`slab-toolkit.user.js`](slab-toolkit.user.js) file is the committed `esbuild` bundle—keep it committed in sync with `src/` so raw GitHub install and `@downloadURL` / `@updateURL` auto-update URLs keep working.

### Source layout

| Directory | Responsibility |
|---|---|
| `src/` | Entry router (`index.js`), userscript metadata (`meta.txt`), config, flags, network, and storage |
| `src/barcode/` | Multi-grader barcode/QR pipelines and persistent Blob Web Worker decoder host |
| `src/image/` | Pure-JS pixel kernels (Lanczos-3 resample, unsharp, label detection, quiet-zone crop) |
| `src/ebay/` | eBay search, Watchlist, and `/itm/*` scanners, badges, and settings panel |
| `src/market/` | On-click eBay Price Guide, population report, and recent sales popover |
| `src/centering/` | Pure-JS front & back slab/card border detection and centering analysis |
| `src/psa/` | PSA cert page full-res upgrade, hover zoom loupe, and optional centering overlays |
| `src/cardladder/` | Card Ladder Population Report auto-navigation and experimental batch scanners |
| `src/scanner/` | Experimental multi-slab camera/video scanner modules (feature-flagged) |
| `src/ui/` | Trusted-Types-safe DOM/SVG builders and injected CSS |
| `scripts/` | `esbuild` bundler (`build.mjs`) and README demo generator (`generate-demo.mjs`) |
| `test/` | Built-in `node:test` unit and offline WASM decoding test suite |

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
