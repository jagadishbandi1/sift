// sidebar.js — the frosted glass UI, rendered inside a Shadow DOM.
//
// Pure rendering + event wiring. It holds no scan logic; the controller
// (index.js) passes a schema and a FilterState and supplies callbacks.

import styles from './styles.css?inline';
import { getExtractedValue, formatRangeValue } from './extractors.js';
import { getItemText } from './scanner.js';

const ICONS = {
  filter:
    '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 4h18l-7 8v6l-4 2v-8z"/></svg>',
  search:
    '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/></svg>',
  rescan:
    '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M21 12a9 9 0 1 1-2.6-6.4M21 4v5h-5"/></svg>',
  close:
    '<svg viewBox="0 0 24 24" fill="none" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M6 6l12 12M18 6 6 18"/></svg>',
};

const DATE_WINDOWS = [
  { label: 'today', ms: 864e5 },
  { label: 'this week', ms: 6048e5 },
  { label: 'this month', ms: 2592e6 },
];

function formatNum(n, attr) {
  return formatRangeValue(attr.extractor, n);
}

export class Sidebar {
  constructor(callbacks) {
    this.cb = callbacks; // { onFilterChange, onReset, onNLSearch, onRescan }
    this.schema = null;
    this.state = null;
    this._build();
  }

  _build() {
    this.host = document.createElement('div');
    this.host.id = 'sift-host';
    this.shadow = this.host.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = styles;
    this.shadow.appendChild(style);

    this.root = document.createElement('div');
    this.root.className = 'sift-root';
    this.root.innerHTML = `
      <div class="sift-header">
        <div class="sift-logo">${ICONS.filter}</div>
        <span class="sift-title">Sift</span>
        <span class="sift-count"></span>
        <button class="sift-rescan" title="re-scan page">${ICONS.rescan}</button>
        <button class="sift-close" title="close (Cmd+Shift+F)">${ICONS.close}</button>
      </div>
      <div class="sift-search">
        ${ICONS.search}
        <input type="text" placeholder="describe what to keep" />
      </div>
      <div class="sift-error" hidden></div>
      <div class="sift-divider"></div>
      <div class="sift-body"></div>
      <div class="sift-footer">
        <button class="sift-reset">reset all</button>
        <span class="sift-shortcut">${navigator.platform.includes('Mac') ? 'cmd' : 'ctrl'}+shift+f</span>
      </div>
    `;
    this.shadow.appendChild(this.root);

    this.els = {
      count: this.root.querySelector('.sift-count'),
      body: this.root.querySelector('.sift-body'),
      error: this.root.querySelector('.sift-error'),
      search: this.root.querySelector('.sift-search input'),
    };

    this.root.querySelector('.sift-rescan').addEventListener('click', () => this.cb.onRescan());
    this.root.querySelector('.sift-close').addEventListener('click', () => this.close());
    this.root.querySelector('.sift-reset').addEventListener('click', () => this.cb.onReset());
    this.els.search.addEventListener('keydown', (e) => {
      if (e.key === 'Enter') this.cb.onNLSearch(this.els.search.value);
    });

    document.documentElement.appendChild(this.host);
  }

  open() {
    requestAnimationFrame(() => this.root.classList.add('open'));
  }

  close() {
    this.root.classList.remove('open');
  }

  isOpen() {
    return this.root.classList.contains('open');
  }

  toggle() {
    this.isOpen() ? this.close() : this.open();
  }

  setSearchBusy(busy) {
    const input = this.els.search;
    input.disabled = busy;
    input.style.opacity = busy ? '0.5' : '';
    input.placeholder = busy ? 'thinking…' : 'describe what to keep';
  }

  showError(msg) {
    if (!msg) {
      this.els.error.hidden = true;
      this.els.error.classList.remove('success');
      return;
    }
    this.els.error.textContent = msg;
    this.els.error.classList.remove('success');
    this.els.error.hidden = false;
  }

  showSuccess(msg) {
    if (!msg) {
      this.els.error.hidden = true;
      this.els.error.classList.remove('success');
      return;
    }
    this.els.error.textContent = msg;
    this.els.error.classList.add('success');
    this.els.error.hidden = false;
  }

  showLoading() {
    this.els.body.innerHTML =
      '<div class="sift-loading"><span class="dot"></span><span class="dot"></span><span class="dot"></span></div>';
  }

  showEmpty() {
    this.els.body.innerHTML = `<div class="sift-message">no filterable content detected on this page.</div>`;
    this.setCount(0, 0);
  }

  setCount(visible, total) {
    this.els.count.textContent = total ? `${visible} / ${total}` : '';
  }

  // Render the full filter UI from a schema + filter state.
  render(schema, state) {
    this.schema = schema;
    this.state = state;
    this.els.body.innerHTML = '';
    // Cache one pass of item text per category attr — chip-count loops below
    // hit it repeatedly, and a fresh querySelectorAll per value gets slow on
    // dense pages.
    this._textCache = new Map();

    if (schema.truncated) {
      const note = document.createElement('div');
      note.className = 'sift-message';
      note.textContent = `showing filters for first ${schema.totalCount} items`;
      this.els.body.appendChild(note);
    }

    for (const attr of schema.attributes) {
      if (attr.type === 'category') this._renderChips(attr);
      else if (attr.type === 'range') this._renderRange(attr);
      else if (attr.type === 'date') this._renderDate(attr);
      else if (attr.type === 'text') this._renderText(attr);
    }
  }

  _group(label) {
    const g = document.createElement('div');
    g.className = 'sift-group';
    const l = document.createElement('div');
    l.className = 'sift-group-label';
    l.textContent = label;
    g.appendChild(l);
    return g;
  }

