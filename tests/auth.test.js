import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import { createHash, scryptSync } from 'node:crypto';
import { createApp } from '../server/app.js';
import { Store } from '../server/store.js';

const defaultOrigin = 'http://localhost:3000';
const password = 'testowe-haslo-123456';

async function harness(t, { filename, clock, origin = defaultOrigin } = {}) {
  const store = new Store(filename, clock);
  let attempt;
  const createAttempt = store.createAttempt.bind(store);
  store.createAttempt = (...args) => {
    attempt = createAttempt(...args);
    return attempt;
  };
  const { server } = createApp({ store, origin, rateLimit: false });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  let closed = false;
  const close = async () => {
    if (closed) return;
    closed = true;
    await new Promise((resolve, reject) => server.close(error => error ? reject(error) : resolve()));
    store.close();
  };
  t.after(close);

  function client(initialCookies = {}) {
    const cookies = { ...initialCookies };
    async function request(method, path, data, extraHeaders = {}) {
      const payload = data === undefined ? undefined : JSON.stringify(data);
      const headers = {
        host: new URL(origin).host,
        origin,
        'content-type': 'application/json',
        cookie: Object.entries(cookies).map(([name, value]) => `${name}=${value}`).join('; '),
        ...extraHeaders
      };
      for (const key of Object.keys(headers)) if (headers[key] === null) delete headers[key];
      return new Promise((resolve, reject) => {
        const req = http.request({ hostname: '127.0.0.1', port: server.address().port, method, path, headers }, res => {
          let text = '';
          res.setEncoding('utf8');
          res.on('data', chunk => { text += chunk; });
          res.on('end', () => {
            for (const line of res.headers['set-cookie'] ?? []) {
              const [name, value] = line.split(';')[0].split('=');
              if (value) cookies[name] = value;
              else delete cookies[name];
            }
            let body;
            try { body = JSON.parse(text); } catch { body = text; }
            resolve({ status: res.statusCode, headers: res.headers, body });
          });
        });
        req.on('error', reject);
        req.end(payload);
      });
    }
    return { cookies, request, get: path => request('GET', path), post: (path, data = {}, headers) => request('POST', path, data, headers) };
  }

  async function register(name = 'Alicja') {
    const phone = client();
    const result = await phone.post('/api/mobile/register', { name, login: name, email: `${name.toLowerCase()}@example.test`, password });
    assert.equal(result.status, 200);
    assert.equal(result.body.user.login, name.toLowerCase());
    assert.ok(phone.cookies.bg_mobile);
    return { phone, user: result.body.user };
  }

  async function qr(browser) {
    const result = await browser.post('/api/qr');
    assert.equal(result.status, 200);
    assert.match(result.body.qrSvg, /^<svg/);
    assert.equal(result.body.token, undefined);
    assert.ok(browser.cookies.bg_pending);
    return { ...attempt };
  }

  async function loginBrowser(phone, browser = client()) {
    const generated = await qr(browser);
    assert.equal((await phone.post('/api/mobile/approve', { token: generated.token })).status, 200);
    assert.equal((await browser.post('/api/qr/consume')).status, 200);
    return browser;
  }

  return { store, client, register, qr, loginBrowser, close, get attempt() { return attempt; } };
}

