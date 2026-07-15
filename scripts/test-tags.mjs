import { JSDOM } from 'jsdom';
// Mimic Hollister: titles + swatch ARIA noise + "X people are viewing" + "$50 members" footer-y noise.
const apparel = [
  ['Mid-Thigh Everyday Cooling Fleece Shorts', 'Soft midweight fleece. Drawcord waist.', 29.95],
  ['Mid-Thigh Everyday Cooling Fleece Shorts', 'Soft midweight fleece. Drawcord waist.', 29.95],
  ['Relaxed Everyday Hoodie Sweatshirt', 'Drop shoulder, kangaroo pocket, ribbed cuffs.', 44],
  ['Relaxed Everyday Hoodie Sweatshirt', 'Drop shoulder, kangaroo pocket, ribbed cuffs.', 44],
  ['Baggy Jean Shorts denim wash', 'Mid-rise, baggy through hip and thigh.', 39.5],
  ['Baggy Jean Shorts denim wash', 'Mid-rise, baggy through hip and thigh.', 39.5],
  ['Slim Fit Cotton Tee with crew neck', 'Soft 100% cotton, slim through body.', 19.95],
  ['Slim Fit Cotton Tee with crew neck', 'Soft 100% cotton, slim through body.', 19.95],
  ['Boxy Graphic Tee with chest print', 'Heavyweight cotton, boxy fit.', 25],
  ['Boxy Graphic Tee with chest print', 'Heavyweight cotton, boxy fit.', 25],
  ['At-the-knee Fleece Shorts heather', 'At-the-knee length, soft fleece.', 35],
  ['At-the-knee Fleece Shorts heather', 'At-the-knee length, soft fleece.', 35],
  ['Oversized Hoodie heavyweight fleece', 'Oversized fit, dropped shoulders.', 48],
  ['Oversized Hoodie heavyweight fleece', 'Oversized fit, dropped shoulders.', 48],
  ['Cropped Crewneck Sweatshirt boxy fit', 'Cropped at the waist, boxy through body.', 42],
  ['Cropped Crewneck Sweatshirt boxy fit', 'Cropped at the waist, boxy through body.', 42],
];
const colors = ['black','grey','navy','blue','white','cream','olive','charcoal'];
const dom = new JSDOM('<!doctype html><body>' +
  apparel.map(([title, desc, price], i) => `<div data-pid="p${i}" data-component-type="product">
    <a class="prod-link"><span>${title}</span></a>
    <span class="desc">${desc}</span>
    <span class="swatch swatch-${colors[i % colors.length]}" aria-label="swatch swatch-${colors[i % colors.length]}"></span>
    <img alt="swatch-thumb" />
    <span class="price">$${price}</span>
    <span class="social">${85 + i} people are viewing</span>
    <p class="footer-noise">Free shipping for orders over $50 members get extra discount</p>
  </div>`).join('') +
  '</body>', { pretendToBeVisual: true });
globalThis.window = dom.window;
globalThis.document = dom.window.document;
globalThis.CSS = dom.window.CSS || { escape: (s) => String(s).replace(/[^a-zA-Z0-9_-]/g, '\\$&') };
globalThis.Node = dom.window.Node;
globalThis.requestAnimationFrame = (cb) => setTimeout(cb, 0);
globalThis.getComputedStyle = () => new Proxy({}, { get(_, k) {
  if (k === 'display') return 'block';
  if (k === 'visibility') return 'visible';
  if (k === 'position') return 'static';
  if (k === 'overflow') return 'visible';
  if (k === 'clip') return 'auto';
  if (k === 'clipPath') return 'none';
  if (k === 'width' || k === 'height') return '100px';
  return '';
}});
dom.window.HTMLElement.prototype.getBoundingClientRect = () => ({ width: 100, height: 50, top: 0, left: 0, right: 100, bottom: 50, x: 0, y: 0 });
const { quickScan } = await import('/Users/jagdishbandi/claude-projects/sift/src/content/scanner.js');
const { schema } = quickScan();
if (!schema) { console.log('no schema'); process.exit(1); }
console.log('items:', schema.totalCount);
let fail = false;
for (const a of schema.attributes) {
  const detail = a.type === 'category' ? a.values.slice(0, 10).join(', ')
    : a.type === 'range' ? `${a.min} → ${a.max}` : '';
  console.log(`  ${a.name.padEnd(14)} ${a.type.padEnd(8)} ${detail}`);
  if (a.name === 'Price' && a.max > 1000) {
    console.log(`  ✗ PRICE FAIL: ${a.max} is absurd (suffix-from-next-word bug)`);
    fail = true;
  }
  if (a.name === 'Tags' && a.values.some((v) => /swatch|people/i.test(v))) {
    console.log(`  ✗ TAGS FAIL: contains swatch/people:`, a.values.filter((v) => /swatch|people/i.test(v)));
    fail = true;
  }
}
process.exit(fail ? 1 : 0);
