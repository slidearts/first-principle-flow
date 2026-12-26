import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';

export const AUTH_COOKIE = 'fpc_session';
const SCRYPT_KEYLEN = 64;
const DEFAULT_TTL_HOURS = 168;
const MAX_LOGIN_FAILURES = 8;
const LOGIN_WINDOW_MS = 15 * 60 * 1000;

function truthy(value) {
  return value === '1' || value === 'true' || value === 'yes' || value === 'on';
}
function nowMs() { return Date.now(); }
function base64url(input) { return Buffer.from(input).toString('base64url'); }
function hmac(secret, text) { return crypto.createHmac('sha256', secret).update(text).digest('base64url'); }
function hashEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function scryptAsync(password, salt, keylen, options) {
  return new Promise((resolve, reject) => {
    crypto.scrypt(password, salt, keylen, options, (err, key) => err ? reject(err) : resolve(key));
  });
}
export async function hashPassword(password) {
  const salt = crypto.randomBytes(16);
  const key = await scryptAsync(String(password), salt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 });
  return 'scrypt$16384$8$1$' + salt.toString('base64url') + '$' + key.toString('base64url');
}
async function verifyScryptHash(password, encoded) {
  const parts = String(encoded || '').split('$');
  if (parts.length !== 6 || parts[0] !== 'scrypt') return false;
  const N = Number(parts[1]), r = Number(parts[2]), p = Number(parts[3]);
  if (!Number.isInteger(N) || !Number.isInteger(r) || !Number.isInteger(p)) return false;
  if (N < 2048 || N > 1 << 20 || r < 1 || r > 32 || p < 1 || p > 16) return false;
  let salt, expected;
  try { salt = Buffer.from(parts[4], 'base64url'); expected = Buffer.from(parts[5], 'base64url'); }
  catch { return false; }
  if (!salt.length || !expected.length) return false;
  try {
    const key = await scryptAsync(String(password), salt, expected.length, { N, r, p, maxmem: 128 * 1024 * 1024 });
    return key.length === expected.length && crypto.timingSafeEqual(key, expected);
  } catch { return false; }
}
export function isLoopbackHost(host) {
  const h = String(host || '').trim().toLowerCase();
  return h === '127.0.0.1' || h === '::1' || h === 'localhost' || h === '[::1]';
}
function readOrCreateSecret(dataDir, env) {
  const fromEnv = typeof env.FLOW_SESSION_SECRET === 'string' ? env.FLOW_SESSION_SECRET.trim() : '';
  if (fromEnv) return fromEnv;
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = path.join(dataDir, 'session-secret');
  try {
    const existing = fs.readFileSync(file, 'utf8').trim();
    if (existing.length >= 32) return existing;
  } catch { /* create below */ }
  const secret = crypto.randomBytes(48).toString('hex');
  fs.writeFileSync(file, secret + '\n', { mode: 0o600 });
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
  return secret;
}
function parseCookies(req) {
  const out = {};
  const raw = String((req.headers && req.headers.cookie) || '');
  if (!raw) return out;
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 1) continue;
    const key = part.slice(0, idx).trim();
    const val = part.slice(idx + 1).trim();
    if (!key) continue;
    try { out[key] = decodeURIComponent(val); } catch { out[key] = val; }
  }
  return out;
}
function extractBearer(req) {
  const h = String((req.headers && req.headers.authorization) || '').trim();
  if (/^Bearer\s+/i.test(h)) return h.replace(/^Bearer\s+/i, '').trim();
  const x = req.headers && req.headers['x-api-key'];
  if (typeof x === 'string' && x.trim()) return x.trim();
  return '';
}

const MIN_PASSWORD = 10;

function adminFile(dataDir) { return path.join(dataDir, 'admin.json'); }

function readStoredAdmin(dataDir) {
  try {
    const parsed = JSON.parse(fs.readFileSync(adminFile(dataDir), 'utf8'));
    const user = parsed && typeof parsed.user === 'string' ? parsed.user.trim() : '';
    const passwordHash = parsed && typeof parsed.passwordHash === 'string' ? parsed.passwordHash.trim() : '';
    if (!user || !passwordHash.startsWith('scrypt$')) return null;
    return { user, passwordHash };
  } catch { return null; }
}

function writeStoredAdmin(dataDir, user, passwordHash, exclusive) {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const file = adminFile(dataDir);
  const body = JSON.stringify({ user, passwordHash, updatedAt: new Date().toISOString() }) + '\n';
  if (exclusive) fs.writeFileSync(file, body, { flag: 'wx', mode: 0o600 });
  else {
    const tmp = file + '.' + process.pid + '.tmp';
    fs.writeFileSync(tmp, body, { mode: 0o600 });
    fs.renameSync(tmp, file);
  }
  try { fs.chmodSync(file, 0o600); } catch { /* ignore */ }
}

