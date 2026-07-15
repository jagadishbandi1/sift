// extractors.js — pattern-based content extraction.
//
// Each extractor scans an item's raw text for a specific kind of data: prices,
// ratings, dates, brand tokens, etc. We deliberately do NOT look at CSS class
// names — utility-CSS sites (Amazon, Tailwind apps) produce class names that
// describe presentation, not data, so any class-driven classification turns
// into whack-a-mole as new utility classes appear.
//
// Each EXTRACTOR_DEF has:
//   id        — stable key written into schema attributes
//   name      — user-facing filter label
//   type      — 'range' | 'category' | 'date'
//   extract(text) — value for one item, or null
//
// Filter-engine uses the same definitions to check items against active state.

const RELATIVE_DATE_RE = /\b(\d+)\s+(second|minute|hour|day|week|month|year)s?\s+ago\b/i;
const DATE_PATTERNS = [
  /\b\d{4}-\d{2}-\d{2}\b/,
  /\b\d{1,2}\/\d{1,2}\/\d{2,4}\b/,
  /\b(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?\s+\d{1,2}(?:,?\s+\d{4})?\b/i,
  /\b\d{1,2}\s+(?:jan|feb|mar|apr|may|jun|jul|aug|sep|oct|nov|dec)[a-z]*\.?(?:\s+\d{4})?\b/i,
];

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
  for (const re of DATE_PATTERNS) {
    const hit = re.exec(text);
    if (hit) {
      const t = Date.parse(hit[0]);
      if (!Number.isNaN(t)) return t;
    }
  }
  return null;
}

// Pick the LARGEST price-shaped number — Amazon items contain crossed-out list
// prices and "as low as" copy; the headline price is usually the biggest.
function extractPrice(text) {
  // Suffix must be immediately attached (no space) AND not followed by another
  // letter — otherwise "$50 members" parsed as $50,000,000 because the regex
  // absorbed the leading "m" of "members".
  const re = /\$\s*(\d{1,3}(?:,\d{3})+(?:\.\d{1,2})?|\d+(?:\.\d{1,2})?)([kKmM])?(?![a-zA-Z])/g;
  let best = null;
  let m;
  while ((m = re.exec(text)) !== null) {
    let n = parseFloat(m[1].replace(/,/g, ''));
    const s = (m[2] || '').toLowerCase();
    if (s === 'k') n *= 1e3;
    else if (s === 'm') n *= 1e6;
    if (best == null || n > best) best = n;
  }
  return best;
}

// Salary ranges: "$80k - $120k", "$150,000/year", "$60-$80 hr"
function extractSalary(text) {
  // Only match if there's an explicit annual / hourly / k-suffix signal; bare
  // dollar amounts go to Price.
  if (!/\$\s*\d+\s*[kK]|\bsalary\b|\bper (?:year|hour|hr|annum)\b|\/(?:yr|year|hr|hour)\b/i.test(text)) {
    return null;
  }
  return extractPrice(text);
}

function extractRating(text) {
  // "4.6 out of 5", "4.6 / 5", "★ 4.6", "4.6 stars"
  let m = text.match(/(\d(?:\.\d{1,2})?)\s*(?:out of|\/)\s*5\b/i);
  if (!m) m = text.match(/★\s*(\d(?:\.\d{1,2})?)/);
  if (!m) m = text.match(/(\d(?:\.\d{1,2})?)\s*★/);
  if (!m) m = text.match(/(\d(?:\.\d{1,2})?)\s*stars?\b/i);
  if (!m) return null;
  const n = parseFloat(m[1]);
  return n >= 0 && n <= 5 ? n : null;
}

// Parse a count like "1,234", "3.1k", "1.2M" into a plain integer.
function parseCount(raw) {
  const m = raw.match(/^([\d,]+(?:\.\d+)?)\s*([kKmM]?)$/);
  if (!m) return NaN;
  let n = parseFloat(m[1].replace(/,/g, ''));
  const s = m[2].toLowerCase();
  if (s === 'k') n *= 1e3;
  else if (s === 'm') n *= 1e6;
  return Math.round(n);
}

