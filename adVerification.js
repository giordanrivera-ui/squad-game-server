// ==================== ADMOB SERVER-SIDE VERIFICATION (SSV) ====================
// When a player finishes a rewarded ad, Google calls our server directly with a
// signed URL. This module checks that signature against Google's public keys,
// so the server only trusts rewards Google itself confirms. The app's word is
// never enough.
//
// Docs: https://developers.google.com/admob/android/ssv
const crypto = require('crypto');

const VERIFIER_KEYS_URL = 'https://www.gstatic.com/admob/reward/verifier-keys.json';
const KEY_CACHE_MS = 12 * 60 * 60 * 1000; // Google says never cache longer than 24h

let cachedKeys = null;       // Map keyId(string) -> KeyObject
let cachedAt = 0;

async function loadKeys(force = false) {
  if (!force && cachedKeys && Date.now() - cachedAt < KEY_CACHE_MS) return cachedKeys;

  const res = await fetch(VERIFIER_KEYS_URL);
  if (!res.ok) throw new Error(`AdMob key fetch failed: HTTP ${res.status}`);
  const json = await res.json();

  const keys = new Map();
  for (const k of json.keys || []) {
    keys.set(String(k.keyId), crypto.createPublicKey({
      key: Buffer.from(k.base64, 'base64'),
      format: 'der',
      type: 'spki',
    }));
  }
  cachedKeys = keys;
  cachedAt = Date.now();
  return keys;
}

// For tests only: use these keys instead of downloading Google's.
function setKeysForTesting(map) {
  cachedKeys = map;
  cachedAt = map ? Date.now() + 100 * 365 * 24 * 3600 * 1000 : 0;
}

/**
 * Verifies a raw SSV callback query string (everything after "?", untouched).
 * Returns { valid: true, params } or { valid: false, reason }.
 */
async function verifySsvQuery(rawQuery) {
  if (typeof rawQuery !== 'string' || !rawQuery) return { valid: false, reason: 'empty query' };

  // Google always ends the URL with "&signature=...&key_id=...".
  // The signed content is everything before "&signature=".
  const sigIndex = rawQuery.indexOf('&signature=');
  const keyIndex = rawQuery.indexOf('&key_id=');
  if (sigIndex <= 0 || keyIndex <= sigIndex) return { valid: false, reason: 'missing signature or key_id' };

  const content = rawQuery.substring(0, sigIndex);
  const signature = decodeURIComponent(rawQuery.substring(sigIndex + '&signature='.length, keyIndex));
  const keyId = decodeURIComponent(rawQuery.substring(keyIndex + '&key_id='.length));

  let keys = await loadKeys();
  let key = keys.get(keyId);
  if (!key) {
    // Keys rotate: refresh once if the one we need is unknown.
    keys = await loadKeys(true);
    key = keys.get(keyId);
  }
  if (!key) return { valid: false, reason: `unknown key_id ${keyId}` };

  let ok = false;
  try {
    ok = crypto.verify(
      'sha256',
      Buffer.from(content, 'utf8'),
      { key, dsaEncoding: 'der' },
      Buffer.from(signature, 'base64url'), // web-safe base64 of a DER ECDSA signature
    );
  } catch (_) {
    ok = false;
  }
  if (!ok) return { valid: false, reason: 'bad signature' };

  return { valid: true, params: Object.fromEntries(new URLSearchParams(rawQuery)) };
}

module.exports = { verifySsvQuery, setKeysForTesting };
