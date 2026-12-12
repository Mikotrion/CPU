import http from 'node:http';
import https from 'node:https';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import QRCode from 'qrcode';
import { Store, AppError } from './store.js';

const root = fileURLToPath(new URL('../', import.meta.url));
const files = new Map([
  ['/', ['public/index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['public/app.js', 'text/javascript; charset=utf-8']],
  ['/styles.css', ['public/styles.css', 'text/css; charset=utf-8']],
  ['/mobile/', ['public/mobile/index.html', 'text/html; charset=utf-8']],
  ['/mobile/mobile.js', ['public/mobile/mobile.js', 'text/javascript; charset=utf-8']],
  ['/mobile/mobile.css', ['public/mobile/mobile.css', 'text/css; charset=utf-8']],
  ['/mobile/protocol.mjs', ['public/mobile/protocol.mjs', 'text/javascript; charset=utf-8']],
  ['/vendor/jsQR.js', ['node_modules/jsqr/dist/jsQR.js', 'text/javascript; charset=utf-8']]
]);

export function createApp({ store = new Store(), origin = 'http://localhost:3000', tls, rateLimit = true } = {}) {
  const parsed = new URL(origin);
  if (!['http:','https:'].includes(parsed.protocol) || parsed.origin !== origin || parsed.username || parsed.password)
    throw new Error('PUBLIC_ORIGIN musi zawierać sam adres HTTP/HTTPS bez ścieżki i końcowego ukośnika.');
  const secure = parsed.protocol === 'https:';
  const buckets = new Map();
  let nextSweep = Date.now() + 60000;

  function limit(req, category, max) {
    if (!rateLimit) return;
    const now = Date.now();
    if (now > nextSweep) {
      for (const [key, item] of buckets) if (item.expires < now) buckets.delete(key);
      nextSweep = now + 60000;
    }
    const key = `${category}:${req.socket.remoteAddress}`;
    let item = buckets.get(key);
    if (!item || item.expires < now) { item = { count: 0, expires: now + 300000 }; buckets.set(key, item); }
    if (++item.count > max) throw new AppError(429, 'RATE_LIMIT', 'Za dużo prób. Spróbuj ponownie za kilka minut.');
  }

  function cookie(name, value, maxAge, path = '/') {
    return `${name}=${value}; Path=${path}; HttpOnly; SameSite=Strict; Max-Age=${maxAge}${secure ? '; Secure' : ''}`;
  }
  function setCookie(res, value) {
    const existing = res.getHeader('Set-Cookie') ?? [];
    res.setHeader('Set-Cookie', [...existing, value]);
  }
  function parseCookies(req) {
    return Object.fromEntries((req.headers.cookie ?? '').split(';').map(v => v.trim().split('=')).filter(pair => pair.length === 2));
  }
  function json(res, status, body) {
    res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
    res.end(JSON.stringify(body));
  }
  async function body(req) {
    if (!req.headers['content-type']?.startsWith('application/json')) throw new AppError(415, 'JSON_REQUIRED', 'Wymagane są dane JSON.');
    const chunks = []; let bytes = 0;
    for await (const chunk of req) {
      bytes += chunk.length;
      if (bytes > 524288) throw new AppError(413, 'BODY_TOO_LARGE', 'Przesłane dane są za duże.');
      chunks.push(chunk);
    }
    try {
      const result = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
      if (!result || typeof result !== 'object' || Array.isArray(result)) throw new Error();
      return result;
    } catch { throw new AppError(400, 'INVALID_JSON', 'Nieprawidłowy format danych.'); }
  }
  function auth(cookies, kind) {
    const session = store.authenticate(cookies[kind === 'mobile' ? 'bg_mobile' : 'bg_session'], kind);
    if (!session) throw new AppError(401, 'UNAUTHORIZED', 'Zaloguj się ponownie.');
    return session;
  }
  function browserLabel(req) {
    const ua = req.headers['user-agent'] ?? '';
    const browser = /Edg\//.test(ua) ? 'Microsoft Edge' : /Firefox\//.test(ua) ? 'Firefox' : /Chrome\//.test(ua) ? 'Chrome' : /Safari\//.test(ua) ? 'Safari' : 'Przeglądarka';
    const os = /Windows/.test(ua) ? 'Windows' : /Macintosh/.test(ua) ? 'macOS' : /Linux/.test(ua) ? 'Linux' : 'inne urządzenie';
    return `${browser} · ${os}`;
  }

  const handler = async (req, res) => {
    res.setHeader('Cache-Control', 'no-store');
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Permissions-Policy', 'camera=(self), microphone=(), geolocation=()');
    res.setHeader('Content-Security-Policy', "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data: blob:; connect-src 'self'; media-src 'self' blob:; frame-ancestors 'none'; base-uri 'none'; form-action 'self'");
    try {
      if (req.headers.host !== parsed.host) throw new AppError(421, 'WRONG_HOST', `Otwórz stronę pod adresem ${origin}.`);
      if (!['GET','POST'].includes(req.method)) throw new AppError(405, 'METHOD_NOT_ALLOWED', 'Niedozwolona metoda.');
      const url = new URL(req.url, origin);
      const path = url.pathname;
      if (req.method === 'POST') {
        if (req.headers.origin !== origin || req.headers['sec-fetch-site'] === 'cross-site')
          throw new AppError(403, 'ORIGIN_REJECTED', 'Żądanie musi pochodzić ze strony projektu.');
      }
      const cookies = parseCookies(req);
      if (req.method === 'GET' && path === '/api/session') {
        const session = store.authenticate(cookies.bg_session, 'browser');
        return json(res, 200, session ? { user: session.user, sessionExpiresAt: session.expiresAt } : { user: null });
      }
      if (req.method === 'GET' && path === '/api/mobile/me') {
        const session = auth(cookies, 'mobile');
        return json(res, 200, { user: session.user });
      }
      if (req.method === 'POST' && ['/api/mobile/register','/api/mobile/login'].includes(path)) {
        limit(req, 'credentials', 20);
        const data = await body(req);
        const user = path.endsWith('register') ? await store.register(data) : await store.login(data);
        const session = store.newSession(user.id, 'mobile', cookies.bg_mobile);
        setCookie(res, cookie('bg_mobile', session.token, 30 * 86400));
        return json(res, 200, { user });
      }
      if (req.method === 'POST' && path === '/api/mobile/logout') {
        await body(req);
        if (cookies.bg_mobile) store.revoke(cookies.bg_mobile, 'mobile');
        setCookie(res, cookie('bg_mobile', '', 0));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'POST' && ['/api/mobile/inspect','/api/mobile/approve','/api/mobile/deny'].includes(path)) {
        const { user } = auth(cookies, 'mobile');
        limit(req, 'decision', 120);
        const data = await body(req);
        if (path.endsWith('inspect')) return json(res, 200, store.inspect(data.token));
        return json(res, 200, store.decide(data.token, user.id, path.endsWith('approve') ? 'approved' : 'denied'));
      }
      if (req.method === 'POST' && path === '/api/qr') {
        limit(req, 'qr', 60);
        await body(req);
        const attempt = store.createAttempt(cookies.bg_pending, browserLabel(req));
        const data = `${origin}/mobile/#token=${attempt.token}`;
        const qrSvg = await QRCode.toString(data, { type: 'svg', errorCorrectionLevel: 'M', margin: 2, width: 260 });
        setCookie(res, cookie('bg_pending', attempt.browserToken, 600, '/api/qr'));
        return json(res, 200, { qrSvg, code: attempt.code, expiresAt: attempt.expiresAt });
      }
      if (req.method === 'GET' && path === '/api/qr/status') return json(res, 200, store.status(cookies.bg_pending));
      if (req.method === 'POST' && path === '/api/qr/consume') {
        await body(req);
        const session = store.consume(cookies.bg_pending, cookies.bg_session);
        setCookie(res, cookie('bg_session', session.token, 8 * 3600));
        setCookie(res, cookie('bg_pending', '', 0, '/api/qr'));
        return json(res, 200, { user: session.user, sessionExpiresAt: session.expiresAt });
      }
      if (req.method === 'POST' && path === '/api/logout') {
        await body(req);
        if (cookies.bg_session) store.revoke(cookies.bg_session, 'browser');
        setCookie(res, cookie('bg_session', '', 0));
        return json(res, 200, { ok: true });
      }
      if (req.method === 'GET' && path === '/mobile') { res.writeHead(302, { Location: '/mobile/' }); return res.end(); }
      const file = files.get(path);
      if (req.method === 'GET' && file) {
        const bytes = await readFile(root + file[0]);
        res.writeHead(200, { 'Content-Type': file[1] });
        return res.end(bytes);
      }
      throw new AppError(404, 'NOT_FOUND', 'Nie znaleziono strony.');
    } catch (error) {
      if (error instanceof AppError) return json(res, error.status, { error: error.message, code: error.code });
      console.error('Błąd żądania:', error.code ?? error.name);
      if (!res.headersSent) return json(res, 500, { error: 'Wystąpił błąd serwera. Spróbuj ponownie.', code: 'INTERNAL_ERROR' });
      res.end();
    }
  };
  const server = tls ? https.createServer(tls, handler) : http.createServer(handler);
  server.requestTimeout = 15000;
  server.headersTimeout = 10000;
  return { server, store };
}
