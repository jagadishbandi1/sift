// service-worker.js — extension icon + keyboard command handling, badge
// updates, and all Claude API calls (kept here so host permissions handle CORS).

import { config, hasApiKey } from '../config.js';

// ---- Strip Origin header from outbound Anthropic API calls ----
// Anthropic's edge rejects browser-origin requests (the service worker fetch
// sends `Origin: chrome-extension://…`) with 401, even when the API key is
// valid. declarativeNetRequest removes that header before the request leaves
// the browser, making it look server-side.
const ANTHROPIC_RULE_ID = 1;
chrome.runtime.onInstalled.addListener(() => installAnthropicRule());
chrome.runtime.onStartup.addListener(() => installAnthropicRule());
installAnthropicRule();

function installAnthropicRule() {
  chrome.declarativeNetRequest.updateDynamicRules({
    removeRuleIds: [ANTHROPIC_RULE_ID],
    addRules: [{
      id: ANTHROPIC_RULE_ID,
      priority: 1,
      action: {
        type: 'modifyHeaders',
        requestHeaders: [{ header: 'origin', operation: 'remove' }],
      },
      condition: {
        urlFilter: '||api.anthropic.com',
        resourceTypes: ['xmlhttprequest'],
      },
    }],
  }).catch((e) => console.error('[sift] failed to install DNR rule:', e));
}

// ---- Toggle the sidebar on icon click or Cmd/Ctrl+Shift+F ----
chrome.action.onClicked.addListener((tab) => sendToggle(tab.id));
chrome.commands.onCommand.addListener((cmd, tab) => {
  if (cmd === '_execute_action' && tab) sendToggle(tab.id);
});

function sendToggle(tabId) {
  if (typeof tabId !== 'number') return;
  chrome.tabs.sendMessage(tabId, { type: 'toggle' }).catch(() => {
    // Content script not present (e.g. chrome:// page) — nothing to do.
  });
}

// ---- Message router ----
chrome.runtime.onMessage.addListener((msg, sender, sendResponse) => {
  if (!msg || !msg.type) return;

  if (msg.type === 'badge') {
    if (sender.tab) {
      chrome.action.setBadgeBackgroundColor({ color: '#2a2a2c', tabId: sender.tab.id });
      chrome.action.setBadgeText({ text: msg.text || '', tabId: sender.tab.id });
    }
    return;
  }

  if (msg.type === 'llmScan') {
    if (!hasApiKey()) {
      sendResponse({ ok: false, error: 'no api key — paste one into src/config.js' });
      return false;
    }
    llmScan(msg.payload)
      .then((attributes) => {
        console.log('[sift] llm scan returned', attributes.length, 'attributes');
        sendResponse({ ok: true, attributes });
      })
      .catch((e) => {
        console.error('[sift] llm scan failed:', e);
        sendResponse({ ok: false, error: e.message || String(e) });
      });
    return true; // async
  }

  if (msg.type === 'nlSearch') {
    if (!hasApiKey()) {
      sendResponse({ ok: false, error: 'no api key — paste one into src/config.js' });
      return false;
    }
    nlSearch(msg.payload)
      .then((filters) => sendResponse({ ok: true, filters }))
      .catch((e) => {
        console.error('[sift] nl search failed:', e);
        sendResponse({ ok: false, error: e.message || String(e) });
      });
    return true; // async
  }
});

// ---- Claude API ----
async function callClaude(system, userContent, maxTokens = 1024) {
  if (!hasApiKey()) throw new Error('No API key configured');
  const res = await fetch(config.API_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      'x-api-key': config.CLAUDE_API_KEY,
      'anthropic-version': config.ANTHROPIC_VERSION,
    },
    body: JSON.stringify({
      model: config.MODEL,
      max_tokens: maxTokens,
      // Pin determinism so the same page produces the same filter set on every
      // scan instead of shuffling chip values between visits.
      temperature: 0,
      system,
      messages: [{ role: 'user', content: userContent }],
    }),
  });
  if (!res.ok) throw new Error(`API ${res.status}`);
  const data = await res.json();
  const text = (data.content || []).map((b) => b.text || '').join('');
  return extractJSON(text);
}

// Pull the first JSON object out of a model response. Tolerant of markdown
// code fences, leading prose, and trailing commentary.
function extractJSON(text) {
  const fenced = text.match(/```(?:json)?\s*(\{[\s\S]*?\})\s*```/i);
  if (fenced) {
    try { return JSON.parse(fenced[1]); } catch { /* fall through */ }
  }
  const start = text.indexOf('{');
  const end = text.lastIndexOf('}');
  if (start === -1 || end === -1) throw new Error('No JSON found in model response');
  return JSON.parse(text.slice(start, end + 1));
}

