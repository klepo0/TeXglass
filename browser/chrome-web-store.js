#!/usr/bin/env node
'use strict';
/**
 * Uploads the Chrome build to the Chrome Web Store and submits it for review,
 * through the Chrome Web Store API v2. The Browser release workflow runs it:
 *
 *   node browser/chrome-web-store.js browser/dist/texglass-arxiv-chrome-X.Y.Z.zip
 *
 * Settings come from the environment (repository secrets in the workflow):
 *   CWS_PUBLISHER_ID   publisher ID (Developer Dashboard > Publisher > Settings)
 *   CWS_EXTENSION_ID   the item's 32-letter ID (its Package tab)
 * and one way to sign in:
 *   CWS_SERVICE_ACCOUNT_KEY   the JSON key of a service account added to the
 *                             publisher (Developer Dashboard > Account), or
 *   CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN   an OAuth client and
 *                             a refresh token for the account that owns it.
 *
 * It needs Node 18+ (global fetch) and nothing else. Exit codes: 0 when the
 * version was submitted, or the store already has it (a re-run); 1 on errors.
 * See CONTRIBUTING.md, "Chrome Web Store".
 */
const crypto = require('crypto');
const fs = require('fs');

const API = 'https://chromewebstore.googleapis.com';
const SCOPE = 'https://www.googleapis.com/auth/chromewebstore';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';

const b64url = (buf) => Buffer.from(buf).toString('base64url');

// A signed JWT that a service account trades for an access token
// (Google's "OAuth 2.0 for server to server applications").
function serviceAccountAssertion(key, now = Math.floor(Date.now() / 1000)) {
  const header = { alg: 'RS256', typ: 'JWT' };
  if (key.private_key_id) header.kid = key.private_key_id;
  const claims = {
    iss: key.client_email,
    scope: SCOPE,
    aud: key.token_uri || TOKEN_URL,
    iat: now,
    exp: now + 3600,
  };
  const unsigned = `${b64url(JSON.stringify(header))}.${b64url(JSON.stringify(claims))}`;
  const signature = crypto.createSign('RSA-SHA256').update(unsigned).sign(key.private_key);
  return `${unsigned}.${b64url(signature)}`;
}

async function accessToken(env, fetchImpl = fetch) {
  let body;
  if (env.CWS_SERVICE_ACCOUNT_KEY) {
    let key;
    try { key = JSON.parse(env.CWS_SERVICE_ACCOUNT_KEY); } catch {
      throw new Error('CWS_SERVICE_ACCOUNT_KEY is not JSON: paste the whole downloaded key file');
    }
    if (!key.client_email || !key.private_key) {
      throw new Error('CWS_SERVICE_ACCOUNT_KEY has no client_email / private_key: use a service account JSON key');
    }
    body = new URLSearchParams({
      grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer',
      assertion: serviceAccountAssertion(key),
    });
  } else {
    body = new URLSearchParams({
      grant_type: 'refresh_token',
      client_id: env.CWS_CLIENT_ID,
      client_secret: env.CWS_CLIENT_SECRET,
      refresh_token: env.CWS_REFRESH_TOKEN,
    });
  }
  const res = await fetchImpl(TOKEN_URL, { method: 'POST', body });
  const json = await res.json().catch(() => ({}));
  if (!res.ok || !json.access_token) {
    const why = json.error_description || json.error || `HTTP ${res.status}`;
    const hint = json.error === 'invalid_grant' && !env.CWS_SERVICE_ACCOUNT_KEY
      ? ' (a refresh token from an OAuth app still in "Testing" expires after 7 days; publish the app or use a service account)'
      : '';
    throw new Error(`Google sign-in failed: ${why}${hint}`);
  }
  return json.access_token;
}