test('QR logs in only the initiating browser; its public token cannot redeem the session', async t => {
  const h = await harness(t);
  const { phone, user } = await h.register();
  const browser = h.client();
  const stranger = h.client();
  const generated = await h.qr(browser);
  assert.notEqual(generated.token, generated.browserToken);
  assert.equal((await browser.get('/api/qr/status')).body.status, 'pending');
  assert.equal((await stranger.post('/api/mobile/inspect', { token: generated.token })).status, 401);
  assert.equal((await stranger.post('/api/mobile/approve', { token: generated.token })).status, 401);
  assert.equal((await stranger.post('/api/mobile/deny', { token: generated.token })).status, 401);
  assert.equal((await browser.post('/api/qr/consume')).status, 409);
  const inspect = await phone.post('/api/mobile/inspect', { token: generated.token });
  assert.equal(inspect.status, 200);
  assert.equal(inspect.body.code, generated.code);
  assert.equal((await phone.post('/api/mobile/approve', { token: generated.token })).status, 200);
  assert.equal((await browser.get('/api/qr/status')).body.status, 'approved');
  assert.equal((await stranger.get('/api/qr/status')).status, 404);
  stranger.cookies.bg_pending = generated.token;
  assert.equal((await stranger.post('/api/qr/consume')).status, 404);
  const consumed = await browser.post('/api/qr/consume');
  assert.equal(consumed.status, 200);
  assert.equal(consumed.body.user.id, user.id);
  assert.deepEqual(consumed.body.user, user);
  assert.ok(browser.cookies.bg_session);
  assert.equal(browser.cookies.bg_pending, undefined);
  assert.equal((await browser.get('/api/session')).body.user.id, user.id);
  assert.equal((await stranger.get('/api/session')).body.user, null);
  assert.equal((await phone.get('/api/session')).body.user, null);
  assert.equal((await phone.post('/api/mobile/approve', { token: generated.token })).status, 409);
  const replay = h.client({ bg_pending: generated.browserToken });
  assert.equal((await replay.post('/api/qr/consume')).status, 409);
  const cookie = consumed.headers['set-cookie'].find(value => value.startsWith('bg_session='));
  assert.match(cookie, /HttpOnly/);
  assert.match(cookie, /SameSite=Strict/);
  assert.equal(consumed.headers['cache-control'], 'no-store');
});

for (const configuredOrigin of ['http://192.168.1.10:3000', 'https://localhost:3000']) {
  const secure = configuredOrigin.startsWith('https:');
  test(`${secure ? 'HTTPS' : 'HTTP'} origin preserves cookie policy throughout login, QR redemption and logout`, async t => {
    // Transport remains local HTTP: this test exercises configured-origin cookie policy, not TLS.
    const h = await harness(t, { origin: configuredOrigin });
    const phone = h.client();
    function checkCookie(response, name, { path = '/', deleted = false } = {}) {
      const value = response.headers['set-cookie']?.find(cookie => cookie.startsWith(`${name}=`));
      assert.ok(value, `${name} must be set`);
      const attributes = value.split(';').map(part => part.trim());
      assert.ok(attributes.includes('HttpOnly'));
      assert.ok(attributes.includes('SameSite=Strict'));
      assert.ok(attributes.includes(`Path=${path}`));
      assert.equal(attributes.includes('Secure'), secure);
      assert.equal(attributes.includes('Max-Age=0'), deleted);
      if (deleted) assert.equal(attributes[0], `${name}=`);
    }
    const registered = await phone.post('/api/mobile/register', {
      name: 'Konto HTTP', login: 'http-user', email: 'http-user@example.test', password
    });
    assert.equal(registered.status, 200);
    checkCookie(registered, 'bg_mobile');
    const mobileLogout = await phone.post('/api/mobile/logout');
    assert.equal(mobileLogout.status, 200);
    checkCookie(mobileLogout, 'bg_mobile', { deleted: true });
    const login = await phone.post('/api/mobile/login', { login: 'http-user', password });
    assert.equal(login.status, 200);
    checkCookie(login, 'bg_mobile');

    const browser = h.client();
    const generated = await browser.post('/api/qr');
    assert.equal(generated.status, 200);
    checkCookie(generated, 'bg_pending', { path: '/api/qr' });
    const attempt = h.attempt;
    const inspected = await phone.post('/api/mobile/inspect', { token: attempt.token });
    assert.equal(inspected.status, 200);
    assert.equal(inspected.body.code, generated.body.code);
    assert.equal((await phone.post('/api/mobile/approve', { token: attempt.token })).status, 200);
    const redeemed = await browser.post('/api/qr/consume');
    assert.equal(redeemed.status, 200);
    assert.deepEqual(redeemed.body.user, registered.body.user);
    checkCookie(redeemed, 'bg_session');
    checkCookie(redeemed, 'bg_pending', { path: '/api/qr', deleted: true });
    assert.deepEqual((await browser.get('/api/session')).body.user, registered.body.user);

    const otherOrigin = configuredOrigin.replace(/^https?:/, secure ? 'http:' : 'https:');
    assert.equal((await browser.post('/api/logout', {}, { origin: otherOrigin })).status, 403);
    assert.equal((await phone.post('/api/mobile/approve', { token: attempt.token })).status, 409);
    assert.equal((await h.client({ bg_pending: attempt.browserToken }).post('/api/qr/consume')).status, 409);
    const logout = await browser.post('/api/logout');
    assert.equal(logout.status, 200);
    checkCookie(logout, 'bg_session', { deleted: true });
    assert.equal((await browser.get('/api/session')).body.user, null);
    assert.equal((await h.client({ bg_pending: attempt.browserToken }).post('/api/qr/consume')).status, 409);
  });
}

