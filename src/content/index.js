// index.js — content script entry + controller.
//
// Wires the sidebar UI to the scanner, the filter engine, and (via the service
// worker) the Claude API. One instance per page; toggled by the toolbar icon
// or Cmd/Ctrl+Shift+F.

import { Sidebar } from './sidebar.js';
import { quickScan, currentItems, buildSample, clearItemTags } from './scanner.js';
import { applyFilters, resetFilters } from './filter-engine.js';
import { FilterState } from '../models/filter-state.js';
import { sanitizeSchema } from '../models/filter-schema.js';
import { config } from '../config.js';

// Chrome reloads the extension out from under any tabs that still have the old
// content script attached, leaving `chrome.runtime` referenced but inert. Any
// message call then throws "Extension context invalidated." Centralize the
// runtime check so the rest of the controller can stay clean.
function runtimeAlive() {
  try {
    return Boolean(chrome.runtime && chrome.runtime.id);
  } catch {
    return false;
  }
}

async function safeSendMessage(payload) {
  if (!runtimeAlive()) return null;
  try {
    return await chrome.runtime.sendMessage(payload);
  } catch (err) {
    if (/context invalidated/i.test(String(err && err.message))) return null;
    throw err;
  }
}

class SiftController {
  constructor() {
    this.state = new FilterState();
    this.schema = null;
    this.sidebar = new Sidebar({
      onFilterChange: () => this.apply(),
      onReset: () => this.reset(),
      onNLSearch: (q) => this.nlSearch(q),
      onRescan: () => this.scan({ force: true }),
    });
    this._injectPageStyles();
    this._watchNavigation();
  }

  _injectPageStyles() {
    if (document.getElementById('sift-page-style')) return;
    const s = document.createElement('style');
    s.id = 'sift-page-style';
    s.textContent =
      '.sift-fading{opacity:0!important;transition:opacity 150ms ease!important;}.sift-hidden{display:none!important;}';
    (document.head || document.documentElement).appendChild(s);
  }

  toggle() {
    if (!this.sidebar.isOpen() && !this.schema) {
      this.scan();
    }
    this.sidebar.toggle();
  }

  // Single LLM-driven scan. Heuristics run first to detect items + provide a
  // fallback schema if the API is unreachable; Claude then proposes the real
  // filter set tailored to this site.
  async scan({ force = false } = {}) {
    this.sidebar.showError(null);
    if (!force && this.schema) return;

    const { schema: fallback, sample } = quickScan();
    if (!fallback || fallback.attributes.length === 0) {
      this.schema = null;
      this.sidebar.showEmpty();
      return;
    }

    this.state.clear();
    this.sidebar.showLoading();

    try {
      const llmSchema = await this._llmScan(fallback, sample);
      this.schema = llmSchema || fallback;
    } catch (err) {
      this.sidebar.showError(`scan failed: ${err.message || err} — using local filters`);
      this.schema = fallback;
    }

    this.sidebar.render(this.schema, this.state);
    this.apply();
  }

  async _llmScan(fallbackSchema, sample) {
    const res = await safeSendMessage({
      type: 'llmScan',
      payload: { sample, hostname: location.hostname },
    });
    if (!res) {
      this.sidebar.showError('extension not connected — reload tab');
      return null;
    }
    if (!res.ok) {
      this.sidebar.showError(`scan failed: ${res.error || 'unknown'} — using local filters`);
      return null;
    }
    if (!Array.isArray(res.attributes) || !res.attributes.length) {
      this.sidebar.showError('Claude returned no filters — using local filters');
      return null;
    }

    // Cache lowercase item texts so we can validate every chip value against
    // what's actually on the page.
    const itemLowerTexts = [...document.querySelectorAll(fallbackSchema.itemSelector)]
      .map((el) => (el.textContent || '').toLowerCase());
    const wordMatchCount = (needle) => {
      const escaped = String(needle).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
      const re = new RegExp(`\\b${escaped}\\b`, 'i');
      let n = 0;
      for (const t of itemLowerTexts) if (re.test(t)) n++;
      return n;
    };

    const cleaned = [];
    for (const a of res.attributes) {
      if (!a || typeof a.name !== 'string') continue;
      if (a.type === 'category' && Array.isArray(a.values) && a.values.length) {
        // Drop any value the LLM proposed that doesn't actually appear in items.
        const validValues = a.values.filter((v) => wordMatchCount(v) > 0);
        if (validValues.length < 2) continue; // useless filter — skip
        cleaned.push({
          name: a.name,
          type: 'category',
          extractor: 'regex',
          pattern: '',
          values: validValues.slice(0, 30),
        });
      } else if (a.type === 'range' && typeof a.min === 'number' && typeof a.max === 'number' && a.min !== a.max) {
        cleaned.push({
          name: a.name,
          type: 'range',
          extractor: a.extractor || 'price',
          min: a.min,
          max: a.max,
        });
      } else if (a.type === 'date') {
        cleaned.push({ name: a.name, type: 'date', extractor: a.extractor || 'date' });
      }
    }
    if (!cleaned.length) return null;
    this.sidebar.showSuccess(`${cleaned.length} smart filters from Claude`);
    return {
      itemSelector: fallbackSchema.itemSelector,
      totalCount: fallbackSchema.totalCount,
      truncated: fallbackSchema.truncated,
      attributes: cleaned.slice(0, config.MAX_FILTER_ATTRIBUTES),
    };
  }