  _countItemsWith(attr, value) {
    let texts = this._textCache.get('__items');
    if (!texts) {
      texts = [];
      for (const item of document.querySelectorAll(this.schema.itemSelector)) {
        // Same enriched source used by scanner + filter engine.
        texts.push(getItemText(item).toLowerCase());
      }
      this._textCache.set('__items', texts);
    }
    let n = 0;
    if (attr.extractor === 'brand') {
      const needle = String(value).toLowerCase();
      for (const t of texts) {
        const b = getExtractedValue('brand', t);
        if (b && b.toLowerCase() === needle) n++;
      }
      return n;
    }
    // Word-boundary regex — must match what filter-engine.js uses, otherwise
    // chip count and actual filter result disagree.
    const escaped = String(value).toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`\\b${escaped}\\b`, 'i');
    for (const t of texts) if (re.test(t)) n++;
    return n;
  }

  _renderChips(attr) {
    // Score every value first, drop the zero-count ones, and skip the whole
    // group if no value matches anything in the items.
    const scored = attr.values
      .map((v) => ({ v, n: this._countItemsWith(attr, v) }))
      .filter((x) => x.n > 0)
      .sort((a, b) => b.n - a.n);
    if (!scored.length) return; // entire filter dropped — kept "USE CASE 0/0/0" out

    const g = this._group(attr.name);
    const wrap = document.createElement('div');
    wrap.className = 'sift-chips';
    for (const { v: value, n: count } of scored) {
      const chip = document.createElement('button');
      chip.className = 'sift-chip';
      if (this.state.isCategoryActive(attr.name, value)) chip.classList.add('active');
      chip.innerHTML = `${value} <span class="count">(${count})</span>`;
      chip.addEventListener('click', () => {
        this.state.toggleCategory(attr.name, value);
        chip.classList.toggle('active');
        this.cb.onFilterChange();
      });
      wrap.appendChild(chip);
    }
    g.appendChild(wrap);
    this.els.body.appendChild(g);
  }

  _renderRange(attr) {
    const g = this._group(attr.name);
    const existing = this.state.getRange(attr.name);
    let lo = existing ? existing.min : attr.min;
    let hi = existing ? existing.max : attr.max;

    const head = document.createElement('div');
    head.className = 'sift-range-head';
    const val = document.createElement('span');
    val.className = 'sift-range-val';
    const setLabel = () =>
      (val.textContent = `${formatNum(lo, attr)} — ${formatNum(hi, attr)}`);
    setLabel();
    head.appendChild(val);
    g.appendChild(head);

    const slider = document.createElement('div');
    slider.className = 'sift-slider';
    slider.innerHTML = `<div class="track"></div><div class="fill"></div>`;
    const fill = slider.querySelector('.fill');
    const span = attr.max - attr.min || 1;

    const minInput = document.createElement('input');
    const maxInput = document.createElement('input');
    for (const inp of [minInput, maxInput]) {
      inp.type = 'range';
      inp.min = attr.min;
      inp.max = attr.max;
      // Tiny ranges (ratings 0–5) need decimal steps; big ranges (prices)
      // use a rounded integer step.
      inp.step = span <= 10 ? 0.1 : Math.max(1, Math.round(span / 100));
    }
    minInput.value = lo;
    maxInput.value = hi;

    const paint = () => {
      const l = ((lo - attr.min) / span) * 100;
      const r = ((hi - attr.min) / span) * 100;
      fill.style.left = l + '%';
      fill.style.width = Math.max(0, r - l) + '%';
      setLabel();
    };
    paint();

    minInput.addEventListener('input', () => {
      lo = Math.min(Number(minInput.value), hi);
      minInput.value = lo;
      paint();
      this.state.setRange(attr.name, lo, hi);
      this.cb.onFilterChange();
    });
    maxInput.addEventListener('input', () => {
      hi = Math.max(Number(maxInput.value), lo);
      maxInput.value = hi;
      paint();
      this.state.setRange(attr.name, lo, hi);
      this.cb.onFilterChange();
    });

    slider.appendChild(minInput);
    slider.appendChild(maxInput);
    g.appendChild(slider);
    this.els.body.appendChild(g);
  }

  _renderDate(attr) {
    const g = this._group(attr.name);
    const wrap = document.createElement('div');
    wrap.className = 'sift-chips';
    for (const win of DATE_WINDOWS) {
      const chip = document.createElement('button');
      chip.className = 'sift-chip';
      chip.textContent = win.label;
      chip.addEventListener('click', () => {
        const active = chip.classList.contains('active');
        wrap.querySelectorAll('.sift-chip').forEach((c) => c.classList.remove('active'));
        if (active) {
          this.state.remove(attr.name);
        } else {
          chip.classList.add('active');
          this.state.setDate(attr.name, Date.now() - win.ms, null);
        }
        this.cb.onFilterChange();
      });
      wrap.appendChild(chip);
    }
    g.appendChild(wrap);
    this.els.body.appendChild(g);
  }

  _renderText(attr) {
    const g = this._group(attr.name);
    const input = document.createElement('input');
    input.type = 'text';
    input.placeholder = `filter ${attr.name.toLowerCase()}`;
    input.className = 'sift-text-input';
    input.style.cssText =
      'width:100%;background:rgba(255,255,255,0.05);border:0.5px solid rgba(255,255,255,0.1);border-radius:8px;padding:6px 10px;color:rgba(255,255,255,0.88);font-size:12px;outline:none;';
    input.addEventListener('input', () => {
      this.state.setText(attr.name, input.value);
      this.cb.onFilterChange();
    });
    g.appendChild(input);
    this.els.body.appendChild(g);
  }

  destroy() {
    this.host.remove();
  }
}