test('parallel approvals and redemptions produce exactly one authenticated browser session', async t => {
  const h = await harness(t);
  const alice = await h.register('Alicja');
  const bob = await h.register('Bartek');
  const browser = h.client();
  const generated = await h.qr(browser);
  const approvals = await Promise.all([
    alice.phone.post('/api/mobile/approve', { token: generated.token }),
    bob.phone.post('/api/mobile/approve', { token: generated.token })
  ]);
  assert.deepEqual(approvals.map(result => result.status).sort(), [200, 409]);
  const expectedUser = approvals[0].status === 200 ? alice.user : bob.user;
  const racers = Array.from({ length: 8 }, () => h.client({ bg_pending: generated.browserToken }));
  const results = await Promise.all(racers.map(client => client.post('/api/qr/consume')));
  assert.equal(results.filter(result => result.status === 200).length, 1);
  assert.equal(results.filter(result => result.status === 409).length, 7);
  assert.equal(results.find(result => result.status === 200).body.user.id, expectedUser.id);
  assert.equal(h.store.db.prepare("SELECT count(*) AS n FROM sessions WHERE kind = 'browser'").get().n, 1);
});

test('expiry prevents both late approval and late redemption of an already approved QR', async t => {
  let now = 1000000;
  const h = await harness(t, { clock: () => now });
  const { phone } = await h.register();
  const browser = h.client();
  const first = await h.qr(browser);
  now = first.expiresAt;
  assert.equal((await browser.get('/api/qr/status')).body.status, 'expired');
  assert.equal((await phone.post('/api/mobile/approve', { token: first.token })).status, 409);
  const second = await h.qr(browser);
  assert.equal((await phone.post('/api/mobile/approve', { token: second.token })).status, 200);
  now = second.expiresAt;
  assert.equal((await browser.post('/api/qr/consume')).status, 409);
  assert.equal((await browser.get('/api/session')).body.user, null);
});

test('denying a QR and replacing a QR permanently invalidate the previous attempt', async t => {
  const h = await harness(t);
  const { phone } = await h.register();
  const browser = h.client();
  const denied = await h.qr(browser);
  assert.equal((await phone.post('/api/mobile/deny', { token: denied.token })).status, 200);
  assert.equal((await browser.get('/api/qr/status')).body.status, 'denied');
  assert.equal((await phone.post('/api/mobile/approve', { token: denied.token })).status, 409);
  assert.equal((await browser.post('/api/qr/consume')).status, 409);
  const previous = await h.qr(browser);
  assert.equal((await phone.post('/api/mobile/approve', { token: previous.token })).status, 200);
  const current = await h.qr(browser);
  assert.notEqual(previous.token, current.token);
  assert.equal((await phone.post('/api/mobile/inspect', { token: previous.token })).status, 409);
  assert.equal((await h.client({ bg_pending: previous.browserToken }).post('/api/qr/consume')).status, 409);
  assert.equal((await browser.get('/api/qr/status')).body.status, 'pending');
  assert.equal((await phone.post('/api/mobile/approve', { token: current.token })).status, 200);
  assert.equal((await browser.post('/api/qr/consume')).status, 200);
});