// Which settings are missing; empty when the step can run.
function missingSettings(env) {
  const missing = ['CWS_PUBLISHER_ID', 'CWS_EXTENSION_ID'].filter((k) => !env[k]);
  if (!env.CWS_SERVICE_ACCOUNT_KEY) {
    const oauth = ['CWS_CLIENT_ID', 'CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN'];
    if (oauth.some((k) => !env[k])) missing.push('CWS_SERVICE_ACCOUNT_KEY (or CWS_CLIENT_ID, CWS_CLIENT_SECRET, CWS_REFRESH_TOKEN)');
  }
  return missing;
}

// The store refuses a package whose version isn't above the one it has.
// That only happens on a re-run, so it counts as done.
const alreadyThere = (text) => /version/i.test(text) && /(greater|higher|larger|already|must be)/i.test(text);

async function publish({ zip, env, fetchImpl = fetch, log = console.log, sleep, pollMs = 5000, tries = 60 }) {
  const wait = sleep || ((ms) => new Promise((r) => setTimeout(r, ms)));
  const item = `publishers/${env.CWS_PUBLISHER_ID}/items/${env.CWS_EXTENSION_ID}`;
  const token = await accessToken(env, fetchImpl);
  const auth = { Authorization: `Bearer ${token}` };

  log(`Uploading ${zip}`);
  const up = await fetchImpl(`${API}/upload/v2/${item}:upload`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/zip' },
    body: fs.readFileSync(zip),
  });
  const upText = await up.text();
  let upJson = {};
  try { upJson = JSON.parse(upText); } catch {}
  if (!up.ok) {
    if (alreadyThere(upText)) return { status: 'exists', detail: upText };
    throw new Error(`Upload failed (HTTP ${up.status}): ${upText}`);
  }
  let state = upJson.uploadState;
  for (let i = 0; /IN_PROGRESS/.test(state || '') && i < tries; i++) {
    await wait(pollMs);
    const st = await fetchImpl(`${API}/v2/${item}:fetchStatus`, { headers: auth });
    const stJson = await st.json().catch(() => ({}));
    if (!st.ok) throw new Error(`Status check failed (HTTP ${st.status}): ${JSON.stringify(stJson)}`);
    state = stJson.lastAsyncUploadState || state;
  }
  if (state !== 'SUCCEEDED') {
    if (alreadyThere(upText)) return { status: 'exists', detail: upText };
    throw new Error(`Upload did not succeed (${state || 'no state'}): ${upText}`);
  }
  log(`Uploaded version ${upJson.crxVersion || '(processing)'}`);

  const pub = await fetchImpl(`${API}/v2/${item}:publish`, {
    method: 'POST',
    headers: { ...auth, 'Content-Type': 'application/json' },
    body: JSON.stringify({ publishType: 'DEFAULT_PUBLISH' }),
  });
  const pubText = await pub.text();
  if (!pub.ok) throw new Error(`Submit for review failed (HTTP ${pub.status}): ${pubText}`);
  let pubJson = {};
  try { pubJson = JSON.parse(pubText); } catch {}
  for (const w of (pubJson.warningInfo && pubJson.warningInfo.warnings) || []) {
    log(`::warning::Chrome Web Store: ${w.reason || ''} ${w.description || ''}`.trim());
  }
  return { status: 'submitted', state: pubJson.state };
}

async function main() {
  const zip = process.argv[2];
  if (!zip || !fs.existsSync(zip)) {
    console.error(`::error::No zip at ${zip || '(none given)'}`);
    process.exit(1);
  }
  const missing = missingSettings(process.env);
  if (missing.length) {
    console.log(`::notice::Chrome Web Store secrets not set (${missing.join(', ')}); skipping Chrome Web Store`);
    return;
  }
  try {
    const r = await publish({ zip, env: process.env });
    if (r.status === 'exists') {
      console.log(`::notice::Chrome Web Store already has this version; skipping (${r.detail.slice(0, 300)})`);
    } else {
      console.log(`Submitted for review (state ${r.state || 'unknown'}); it goes live when Google approves it.`);
    }
  } catch (e) {
    console.error(`::error::${e.message}`);
    process.exit(1);
  }
}

if (require.main === module) main();

module.exports = { serviceAccountAssertion, accessToken, missingSettings, publish, alreadyThere, SCOPE };
