// Synthetic Amazon-like page: product cards with positional classes,
// a brand-checkbox sidebar, and category tile rail compete for selection.
// We expect the scanner to lock onto product cards.

import { JSDOM } from 'jsdom';

const brands = ['Sony', 'Bose', 'Apple', 'JBL', 'Beats', 'Sennheiser', 'Skullcandy'];
const colors = ['black', 'white', 'silver', 'rose'];

const connect = ['Wireless Bluetooth', 'Wired', 'Bluetooth', 'USB-C'];
const features = ['Noise Cancelling', 'Over-Ear', 'In-Ear', 'Foldable'];

const products = Array.from({ length: 16 }, (_, i) => {
  const brand = brands[i % brands.length];
  const color = colors[i % colors.length];
  const conn = connect[i % connect.length];
  const feat = features[i % features.length];
  const sponsored = i === 0 || i === 5 ? '<span class="a-color-secondary">SponsoredSponsored</span>' : '';
  const price = [29.99, 79.5, 149, 199.95, 249, 349, 19.99, 89, 129, 59, 39, 219, 449, 99, 179, 299][i];
  const rating = [4.6, 4.3, 4.8, 4.1, 4.5, 4.7, 4.4, 4.2, 4.6, 4.5, 4.0, 4.9, 4.3, 4.7, 4.5, 4.6][i];
  // Amazon-style review count format: "(3.1k)", "(193)", etc.
  const reviews = ['(14k)', '(2,032)', '(8.9k)', '(312)', '(5.4k)', '(1,098)', '(18k)', '(642)',
    '(920)', '(4.3k)', '(12)', '(7.8k)', '(532)', '(998)', '(4.1k)', '(11k)'][i];
  const offers = i % 3 === 0 ? `(${3 + i} used & new offers)` : '';
  const colPos = i % 4 === 0 ? 'sg-col-0-of-12 sg-col-16-of-20' : 'sg-col-4-of-12 sg-col-16-of-20';
  return `
    <div class="s-result-item s-asin ${colPos}" data-component-type="s-search-result" data-asin="ASIN${i}">
      ${sponsored}
      <span class="a-offscreen">Save ${10 + i}%</span>
      <a class="a-link-normal">
        <span class="a-size-medium a-color-base product-title">${brand} ${feat} ${conn} Headphones — Model ${i + 1}, ${color}</span>
      </a>
      <div class="a-row">
        <span class="a-icon-alt">${rating} out of 5 stars</span>
        <a class="a-link-normal"><span class="a-size-base">${reviews}</span></a>
      </div>
      <span class="a-price">
        <span class="a-offscreen">$${price}</span>
        <span class="a-price-symbol">$</span>
        <span class="a-price-whole">${Math.floor(price)}</span>
        <span class="a-price-fraction">${Math.round((price % 1) * 100).toString().padStart(2,'0')}</span>
      </span>
      <span class="a-badge-text">${i % 3 === 0 ? 'Overall Pick' : i % 5 === 0 ? 'Limited time deal' : ''}</span>
      <span class="a-text-bold">List Price</span>
      <span class="a-text-bold">Buying Choices</span>
      <a class="a-link-normal a-text-bold">${offers}</a>
      <span class="a-text-bold">Tomorrow, Jun ${10 + (i % 5)}</span>
      <button class="a-button"><span class="a-button-text">${i % 5 === 0 ? 'See options' : 'Add to cart'}</span></button>
    </div>`;
}).join('');

// Spotlight tiles compete with the real grid — real Amazon shows a 3-up
// B&O / brand showcase above the results. Scanner must prefer the grid.
const spotlight = Array.from({ length: 6 }, (_, i) => `
  <div class="s-card-container puis-card-container">
    <span class="a-text-bold">${['Res Audio', 'List Price', 'Spatial Audio', 'Premium', 'Hi-Fi', 'Wireless'][i]}</span>
    <span class="a-price"><span class="a-offscreen">$${[35, 99, 129, 159, 199, 229][i]}</span></span>
    <span class="a-icon-alt">4.8 out of 5 stars</span>
    <a class="a-link-normal"><span>${[127, 142, 168, 199, 220, 249][i]}</span></a>
  </div>`).join('');

