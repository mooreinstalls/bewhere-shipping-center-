// Login & user access.
// - Admins sign in with username + password.
// - Staff (role "shipper") sign in by picking their name and typing a 4-digit
//   PIN: the last 4 digits of their cell phone. A 4-digit PIN is easy to guess,
//   so it is guarded hard: 5 wrong PINs lock that name for 15 minutes, 10 in a
//   row lock it until an admin unlocks it, and each computer (IP) gets 5 wrong
//   tries per 15 minutes across all names.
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
// Admin password: 5 wrong per computer (IP) per 15 min. Staff PINs: 20 wrong
// per IP per 15 min — an office shares one IP, so one person's typos must not
// lock everyone out; each name also locks on its own after 5 wrong PINs.
const failures = new Map();
const pinFailures = new Map();
const tooMany = (ip, map = failures, limit = 5) => { const f = map.get(ip); return f && f.count >= limit && f.until > Date.now(); };
function recordFailure(ip, map = failures) {
  const f = map.get(ip) || { count: 0, until: 0 };
  if (f.until < Date.now()) f.count = 0;
  f.count += 1;
  f.until = Date.now() + 15 * 60 * 1000;
  map.set(ip, f);
}

// Dummy hash so a wrong username costs the same time as a wrong password.
const DUMMY = hashPassword(crypto.randomBytes(16).toString('hex'));

function checkCredentials(username, password) {
  // Password sign-in is for admins only; staff use their PIN.
  const u = db.prepare("SELECT * FROM users WHERE username = ? AND active = 1 AND role = 'admin'").get(username);
  if (u) return verifyPassword(password, u.password_hash) ? { id: u.id, username: u.username, role: u.role } : null;
  const envUser = String(process.env.ADMIN_USERNAME || '');
  if (envUser && process.env.ADMIN_PASSWORD_HASH && username.toLowerCase() === envUser.toLowerCase()) {
    return verifyPassword(password, process.env.ADMIN_PASSWORD_HASH) ? { id: null, username: envUser, role: 'admin' } : null;
  }
  verifyPassword(password, DUMMY);
  return null;
}

function startSession(res, user) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  db.prepare('INSERT INTO sessions(token_hash, created_at, expires_at, user_id, username, role) VALUES(?,?,?,?,?,?)')
    .run(sha(token), now, now + SESSION_DAYS * 86400_000, user.id, user.username, user.role);
  db.prepare('DELETE FROM sessions WHERE expires_at < ?').run(now);
  res.setHeader('Set-Cookie', `${COOKIE}=${token}; ${cookieAttrs(SESSION_DAYS * 86400)}`);
}

export const pinFromPhone = (phone) => {
  const d = String(phone || '').replace(/\D/g, '');
  return d.length >= 4 ? d.slice(-4) : null;
};

/** Names shown on the sign-in screen: active staff who have a PIN. */
export function pinUsersHandler(_req, res) {
  res.set('Cache-Control', 'no-store').json(
    db.prepare("SELECT id, username FROM users WHERE active = 1 AND role = 'shipper' AND pin_hash IS NOT NULL ORDER BY username COLLATE NOCASE").all(),
  );
}

export function pinLoginHandler(req, res) {
  const ip = req.ip;
  if (tooMany(ip, pinFailures, 20)) return res.status(429).json({ error: 'Too many wrong PINs from this location. Try again in 15 minutes.' });
  const id = Number(req.body?.user_id);
  const pin = String(req.body?.pin ?? '');
  if (!Number.isInteger(id) || !/^\d{4}$/.test(pin)) return res.status(400).json({ error: 'Pick your name and enter your 4-digit PIN.' });
  const u = db.prepare("SELECT * FROM users WHERE id = ? AND active = 1 AND role = 'shipper'").get(id);
  if (!u || !u.pin_hash) { recordFailure(ip, pinFailures); return res.status(401).json({ error: 'Wrong PIN.' }); }
  const now = Date.now();
  if (u.pin_failures >= 10) return res.status(423).json({ error: 'This name is locked after too many wrong PINs. Ask an admin to unlock it.' });
  if (u.pin_locked_until && u.pin_locked_until > now) {
    return res.status(423).json({ error: `Too many wrong PINs. Try again in ${Math.ceil((u.pin_locked_until - now) / 60000)} minutes.` });
  }
  if (!verifyPassword(pin, u.pin_hash)) {
    recordFailure(ip, pinFailures);
    const n = u.pin_failures + 1;
    db.prepare('UPDATE users SET pin_failures = ?, pin_locked_until = ? WHERE id = ?')
      .run(n, n % 5 === 0 ? now + 15 * 60 * 1000 : u.pin_locked_until, u.id);
    return res.status(401).json({ error: n >= 10 ? 'Wrong PIN. This name is now locked; ask an admin to unlock it.'
      : n % 5 === 0 ? 'Wrong PIN. Locked for 15 minutes.' : 'Wrong PIN.' });
  }
  db.prepare('UPDATE users SET pin_failures = 0, pin_locked_until = NULL WHERE id = ?').run(u.id);
  startSession(res, { id: u.id, username: u.username, role: u.role });
  res.json({ ok: true, user: { username: u.username, role: u.role } });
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
    return res.status(401).json({ error: 'Wrong username or password. (Staff: use your name and PIN instead.)' });
  }
  failures.delete(ip);
  startSession(res, user);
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
