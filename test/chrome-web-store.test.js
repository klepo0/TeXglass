'use strict';
// Tests for browser/chrome-web-store.js, the Browser release workflow's
// Chrome Web Store step, against a fake fetch (no network).
const test = require('node:test');
const assert = require('node:assert');
const crypto = require('crypto');
const fs = require('fs');
const os = require('os');
const path = require('path');
const cws = require('../browser/chrome-web-store.js');

const ROOT = path.join(__dirname, '..');

function tmpZip() {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'cws-')), 'ext.zip');
  fs.writeFileSync(f, 'PK fake');
  return f;
}

function fakeFetch(routes) {
  const calls = [];
  const fn = async (url, opts = {}) => {
    calls.push({ url, opts });
    for (const [match, reply] of routes) {
      if (url.includes(match)) {
        const r = typeof reply === 'function' ? reply(url, opts, calls) : reply;
        const body = typeof r.body === 'string' ? r.body : JSON.stringify(r.body || {});
        return {
          ok: (r.status || 200) < 400,
          status: r.status || 200,
          text: async () => body,
          json: async () => JSON.parse(body),
        };
      }
    }
    throw new Error(`unexpected fetch ${url}`);
  };
  fn.calls = calls;
  return fn;
}

const OAUTH = {
  CWS_PUBLISHER_ID: 'pub1',
  CWS_EXTENSION_ID: 'abcdefghijklmnopabcdefghijklmnop',
  CWS_CLIENT_ID: 'id',
  CWS_CLIENT_SECRET: 'secret',
  CWS_REFRESH_TOKEN: 'refresh',
};

test('the step is skipped until the publisher, item and a sign-in are all set', () => {
  assert.strictEqual(cws.missingSettings({}).length, 3);
  assert.deepStrictEqual(cws.missingSettings(OAUTH), []);
  const sa = { CWS_PUBLISHER_ID: 'p', CWS_EXTENSION_ID: 'e', CWS_SERVICE_ACCOUNT_KEY: '{}' };
  assert.deepStrictEqual(cws.missingSettings(sa), []);
  assert.match(cws.missingSettings({ ...OAUTH, CWS_REFRESH_TOKEN: '' }).join(), /CWS_SERVICE_ACCOUNT_KEY/);
});

test('a service account key becomes a signed JWT for the chromewebstore scope', async () => {
  const { privateKey, publicKey } = crypto.generateKeyPairSync('rsa', { modulusLength: 2048 });
  const key = {
    client_email: 'release@example.iam.gserviceaccount.com',
    private_key: privateKey.export({ type: 'pkcs8', format: 'pem' }),
    private_key_id: 'k1',
  };
  const jwt = cws.serviceAccountAssertion(key, 1000);
  const [h, c, sig] = jwt.split('.');
  assert.deepStrictEqual(JSON.parse(Buffer.from(h, 'base64url')), { alg: 'RS256', typ: 'JWT', kid: 'k1' });
  const claims = JSON.parse(Buffer.from(c, 'base64url'));
  assert.strictEqual(claims.iss, key.client_email);
  assert.strictEqual(claims.scope, cws.SCOPE);
  assert.strictEqual(claims.aud, 'https://oauth2.googleapis.com/token');
  assert.strictEqual(claims.exp - claims.iat, 3600);
  assert.ok(crypto.createVerify('RSA-SHA256').update(`${h}.${c}`).verify(publicKey, Buffer.from(sig, 'base64url')));

  const f = fakeFetch([['oauth2', { body: { access_token: 'T' } }]]);
  const token = await cws.accessToken({ CWS_SERVICE_ACCOUNT_KEY: JSON.stringify(key) }, f);
  assert.strictEqual(token, 'T');
  const sent = new URLSearchParams(f.calls[0].opts.body.toString());
  assert.strictEqual(sent.get('grant_type'), 'urn:ietf:params:oauth:grant-type:jwt-bearer');
});

test('uploads, waits for processing, then submits with the v2 API', async () => {
  let polls = 0;
  const f = fakeFetch([
    ['oauth2', { body: { access_token: 'T' } }],
    [':upload', { body: { uploadState: 'IN_PROGRESS' } }],
    [':fetchStatus', () => ({ body: { lastAsyncUploadState: ++polls < 2 ? 'IN_PROGRESS' : 'SUCCEEDED' } })],
    [':publish', { body: { state: 'PENDING_REVIEW' } }],
  ]);
  const r = await cws.publish({ zip: tmpZip(), env: OAUTH, fetchImpl: f, log() {}, sleep: async () => {} });
  assert.deepStrictEqual(r, { status: 'submitted', state: 'PENDING_REVIEW' });
  const urls = f.calls.map((c) => c.url);
  assert.strictEqual(urls[1], 'https://chromewebstore.googleapis.com/upload/v2/publishers/pub1/items/abcdefghijklmnopabcdefghijklmnop:upload');
  assert.strictEqual(urls.at(-1), 'https://chromewebstore.googleapis.com/v2/publishers/pub1/items/abcdefghijklmnopabcdefghijklmnop:publish');
  assert.strictEqual(f.calls[1].opts.headers.Authorization, 'Bearer T');
  assert.deepStrictEqual(JSON.parse(f.calls.at(-1).opts.body), { publishType: 'DEFAULT_PUBLISH' });
});

test('a re-run whose version the store already has is not an error; other failures are', async () => {
  const exists = fakeFetch([
    ['oauth2', { body: { access_token: 'T' } }],
    [':upload', { status: 400, body: { error: { message: 'The version of the package must be greater than the previous version' } } }],
  ]);
  const r = await cws.publish({ zip: tmpZip(), env: OAUTH, fetchImpl: exists, log() {} });
  assert.strictEqual(r.status, 'exists');

  const denied = fakeFetch([
    ['oauth2', { body: { access_token: 'T' } }],
    [':upload', { status: 403, body: { error: { message: 'The caller does not have permission' } } }],
  ]);
  await assert.rejects(cws.publish({ zip: tmpZip(), env: OAUTH, fetchImpl: denied, log() {} }), /HTTP 403/);

  const badGrant = fakeFetch([['oauth2', { status: 400, body: { error: 'invalid_grant' } }]]);
  await assert.rejects(cws.accessToken(OAUTH, badGrant), /7 days/);
});

test('the Browser release workflow runs the Chrome Web Store step on the release zip', () => {
  const wf = fs.readFileSync(path.join(ROOT, '.github/workflows/browser-release.yml'), 'utf8');
  assert.match(wf, /node browser\/chrome-web-store\.js "browser\/dist\/texglass-arxiv-chrome-\$VERSION\.zip"/);
  for (const s of ['CWS_PUBLISHER_ID', 'CWS_EXTENSION_ID', 'CWS_SERVICE_ACCOUNT_KEY', 'CWS_CLIENT_ID', 'CWS_CLIENT_SECRET', 'CWS_REFRESH_TOKEN']) {
    assert.match(wf, new RegExp(`${s}: \\$\\{\\{ secrets\\.${s} \\}\\}`));
  }
});