const LLM_SCAN_SYSTEM = `You design the filter UI for a Chrome extension that
helps users narrow down content on ANY webpage. Given a page hostname and a
sample of item text from that page, propose the MOST USEFUL set of filters for
that page.

Your output should be BETTER than the site's own filter UI — more useful, more
specific, more opinionated. Pick filters a thoughtful shopper / job-seeker /
reader would actually use. Don't just mirror obvious categories.

Output ONLY valid JSON: {"attributes": [ … ]}

Each attribute is one of:
- Category chips: {"name":"…", "type":"category", "values":["…","…", …]}
- Range slider: {"name":"…", "type":"range", "extractor":"price"|"rating"|"reviews"|"discount"|"salary", "min":N, "max":N}
- Date range:   {"name":"…", "type":"date", "extractor":"date"}

CRITICAL RULES (the filters break if you violate these):
- Each "values" string MUST appear as a literal substring in at least 2 sample
  items. If items say "SWEATS", the value is "sweats" — NOT "sweatpants". If
  items say "tee", value is "tee" — NOT "t-shirt". Use the words the page uses.
- Before including a value, mentally check: does this exact string appear in
  the samples? If no, drop it.
- Each filter must have at least 2 values that each match 2+ items. If a
  filter only has 1 valid value left after this check, drop the whole filter.
- Skip "Use Case", "Style", "Vibe" and similar abstract filters unless the
  sample items literally contain those words. Concrete > clever.

OTHER RULES:
- Return 5–8 filters. Be opinionated but accurate.
- "name" is short, Title Case, user-facing ("Brand", "Color", "Fit", "Item Type",
  "Material", "Collection", "Battery Life").
- For category: lowercase values. Cap values at 12.
- For range: use the listed extractor ids (price/rating/reviews/discount/salary).
  Sift parses these from raw text; just give reasonable min/max.
- Prefer specific over generic: "Fit" (slim/relaxed/baggy) over "Style";
  "Item Type" (joggers/sweats/hoodie) over "Type".
- Match the page's domain: shopping → Brand, Item Type, Color, Fit, Material;
  jobs → Level, Location Type, Salary; real estate → Beds, Type, Price, Sqft.

Domain examples (don't copy verbatim — adapt):
- Soccer jerseys / sportswear: "Team" (chips), "Size", "Color", "Style"
  (home/away/training), "Use Case" (match/casual).
- Streetwear / apparel: "Item Type", "Fit", "Color", "Material", "Length",
  "Graphic" (logo/print/plain).
- Headphones: "Type" (over-ear/in-ear), "Connectivity", "ANC" (yes/no),
  "Use Case" (gaming/studio/travel), "Brand", "Price", "Rating".
- Job board: "Level", "Location Type", "Salary", "Tech Stack" (chips of
  technologies you see), "Company".
- Real estate: "Beds", "Baths", "Property Type", "Price", "Sqft".`;

async function llmScan({ sample, hostname }) {
  const userContent = `Page hostname: ${hostname || 'unknown'}

Sample item text (one item per line):
${sample.map((s, i) => `${i + 1}. ${s}`).join('\n')}

Return ONLY valid JSON: {"attributes":[ … ]} with 5–8 filters tailored to this page. Be opinionated; aim to beat the site's own filter UI.`;
  const json = await callClaude(LLM_SCAN_SYSTEM, userContent, 2048);
  if (!json || !Array.isArray(json.attributes)) throw new Error('Bad schema');
  return json.attributes;
}

const NL_SYSTEM = `You translate a natural-language filter query into structured
filters for a webpage filtering tool. Given the available filter attributes and
a user query, return ONLY valid JSON: {"filters":[...]}.
Each filter references an attribute by its exact "attribute" name:
- category: {"attribute","values":[...]} using values from that attribute.
- range: {"attribute","min":number} and/or {"max":number}.
- text: {"attribute","query":"..."}.
Only include attributes the query actually constrains. Omit everything else.`;

async function nlSearch({ query, attributes }) {
  const userContent = `Available attributes:\n${JSON.stringify(attributes)}\n\nQuery: "${query}"\n\nReturn {"filters":[...]}.`;
  const json = await callClaude(NL_SYSTEM, userContent, 768);
  if (!json || !Array.isArray(json.filters)) throw new Error('Bad filters');
  return json.filters;
}