  async nlSearch(query) {
    if (!query.trim() || !this.schema) return;
    this.sidebar.showError(null);
    this.sidebar.setSearchBusy(true);
    try {
      const res = await safeSendMessage({
        type: 'nlSearch',
        payload: { query, attributes: this.schema.attributes },
      });
      if (!res || !res.ok || !Array.isArray(res.filters)) {
        throw new Error('bad response');
      }
      this._applyNLFilters(res.filters);
    } catch (err) {
      this.sidebar.showError('could not parse that query');
    } finally {
      this.sidebar.setSearchBusy(false);
    }
  }

  _applyNLFilters(filters) {
    this.state.clear();
    for (const f of filters) {
      const attr = this.schema.attributes.find((a) => a.name === f.attribute);
      if (!attr) continue;
      if (attr.type === 'category' && Array.isArray(f.values)) {
        // Map requested values onto real schema values (case-insensitive).
        const matched = f.values
          .map((v) => attr.values.find((real) => real.toLowerCase().includes(String(v).toLowerCase())))
          .filter(Boolean);
        this.state.setCategory(attr.name, matched);
      } else if (attr.type === 'range') {
        this.state.setRange(
          attr.name,
          typeof f.min === 'number' ? f.min : attr.min,
          typeof f.max === 'number' ? f.max : attr.max
        );
      } else if (attr.type === 'text' && typeof f.query === 'string') {
        this.state.setText(attr.name, f.query);
      }
    }
    this.sidebar.render(this.schema, this.state);
    this.apply();
  }

  apply() {
    if (!this.schema) return;
    const { visible, total } = applyFilters(this.schema, this.state);
    this.sidebar.setCount(visible, total);
    safeSendMessage({ type: 'badge', text: total ? `${visible}` : '' });
  }

  reset() {
    this.state.clear();
    if (this.schema) {
      resetFilters(this.schema);
      this.sidebar.render(this.schema, this.state);
      this.apply();
    }
  }

  // SPA navigation: clear filters + offer a fresh scan when the URL changes.
  _watchNavigation() {
    const onNav = () => {
      if (this.schema) resetFilters(this.schema);
      clearItemTags();
      this.schema = null;
      this.state.clear();
      if (this.sidebar.isOpen()) this.scan();
    };
    let last = location.href;
    const check = () => {
      if (location.href !== last) {
        last = location.href;
        onNav();
      }
    };
    window.addEventListener('popstate', check);
    for (const m of ['pushState', 'replaceState']) {
      const orig = history[m];
      history[m] = function (...args) {
        const r = orig.apply(this, args);
        window.dispatchEvent(new Event('sift:navigate'));
        return r;
      };
    }
    window.addEventListener('sift:navigate', check);

    // In-page content swap (pagination via AJAX, infinite scroll) — many
    // stores swap product grids without changing the URL. Watch the document
    // for major item-count changes and re-scan when the page is clearly new.
    let lastItemCount = 0;
    let scheduled = false;
    const debouncedCheck = () => {
      if (scheduled || !this.sidebar.isOpen()) return;
      scheduled = true;
      setTimeout(() => {
        scheduled = false;
        if (!this.schema) return;
        const currentCount = document.querySelectorAll(this.schema.itemSelector).length;
        const baseline = lastItemCount || this.schema.totalCount || 0;
        // Reset only when the item set has materially changed — e.g. user
        // navigated to a new product grid. >40% delta is the heuristic.
        if (baseline > 0 && Math.abs(currentCount - baseline) / baseline > 0.4) {
          lastItemCount = 0;
          onNav();
        } else {
          lastItemCount = currentCount;
        }
      }, 800);
    };
    new MutationObserver(debouncedCheck).observe(document.body, {
      childList: true, subtree: true,
    });
  }
}

const controller = new SiftController();

if (runtimeAlive()) {
  chrome.runtime.onMessage.addListener((msg) => {
    if (msg && msg.type === 'toggle') controller.toggle();
  });
}
