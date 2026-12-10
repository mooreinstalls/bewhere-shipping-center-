// Login & user access.
// - Users live in SQLite (managed in Settings → Users by an admin).
// - A bootstrap admin from the environment (ADMIN_USERNAME / ADMIN_PASSWORD_HASH)
//   always works, so you can never lock yourself out.
// - Sessions are random tokens; only their SHA-256 hash is stored. HttpOnly cookie.
import crypto from 'node:crypto';
import { db } from './db.js';
import { verifyPassword, hashPassword } from './password.js';

const COOKIE = 'bw_session';
const SESSION_DAYS = Number(process.env.SESSION_DAYS || 30);
const sha = (s) => crypto.createHash('sha256').update(s).digest('hex');

function parseCookies(header = '') {
  const out = {};
  for (const part of header.split(';')) {
    const i = part.indexOf('=');
    if (i > 0) out[part.slice(0, i).trim()] = decodeURIComponent(part.slice(i + 1).trim());
  }
  return out;
}

function cookieAttrs(maxAgeSec) {
  const secure = process.env.NODE_ENV === 'production' ? '; Secure' : '';
  return `Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure}`;
}

// --- brute-force protection (in memory; resets on restart) ---
const failures = new Map();
const tooMany = (ip) => { const f = failures.get(ip); return f && f.count >= 5 && f.until > Date.now(); };
function recordFailure(ip) {
  const f = failures.get(ip) || { count: 0, until: 0 };
  f.count += 1;
  f.until = Date.now() + 15 * 60 * 1000;
  failures.set(ip, f);
}

// Dummy hash so a wrong username costs the same time as a wrong password.
const DUMMY = hashPassword(crypto.randomBytes(16).toString('hex'));

function checkCredentials(username, password) {
  const u = db.prepare('SELECT * FROM users WHERE username = ? AND active = 1').get(username);
  if (u) return verifyPassword(password, u.password_hash) ? { id: u.id, username: u.username, role: u.role } : null;
  const envUser = String(process.env.ADMIN_USERNAME || '');
  if (envUser && process.env.ADMIN_PASSWORD_HASH && username.toLowerCase() === envUser.toLowerCase()) {
    return verifyPassword(password, process.env.ADMIN_PASSWORD_HASH) ? { id: null, username: envUser, role: 'admin' } : null;
  }
  verifyPassword(password, DUMMY);
  return null;
}

export function loginHandler(req, res) {
  const ip = req.ip;
  if (tooMany(ip)) return res.status(429).json({ error: 'Too many attempts. Try again in 15 minutes.' });
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Enter username and password.' });
  }
  const user = checkCredentials(username.trim(), password);
  if (!user) {
    recordFailure(ip);
    return res.status(401).json({ error: 'Wrong username or password.' });
  }
  failures.delete(ip);
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions(token_hash, created_at, expires_at, user_id, username, role) VALUES(?,?,?,?,?,?)')
    .run(sha(token), now, now + SESSION_DAYS * 86400_000, user.id, user.username, user.role);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; ${cookieAttrs(SESSION_DAYS * 86400)}`);
  res.json({ ok: true, user: { username: user.username, role: user.role } });
}

export function logoutHandler(req, res) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha(token));
  res.setHeader('Set-Cookie', `${COOKIE}=; ${cookieAttrs(0)}`);
  res.json({ ok: true });
}

export function currentUser(req) {
  const token = parseCookies(req.headers.cookie)[COOKIE];
  if (!token) return null;
  const s = db.prepare('SELECT * FROM sessions WHERE token_hash = ?').get(sha(token));
  if (!s || s.expires_at < Date.now()) return null;
  if (s.user_id != null) {
    // Re-check so disabling a user or changing a role takes effect immediately.
    const u = db.prepare('SELECT id, username, role, active FROM users WHERE id = ?').get(s.user_id);
    if (!u || !u.active) return null;
    return { id: u.id, username: u.username, role: u.role };
  }
  return { id: null, username: s.username, role: s.role };
}

export function requireAuth(req, res, next) {
  const u = currentUser(req);
  if (!u) return res.status(401).json({ error: 'Not signed in.' });
  req.user = u;
  next();
}

export function requireAdmin(req, res, next) {
  if (req.user?.role === 'admin') return next();
  res.status(403).json({ error: 'Only an admin can change this.' });
}

/** Ends every session of a user (after password change / disable). */
export function endSessionsFor(userId) {
  db.prepare('DELETE FROM sessions WHERE user_id = ?').run(userId);
}

/** Blocks cross-site form posts: state-changing requests must come from our own origin. */
export function sameOrigin(req, res, next) {
  if (['GET', 'HEAD', 'OPTIONS'].includes(req.method)) return next();
  const origin = req.headers.origin;
  if (!origin) return next(); // cookie is SameSite=Lax, so cross-site POSTs carry no session anyway
  try {
    if (new URL(origin).host === req.headers.host) return next();
  } catch { /* fallthrough */ }
  res.status(403).json({ error: 'Cross-origin request refused.' });
}
