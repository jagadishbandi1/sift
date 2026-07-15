// Active filter state — the set of constraints the user has turned on.
//
// Shape, keyed by attribute name:
//   category: { type: 'category', values: Set<string> }   // OR within attr
//   range:    { type: 'range', min: number, max: number }
//   date:     { type: 'date', min: number|null, max: number|null }  // epoch ms
//   text:     { type: 'text', query: string }
//
// A category attribute matches if the item's value is in the chosen Set.
// Across attributes, all active filters must match (AND).

export class FilterState {
  constructor() {
    this.active = new Map();
  }

  clear() {
    this.active.clear();
  }

  isEmpty() {
    return this.active.size === 0;
  }

  // Category: toggle a single value on/off.
  toggleCategory(attrName, value) {
    let entry = this.active.get(attrName);
    if (!entry || entry.type !== 'category') {
      entry = { type: 'category', values: new Set() };
      this.active.set(attrName, entry);
    }
    if (entry.values.has(value)) {
      entry.values.delete(value);
    } else {
      entry.values.add(value);
    }
    if (entry.values.size === 0) this.active.delete(attrName);
  }

  setCategory(attrName, values) {
    if (!values || values.length === 0) {
      this.active.delete(attrName);
      return;
    }
    this.active.set(attrName, { type: 'category', values: new Set(values) });
  }

  isCategoryActive(attrName, value) {
    const entry = this.active.get(attrName);
    return Boolean(entry && entry.type === 'category' && entry.values.has(value));
  }

  setRange(attrName, min, max) {
    this.active.set(attrName, { type: 'range', min, max });
  }

  getRange(attrName) {
    const entry = this.active.get(attrName);
    return entry && entry.type === 'range' ? entry : null;
  }

  setDate(attrName, min, max) {
    this.active.set(attrName, { type: 'date', min, max });
  }

  setText(attrName, query) {
    const q = (query || '').trim();
    if (!q) {
      this.active.delete(attrName);
      return;
    }
    this.active.set(attrName, { type: 'text', query: q });
  }

  remove(attrName) {
    this.active.delete(attrName);
  }
}