function extractReviewCount(text) {
  // "1,234 reviews" / "1,234 ratings"
  let raw = null;
  let m = text.match(/\b([\d,]+(?:\.\d+)?[kKmM]?)\s+(?:reviews?|ratings?)\b/i);
  if (m) raw = m[1];
  // "(3.1k)" / "(193)" / "(1.2M)" right after a rating fragment — Amazon's
  // common format.
  if (!raw) {
    const re = /(?:\d(?:\.\d)?\s*(?:out of 5|stars?|\/5|★))[^()]{0,40}\(\s*([\d,]+(?:\.\d+)?[kKmM]?)\s*\)/i;
    const hit = re.exec(text);
    if (hit) raw = hit[1];
  }
  // Bare 3+ digit number appearing within ~30 chars of a rating fragment.
  if (!raw) {
    const re = /(?:\d(?:\.\d)?\s*(?:out of 5|stars?|\/5|★))[^.,()]{0,30}?(?:^|\s)(\d{1,3}(?:,\d{3})+|\d{2,}[kKmM]?)(?!\s*%)/i;
    const hit = re.exec(text);
    if (hit) raw = hit[1];
  }
  if (!raw) return null;
  const n = parseCount(raw);
  return Number.isFinite(n) && n >= 5 ? n : null;
}

function extractDiscount(text) {
  // "-45%", "45% off", "Save 35%"
  let m = text.match(/-(\d{1,2})\s*%/);
  if (!m) m = text.match(/(\d{1,2})\s*%\s*off\b/i);
  if (!m) m = text.match(/\bsave\s+(\d{1,2})\s*%/i);
  if (!m) return null;
  const n = parseInt(m[1], 10);
  return n > 0 && n <= 99 ? n : null;
}

// Vocabulary-based category extractors. Each scans an item's text for any
// member of a fixed vocabulary and returns the matches. These power universal
// chip filters (Color, Connectivity, etc.) on any site without API help.
const VOCABS = {
  color: [
    'black', 'white', 'grey', 'gray', 'silver', 'gold', 'rose gold', 'rose',
    'blue', 'navy', 'sky blue', 'teal', 'turquoise', 'red', 'crimson',
    'maroon', 'burgundy', 'green', 'olive', 'mint', 'pink', 'magenta',
    'purple', 'violet', 'lavender', 'yellow', 'mustard', 'orange', 'coral',
    'brown', 'beige', 'tan', 'cream', 'ivory', 'khaki', 'charcoal',
    'multicolor', 'multicolour', 'transparent', 'clear',
  ],
  connectivity: [
    'bluetooth', 'wireless', 'wired', 'usb-c', 'usb c', 'usb', 'lightning',
    '3.5mm', 'aux', 'optical', 'nfc', 'wifi', 'wi-fi',
  ],
  features: [
    'noise cancelling', 'noise canceling', 'noise-cancelling',
    'active noise', 'anc',
    'water resistant', 'waterproof', 'sweatproof', 'sweat resistant',
    'over-ear', 'over ear', 'in-ear', 'in ear', 'on-ear', 'on ear',
    'earbuds', 'headset', 'open ear',
    'foldable', 'lightweight', 'rechargeable',
    'microphone', 'mic',
  ],
};

function vocabExtract(text, vocab) {
  const lower = text.toLowerCase();
  const hits = new Set();
  for (const word of vocab) {
    const re = new RegExp(`\\b${word.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}\\b`, 'i');
    if (re.test(lower)) hits.add(word);
  }
  return hits;
}