test('origin and host checks prevent cross-site mutation, including unauthenticated registration', async t => {
  const h = await harness(t);
  const client = h.client();
  for (const headers of [{ origin: null }, { origin: 'https://attacker.example' }, { 'sec-fetch-site': 'cross-site' }]) {
    assert.equal((await client.post('/api/qr', {}, headers)).status, 403);
    assert.equal((await client.post('/api/mobile/register', { name: 'Alicja', login: 'alicja', email: 'a@example.test', password }, headers)).status, 403);
  }
  assert.equal((await client.post('/api/qr', {}, { host: 'attacker.example' })).status, 421);
  assert.equal((await client.post('/api/qr', {}, { 'content-type': 'text/plain' })).status, 415);
});

test('username and password are verified without case sensitivity in username; logout revokes the phone session', async t => {
  const h = await harness(t);
  const { phone, user } = await h.register();
  const stolenCookie = { ...phone.cookies };
  assert.equal((await phone.get('/api/mobile/me')).body.user.id, user.id);
  assert.equal((await phone.post('/api/mobile/logout')).status, 200);
  assert.equal((await h.client(stolenCookie).get('/api/mobile/me')).status, 401);
  assert.equal((await phone.post('/api/mobile/login', { login: user.login, password: 'incorrect' })).status, 401);
  assert.equal((await phone.post('/api/mobile/login', { login: 'nonexistent-user', password })).status, 401);
  assert.equal((await phone.get('/api/mobile/me')).status, 401);
  const login = await phone.post('/api/mobile/login', { login: user.login.toUpperCase(), password });
  assert.equal(login.status, 200);
  assert.deepEqual(login.body.user, user);
  assert.notEqual(phone.cookies.bg_mobile, stolenCookie.bg_mobile);
  assert.equal((await phone.get('/api/mobile/me')).body.user.id, user.id);
});

test('usernames are required, validated and unique regardless of case', async t => {
  const h = await harness(t);
  const { user } = await h.register();
  const client = h.client();
  const data = { name: 'Druga osoba', email: 'other@example.test', password };
  for (const login of [undefined, '', 'ab', 'a'.repeat(33), 'user name', 'żaneta', 'user@example.test', '<script>']) {
    const result = await client.post('/api/mobile/register', { ...data, login });
    assert.equal(result.status, 400, `invalid login: ${login}`);
    assert.equal(client.cookies.bg_mobile, undefined);
  }
  const duplicate = await client.post('/api/mobile/register', { ...data, login: user.login.toUpperCase() });
  assert.equal(duplicate.status, 409);
  assert.equal(client.cookies.bg_mobile, undefined);
  const valid = await client.post('/api/mobile/register', { ...data, login: 'User_02.Test-name' });
  assert.equal(valid.status, 200);
  assert.equal(valid.body.user.login, 'user_02.test-name');
});

test('consumed QR remains unusable after a database restart and after logout', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cpu-auth-test-'));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const filename = join(directory, 'auth.sqlite');
  const before = await harness(t, { filename });
  const { phone, user } = await before.register();
  const browser = before.client();
  const generated = await before.qr(browser);
  await phone.post('/api/mobile/approve', { token: generated.token });
  assert.equal((await browser.post('/api/qr/consume')).status, 200);
  const desktopCookies = { ...browser.cookies };
  const phoneCookies = { ...phone.cookies };
  await before.close();
  const after = await harness(t, { filename });
  const restoredBrowser = after.client(desktopCookies);
  const restoredPhone = after.client(phoneCookies);
  assert.equal((await restoredBrowser.get('/api/session')).body.user.id, user.id);
  assert.equal((await restoredPhone.post('/api/mobile/approve', { token: generated.token })).status, 409);
  assert.equal((await after.client({ bg_pending: generated.browserToken }).post('/api/qr/consume')).status, 409);
  assert.equal((await restoredBrowser.post('/api/logout')).status, 200);
  assert.equal((await after.client(desktopCookies).get('/api/session')).body.user, null);
  assert.equal((await after.client({ bg_pending: generated.browserToken }).post('/api/qr/consume')).status, 409);
  await after.close();
});