const html = `<!doctype html><html><body>
<div id="leftnav">
  <h3>Brands</h3>
  ${brands.slice(0, 7).map((b) => `<label class="a-checkbox-label"><input type="checkbox"/>${b}</label>`).join('')}
</div>
<div id="categories">
  <div class="category-tile"><span>Headphones</span></div>
  <div class="category-tile"><span>Earphones</span></div>
  <div class="category-tile"><span>Portable Speakers</span></div>
</div>
<div id="spotlight">${spotlight}</div>
<div id="results">${products}</div>
</body></html>`;

const dom = new JSDOM(html, { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.CSS = dom.window.CSS || { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&') };
globalThis.Node = dom.window.Node;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.getComputedStyle = (el) => {
  const tag = el.tagName;
  return new Proxy({}, {
    get(_, k) {
      if (k === 'display') return tag === 'STYLE' || tag === 'SCRIPT' ? 'none' : 'block';
      if (k === 'visibility') return 'visible';
      if (k === 'position') return 'static';
      if (k === 'overflow') return 'visible';
      if (k === 'clip') return 'auto';
      if (k === 'clipPath') return 'none';
      if (k === 'width' || k === 'height') return '100px';
      return '';
    },
  });
};
dom.window.HTMLElement.prototype.getBoundingClientRect = function () {
  return { width: 100, height: 50, top: 0, left: 0, right: 100, bottom: 50, x: 0, y: 0 };
};

const { quickScan } = await import('../src/content/scanner.js');
const { schema } = quickScan();

if (!schema) {
  console.error('FAIL: no schema returned');
  process.exit(1);
}

console.log(`itemCount: ${schema.totalCount} (expected 16)`);
console.log(`attributes (${schema.attributes.length}):`);
for (const a of schema.attributes) {
  const detail = a.type === 'category' ? `[${a.values.slice(0, 6).join(', ')}${a.values.length > 6 ? '…' : ''}]`
    : a.type === 'range' ? `${a.min} → ${a.max}` : '';
  console.log(`  - ${a.name.padEnd(14)} ${a.type.padEnd(10)} via:${(a.extractor || '?').padEnd(8)} ${detail}`);
}

const fails = [];
if (schema.totalCount !== 16) fails.push(`itemCount ${schema.totalCount} ≠ 16`);

const expected = ['Brand', 'Price', 'Rating', 'Reviews', 'Color', 'Connectivity'];
const names = schema.attributes.map((a) => a.name);
for (const want of expected) {
  if (!names.includes(want)) fails.push(`missing expected filter "${want}"`);
}

// Brand must not contain doubled/UI tokens that real Amazon bleeds in.
const brandAttr = schema.attributes.find((a) => a.name === 'Brand');
if (brandAttr) {
  const bad = brandAttr.values.filter((v) => /sponsored|listprice|buying/i.test(v));
  if (bad.length) fails.push(`brand has UI tokens: ${bad.join(', ')}`);
}

// Badge values must not contain UI / spec phrases.
const badgeAttr = schema.attributes.find((a) => a.name === 'Badge');
if (badgeAttr) {
  const ban = /^(list price|buying choices|hours? battery|battery life|quick charging)$/i;
  const bad = badgeAttr.values.filter((v) => ban.test(v.trim()));
  if (bad.length) fails.push(`badge has UI/spec phrases: ${bad.join(', ')}`);
}

// No filter name should be a CSS / utility leftover.
const badName = /^(Underline|Bold|Link|Text|Offscreen|Fraction|Whole|Symbol|Size|Icon|Spacing|Inner|Outer)\b/i;
const leaked = names.filter((n) => badName.test(n));
if (leaked.length) fails.push(`junk attribute names: ${leaked.join(', ')}`);

if (fails.length) {
  console.log('\nFAIL:');
  for (const e of fails) console.log(' -', e);
  process.exit(1);
}
console.log('\nok: 16 product cards found, expected pattern-based filters present, no junk names');
