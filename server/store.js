import { DatabaseSync } from 'node:sqlite';
import { createHash, randomBytes, randomInt, scrypt, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';

const derive = promisify(scrypt);
const secret = () => randomBytes(32).toString('base64url');
const digest = value => createHash('sha256').update(value).digest('hex');
export class AppError extends Error {
  constructor(status, code, message) { super(message); this.status = status; this.code = code; }
}
const fail = (status, code, message) => { throw new AppError(status, code, message); };
const publicUser = row => ({ id: row.id, name: row.name, login: row.login, email: row.email });

export class Store {
  constructor(filename = ':memory:', clock = Date.now) {
    this.clock = clock;
    this.db = new DatabaseSync(filename);
    this.db.exec(`
      PRAGMA journal_mode = WAL;
      PRAGMA foreign_keys = ON;
      PRAGMA busy_timeout = 5000;
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY, name TEXT NOT NULL, email TEXT UNIQUE NOT NULL,
        salt TEXT NOT NULL, password_hash TEXT NOT NULL, login TEXT NOT NULL COLLATE NOCASE
      );
      CREATE TABLE IF NOT EXISTS sessions (
        token_hash TEXT PRIMARY KEY, user_id TEXT NOT NULL REFERENCES users(id),
        kind TEXT NOT NULL CHECK(kind IN ('mobile','browser')), expires_at INTEGER NOT NULL
      );
      CREATE TABLE IF NOT EXISTS attempts (
        id TEXT PRIMARY KEY, scan_hash TEXT UNIQUE NOT NULL, browser_hash TEXT UNIQUE NOT NULL,
        code TEXT NOT NULL, browser TEXT NOT NULL,
        status TEXT NOT NULL CHECK(status IN ('pending','approved','consumed','denied','cancelled')),
        expires_at INTEGER NOT NULL, user_id TEXT REFERENCES users(id)
      );
      CREATE INDEX IF NOT EXISTS session_expiry ON sessions(expires_at);
    `);
    // Preserve existing accounts and sessions when upgrading the email-only schema.
    if (!this.db.prepare('PRAGMA table_info(users)').all().some(column => column.name === 'login')) {
      this.db.exec('ALTER TABLE users ADD COLUMN login TEXT COLLATE NOCASE');
    }
    this.db.exec(`UPDATE users SET login = email WHERE login IS NULL OR login = '';
      CREATE UNIQUE INDEX IF NOT EXISTS users_login ON users(login COLLATE NOCASE);`);
  }

  transaction(fn) {
    this.db.exec('BEGIN IMMEDIATE');
    try { const result = fn(); this.db.exec('COMMIT'); return result; }
    catch (error) { this.db.exec('ROLLBACK'); throw error; }
  }

  async register({ name, login, email, password } = {}) {
    if (typeof name !== 'string' || name.trim().length < 2 || name.trim().length > 80)
      fail(400, 'INVALID_NAME', 'Podaj nazwę o długości 2–80 znaków.');
    if (typeof email !== 'string' || email.length > 254 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
      fail(400, 'INVALID_EMAIL', 'Podaj poprawny adres e-mail.');
    if (typeof login !== 'string' || !/^[a-zA-Z0-9_.-]{3,32}$/.test(login.trim()))
      fail(400, 'INVALID_LOGIN', 'Login musi mieć 3–32 znaki: litery bez polskich znaków, cyfry, kropkę, myślnik lub podkreślenie.');
    if (typeof password !== 'string' || password.length < 12 || password.length > 128)
      fail(400, 'INVALID_PASSWORD', 'Hasło musi mieć od 12 do 128 znaków.');
    const salt = randomBytes(16).toString('hex');
    const passwordHash = (await derive(password, salt, 64)).toString('hex');
    const user = { id: secret(), name: name.trim(), login: login.trim().toLowerCase(), email: email.trim().toLowerCase() };
    try {
      this.db.prepare('INSERT INTO users (id, name, email, salt, password_hash, login) VALUES (?, ?, ?, ?, ?, ?)')
        .run(user.id, user.name, user.email, salt, passwordHash, user.login);
    } catch (error) {
      if (error.message.includes('users.login')) fail(409, 'LOGIN_EXISTS', 'Ten login jest już zajęty. Wybierz inny.');
      if (error.message.includes('UNIQUE')) fail(409, 'EMAIL_EXISTS', 'Konto z tym adresem już istnieje. Zaloguj się.');
      throw error;
    }
    return user;
  }

  async login({ login, email, password } = {}) {
    const identifier = login ?? email;
    if (typeof identifier !== 'string' || identifier.length > 254 || typeof password !== 'string' || password.length > 128)
      fail(401, 'INVALID_CREDENTIALS', 'Nieprawidłowy login lub hasło.');
    const row = this.db.prepare('SELECT * FROM users WHERE login = ? COLLATE NOCASE').get(identifier.trim().toLowerCase());
    const hash = await derive(password, row?.salt ?? '00000000000000000000000000000000', 64);
    if (!row || !timingSafeEqual(hash, Buffer.from(row.password_hash, 'hex')))
      fail(401, 'INVALID_CREDENTIALS', 'Nieprawidłowy login lub hasło.');
    return publicUser(row);
  }

  newSession(userId, kind, oldToken) {
    if (oldToken) this.revoke(oldToken, kind);
    const token = secret();
    const expiresAt = this.clock() + (kind === 'mobile' ? 30 * 86400000 : 8 * 3600000);
    this.db.prepare('INSERT INTO sessions VALUES (?, ?, ?, ?)').run(digest(token), userId, kind, expiresAt);
    return { token, expiresAt };
  }

  authenticate(token, kind) {
    if (!token || !/^[\w-]{43}$/.test(token)) return null;
    const row = this.db.prepare(`SELECT u.*, s.expires_at FROM sessions s JOIN users u ON u.id = s.user_id
      WHERE s.token_hash = ? AND s.kind = ? AND s.expires_at > ?`).get(digest(token), kind, this.clock());
    return row ? { user: publicUser(row), expiresAt: row.expires_at } : null;
  }

  revoke(token, kind) {
    this.db.prepare('DELETE FROM sessions WHERE token_hash = ? AND kind = ?').run(digest(token), kind);
  }

  createAttempt(oldBrowserToken, browser = 'Przeglądarka internetowa') {
    return this.transaction(() => {
      if (oldBrowserToken) this.db.prepare(`UPDATE attempts SET status = 'cancelled'
        WHERE browser_hash = ? AND status IN ('pending','approved')`).run(digest(oldBrowserToken));
      const token = secret(), browserToken = secret();
      const code = String(randomInt(100000, 1000000)).match(/.{2}/g).join(' ');
      const expiresAt = this.clock() + 120000;
      this.db.prepare('INSERT INTO attempts VALUES (?, ?, ?, ?, ?, ?, ?, NULL)')
        .run(secret(), digest(token), digest(browserToken), code, browser.slice(0, 120), 'pending', expiresAt);
      return { token, browserToken, code, expiresAt };
    });
  }

  getAttempt(token, byBrowser = false) {
    if (typeof token !== 'string' || !/^[\w-]{43}$/.test(token)) fail(404, 'QR_NOT_FOUND', 'Nie znaleziono próby logowania. Wygeneruj nowy kod QR.');
    const column = byBrowser ? 'browser_hash' : 'scan_hash';
    const row = this.db.prepare(`SELECT * FROM attempts WHERE ${column} = ?`).get(digest(token));
    if (!row) fail(404, 'QR_NOT_FOUND', 'Nie znaleziono próby logowania. Wygeneruj nowy kod QR.');
    return row;
  }

  attemptStatus(row) {
    return ['pending', 'approved'].includes(row.status) && row.expires_at <= this.clock() ? 'expired' : row.status;
  }

  status(browserToken) {
    const row = this.getAttempt(browserToken, true);
    return { status: this.attemptStatus(row), code: row.code, expiresAt: row.expires_at };
  }

  inspect(scanToken) {
    const row = this.getAttempt(scanToken);
    const status = this.attemptStatus(row);
    if (status !== 'pending') fail(409, 'QR_UNAVAILABLE', 'Ten kod jest zużyty, odrzucony lub wygasł. Wygeneruj nowy kod na komputerze.');
    return { status, code: row.code, expiresAt: row.expires_at, browser: row.browser };
  }

  decide(scanToken, userId, decision) {
    if (!['approved','denied'].includes(decision)) throw new Error('Invalid decision');
    this.getAttempt(scanToken);
    const result = this.db.prepare(`UPDATE attempts SET status = ?, user_id = ?
      WHERE scan_hash = ? AND status = 'pending' AND expires_at > ?`).run(decision, userId, digest(scanToken), this.clock());
    if (result.changes !== 1) fail(409, 'QR_UNAVAILABLE', 'Ten kod został już użyty, odrzucony albo wygasł.');
    return { ok: true };
  }

  consume(browserToken, oldSessionToken) {
    return this.transaction(() => {
      const row = this.getAttempt(browserToken, true);
      const result = this.db.prepare(`UPDATE attempts SET status = 'consumed'
        WHERE id = ? AND status = 'approved' AND expires_at > ?`).run(row.id, this.clock());
      if (result.changes !== 1) fail(409, 'QR_UNAVAILABLE', 'Ta próba nie jest zatwierdzona, wygasła lub została już wykorzystana.');
      const session = this.newSession(row.user_id, 'browser', oldSessionToken);
      const user = publicUser(this.db.prepare('SELECT * FROM users WHERE id = ?').get(row.user_id));
      return { ...session, user };
    });
  }

  close() { this.db.close(); }
}
