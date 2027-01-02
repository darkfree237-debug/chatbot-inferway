'use strict';
const crypto = require('crypto');
const { ENV, ADMIN_CONFIGURED, GUEST_COOKIE, ADMIN_COOKIE } = require('./config');
const { sendJsonError, parseCookies, clientIp } = require('./http');
const { timingSafeTextEqual } = require('./codes');
const { state, guestReady, refreshState } = require('./store');
const { guestNeedsPseudo } = require('./guests');

function signValue(value) {
  return crypto.createHmac('sha256', ENV.sessionSecret).update(value).digest('base64url');
}

function cookieHeader(name, value, maxAgeSeconds) {
  return name + '=' + encodeURIComponent(value) +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + Math.max(0, Math.floor(maxAgeSeconds));
}

function clearCookieHeader(name) {
  return name + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}

function sessionHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}

function guestFromRequest(req) {
  if (!guestReady()) return null;
  refreshState();
  const raw = parseCookies(req)[GUEST_COOKIE] || '';
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [id, token, signature] = parts;
  if (!timingSafeTextEqual(signature, signValue(id + '.' + token))) return null;
  const guest = state.guests.find((g) => g.id === id);
  if (!guest || !guest.sessionHash || !guest.expiresAt || guest.expiresAt <= Date.now()) return null;
  if (guest.kind === 'named' && guest.codeStatus === 'revoked') return null;
  if (!timingSafeTextEqual(guest.sessionHash, sessionHash(token))) return null;
  return guest;
}

function adminFromRequest(req) {
  if (!ADMIN_CONFIGURED || state.dataError) return false;
  const raw = parseCookies(req)[ADMIN_COOKIE] || '';
  const parts = raw.split('.');
  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);
  if (!Number.isFinite(expires) || expires <= Date.now()) return false;
  return timingSafeTextEqual(parts[1], signAdmin(parts[0]));
}

/* « Déconnecter tous les appareils admin » incrémente adminEpoch : toutes
   les signatures précédentes deviennent invalides. */
function signAdmin(expires) {
  return signValue('admin.' + (state.adminEpoch ? state.adminEpoch + '.' : '') + expires);
}

function adminSessionCookie() {
  const expires = String(Date.now() + 12 * 60 * 60 * 1000);
  return cookieHeader(ADMIN_COOKIE, expires + '.' + signAdmin(expires), 12 * 60 * 60);
}

const loginBuckets = new Map();

/* L'adresse IP annoncée par le proxy peut être falsifiée par l'appelant :
   un plafond commun à toutes les adresses empêche la recherche du mot de
   passe ou d'un code en changeant d'IP à chaque essai. */
const GLOBAL_KEY = 'toutes-adresses';
const GLOBAL_LIMITS = { admin: 200, guest: 1000 };

function loginRateLimited(req, kind) {
  const all = loginBuckets.get(kind + ':' + GLOBAL_KEY);
  if (all && Date.now() - all.windowStart < 15 * 60 * 1000 &&
      all.failures >= GLOBAL_LIMITS[kind]) return true;
  const key = kind + ':' + clientIp(req);
  const now = Date.now();
  const bucket = loginBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= 15 * 60 * 1000) return false;
  return bucket.failures >= (kind === 'admin' ? 10 : 20);
}

function recordLoginFailure(req, kind) {
  bumpFailure(kind + ':' + GLOBAL_KEY);
  bumpFailure(kind + ':' + clientIp(req));
}

function bumpFailure(key) {
  const now = Date.now();
  let bucket = loginBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= 15 * 60 * 1000) {
    bucket = { windowStart: now, failures: 0 };
    loginBuckets.set(key, bucket);
  }
  bucket.failures += 1;
  if (loginBuckets.size > 10000) {
    for (const [k, v] of loginBuckets) {
      if (now - v.windowStart >= 15 * 60 * 1000) loginBuckets.delete(k);
    }
  }
}

function clearLoginFailures(req, kind) {
  loginBuckets.delete(kind + ':' + clientIp(req));
}

function requireGuest(req, res) {
  if (!guestReady()) {
    sendJsonError(res, 503, 'L’accès invité n’est pas encore configuré.', 'guest_not_configured');
    return null;
  }
  const guest = guestFromRequest(req);
  if (!guest) {
    sendJsonError(res, 401, 'Session invité expirée ou révoquée. Entre à nouveau le code d’accès.', 'guest_unauthorized');
    return null;
  }
  return guest;
}

function requireGuestPseudo(guest, res) {
  if (!guestNeedsPseudo(guest)) return true;
  sendJsonError(res, 409, 'Choisis d’abord ton pseudo pour continuer.',
    'guest_pseudo_required');
  return false;
}

function requireAdmin(req, res) {
  if (!ADMIN_CONFIGURED || state.dataError) {
    sendJsonError(res, 503, 'Le dashboard admin n’est pas encore configuré.', 'admin_not_configured');
    return false;
  }
  if (!adminFromRequest(req)) {
    sendJsonError(res, 401, 'Connexion admin requise.', 'admin_unauthorized');
    return false;
  }
  return true;
}

module.exports = {
  adminSessionCookie,
  signValue, cookieHeader, clearCookieHeader, sessionHash, guestFromRequest,
  adminFromRequest, loginBuckets, loginRateLimited, recordLoginFailure,
  clearLoginFailures, requireGuest, requireGuestPseudo, requireAdmin,
};
