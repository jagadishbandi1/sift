// filter-engine.js — applies the active FilterState to the live page.
//
// Pattern-based: every match decision runs the attribute's `extractor` against
// the item's raw text. No CSS class lookups, no per-field selectors.

import { getExtractedValue } from './extractors.js';
import { getItemText } from './scanner.js';

const FADE_MS = 150;

function itemText(item) {
  // Use the same enriched text (visible + alt/title/aria-label) that the
  // scanner used during extraction — otherwise colors picked from <img alt="">
  // would never match here.
  return getItemText(item);
}

function matchesFilter(item, attr, entry) {
  if (!attr || !entry) return true;
  const text = itemText(item);

  if (entry.type === 'category') {
    if (attr.extractor === 'brand') {
      const brand = getExtractedValue('brand', text);
      if (!brand) return false;
      const lower = brand.toLowerCase();
      for (const v of entry.values) if (lower === String(v).toLowerCase()) return true;
      return false;
    }
    if (attr.extractor === 'regex') {
      // Match item text against the chosen chip values via word-boundary regex.
      // Works for both vocab-driven (Color, Connectivity) and Claude-supplied
      // (deep-scan) category filters.
      const lower = text.toLowerCase();
      for (const v of entry.values) {
        const needle = String(v).toLowerCase();
        const re = new RegExp(`\\b${needle.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
        if (re.test(lower)) return true;
      }
      return false;
    }
    // Badges & generic categories: substring match.
    const lower = text.toLowerCase();
    for (const v of entry.values) {
      if (lower.includes(String(v).toLowerCase())) return true;
    }
    return false;
  }

  if (entry.type === 'range') {
    const v = getExtractedValue(attr.extractor, text);
    if (v == null) return false;
    return v >= entry.min && v <= entry.max;
  }

  if (entry.type === 'date') {
    const t = getExtractedValue(attr.extractor, text);
    if (t == null) return false;
    if (entry.min != null && t < entry.min) return false;
    if (entry.max != null && t > entry.max) return false;
    return true;
  }

  if (entry.type === 'text') {
    return text.toLowerCase().includes(entry.query.toLowerCase());
  }

  return true;
}

function matchesAll(item, schema, state) {
  for (const [attrName, entry] of state.active) {
    const attr = schema.attributes.find((a) => a.name === attrName);
    if (!matchesFilter(item, attr, entry)) return false;
  }
  return true;
}

export function applyFilters(schema, state) {
  const items = [...document.querySelectorAll(schema.itemSelector)];
  let visible = 0;
  const toHide = [];
  const toShow = [];

  for (const item of items) {
    if (matchesAll(item, schema, state)) {
      visible++;
      if (item.classList.contains('sift-hidden') || item.classList.contains('sift-fading')) {
        toShow.push(item);
      }
    } else if (!item.classList.contains('sift-hidden')) {
      toHide.push(item);
    }
  }

  for (const item of toShow) {
    item.classList.remove('sift-hidden');
    requestAnimationFrame(() => item.classList.remove('sift-fading'));
  }

  for (const item of toHide) {
    item.classList.add('sift-fading');
    setTimeout(() => {
      if (item.classList.contains('sift-fading')) item.classList.add('sift-hidden');
    }, FADE_MS);
  }

  return { visible, total: items.length };
}

export function resetFilters(schema) {
  const items = document.querySelectorAll(schema ? schema.itemSelector : '[data-sift-item]');
  for (const item of items) {
    item.classList.remove('sift-hidden', 'sift-fading');
  }
}
