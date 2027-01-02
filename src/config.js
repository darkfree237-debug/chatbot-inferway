'use strict';
const path = require('path');

const ROOT = path.join(__dirname, '..');
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const APP_VERSION = '3.0.0';
const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'Surrogate-Control': 'no-store',
};
const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};
// CSP : le navigateur ne peut appeler que cette origine, sans exception.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'self' blob:",
  "frame-src 'self'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');
/* ---------------- Mode invité + dashboard admin ----------------
   Secrets uniquement via l'environnement du serveur. Ils ne sont jamais
   renvoyés, journalisés ni écrits dans le fichier de données. Le fichier
   JSON ne contient que réglages, hash du code invité, hash des sessions
   invité et compteurs d'usage. */
const ENV = {
  adminPassword: String(process.env.CARTEL_ADMIN_PASSWORD || '').trim(),
  sessionSecret: String(process.env.CARTEL_SESSION_SECRET || '').trim(),
  guestCode: String(process.env.CARTEL_GUEST_CODE || '').trim(),
  standardKey: String(process.env.CARTEL_STANDARD_API_KEY || '').trim(),
  proKey: String(process.env.CARTEL_PRO_API_KEY || '').trim(),
  maxKey: String(process.env.CARTEL_MAX_API_KEY || '').trim(),
};
const GUEST_CONFIGURED = Boolean(
  ENV.adminPassword && ENV.sessionSecret.length >= 32 &&
  ENV.guestCode && ENV.standardKey);
const ADMIN_CONFIGURED = GUEST_CONFIGURED;
const DATA_DIR = path.resolve(ROOT, process.env.CARTEL_DATA_DIR || 'data');
const DATA_FILE = path.join(DATA_DIR, 'cartel-admin.json');
const GUEST_COOKIE = 'cartel_guest';
const ADMIN_COOKIE = 'cartel_admin';
const DEFAULT_MESSAGE_QUOTA = 100;
const LEGACY_TOKENS_PER_MESSAGE = 1000;

/* Aperçu des pages générées. La page /apercu s'exécute dans une origine
   opaque (sandbox sans allow-same-origin) : aucun accès aux clés, aux
   cookies ni aux conversations, et aucun appel réseau. CARTEL_PREVIEW_CDN=1
   autorise en plus deux CDN publics pour les pages qui chargent Tailwind,
   Chart.js, etc. */
const PREVIEW_CDN = process.env.CARTEL_PREVIEW_CDN === '1'
  ? ' https://cdnjs.cloudflare.com https://cdn.jsdelivr.net' : '';
const PREVIEW_CSP = [
  "default-src 'none'",
  "script-src 'unsafe-inline' 'unsafe-eval' blob:" + PREVIEW_CDN,
  "style-src 'unsafe-inline'" + PREVIEW_CDN,
  'img-src data: blob:',
  'media-src data: blob:',
  'font-src data:' + PREVIEW_CDN,
  "connect-src 'none'",
  "form-action 'none'",
  "base-uri 'none'",
  "frame-ancestors 'self'",
  'sandbox allow-scripts allow-modals allow-forms allow-pointer-lock',
].join('; ');

module.exports = {
  PREVIEW_CSP,
  ROOT, PUBLIC_DIR, PORT, APP_VERSION, NO_CACHE_HEADERS, MIME, CSP, ENV,
  GUEST_CONFIGURED, ADMIN_CONFIGURED, DATA_DIR, DATA_FILE, GUEST_COOKIE,
  ADMIN_COOKIE, DEFAULT_MESSAGE_QUOTA, LEGACY_TOKENS_PER_MESSAGE,
};
