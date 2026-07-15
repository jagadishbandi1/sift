// Sift configuration — TEMPLATE.
//
// Copy this file to `src/config.js` (which is gitignored) and paste your
// Anthropic API key below. Sift's filter generation runs entirely through the
// Claude API, so the key is required.
//
// Get a key at https://console.anthropic.com/. Never commit a real key.

export const config = {
  // Anthropic API key.
  CLAUDE_API_KEY: 'YOUR_ANTHROPIC_API_KEY_HERE',

  // Model used for filter generation + NL search. Haiku 4.5 is fast and cheap
  // for the structured-JSON tasks Sift sends; Sonnet 4.6
  // ('claude-sonnet-4-6') is smarter but slower.
  MODEL: 'claude-haiku-4-5-20251001',

  API_URL: 'https://api.anthropic.com/v1/messages',
  ANTHROPIC_VERSION: '2023-06-01',

  // Scan limits.
  MAX_ITEMS_SCANNED: 200,
  MAX_SAMPLE_ITEMS: 18,
  MAX_FILTER_ATTRIBUTES: 8,
};

export function hasApiKey() {
  const key = config.CLAUDE_API_KEY;
  if (typeof key !== 'string') return false;
  return /^sk-ant-[A-Za-z0-9_-]{20,}/.test(key);
}
