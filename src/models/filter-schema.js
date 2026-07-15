// Filter schema — the contract between the scanner, the API, and the UI.
//
// A schema describes how to find items on a page and which attributes are
// filterable. Shape:
//
// {
//   itemSelector: string,          // selector matching every filterable item
//   totalCount: number,            // how many items matched
//   truncated: boolean,            // true if we capped at MAX_ITEMS_SCANNED
//   attributes: Attribute[]        // up to MAX_FILTER_ATTRIBUTES
// }
//
// Attribute is one of:
//   { name, type: 'category', selector, values: string[] }
//   { name, type: 'range',    selector, min: number, max: number, unit? }
//   { name, type: 'text',     selector }
//   { name, type: 'date',     selector, min?: ISOstring, max?: ISOstring }

export const ATTR_TYPES = ['category', 'range', 'text', 'date'];

export function isValidSchema(schema) {
  if (!schema || typeof schema !== 'object') return false;
  if (typeof schema.itemSelector !== 'string' || !schema.itemSelector) return false;
  if (!Array.isArray(schema.attributes)) return false;
  return schema.attributes.every(isValidAttribute);
}

export function isValidAttribute(attr) {
  if (!attr || typeof attr.name !== 'string' || !ATTR_TYPES.includes(attr.type)) {
    return false;
  }
  if (typeof attr.selector !== 'string') return false;
  if (attr.type === 'category') return Array.isArray(attr.values);
  if (attr.type === 'range') {
    return typeof attr.min === 'number' && typeof attr.max === 'number';
  }
  return true;
}

// Normalize / defensively clean a schema coming from heuristics or the API.
export function sanitizeSchema(schema, maxAttributes) {
  if (!schema || !Array.isArray(schema.attributes)) return null;
  const attributes = schema.attributes
    .filter(isValidAttribute)
    .slice(0, maxAttributes)
    .map((a) => {
      if (a.type === 'category') {
        // De-dupe and cap category values so the UI stays clean.
        const seen = new Set();
        const values = [];
        for (const v of a.values) {
          const s = String(v).trim();
          if (s && !seen.has(s.toLowerCase())) {
            seen.add(s.toLowerCase());
            values.push(s);
          }
        }
        return { ...a, values: values.slice(0, 30) };
      }
      return a;
    });
  return {
    itemSelector: schema.itemSelector,
    totalCount: schema.totalCount || 0,
    truncated: Boolean(schema.truncated),
    attributes,
  };
}