test('each QR browser session exposes the profile of its approving account', async t => {
  const h = await harness(t);
  const alice = await h.register('Alicja');
  const bob = await h.register('Bartek');
  const aliceBrowser = await h.loginBrowser(alice.phone);
  const bobBrowser = await h.loginBrowser(bob.phone);
  assert.deepEqual((await aliceBrowser.get('/api/session')).body.user, alice.user);
  assert.deepEqual((await bobBrowser.get('/api/session')).body.user, bob.user);
  assert.notEqual(alice.user.id, bob.user.id);
  assert.equal((await aliceBrowser.post('/api/logout')).status, 200);
  assert.equal((await aliceBrowser.get('/api/session')).body.user, null);
  assert.deepEqual((await bobBrowser.get('/api/session')).body.user, bob.user);
});

test('behavioral sample collection and export endpoints are unavailable', async t => {
  const h = await harness(t);
  const { phone } = await h.register();
  const authenticated = await h.loginBrowser(phone);
  for (const client of [h.client(), authenticated]) {
    for (const path of ['/api/samples', '/api/samples/export']) {
      assert.equal((await client.get(path)).status, 404);
      assert.equal((await client.post(path, { consent: true, events: [] })).status, 404);
    }
  }
});

test('migration preserves legacy email login, password and existing sessions', async t => {
  const directory = await mkdtemp(join(tmpdir(), 'cpu-legacy-auth-test-'));
  const filename = join(directory, 'legacy.sqlite');
  const legacy = new DatabaseSync(filename);
  const token = 'a'.repeat(43);
  const salt = '1234567890abcdef1234567890abcdef';
  const legacyUser = { id: 'legacy-user', name: 'Stare konto', email: 'legacy@example.test' };
  legacy.exec(`
    CREATE TABLE users (
      id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
      salt TEXT NOT NULL, password_hash TEXT NOT NULL
    );
    CREATE TABLE sessions (
      token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
      kind TEXT NOT NULL CHECK(kind IN ('mobile','browser')), expires_at INTEGER NOT NULL
    );
  `);
  legacy.prepare('INSERT INTO users VALUES (?, ?, ?, ?, ?)').run(
    legacyUser.id, legacyUser.name, legacyUser.email, salt, scryptSync(password, salt, 64).toString('hex')
  );
  legacy.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(
    createHash('sha256').update(token).digest('hex'), legacyUser.id, 'mobile', Date.now() + 3600000
  );
  legacy.close();
  const h = await harness(t, { filename });
  t.after(async () => { await h.close(); await rm(directory, { recursive: true, force: true }); });
  const expectedUser = { ...legacyUser, login: legacyUser.email };
  const restoredPhone = h.client({ bg_mobile: token });
  assert.deepEqual((await restoredPhone.get('/api/mobile/me')).body.user, expectedUser);
  const phone = h.client();
  assert.equal((await phone.post('/api/mobile/login', { login: legacyUser.email, password: 'wrong-password' })).status, 401);
  const loggedIn = await phone.post('/api/mobile/login', { login: legacyUser.email.toUpperCase(), password });
  assert.equal(loggedIn.status, 200);
  assert.deepEqual(loggedIn.body.user, expectedUser);
  const legacyPayload = await h.client().post('/api/mobile/login', { email: legacyUser.email, password });
  assert.equal(legacyPayload.status, 200);
  assert.deepEqual(legacyPayload.body.user, expectedUser);
  const browser = await h.loginBrowser(phone);
  assert.deepEqual((await browser.get('/api/session')).body.user, expectedUser);
  const newAccount = await h.register('Nowa_osoba');
  assert.equal(newAccount.user.login, 'nowa_osoba');
  await h.close();
  const reopened = await harness(t, { filename });
  assert.deepEqual((await reopened.client({ bg_mobile: token }).get('/api/mobile/me')).body.user, expectedUser);
  assert.equal(reopened.store.db.prepare('SELECT login FROM users WHERE id = ?').get(legacyUser.id).login, legacyUser.email);
  await reopened.close();
});
