# Sift

A Chrome extension that gives any webpage a smarter filter UI than the site's
own. Click the toolbar icon, Sift reads the page, sends a sample of items to
Claude, and slides in a frosted-glass sidebar with 5–8 filters tailored to that
page — brand, item type, fit, color, price, rating, whatever fits.

Non-matching items fade out in place. Nothing about the filter set is hardcoded
per site.

<!-- Record a ~10s screen capture of Sift filtering a real site (Amazon,
Gymshark, YoungLA), export as GIF, save to docs/demo.gif, and uncomment: -->
<!-- ![Sift filtering a live product page](docs/demo.gif) -->

<p align="center">
  <sub>demo GIF coming soon — replace this line with an image once recorded</sub>
</p>

## How it works

1. The content script finds the page's item group (product grid, job listings,
   post list) using semantic `data-*` attributes first, then class signatures.
2. A sample of item text goes to the Claude API.
3. Claude proposes a filter schema tailored to the page's domain, using the
   exact words the page uses (so "sweats" not "sweatpants").
4. The sidebar renders those filters. Chip counts, range sliders, and a
   natural-language search bar all wire up to the same schema.
5. If the API is unreachable, a heuristic fallback produces a rougher filter
   set from local pattern-matching so the extension still works.

The natural-language search bar takes queries like "under $50 relaxed fit" and
Claude translates them into structured filter selections.

## Setup

```bash
git clone <your-fork-url> sift
cd sift
npm install
cp src/config.example.js src/config.js
# open src/config.js and paste your Anthropic API key
npm run build
```

`src/config.js` is gitignored — it's where your key lives. Never commit it.

Get a key at https://console.anthropic.com/. Sift defaults to
`claude-haiku-4-5-20251001` (fast, cheap). Switch to `claude-sonnet-4-6` in
config for higher quality at ~5× cost.

## Load in Chrome

1. Open `chrome://extensions`
2. Toggle **Developer mode** on (top right)
3. **Load unpacked** → select the `dist/` folder from this repo
4. Pin the Sift icon. Click it (or press `Cmd/Ctrl+Shift+F`) on any
   content-heavy page.

`npm run dev` runs Vite with HMR while you iterate — still load `dist/` at
`chrome://extensions`, click the reload arrow on Sift's card after a rebuild.

## Architecture

```
manifest.json                MV3 — content script + service worker
src/
  config.example.js          template — copy to config.js and add your key
  content/
    index.js                 controller — wires UI ↔ scanner ↔ engine ↔ API
    sidebar.js               frosted-glass sidebar in a Shadow DOM
    scanner.js               DOM heuristic engine + value parsing
    filter-engine.js         applies/removes filters on page elements
    extractors.js            content-pattern extractors (fallback)
    styles.css               sidebar styles (injected into the Shadow DOM)
  background/
    service-worker.js        Claude API calls, icon + command handling,
                             declarativeNetRequest rule to strip Origin
  models/
    filter-schema.js         schema shape + validation
    filter-state.js          active filter state
scripts/
  generate-icons.js          dependency-free PNG icon generator
  test-scanner.mjs           scanner smoke test against synthetic DOM
```

## Scope

Chrome only, personal use. Hides / shows elements — never modifies page
content, never scrapes, never sends anything anywhere except to Anthropic. Not
published to the Chrome Web Store.

## License

MIT.