// Domain-agnostic category extractor: finds 1- or 2-word lowercase tokens that
// recur across items but aren't ubiquitous. Catches type/material/style words
// the fixed vocabs don't know about — "shorts" / "tee" / "hoodie" / "fleece"
// on apparel, "earbuds" / "soundbar" on electronics, "sedan" / "suv" on autos.
function extractCommonTokens(itemTexts, ignoreSet) {
  const counts = new Map();
  for (const text of itemTexts) {
    const seen = new Set();
    const lower = text.toLowerCase();
    // Single words.
    for (const t of lower.split(/[^a-z\-]+/)) {
      if (!isContentToken(t, ignoreSet)) continue;
      seen.add(t);
    }
    // Hyphenated compounds like "mid-thigh" / "at-the-knee" / "over-ear".
    let m;
    const re = /\b([a-z]+(?:-[a-z]+){1,3})\b/g;
    while ((m = re.exec(lower)) !== null) {
      if (isContentToken(m[1], ignoreSet)) seen.add(m[1]);
    }
    for (const t of seen) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return counts;
}

function isContentToken(t, ignoreSet) {
  if (!t || t.length < 4 || t.length > 18) return false;
  if (STOP_WORDS.has(t)) return false;
  if (ignoreSet && ignoreSet.has(t)) return false;
  // Exclude pure-digit and weight/size/measurement noise.
  if (/\d/.test(t)) return false;
  // Block CSS-class / UI-widget prefixes that occasionally bleed in via
  // alt/aria text. ("swatch", "swatchblack", "swatchdark" — Hollister.)
  if (/^(swatch|thumb|icon|btn|chevron|caret|sprite|asset|svg|chip|wrap|wrapper|container)/.test(t)) {
    return false;
  }
  // Common UI / social-proof / generic verbs that survive STOP_WORDS.
  if (/^(everyday|cooling|standard|delivery|members|viewing|people|orders|details|click|select|choose|sponsored|through|with|into|from|about|above|below|between|across|exclusive|online|trending|popular)$/.test(t)) {
    return false;
  }
  return true;
}

// Universal extractors keyed by id. Order matters for schema display.
export const UNIVERSAL_EXTRACTORS = {
  price: { id: 'price', name: 'Price', type: 'range', extract: extractPrice, format: (n) => formatMoney(n) },
  salary: { id: 'salary', name: 'Salary', type: 'range', extract: extractSalary, format: (n) => formatMoney(n) },
  rating: { id: 'rating', name: 'Rating', type: 'range', extract: extractRating, format: (n) => n.toFixed(1) },
  reviews: { id: 'reviews', name: 'Reviews', type: 'range', extract: extractReviewCount, format: (n) => formatCompact(n) },
  discount: { id: 'discount', name: 'Discount %', type: 'range', extract: extractDiscount, format: (n) => n + '%' },
  date: { id: 'date', name: 'Posted', type: 'date', extract: parseDate },
};

function formatMoney(n) {
  if (Math.abs(n) >= 1e6) return '$' + (n / 1e6).toFixed(n % 1e6 ? 1 : 0) + 'm';
  if (Math.abs(n) >= 1e3) return '$' + Math.round(n / 1e3) + 'k';
  return '$' + (Number.isInteger(n) ? n : n.toFixed(2));
}
function formatCompact(n) {
  if (n >= 1e6) return (n / 1e6).toFixed(1) + 'm';
  if (n >= 1e3) return (n / 1e3).toFixed(n >= 1e4 ? 0 : 1) + 'k';
  return String(n);
}

// ---------------------------------------------------------------------------
// Token / brand extraction — derive category chips from text content WITHOUT
// any CSS class hints.
// ---------------------------------------------------------------------------

const STOP_WORDS = new Set([
  'the', 'and', 'for', 'with', 'from', 'this', 'that', 'over', 'best',
  'new', 'top', 'great', 'plus', 'pro', 'max', 'mini', 'ultra', 'lite',
  'sponsored', 'recommended', 'featured', 'limited', 'time', 'deal',
  'option', 'options', 'see', 'add', 'cart', 'buy', 'shop', 'save',
  'free', 'shipping', 'returns', 'prime', 'now', 'today', 'tomorrow',
  'review', 'reviews', 'rating', 'ratings', 'star', 'stars', 'out', 'of',
  'price', 'list', 'buying', 'choices', 'choice', 'used', 'offer', 'offers',
  'amazon', 'click', 'tap', 'available', 'overall', 'pick', 'editorial',
]);

// Split a token at camelCase / concatenated-word boundaries:
//   "SponsoredSponsored" → ["Sponsored", "Sponsored"]
//   "BoseQuietComfort"   → ["Bose", "Quiet", "Comfort"]
// Amazon's sr-only doubling and unstyled concatenation make these one "word"
// when read via textContent.
function splitCamel(tok) {
  return tok
    .replace(/([a-z])([A-Z])/g, '$1 $2')
    .replace(/([A-Z]+)([A-Z][a-z])/g, '$1 $2')
    .split(/\s+/);
}

// Style / fit / size adjectives — these are descriptors that appear at the
// start of product names on single-brand sites (Hollister: "Relaxed Everyday
// Hoodie", "Baggy Jean Shorts"). Block them from being treated as brand
// tokens so we don't surface fake brand chips. Listed separately from
// STOP_WORDS so they can still appear in Tags/Features chips.
const BRAND_STOPWORDS = new Set([
  // Style / fit / size adjectives
  'relaxed', 'baggy', 'slim', 'boxy', 'oversized', 'cropped', 'fitted',
  'loose', 'skinny', 'straight', 'tapered', 'athletic', 'classic', 'regular',
  'tailored', 'modern', 'vintage', 'graphic',
  'short', 'long', 'tall', 'mid', 'midi', 'mini', 'maxi', 'high', 'low',
  'soft', 'hard', 'light', 'heavy', 'midweight', 'lightweight', 'heavyweight',
  'small', 'medium', 'large', 'xl', 'xxl',
  'everyday', 'essential', 'essentials', 'premium', 'basic', 'thigh',
  // Common product-type nouns — appear at the start of titles on
  // single-brand sites and would otherwise become fake "brand" chips.
  'hoodie', 'tee', 'tees', 'shirt', 'shirts', 'sweatshirt', 'sweater',
  'jean', 'jeans', 'pant', 'pants', 'short', 'shorts', 'dress', 'skirt',
  'jacket', 'coat', 'polo', 'top', 'bottom', 'crewneck', 'vneck',
  'cardigan', 'blazer', 'sock', 'socks', 'hat', 'cap', 'belt', 'scarf',
  'gloves', 'boot', 'boots', 'shoe', 'shoes', 'sneaker', 'sneakers',
  'bag', 'backpack', 'tote',
  'headphone', 'headphones', 'earbud', 'earbuds', 'speaker', 'speakers',
  'laptop', 'phone', 'tablet', 'watch', 'camera', 'monitor',
]);

function tokenIsCandidate(tok) {
  if (tok.length < 2 || tok.length > 24) return false;
  if (/^\d/.test(tok)) return false;
  if (!/[A-Za-z]/.test(tok)) return false;
  // Split fused tokens and reject if ANY part is a stopword — kills
  // "SponsoredSponsored" and similar doublets.
  const parts = splitCamel(tok);
  for (const p of parts) {
    const lower = p.toLowerCase();
    if (STOP_WORDS.has(lower)) return false;
    if (BRAND_STOPWORDS.has(lower)) return false;
  }
  // Reject pure-doublet tokens (e.g. "AdsAds", "SaleSale").
  if (parts.length >= 2 && parts[0].toLowerCase() === parts[1].toLowerCase()) return false;
  return true;
}

// For each item, return the most likely brand token. We scan the first ~80
// chars and pick the first capitalized word that isn't a stopword and isn't a
// pure number — bypasses leading "Save 10%" / "Sponsored" / "Best Seller"
// noise that sr-only text and badges inject before the real title.
export function brandToken(text) {
  const head = text.trim().slice(0, 120);
  const re = /[A-Z][A-Za-z0-9&.]+/g;
  let m;
  while ((m = re.exec(head)) !== null) {
    if (tokenIsCandidate(m[0])) return m[0];
  }
  return null;
}

// Badge candidates: 2–3 word Title Case phrases under 22 chars (no product
// titles bleeding in). Caller filters by frequency so true badges — "Best
// Seller", "Limited Time Deal", "Overall Pick" — surface but title fragments
// like "Sony Bluetooth Headphones" don't.
export function extractBadges(itemTexts) {
  const counts = new Map();
  for (const text of itemTexts) {
    const found = new Set();
    const re = /\b([A-Z][a-z]+(?:\s+[A-Z][a-z]+){1,2})\b/g;
    let m;
    while ((m = re.exec(text)) !== null) {
      const tok = m[1].trim();
      if (tok.length > 22) continue;
      const words = tok.split(/\s+/);
      if (words.some((w) => STOP_WORDS.has(w.toLowerCase()))) continue;
      found.add(tok);
    }
    for (const t of found) counts.set(t, (counts.get(t) || 0) + 1);
  }
  return counts;
}

// Run all relevant universal extractors against a sample of items to decide
// which produce non-empty data. Returns an array of attribute objects ready
// for the schema.
export function autoDetectAttributes(itemTexts) {
  const out = [];
  for (const def of Object.values(UNIVERSAL_EXTRACTORS)) {
    const values = [];
    for (const text of itemTexts) {
      const v = def.extract(text);
      if (v != null) values.push(v);
    }
    // Require the signal to be present in a meaningful share of items.
    if (values.length < Math.max(3, itemTexts.length * 0.25)) continue;

    if (def.type === 'range') {
      const min = Math.min(...values);
      const max = Math.max(...values);
      if (min === max) continue;
      out.push({ name: def.name, type: 'range', extractor: def.id, min, max });
    } else if (def.type === 'date') {
      // Skip when every date sits in a tight cluster (delivery dates on a
      // shopping page all fall within ~10 days — the filter would be useless).
      const span = Math.max(...values) - Math.min(...values);
      if (span < 14 * 864e5) continue;
      out.push({ name: def.name, type: 'date', extractor: def.id });
    }
  }

  // Vocabulary chips: Color, Connectivity, Features. Show any value matched in
  // ≥1 item (capped at 14 chips so the list stays glanceable) — users want
  // visible options even when the page only mentions a color once.
  const usedVocabWords = new Set();
  for (const [vocabKey, vocab] of Object.entries(VOCABS)) {
    const counts = new Map();
    for (const text of itemTexts) {
      const hits = vocabExtract(text, vocab);
      for (const h of hits) counts.set(h, (counts.get(h) || 0) + 1);
    }
    const values = [...counts.entries()]
      .sort((a, b) => b[1] - a[1])
      .map(([t]) => t)
      .slice(0, 14);
    if (values.length >= 2) {
      for (const v of values) {
        for (const w of v.split(/\s+/)) usedVocabWords.add(w.toLowerCase());
      }
      const name = { color: 'Color', connectivity: 'Connectivity', features: 'Features' }[vocabKey];
      out.push({
        name,
        type: 'category',
        extractor: 'regex',
        pattern: '',
        vocab: values,
        values,
      });
    }
  }


  // Brand chips: first-capitalized-word per item, with at least 2 occurrences.
  const brandCounts = new Map();
  for (const t of itemTexts) {
    const b = brandToken(t);
    if (!b) continue;
    brandCounts.set(b, (brandCounts.get(b) || 0) + 1);
  }
  const brands = [...brandCounts.entries()]
    .filter(([, c]) => c >= 2)
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t);
  if (brands.length >= 2) {
    out.push({ name: 'Brand', type: 'category', extractor: 'brand', values: brands.slice(0, 20) });
  }

  // Badges: short Title-Case phrases (≤18 chars), in ≥3 items but not a
  // majority. Drop brand-containing, category-tail, and known UI/spec phrases.
  const brandSet = new Set(brands.map((b) => b.toLowerCase()));
  const GENERIC_TAIL = /\b(headphones?|earphones?|speakers?|laptops?|phones?|cameras?|watches?|life|hours?|minutes?|seconds?|days?)\b/i;
  // UI/spec text that Amazon and similar sites bleed into item text:
  // "List Price", "More Buying Choices", "Limited Time Deal" (also in stopwords).
  const UI_PHRASES = /^(list price|buying choices|more buying|see options|quick charging|fast charging|battery life|hours? battery|earned more|product collection|free returns|free shipping|prime delivery|join prime|see (?:more|all|details)|exclusive prime|amazon's choice|editor.?s pick|recommended)$/i;
  const minBadgeCount = Math.max(3, Math.floor(itemTexts.length * 0.15));
  const badgeCounts = extractBadges(itemTexts);
  const badges = [...badgeCounts.entries()]
    .filter(([t, c]) => {
      if (t.length > 18) return false;
      if (c < minBadgeCount || c > itemTexts.length * 0.6) return false;
      if (GENERIC_TAIL.test(t)) return false;
      if (UI_PHRASES.test(t.trim())) return false;
      const lower = t.toLowerCase();
      for (const b of brandSet) if (lower.includes(b)) return false;
      return true;
    })
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t);
  if (badges.length >= 1) {
    out.push({ name: 'Badge', type: 'category', extractor: 'badge', values: badges.slice(0, 10) });
  }

  // Domain-agnostic "Tags" — common tokens like 'shorts', 'tee', 'hoodie',
  // 'fleece', 'mid-thigh' that no fixed vocab catches. This is what lets quick
  // mode rival a site's own filters without site-specific knowledge.
  const tagIgnore = new Set([
    ...usedVocabWords,
    ...brandSet,
  ]);
  const tagCounts = extractCommonTokens(itemTexts, tagIgnore);
  const total = itemTexts.length;
  const tagMin = Math.max(3, Math.floor(total * 0.15));
  const tagMax = Math.floor(total * 0.75);
  const tagValues = [...tagCounts.entries()]
    .filter(([t, c]) => c >= tagMin && c <= tagMax)
    .sort((a, b) => b[1] - a[1])
    .map(([t]) => t)
    .slice(0, 14);
  if (tagValues.length >= 3) {
    out.push({
      name: 'Tags',
      type: 'category',
      extractor: 'regex',
      pattern: '',
      vocab: tagValues,
      values: tagValues,
    });
  }

  // Brand sanity pass — single-brand sites produce "brand" candidates that are
  // really item-type / descriptor words ("Cooling", "Drop", "Fit"). Two checks:
  //   (a) any direct overlap with Tags → remove those values
  //   (b) if Tags has more values than Brand, the site likely IS single-brand
  //       — drop Brand entirely.
  const brandIdx = out.findIndex((a) => a.name === 'Brand');
  if (brandIdx >= 0) {
    if (tagValues.length) {
      const tagLower = new Set(tagValues.map((t) => t.toLowerCase()));
      out[brandIdx].values = out[brandIdx].values.filter((v) => !tagLower.has(v.toLowerCase()));
    }
    const brandVals = out[brandIdx].values;
    if (brandVals.length === 0 || (tagValues.length && tagValues.length >= brandVals.length * 2)) {
      out.splice(brandIdx, 1);
    }
  }

  return out;
}

// Look up an extractor's value for a given item's text — used by the filter
// engine and the chip-count display.
export function getExtractedValue(extractorId, text) {
  if (extractorId === 'brand') return brandToken(text);
  if (extractorId === 'badge') return text; // matched via substring
  const def = UNIVERSAL_EXTRACTORS[extractorId];
  return def ? def.extract(text) : null;
}

export function formatRangeValue(extractorId, value) {
  const def = UNIVERSAL_EXTRACTORS[extractorId];
  return def && def.format ? def.format(value) : String(value);
}