function validUsername(value) {
  return typeof value === 'string' && /^[A-Za-z0-9._-]{1,40}$/.test(value);
}

function validNewPassword(value) {
  return typeof value === 'string' && value.length >= MIN_PASSWORD && value.length <= 500;
}

export function createAuth({ env = process.env, dataDir }) {
  const disabled = truthy(env.FLOW_AUTH_DISABLED);
  const requireFlag = truthy(env.FLOW_REQUIRE_AUTH);
  const passwordPlain = typeof env.FLOW_AUTH_PASSWORD === 'string' ? env.FLOW_AUTH_PASSWORD : '';
  const passwordHash = typeof env.FLOW_AUTH_PASSWORD_HASH === 'string' ? env.FLOW_AUTH_PASSWORD_HASH.trim() : '';
  const envUser = (typeof env.FLOW_AUTH_USER === 'string' && env.FLOW_AUTH_USER.trim()) || 'admin';
  const stored = readStoredAdmin(dataDir);
  const apiTokens = [];
  const rawTokens = [env.FLOW_API_TOKEN, env.FLOW_API_TOKENS].filter(v => typeof v === 'string').join(',');
  for (const token of rawTokens.split(',')) {
    const t = token.trim();
    if (t && !apiTokens.includes(t)) apiTokens.push(t);
  }
  const hasApiTokens = apiTokens.length > 0;
  let storedHash = stored ? stored.passwordHash : '';
  let user = stored ? stored.user : envUser;
  let canLogin = !!(storedHash || passwordPlain || passwordHash);
  let setupRequired = !disabled && !requireFlag && !canLogin && !hasApiTokens;
  let enabled = !disabled && (setupRequired || requireFlag || canLogin || hasApiTokens);
  const ttlHoursRaw = Number(env.FLOW_SESSION_TTL_HOURS);
  const ttlHours = Number.isFinite(ttlHoursRaw) && ttlHoursRaw > 0 ? Math.min(720, ttlHoursRaw) : DEFAULT_TTL_HOURS;
  const ttlMs = ttlHours * 60 * 60 * 1000;
  const trustProxy = truthy(env.FLOW_TRUST_PROXY);
  const cookieSecureSetting = String(env.FLOW_COOKIE_SECURE || 'auto').toLowerCase();
  const publicUrl = typeof env.FLOW_PUBLIC_URL === 'string' ? env.FLOW_PUBLIC_URL.trim() : '';
  const sessionSecret = enabled ? readOrCreateSecret(dataDir, env) : '';
  const plainSalt = passwordPlain ? crypto.randomBytes(16) : null;
  const plainDerivedPromise = passwordPlain
    ? scryptAsync(passwordPlain, plainSalt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 })
    : null;
  function currentCredentialVersion() {
    return crypto.createHash('sha256')
      .update('fpc-v1|' + user + '|' + storedHash + '|' + passwordHash + '|' + (passwordPlain && !storedHash ? 'p' : '') + '|' + (passwordPlain && !storedHash ? crypto.createHash('sha256').update(passwordPlain).digest('hex') : '') + '|' + apiTokens.join(','))
      .digest('hex').slice(0, 24);
  }
  let credentialVersion = currentCredentialVersion();
  const failures = new Map();
  const revokedSessions = new Map();

  function pruneFailures(now) {
    if (failures.size < 500) return;
    for (const [ip, rec] of failures) {
      if (!rec || rec.resetAt <= now) failures.delete(ip);
    }
    while (failures.size > 1000) failures.delete(failures.keys().next().value);
  }
  function throttle(ip, now = nowMs()) {
    const rec = failures.get(ip);
    if (!rec || rec.resetAt <= now) return { blocked: false, retryAfterSec: 0 };
    if (rec.count >= MAX_LOGIN_FAILURES) return { blocked: true, retryAfterSec: Math.max(1, Math.ceil((rec.resetAt - now) / 1000)) };
    return { blocked: false, retryAfterSec: 0 };
  }
  function recordFailure(ip, now = nowMs()) {
    pruneFailures(now);
    const rec = failures.get(ip);
    if (!rec || rec.resetAt <= now) failures.set(ip, { count: 1, resetAt: now + LOGIN_WINDOW_MS });
    else rec.count += 1;
  }
  function clearFailures(ip) { failures.delete(ip); }

  async function verifyPassword(candidate) {
    if (storedHash) return verifyScryptHash(candidate, storedHash);
    if (passwordHash) {
      if (await verifyScryptHash(candidate, passwordHash)) return true;
    }
    if (passwordPlain && plainDerivedPromise) {
      try {
        const expected = await plainDerivedPromise;
        const key = await scryptAsync(String(candidate), plainSalt, SCRYPT_KEYLEN, { N: 16384, r: 8, p: 1 });
        if (key.length === expected.length && crypto.timingSafeEqual(key, expected)) return true;
      } catch { /* fall through */ }
    }
    return false;
  }

  function signSession(sub) {
    const payload = { sub, iat: nowMs(), exp: nowMs() + ttlMs, cv: credentialVersion, jti: crypto.randomUUID() };
    const data = base64url(JSON.stringify(payload));
    return data + '.' + hmac(sessionSecret, data);
  }
  function verifySession(token) {
    if (!token || typeof token !== 'string') return null;
    const idx = token.lastIndexOf('.');
    if (idx < 1) return null;
    const data = token.slice(0, idx), sig = token.slice(idx + 1);
    const expected = hmac(sessionSecret, data);
    if (!hashEqual(sig, expected)) return null;
    try {
      const payload = JSON.parse(Buffer.from(data, 'base64url').toString('utf8'));
      if (!payload || payload.sub !== user || payload.cv !== credentialVersion) return null;
      if (!Number.isFinite(payload.exp) || payload.exp <= nowMs()) return null;
      if (payload.jti && revokedSessions.has(payload.jti)) return null;
      return payload;
    } catch { return null; }
  }
  function isSecureRequest(req) {
    if (cookieSecureSetting === '1' || cookieSecureSetting === 'true' || cookieSecureSetting === 'always') return true;
    if (cookieSecureSetting === '0' || cookieSecureSetting === 'false' || cookieSecureSetting === 'never') return false;
    if (req && req.socket && req.socket.encrypted) return true;
    if (publicUrl && /^https:\/\//i.test(publicUrl)) return true;
    if (trustProxy && req && req.headers) {
      const proto = String(req.headers['x-forwarded-proto'] || '').split(',')[0].trim().toLowerCase();
      if (proto === 'https') return true;
    }
    return false;
  }
  function cookieAttrs(req, maxAgeSec) {
    const parts = ['Path=/', 'HttpOnly', 'SameSite=Lax', 'Max-Age=' + maxAgeSec];
    if (isSecureRequest(req)) parts.push('Secure');
    return parts.join('; ');
  }
  function setSessionCookie(res, req, sub) {
    const token = signSession(sub || user);
    res.setHeader('Set-Cookie', AUTH_COOKIE + '=' + token + '; ' + cookieAttrs(req, Math.floor(ttlMs / 1000)));
  }
  function clearSessionCookie(res, req) {
    res.setHeader('Set-Cookie', AUTH_COOKIE + '=; ' + cookieAttrs(req, 0) + '; Expires=Thu, 01 Jan 1970 00:00:00 GMT');
  }
  function revokeRequestSession(req) {
    const token = parseCookies(req)[AUTH_COOKIE];
    if (!token) return;
    const payload = verifySession(token);
    if (!payload || !payload.jti) return;
    const now = nowMs();
    revokedSessions.set(payload.jti, payload.exp || now + ttlMs);
    if (revokedSessions.size > 500) {
      for (const [jti, exp] of revokedSessions) if (exp <= now) revokedSessions.delete(jti);
      while (revokedSessions.size > 1000) revokedSessions.delete(revokedSessions.keys().next().value);
    }
  }
  function authenticateRequest(req) {
    if (!enabled) return { ok: true, via: 'disabled', user: '' };
    const bearer = extractBearer(req);
    if (bearer) {
      if (apiTokens.some(t => hashEqual(bearer, t))) return { ok: true, via: 'bearer', user: 'api' };
      return { ok: false, via: 'none' };
    }
    const cookies = parseCookies(req);
    const token = cookies[AUTH_COOKIE];
    if (token) {
      const payload = verifySession(token);
      if (payload) return { ok: true, via: 'session', user: payload.sub };
    }
    return { ok: false, via: 'none' };
  }
  function adoptCredentials(nextUser, nextHash) {
    user = nextUser;
    storedHash = nextHash;
    canLogin = true;
    setupRequired = false;
    enabled = !disabled;
    credentialVersion = currentCredentialVersion();
  }

  async function completeSetup({ username, password, confirm, ip }) {
    if (!setupRequired) return { ok: false, status: 409, code: 'setup_closed', message: 'The admin account is already created.' };
    const remote = String(ip || 'unknown');
    const gate = throttle(remote);
    if (gate.blocked) return { ok: false, status: 429, code: 'rate_limited', message: 'Too many attempts. Try again later.', retryAfterSec: gate.retryAfterSec };
    const nextUser = typeof username === 'string' ? username.trim() : '';
    const nextPassword = typeof password === 'string' ? password : '';
    const nextConfirm = typeof confirm === 'string' ? confirm : '';
    if (!validUsername(nextUser)) {
      recordFailure(remote);
      return { ok: false, status: 400, code: 'invalid_input', message: 'Use a username of letters, numbers, dots, dashes, or underscores.' };
    }
    if (!validNewPassword(nextPassword) || nextPassword !== nextConfirm) {
      recordFailure(remote);
      return { ok: false, status: 400, code: 'invalid_input', message: 'Use a password of at least 10 characters, and enter it twice.' };
    }
    const nextHash = await hashPassword(nextPassword);
    try { writeStoredAdmin(dataDir, nextUser, nextHash, true); }
    catch (error) {
      if (error && error.code === 'EEXIST') return { ok: false, status: 409, code: 'setup_closed', message: 'The admin account is already created.' };
      throw error;
    }
    adoptCredentials(nextUser, nextHash);
    clearFailures(remote);
    return { ok: true, user: nextUser };
  }

  async function changePassword({ currentPassword, newPassword, confirm, ip }) {
    if (!enabled || !canLogin) return { ok: false, status: 503, code: 'login_not_configured', message: 'Password login is not configured on this server.' };
    const remote = String(ip || 'unknown');
    const gate = throttle(remote);
    if (gate.blocked) return { ok: false, status: 429, code: 'rate_limited', message: 'Too many attempts. Try again later.', retryAfterSec: gate.retryAfterSec };
    if (!(await verifyPassword(typeof currentPassword === 'string' ? currentPassword : ''))) {
      recordFailure(remote);
      return { ok: false, status: 401, code: 'invalid_credentials', message: 'Current password is incorrect.' };
    }
    const nextPassword = typeof newPassword === 'string' ? newPassword : '';
    const nextConfirm = typeof confirm === 'string' ? confirm : '';
    if (!validNewPassword(nextPassword) || nextPassword !== nextConfirm) {
      return { ok: false, status: 400, code: 'invalid_input', message: 'Use a new password of at least 10 characters, and enter it twice.' };
    }
    if (nextPassword === currentPassword) {
      return { ok: false, status: 400, code: 'invalid_input', message: 'Choose a new password that is different from the current one.' };
    }
    const nextHash = await hashPassword(nextPassword);
    writeStoredAdmin(dataDir, user, nextHash, false);
    adoptCredentials(user, nextHash);
    clearFailures(remote);
    return { ok: true, user };
  }

  async function attemptLogin({ username, password, ip }) {
    if (setupRequired) return { ok: false, status: 409, code: 'setup_required', message: 'Create the admin account first.' };
    if (!enabled || !canLogin) return { ok: false, status: 503, code: 'login_not_configured', message: 'Password login is not configured on this server.' };
    const remote = String(ip || 'unknown');
    const gate = throttle(remote);
    if (gate.blocked) return { ok: false, status: 429, code: 'rate_limited', message: 'Too many sign-in attempts. Try again later.', retryAfterSec: gate.retryAfterSec };
    const suppliedUser = typeof username === 'string' ? username : '';
    if (!suppliedUser || !hashEqual(suppliedUser, user)) {
      recordFailure(remote);
      return { ok: false, status: 401, code: 'invalid_credentials', message: 'Invalid username or password.' };
    }
    const suppliedPass = typeof password === 'string' ? password : '';
    if (!suppliedPass || !(await verifyPassword(suppliedPass))) {
      recordFailure(remote);
      return { ok: false, status: 401, code: 'invalid_credentials', message: 'Invalid username or password.' };
    }
    clearFailures(remote);
    return { ok: true, user };
  }
  function csrfOriginAllowed(req) {
    const origin = req && req.headers ? req.headers.origin : '';
    if (!origin) return true;
    let o;
    try { o = new URL(origin).origin; } catch { return false; }
    const allowed = new Set();
    const host = req.headers.host;
    if (host) { allowed.add('http://' + host); allowed.add('https://' + host); }
    if (publicUrl) { try { allowed.add(new URL(publicUrl).origin); } catch { /* ignore */ } }
    return allowed.has(o);
  }

  return {
    get enabled() { return enabled; },
    get canLogin() { return canLogin; },
    get setupRequired() { return setupRequired; },
    hasApiTokens, requireAuth: requireFlag,
    get user() { return user; },
    cookieName: AUTH_COOKIE,
    ttlMs, trustProxy, cookieSecureSetting,
    verifyPassword, authenticateRequest, attemptLogin, completeSetup, changePassword,
    setSessionCookie, clearSessionCookie, revokeRequestSession, csrfOriginAllowed, isSecureRequest
  };
}
