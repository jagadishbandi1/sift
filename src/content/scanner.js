// scanner.js — the modular engine.
//
// Analyzes ANY page's DOM, detects repeated "items" (cards / rows / tiles),
// extracts their attributes, classifies each as category / range / date / text,
// and emits a filter schema. Nothing about the filters is hardcoded.
//
// Side effect: tags detected items with `data-sift-item` so the filter engine
// can find them reliably regardless of how messy the page markup is.

import { config } from '../config.js';
import { autoDetectAttributes } from './extractors.js';

const MIN_REPEAT = 5; // a group must repeat at least this many times to be "items"
const ITEM_ATTR = 'data-sift-item';

// ---------------------------------------------------------------------------
// Value parsing (shared with filter-engine via exports)
// ---------------------------------------------------------------------------

const NUMBER_RE = /-?\$?\s?(\d{1,3}(?:[,\s]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?)\s?([kKmM%])?/g;
const DATE_FORMATS = [
  /\b\d{4}-\d{2}-\d{2}\b/, // 2026-01-30
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/, // 1/30/2026
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?\b/i,
  /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?\b/i,
];
const RELATIVE_DATE_RE = /\b(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/i;

// Extract every number in a string, normalizing k/m suffixes. Returns numbers[].
export function extractNumbers(text) {
  if (!text) return [];
  const out = [];
  let m;
  NUMBER_RE.lastIndex = 0;
  while ((m = NUMBER_RE.exec(text)) !== null) {
    let n = parseFloat(m[1].replace(/[,\s]/g, ''));
    if (Number.isNaN(n)) continue;
    const suffix = (m[2] || '').toLowerCase();
    if (suffix === 'k') n *= 1e3;
    else if (suffix === 'm') n *= 1e6;
    out.push(n);
  }
  return out;
}

// Parse a date string to epoch ms, or null. Handles common formats + "x ago".
export function parseDate(text) {
  if (!text) return null;
  const rel = RELATIVE_DATE_RE.exec(text);
  if (rel) {
    const n = parseInt(rel[1], 10);
    const unitMs = {
      second: 1e3, minute: 6e4, hour: 36e5, day: 864e5,
      week: 6048e5, month: 2592e6, year: 31536e6,
    }[rel[2].toLowerCase()];
    return Date.now() - n * unitMs;
  }
  for (const re of DATE_FORMATS) {
    const hit = re.exec(text);
    if (hit) {
      const t = Date.parse(hit[0]);
      if (!Number.isNaN(t)) return t;
    }
  }
  return null;
}

function looksNumeric(values) {
  // True only when the value is *substantially* a number, not just contains one.
  // ("Model 12" → false; "$149.99" / "4.6 out of 5" → true.)
  let hits = 0;
  for (const v of values) {
    const digits = (v.match(/\d/g) || []).length;
    if (digits === 0) continue;
    const ratio = digits / Math.max(v.length, 1);
    if (ratio >= 0.25 && extractNumbers(v).length > 0) hits++;
  }
  return hits / Math.max(values.length, 1) >= 0.7;
}

function looksDate(values) {
  let hits = 0;
  for (const v of values) if (parseDate(v) !== null) hits++;
  return hits / Math.max(values.length, 1) >= 0.6;
}

// ---------------------------------------------------------------------------
// Element helpers
// ---------------------------------------------------------------------------

// Class patterns that vary BETWEEN sibling items in the same list — drop them
// from signatures so Amazon's `sg-col-16-of-20` / `s-asin` doesn't fragment a
// product grid into many groups of one.
const UNSTABLE_CLASS_RE = /(?:\d|^_|--|^(?:sg-col|col|row|index|n[wmh]?th|item|child|first|last|odd|even)-)/i;

// Build a stable item signature from semantic classes only.
function stableClasses(el) {
  return [...el.classList].filter((c) => !UNSTABLE_CLASS_RE.test(c)).sort();
}

function signature(el) {
  const cls = stableClasses(el).join('.');
  const role = el.getAttribute('role');
  const compType = el.getAttribute('data-component-type') || el.getAttribute('data-testid');
  return el.tagName +
    (cls ? '.' + cls : '') +
    (role ? `[role=${role}]` : '') +
    (compType ? `[data=${compType}]` : '');
}

// Shared cache so scanner extraction, filter engine matching, and sidebar chip
// counts all read the SAME enriched item text. Without this, colors detected
// in <img alt=""> won't match when the filter engine reads textContent only.
const itemTextCache = new WeakMap();

export function getItemText(el) {
  let t = itemTextCache.get(el);
  if (t == null) {
    t = textOf(el);
    itemTextCache.set(el, t);
  }
  return t;
}

// Skip alt/title/aria-label values that look like CSS class names rather than
// human-readable text. Hollister, for example, exposes `aria-label="swatch
// swatch-black"` on color thumbs — appending those to item text pollutes the
// Tags extractor with `swatch`, `swatchblack`, `swatchgray`, etc.
function isClassLikeAttr(s) {
  if (!s) return true;
  const t = s.trim();
  if (!t) return true;
  // Hyphen-only kebab-case tokens with no spaces and all lowercase.
  if (/^[a-z][a-z0-9-]*$/.test(t) && t.includes('-')) return true;
  // Multiple kebab tokens separated by spaces and starting with a known
  // UI/widget prefix (e.g. "swatch swatch-dark"). One real human word never
  // looks like this.
  if (/^(swatch|thumb|icon|btn|chevron|caret|sprite|asset|svg|chip)\b/i.test(t)) return true;
  // All-lowercase, no spaces, no punctuation — likely a CSS class fragment.
  if (/^[a-z]{4,}$/.test(t) && /^(swatch|thumb|icon|chevron|caret)/.test(t)) return true;
  return false;
}

function textOf(el) {
  const direct = (el.textContent || '').replace(/\s+/g, ' ').trim();
  // Pull alt / title / aria-label off descendants too — color swatches and
  // connectivity icons often live in image alt text, not visible text.
  // Appended AFTER visible text so brand extraction (which reads the first
  // ~120 chars) still picks up the real product title.
  let attrs = '';
  const carriers = el.querySelectorAll('[alt],[title],[aria-label]');
  for (const c of carriers) {
    const a = c.getAttribute('alt');
    const t = c.getAttribute('title');
    const al = c.getAttribute('aria-label');
    if (a && a.length < 200 && !isClassLikeAttr(a)) attrs += ' ' + a;
    if (t && t.length < 200 && !isClassLikeAttr(t)) attrs += ' ' + t;
    if (al && al.length < 200 && !isClassLikeAttr(al)) attrs += ' ' + al;
  }
  return (direct + attrs).replace(/\s+/g, ' ').trim();
}

function isVisible(el) {
  const r = el.getBoundingClientRect();
  if (r.width === 0 && r.height === 0) return false;
  const s = getComputedStyle(el);
  return s.display !== 'none' && s.visibility !== 'hidden';
}

// ---------------------------------------------------------------------------
// Item detection
// ---------------------------------------------------------------------------

// Many real sites tag list items with semantic data-* attributes — Amazon uses
// `data-component-type="s-search-result"` and `data-asin`, Reddit uses
// `data-testid="post-container"`, LinkedIn uses `data-occludable-job-id`, etc.
// These are FAR more reliable than CSS class signatures, which fragment on
// hostile utility-CSS sites. Try this strategy first.
function findItemsByDataAttrs(root) {
  // Attributes whose VALUE is shared across all items in a list (e.g.
  // data-component-type="s-search-result").
  const SHARED_VAL_KEYS = ['data-component-type', 'data-testid', 'data-cy', 'data-component', 'data-test', 'data-qa'];
  for (const key of SHARED_VAL_KEYS) {
    const all = [...root.querySelectorAll(`[${key}]`)].filter(isVisible);
    if (all.length < MIN_REPEAT) continue;
    const byVal = new Map();
    for (const el of all) {
      const v = el.getAttribute(key);
      if (!v) continue;
      if (!byVal.has(v)) byVal.set(v, []);
      byVal.get(v).push(el);
    }
    let best = null;
    for (const [, els] of byVal) {
      if (els.length < MIN_REPEAT) continue;
      const avgText = els.reduce((s, e) => s + textOf(e).length, 0) / els.length;
      if (avgText < 60) continue;
      const score = els.length * avgText;
      if (!best || score > best.score) best = { els, score };
    }
    if (best) return best.els;
  }
  // Attributes whose KEY presence groups items, with mostly-unique values
  // (data-asin, data-id, data-key).
  const KEY_PRESENCE = ['data-asin', 'data-id', 'data-key', 'data-occludable-job-id', 'data-permalink'];
  for (const key of KEY_PRESENCE) {
    const els = [...root.querySelectorAll(`[${key}]`)].filter(isVisible);
    if (els.length < MIN_REPEAT) continue;
    const avgText = els.reduce((s, e) => s + textOf(e).length, 0) / els.length;
    if (avgText >= 60) return els;
  }
  return null;
}

// Find the best group of repeated sibling elements anywhere in the document.
function findItemGroup(root) {
  // Try semantic data-attribute clustering first — it beats class signatures.
  const dataItems = findItemsByDataAttrs(root);
  if (dataItems && dataItems.length >= MIN_REPEAT) return dataItems;

  const candidates = [];

  const all = root.querySelectorAll('*');
  for (const parent of all) {
    const children = parent.children;
    if (children.length < MIN_REPEAT) continue;

    const bySig = new Map();
    for (const child of children) {
      const sig = signature(child);
      if (!bySig.has(sig)) bySig.set(sig, []);
      bySig.get(sig).push(child);
    }

    for (const [sig, els] of bySig) {
      if (els.length < MIN_REPEAT) continue;
      const visible = els.filter(isVisible);
      if (visible.length < MIN_REPEAT) continue;
      const totalText = visible.reduce((s, e) => s + textOf(e).length, 0);
      const avgText = totalText / visible.length;
      // 40 chars rules out brand checkboxes ("Beats", "Skullcandy") and tiny
      // category tiles ("Headphones"). Real product / job / article cards have
      // far more text per item.
      if (avgText < 40) continue;
      // Also need internal structure — a list of 5+ raw <li>foo</li> isn't useful.
      const avgLeafCount = visible.reduce((s, e) => s + e.querySelectorAll('*').length, 0) / visible.length;
      if (avgLeafCount < 4) continue;
      candidates.push({ sig, els: visible, count: visible.length, avgText, totalText });
    }
  }

  if (candidates.length === 0) return tryFallbacks(root);

  // Prefer the group that filters the most content: count, then richness.
  candidates.sort((a, b) => b.totalText - a.totalText || b.count - a.count);
  return candidates[0].els;
}

// Fallbacks for pages with no obvious repeated card structure.
function tryFallbacks(root) {
  // Table rows
  const tbody = root.querySelector('table tbody');
  if (tbody && tbody.querySelectorAll('tr').length >= MIN_REPEAT) {
    return [...tbody.querySelectorAll('tr')].filter(isVisible);
  }
  // role-based listings
  for (const role of ['listitem', 'row', 'article']) {
    const parts = [`[role="${role}"]`];
    if (role === 'article') parts.push('article');
    const els = [...root.querySelectorAll(parts.join(', '))].filter(isVisible);
    if (els.length >= MIN_REPEAT) return els;
  }
  // Plain lists
  for (const list of root.querySelectorAll('ul, ol')) {
    const items = [...list.children].filter((c) => c.tagName === 'LI' && isVisible(c));
    if (items.length >= MIN_REPEAT) return items;
  }
  return [];
}

// ---------------------------------------------------------------------------
// Attribute detection
// ---------------------------------------------------------------------------

// CSS framework / utility prefixes that produce junk filter names when humanized
// ("a-badge-text" → "Badge Text"). Strip them before display *and* when picking
// a selector.
const PREFIX_RE = /^(?:a|s|t|m|c|css|ui|sc|tw|chakra|mui|ant)-/i;

// Single-word humanized names that are almost never useful filters
// (sr-only spans, layout junk).
const BAD_LABELS = new Set([
  'offscreen', 'fraction', 'whole', 'symbol', 'spacing', 'inner', 'outer',
  'wrapper', 'container', 'content', 'main', 'item', 'row', 'col', 'cell',
  'icon', 'image', 'img', 'svg', 'small', 'mini', 'base', 'large', 'medium',
  'text', 'label', 'value', 'sponsored', 'link', 'color', 'font', 'normal',
  'bold', 'italic', 'emphasis', 'secondary', 'tertiary',
]);

// Class roots that are pure typography / color / link utilities — they tell
// you NOTHING about the data inside the element. Skip them when assigning a
// field selector so we never produce a filter named "Color Base" or "Text Bold".
const UTILITY_CLASS_RE = /^(?:link|color|text|font|size|weight|align|truncate|nowrap|ellipsis|bold|italic|normal|emphasis|secondary|tertiary|primary)(?:-|$)/i;

// Element is visually hidden / sr-only / aria-hidden. Drop its text.
function isContentVisible(el) {
  if (el.getAttribute('aria-hidden') === 'true') return false;
  const s = getComputedStyle(el);
  if (s.display === 'none' || s.visibility === 'hidden') return false;
  // sr-only: clip-path / clip / 1px+overflow:hidden patterns
  if (s.position === 'absolute' && (s.clip === 'rect(0px, 0px, 0px, 0px)' ||
      (s.clipPath || '').includes('inset(100%)'))) return false;
  if (parseFloat(s.width) <= 1 && parseFloat(s.height) <= 1 && s.overflow === 'hidden') return false;
  return true;
}

// Leaf is inside a button / interactive control — its text is an action label,
// not item data. (Anchors are NOT excluded — Amazon wraps titles in <a>.)
function isInsideButton(el, item) {
  let cur = el;
  while (cur && cur !== item) {
    const tag = cur.tagName;
    if (tag === 'BUTTON') return true;
    const role = cur.getAttribute && cur.getAttribute('role');
    if (role === 'button') return true;
    cur = cur.parentElement;
  }
  return false;
}

// Strip the framework prefix and test against the utility-class blocklist.
function isUtilityClass(cls) {
  let root = cls;
  while (PREFIX_RE.test(root)) root = root.replace(PREFIX_RE, '');
  return UTILITY_CLASS_RE.test(root);
}

// Build a relative selector for a descendant field, scoped to its item.
// Prefers semantic classes over framework-prefix and typography utilities.
// Returns null when the leaf has nothing semantic to anchor on — caller
// should skip it rather than produce a junk filter.
function fieldSelector(child) {
  const stable = [...child.classList].filter((c) => !/\d{3,}/.test(c)); // drop hashed
  const semantic = stable.filter((c) => !PREFIX_RE.test(c) && !isUtilityClass(c));
  if (semantic.length) return '.' + CSS.escape(semantic[0]);
  // No semantic class — try the first stable class only if it's not a pure
  // typography utility. If every class is a utility, give up on this leaf.
  const nonUtil = stable.find((c) => !isUtilityClass(c));
  if (nonUtil) return '.' + CSS.escape(nonUtil);
  if (child.getAttribute('role')) return `[role="${child.getAttribute('role')}"]`;
  // If only utility classes exist (e.g. `a-color-base`), there's no useful
  // anchor — refuse rather than mislabel.
  if (stable.length > 0) return null;
  return child.tagName.toLowerCase();
}

function humanize(selector) {
  let raw = selector
    .replace(/^[.#]/, '')
    .replace(/\[role="(.+)"\]/, '$1');
  while (PREFIX_RE.test(raw)) raw = raw.replace(PREFIX_RE, '');
  raw = raw
    .replace(/[-_]+/g, ' ')
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .trim();
  // Strip trailing utility words: "Badge Text" → "Badge", "Icon Alt" → "Icon",
  // "Price Whole" → "Price". The data is what we care about, not the wrapper.
  const TRAILING = /\s+(text|label|alt|value|inner|outer|whole|fraction|cents|symbol|content|name)$/i;
  while (TRAILING.test(raw)) raw = raw.replace(TRAILING, '');
  return raw
    .replace(/\b\w/g, (c) => c.toUpperCase())
    .slice(0, 24);
}

function isJunkLabel(name) {
  const n = name.trim().toLowerCase();
  if (!n) return true;
  // Single-word generic CSS-utility leftovers.
  const words = n.split(/\s+/).filter(Boolean);
  if (words.length === 1 && BAD_LABELS.has(words[0])) return true;
  // "Size Small", "Size Base", "Size Mini" → low-signal layout helpers.
  if (words[0] === 'size' && words.length <= 2) return true;
  return false;
}

// For each item, map every distinct descendant field-selector -> text value.
function extractFields(items) {
  const columns = new Map(); // selector -> { values: string[], present: count }
  for (const item of items) {
    const seen = new Set();
    const descendants = item.querySelectorAll('*');
    for (const child of descendants) {
      if (child.children.length > 0) continue; // leaf-ish text nodes only
      if (!isContentVisible(child)) continue;
      if (isInsideButton(child, item)) continue;
      const txt = textOf(child);
      if (!txt || txt.length > 80) continue;
      const sel = fieldSelector(child);
      if (!sel) continue; // utility-only class — no semantic anchor
      if (seen.has(sel)) continue; // first occurrence per item
      seen.add(sel);
      if (!columns.has(sel)) columns.set(sel, { values: [], present: 0 });
      const col = columns.get(sel);
      col.values.push(txt);
      col.present++;
    }
  }
  return columns;
}

function classifyColumn(selector, col, itemCount) {
  const values = col.values;
  const name = humanize(selector);
  if (isJunkLabel(name)) return null;

  if (looksNumeric(values) && !looksDate(values)) {
    let min = Infinity;
    let max = -Infinity;
    for (const v of values) {
      for (const n of extractNumbers(v)) {
        if (n < min) min = n;
        if (n > max) max = n;
      }
    }
    if (min === Infinity || min === max) return null;
    return { name, type: 'range', selector, min, max };
  }
  if (looksDate(values)) {
    return { name, type: 'date', selector };
  }

  // Mode-frequency drop: if one value dominates the column, it's UI chrome
  // (badge, sponsored label, etc.) — not a real filter.
  const counts = new Map();
  for (const v of values) {
    const k = v.toLowerCase();
    counts.set(k, (counts.get(k) || 0) + 1);
  }
  let modeFreq = 0;
  for (const c of counts.values()) if (c > modeFreq) modeFreq = c;
  if (modeFreq / values.length > 0.7) return null;

  const unique = counts.size;
  if (unique <= 1) return null;

  // Long values aren't useful as chips — they're titles / descriptions.
  // Demote to a text filter regardless of cardinality.
  const avgLen = values.reduce((s, v) => s + v.length, 0) / values.length;
  if (avgLen > 28) return { name, type: 'text', selector };
  // If every item has a near-unique value, it's a free-text field.
  if (unique / values.length > 0.85) return { name, type: 'text', selector };

  if (unique <= 30) {
    const ranked = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([k]) => values.find((v) => v.toLowerCase() === k));
    return { name, type: 'category', selector, values: ranked };
  }
  return { name, type: 'text', selector };
}

// ---------------------------------------------------------------------------
// Public API
// ---------------------------------------------------------------------------

export function clearItemTags() {
  for (const el of document.querySelectorAll(`[${ITEM_ATTR}]`)) {
    el.removeAttribute(ITEM_ATTR);
  }
}

export const ITEM_SELECTOR = `[${ITEM_ATTR}]`;

// Run the quick (heuristic) scan. Returns { schema, sample } or { schema: null }.
export function quickScan() {
  clearItemTags();
  let items = findItemGroup(document.body);
  if (!items || items.length < MIN_REPEAT) {
    return { schema: null, sample: null };
  }

  const truncated = items.length > config.MAX_ITEMS_SCANNED;
  if (truncated) items = items.slice(0, config.MAX_ITEMS_SCANNED);

  items.forEach((el) => {
    el.setAttribute(ITEM_ATTR, '1');
    itemTextCache.delete(el); // ensure fresh enriched text on re-scan
  });

  // Pattern-based: build filters from item TEXT, not CSS class names. Filter
  // attributes carry an `extractor` id; the filter engine runs the named
  // extractor against item.textContent at apply time.
  const itemTexts = items.map((el) => textOf(el));
  const attributes = autoDetectAttributes(itemTexts);

  // Rank: categories first (chips are the highest-signal filter), then ranges,
  // then dates.
  const typeRank = { category: 0, range: 1, date: 2, text: 3 };
  attributes.sort((a, b) => typeRank[a.type] - typeRank[b.type]);
  const trimmed = attributes.slice(0, config.MAX_FILTER_ATTRIBUTES);

  const schema = {
    itemSelector: ITEM_SELECTOR,
    totalCount: items.length,
    truncated,
    attributes: trimmed,
  };

  return { schema, sample: buildSample(items, trimmed) };
}

// Build a compact sample for the deep-scan API call. Send raw item text only —
// Claude proposes additional filters from content, not from our class guesses.
export function buildSample(items) {
  const limit = Math.min(items.length, config.MAX_SAMPLE_ITEMS);
  const rows = [];
  for (let i = 0; i < limit; i++) {
    rows.push(textOf(items[i]).slice(0, 280));
  }
  return rows;
}

// Re-extract the live items for the API (used when refining via deep scan).
export function currentItems() {
  return [...document.querySelectorAll(ITEM_SELECTOR)];
}
