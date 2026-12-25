'use strict';
/* Cartel AI — serveur Node natif, zéro dépendance.
   Écoute 0.0.0.0:$PORT (Altare App Hosting / local).

   Deux accès, deux chemins réseau :
   - Cartel Standard : le navigateur appelle directement le service, qui
     autorise CORS. La clé ne transite pas par ce serveur.
   - Cartel Pro : le service n'autorise pas les appels navigateur (CORS
     absent) et sa documentation demande des appels depuis un serveur.
     Ce serveur expose donc un proxy strictement limité, même origine :
     POST /api/proxy/models et POST /api/proxy/chat, relais uniquement vers
     les deux endpoints fixes du service. La clé de l'utilisateur transite
     en mémoire le temps de la requête : jamais stockée, jamais journalisée,
     jamais renvoyée dans une erreur, jamais écrite sur disque.

   Mode invité (/invite) et dashboard admin (/admin) : secrets uniquement
   via variables d'environnement CARTEL_*, sessions hashées, limites et
   statistiques persistées dans un fichier JSON atomique. Sans configuration
   complète, ces surfaces restent fermées et le mode propriétaire inchangé. */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { URL } = require('url');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);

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

// CSP : le navigateur n'appelle directement que le premier service, en plus
// de cette origine (le second accès passe par le proxy même origine).
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.inferway.ai",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders() {
  return {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  };
}

function send(res, code, body, type, extra) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, Object.assign({}, securityHeaders(), {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  }, extra || {}));
  res.end(body);
}

function sendJsonError(res, code, message, errCode, extra) {
  send(res, code, JSON.stringify({ error: { message, code: errCode } }),
    'application/json; charset=utf-8',
    Object.assign({ 'Cache-Control': 'no-store' }, extra || {}));
}

/* ---------------- Proxy Cartel Pro (strictement limité) ---------------- */
// Endpoints amont fixes, jamais construits depuis l'entrée utilisateur.
const PRO_UPSTREAM = {
  models: new URL('https://api.rev9.top/v1/models'),
  chat: new URL('https://api.rev9.top/v1/chat/completions'),
};
const PROXY_MAX_BODY = 2 * 1024 * 1024; // aligné sur la limite documentée : 2 Mo
const PROXY_MAX_MESSAGES = 256;         // limite documentée
const PROXY_RATE_LIMIT = 120;           // aligné sur la limite documentée : 120 req/min
const PROXY_RATE_WINDOW_MS = 60 * 1000;
const rateBuckets = new Map(); // ip -> { windowStart, count }

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return (req.socket && req.socket.remoteAddress) || 'inconnu';
}

function rateLimited(req) {
  const now = Date.now();
  const ip = clientIp(req);
  let bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.windowStart >= PROXY_RATE_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 10000) { // borne mémoire, purge des fenêtres expirées
    for (const [k, v] of rateBuckets) {
      if (now - v.windowStart >= PROXY_RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }
  return bucket.count > PROXY_RATE_LIMIT;
}

// Même origine uniquement : Origin (envoyé par le navigateur en POST) ou,
// à défaut, Referer, doit désigner exactement un hôte légitime de la requête.
//
// Derrière le proxy Altare/Cloudflare, req.headers.host vu par Node peut
// être un hôte interne (nom de conteneur, port interne) différent de
// l'hôte public affiché dans le navigateur : comparer Origin au seul
// en-tête Host rejetait alors des requêtes légitimes même origine
// (« Origine refusée » en production, alors que les tests locaux, où
// Host correspond, passaient). On accepte donc aussi le premier
// X-Forwarded-Host comme candidat supplémentaire.
//
// Pourquoi ce n'est pas une faille : X-Forwarded-Host n'est accepté que
// comme candidat comparé à l'Origin du navigateur. Un navigateur ne peut
// pas forger son Origin : un site tiers qui envoie une requête cross-site
// présente son propre Origin, qui ne correspondra jamais à notre hôte
// public, même s'il forge X-Forwarded-Host. Et Sec-Fetch-Site cross-site
// ou same-site reste refusé dans tous les cas.
function firstForwardedValue(value) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const candidate = req.headers.origin || req.headers.referer;
  if (!candidate) return false;
  let parsed;
  try { parsed = new URL(candidate); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Le protocole public annoncé par le proxy sert à normaliser les ports
  // par défaut (un X-Forwarded-Host « …:443 » doit correspondre à un
  // Origin https sans port). Il ne sert pas de veto : un proxy qui
  // annoncerait le protocole interne ne doit pas recasser les requêtes
  // légitimes, c'est l'hôte de l'Origin qui décide.
  const forwardedProto = firstForwardedValue(req.headers['x-forwarded-proto']);
  const scheme = (forwardedProto === 'http' || forwardedProto === 'https')
    ? forwardedProto : parsed.protocol.slice(0, -1);
  const normalizeHost = (value) => {
    let host = String(value || '').trim().toLowerCase();
    if (scheme === 'https' && host.endsWith(':443')) host = host.slice(0, -4);
    if (scheme === 'http' && host.endsWith(':80')) host = host.slice(0, -3);
    return host;
  };
  const legitimateHosts = new Set();
  const directHost = normalizeHost(req.headers.host);
  if (directHost) legitimateHosts.add(directHost);
  const forwardedHost = firstForwardedValue(req.headers['x-forwarded-host']);
  // Hôte simple uniquement : nom ou IP, port optionnel, aucun caractère
  // permettant d'injecter un chemin, un userinfo ou un second hôte.
  if (/^[a-z0-9._-]+(:\d{1,5})?$/.test(forwardedHost) ||
      /^\[[0-9a-f:]+\](:\d{1,5})?$/.test(forwardedHost)) {
    legitimateHosts.add(normalizeHost(forwardedHost));
  }
  if (!legitimateHosts.size) return false;
  return legitimateHosts.has(normalizeHost(parsed.host));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { tooBig = true; chunks.length = 0; return; }
      if (!tooBig) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) {
        const err = new Error('too-big');
        err.code = 'too-big';
        reject(err);
      } else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('aborted')));
  });
}

// Retire toute occurrence exacte de la clé d'un texte d'erreur amont.
function scrubKey(text, key) {
  if (!key || !text) return text;
  return text.split(key).join('[clé masquée]');
}

function handleProxy(req, res, kind) {
  if (req.method !== 'POST') {
    req.resume();
    return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
  }
  if (!sameOrigin(req)) {
    req.resume();
    return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
  }
  if (rateLimited(req)) {
    req.resume();
    return sendJsonError(res, 429, 'Trop de requêtes, réessaie dans un moment.', 'rate_limited',
      { 'Retry-After': '60' });
  }
  const auth = req.headers.authorization || '';
  const match = /^Bearer[ \t]+([^\s]{8,512})$/.exec(auth);
  if (!match) {
    req.resume();
    return sendJsonError(res, 401, 'Clé API manquante ou mal formée.', 'missing_key');
  }
  const key = match[1];
  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  if (kind === 'chat' && !ctype.startsWith('application/json')) {
    req.resume();
    return sendJsonError(res, 400, 'Corps JSON requis.', 'bad_request');
  }

  readBody(req, PROXY_MAX_BODY).then((body) => {
    let upstreamBody = null;
    if (kind === 'chat') {
      let payload;
      try { payload = JSON.parse(body.toString('utf8')); } catch {
        return sendJsonError(res, 400, 'JSON invalide.', 'bad_request');
      }
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) ||
          typeof payload.model !== 'string' || !payload.model.trim() ||
          payload.model.length > 200 ||
          !Array.isArray(payload.messages) ||
          payload.messages.length < 1 || payload.messages.length > PROXY_MAX_MESSAGES) {
        return sendJsonError(res, 400, 'Requête invalide : modèle et messages requis.', 'bad_request');
      }
      // Re-sérialisation de l'objet parsé : rien d'autre ne part en amont.
      upstreamBody = Buffer.from(JSON.stringify(payload), 'utf8');
    }

    const target = PRO_UPSTREAM[kind];
    const upstreamReq = https.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || 443,
      path: target.pathname,
      method: kind === 'models' ? 'GET' : 'POST',
      headers: Object.assign(
        { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
        upstreamBody ? {
          'Content-Type': 'application/json',
          'Content-Length': upstreamBody.length,
        } : {}),
      // Aucune redirection n'est suivie : https.request ne les suit pas, et
      // une réponse 3xx amont est transmise telle quelle, sans relais.
    }, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      const upType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
      const isStream = status >= 200 && status < 300 && upType.includes('text/event-stream');
      if (isStream) {
        res.writeHead(status, Object.assign({}, securityHeaders(), {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        }));
        upstreamRes.pipe(res);
        upstreamRes.on('error', () => res.destroy());
        return;
      }
      // Réponse non-streaming (modèles, chat complet, erreurs) : bornée,
      // clé expurgée, en-têtes nettoyés.
      const chunks = [];
      let size = 0;
      upstreamRes.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 4 * 1024 * 1024) chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const text = scrubKey(Buffer.concat(chunks).toString('utf8'), key);
        const type = upType.includes('application/json')
          ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8';
        send(res, status, text, type, { 'Cache-Control': 'no-store' });
      });
      upstreamRes.on('error', () => {
        sendJsonError(res, 502, 'Service indisponible, réessaie dans un moment.', 'upstream_error');
      });
    });

    const timeoutMs = kind === 'models' ? 30000 : 180000;
    upstreamReq.setTimeout(timeoutMs, () => {
      upstreamReq.destroy(new Error('upstream-timeout'));
    });
    upstreamReq.on('error', (err) => {
      if (res.headersSent) { res.destroy(); return; }
      if (err && err.message === 'upstream-timeout') {
        sendJsonError(res, 504, 'Délai dépassé côté service, réessaie.', 'upstream_timeout');
      } else {
        sendJsonError(res, 502, 'Service indisponible, réessaie dans un moment.', 'upstream_error');
      }
    });
    req.on('aborted', () => upstreamReq.destroy());
    res.on('close', () => { if (!res.writableEnded) upstreamReq.destroy(); });

    if (upstreamBody) upstreamReq.write(upstreamBody);
    upstreamReq.end();
  }).catch((err) => {
    if (err && err.code === 'too-big') {
      return sendJsonError(res, 413, 'Requête trop volumineuse (limite 2 Mo).', 'too_large');
    }
    if (!res.headersSent) {
      sendJsonError(res, 400, 'Requête illisible.', 'bad_request');
    }
  });
}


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
};
const GUEST_CONFIGURED = Boolean(
  ENV.adminPassword && ENV.sessionSecret.length >= 32 &&
  ENV.guestCode && ENV.standardKey);
const ADMIN_CONFIGURED = GUEST_CONFIGURED;
const DATA_DIR = path.resolve(ROOT, process.env.CARTEL_DATA_DIR || 'data');
const DATA_FILE = path.join(DATA_DIR, 'cartel-admin.json');
const GUEST_COOKIE = 'cartel_guest';
const ADMIN_COOKIE = 'cartel_admin';
const DEFAULT_SETTINGS = {
  guestEnabled: true,
  sharedCodeEnabled: true,
  maxGuests: 10,
  dailyPerGuest: 30,
  dailyGlobal: 200,
  maxOutputTokens: 2048,
  maxConcurrent: 3,
  sessionDays: 30,
  allowedAccess: { standard: true, pro: false },
  allowedModels: ['qwen/qwen4-35b-a3b-uncensored'],
};
const BRAND_WORDS = ['inferway', 'rev9'];
let activeGenerations = 0;
const activeGuestGenerations = new Set(); // une génération à la fois par invité
const adminEventClients = new Set();
const guestEventClients = new Map(); // guestId -> Set<res>
let lastAdminStatsSignature = '';
let adminNotifyTimer = null;
const loginBuckets = new Map();

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function todayKey() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function containsBrand(value) {
  const text = String(value || '').toLowerCase();
  return BRAND_WORDS.some((word) => text.includes(word));
}
function scrubSecretsAndBrands(text) {
  let out = String(text == null ? '' : text);
  for (const secret of [ENV.standardKey, ENV.proKey, ENV.adminPassword,
    ENV.sessionSecret, ENV.guestCode]) {
    if (secret) out = out.split(secret).join('[masqué]');
  }
  out = out.replace(/https?:\/\/api\.(?:inferway\.ai|rev9\.top)[^\s"')]+/gi, 'Cartel AI');
  out = out.replace(/\b(?:inferway|rev9)\b/gi, 'Cartel AI');
  return out;
}
function intInRange(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(label + ' doit être un entier entre ' + min + ' et ' + max + '.');
  }
  return value;
}
function sanitizeSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Réglages invalides.');
  }
  const allowedKeys = new Set(Object.keys(DEFAULT_SETTINGS));
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) throw new Error('Réglage inconnu : ' + key + '.');
  }
  const merged = Object.assign(clone(DEFAULT_SETTINGS), clone(input));
  if (typeof merged.guestEnabled !== 'boolean') {
    throw new Error('L’activation invité doit être un booléen.');
  }
  if (typeof merged.sharedCodeEnabled !== 'boolean') {
    throw new Error('L’activation du code commun doit être un booléen.');
  }
  merged.maxGuests = intInRange(merged.maxGuests, 1, 1000, 'Le nombre maximum d’invités');
  merged.dailyPerGuest = intInRange(merged.dailyPerGuest, 1, 10000, 'La limite quotidienne par invité');
  merged.dailyGlobal = intInRange(merged.dailyGlobal, 1, 100000, 'La limite quotidienne globale');
  merged.maxOutputTokens = intInRange(merged.maxOutputTokens, 16, 65536, 'Le plafond de tokens');
  merged.maxConcurrent = intInRange(merged.maxConcurrent, 1, 50, 'La concurrence maximale');
  merged.sessionDays = intInRange(merged.sessionDays, 1, 365, 'La durée de session');
  if (!merged.allowedAccess || typeof merged.allowedAccess !== 'object' ||
      Array.isArray(merged.allowedAccess) ||
      typeof merged.allowedAccess.standard !== 'boolean' ||
      typeof merged.allowedAccess.pro !== 'boolean' ||
      Object.keys(merged.allowedAccess).some((k) => k !== 'standard' && k !== 'pro')) {
    throw new Error('Les accès autorisés sont invalides.');
  }
  if (!merged.allowedAccess.standard && !merged.allowedAccess.pro) {
    throw new Error('Autorise au moins un accès pour les invités.');
  }
  let models = merged.allowedModels;
  if (typeof models === 'string') models = models.split(/\r?\n/);
  if (!Array.isArray(models)) throw new Error('La liste des modèles autorisés est invalide.');
  models = [...new Set(models.map((m) => String(m || '').trim()).filter(Boolean))];
  if (!models.length || models.length > 100) {
    throw new Error('Indique entre 1 et 100 modèles autorisés, un par ligne.');
  }
  for (const model of models) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model) || containsBrand(model)) {
      throw new Error('Modèle autorisé invalide : ' + model + '.');
    }
  }
  merged.allowedModels = models;
  return merged;
}
function hashGuestCode(code) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(code), salt, 64,
    { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { algo: 'scrypt', salt: salt.toString('base64'), hash: hash.toString('base64') };
}
function verifyGuestCode(code, stored) {
  if (!stored || stored.algo !== 'scrypt' || !stored.salt || !stored.hash) return false;
  try {
    const expected = Buffer.from(stored.hash, 'base64');
    const actual = crypto.scryptSync(String(code), Buffer.from(stored.salt, 'base64'),
      expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}
function timingSafeTextEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
function loadState() {
  const fresh = () => ({
    version: 3,
    settings: clone(DEFAULT_SETTINGS),
    guestCodeHash: null,
    guests: [],
    usage: { date: todayKey(), count: 0, tokens: 0 },
  });
  let state;
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad-state');
      state = fresh();
      state.settings = sanitizeSettings(Object.assign(clone(DEFAULT_SETTINGS),
        parsed.settings && typeof parsed.settings === 'object' ? parsed.settings : {}));
      if (parsed.guestCodeHash && typeof parsed.guestCodeHash === 'object') {
        state.guestCodeHash = parsed.guestCodeHash;
      }
      if (Array.isArray(parsed.guests)) {
        state.guests = parsed.guests.filter((g) => g && typeof g === 'object' &&
          typeof g.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(g.id) &&
          Number.isFinite(g.createdAt)).map((g) => {
          const named = g.kind === 'named';
          const quota = Number(g.tokenQuota);
          const codeStatus = ['pending', 'used', 'revoked'].includes(g.codeStatus)
            ? g.codeStatus : (named ? 'revoked' : null);
          // Réparation v12 : un invité nommé est toujours créé avec un
          // quota positif. Un quota absent, nul ou invalide dans les
          // données v11 est donc une corruption/migration incomplète,
          // pas un choix de l'admin : on restaure le défaut dashboard
          // (100 000) au lieu de laisser l'invité bloqué à 0. Un quota
          // positif déjà attribué n'est jamais écrasé.
          const repairedQuota = named && !(Number.isInteger(quota) && quota > 0);
          return {
            id: g.id,
            kind: named ? 'named' : 'shared',
            name: named ? String(g.name || 'Invité').slice(0, 60) : null,
            tokenQuota: named ? (repairedQuota ? 100000 : quota) : null,
            quotaRepairedAt: repairedQuota ? Date.now() : (Number.isFinite(g.quotaRepairedAt) ? g.quotaRepairedAt : null),
            estimatedTokensUsed: named ? Math.max(0, Math.floor(Number(g.estimatedTokensUsed) || 0)) : 0,
            tokensUsed: named ? Math.max(0, Math.floor(Number(g.tokensUsed) || 0)) : 0,
            codeHash: named && g.codeHash && typeof g.codeHash === 'object'
              ? g.codeHash : null,
            codeStatus,
            statusBeforeRevoke: ['pending', 'used'].includes(g.statusBeforeRevoke)
              ? g.statusBeforeRevoke : null,
            restoredAt: Number.isFinite(g.restoredAt) ? g.restoredAt : null,
            codeCreatedAt: Number.isFinite(g.codeCreatedAt) ? g.codeCreatedAt : null,
            codeUsedAt: Number.isFinite(g.codeUsedAt) ? g.codeUsedAt : null,
            revokedAt: Number.isFinite(g.revokedAt) ? g.revokedAt : null,
            activatedAt: Number.isFinite(g.activatedAt) ? g.activatedAt : null,
            sessionHash: typeof g.sessionHash === 'string' ? g.sessionHash : null,
            createdAt: g.createdAt,
            lastSeenAt: Number.isFinite(g.lastSeenAt) ? g.lastSeenAt : g.createdAt,
            expiresAt: Number.isFinite(g.expiresAt) ? g.expiresAt : null,
            usage: g.usage && typeof g.usage === 'object'
              ? { date: String(g.usage.date || todayKey()),
                  count: Math.max(0, Number(g.usage.count) || 0),
                  tokens: Math.max(0, Number(g.usage.tokens) || 0) }
              : { date: todayKey(), count: 0, tokens: 0 },
            totalMessages: Math.max(0, Number(g.totalMessages) || 0),
          };
        });
      }
      if (parsed.usage && typeof parsed.usage === 'object') {
        state.usage = { date: String(parsed.usage.date || todayKey()),
          count: Math.max(0, Number(parsed.usage.count) || 0),
          tokens: Math.max(0, Number(parsed.usage.tokens) || 0) };
      }
    } else {
      state = fresh();
    }
  } catch {
    // Fichier illisible/corrompu : mode propriétaire inchangé, invité/admin
    // restent fermés jusqu'à réparation du fichier de données.
    state = fresh();
    state.dataError = true;
  }
  return state;
}
const state = loadState();
function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  const body = JSON.stringify({
    version: 3,
    settings: state.settings,
    guestCodeHash: state.guestCodeHash,
    guests: state.guests,
    usage: state.usage,
  }, null, 2) + '\n';
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
  try { fs.chmodSync(DATA_FILE, 0o600); } catch { /* système de fichiers sans chmod */ }
}
if (GUEST_CONFIGURED && !state.dataError && !state.guestCodeHash) {
  try {
    state.guestCodeHash = hashGuestCode(ENV.guestCode);
    saveState();
  } catch {
    state.dataError = true;
  }
}
function guestReady() {
  return GUEST_CONFIGURED && !state.dataError && Boolean(state.guestCodeHash);
}
function ensureUsageDate() {
  const today = todayKey();
  let changed = false;
  if (state.usage.date !== today) {
    state.usage = { date: today, count: 0, tokens: 0 };
    changed = true;
  }
  for (const guest of state.guests) {
    if (guest.usage.date !== today) {
      guest.usage = { date: today, count: 0, tokens: 0 };
      changed = true;
    }
  }
  return changed;
}
function pruneGuests() {
  const now = Date.now();
  let changed = false;
  state.guests = state.guests.filter((guest) => {
    if (!guest.expiresAt || guest.expiresAt > now) return true;
    changed = true;
    if (guest.kind === 'named') {
      // L'invitation nommée, son quota et son historique survivent à
      // l'expiration de session ; seul l'appareil connecté est déconnecté.
      guest.sessionHash = null;
      guest.expiresAt = null;
      return true;
    }
    return false;
  });
  return changed;
}
function guestOccupiesPlace(guest) {
  return guest.kind === 'named'
    ? guest.codeStatus !== 'revoked'
    : Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > Date.now());
}
function occupiedGuestCount() {
  return state.guests.filter(guestOccupiesPlace).length;
}
function guestTokenRemaining(guest) {
  if (!guest || guest.kind !== 'named' || !Number.isInteger(guest.tokenQuota)) return null;
  return Math.max(0, guest.tokenQuota - Math.max(0, guest.tokensUsed || 0));
}
function validateGuestName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 60 || containsBrand(name)) {
    throw new Error('Le nom de l’invité doit contenir entre 1 et 60 caractères.');
  }
  return name;
}
function validateTokenQuota(value) {
  const quota = Number(value);
  if (!Number.isInteger(quota) || quota < 1 || quota > 100000000) {
    throw new Error('Le quota doit être un entier entre 1 et 100 000 000 tokens.');
  }
  return quota;
}
function generateInvitationCode(guest) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  const raw = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
  const groups = raw.match(/.{1,4}/g).join('-');
  return 'CARTEL-' + guest.id.slice(0, 8).toUpperCase() + '-' + groups;
}
function namedGuestFromCode(code) {
  const match = /^CARTEL-([A-Za-z0-9]{8})-([A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){3})$/i.exec(code);
  if (!match) return null;
  const prefix = match[1].toLowerCase();
  return state.guests.find((guest) => guest.kind === 'named' &&
    guest.id.slice(0, 8).toLowerCase() === prefix) || null;
}
function refreshState() {
  const changed = ensureUsageDate() || pruneGuests();
  if (changed && guestReady()) {
    try { saveState(); } catch { state.dataError = true; }
  }
}
function sendJson(res, code, value, extra) {
  send(res, code, JSON.stringify(value), 'application/json; charset=utf-8',
    Object.assign({ 'Cache-Control': 'no-store' }, extra || {}));
}
async function readJson(req, res, limit) {
  let body;
  try {
    body = await readBody(req, limit || 64 * 1024);
  } catch (err) {
    if (err && err.code === 'too-big') {
      sendJsonError(res, 413, 'Requête trop volumineuse.', 'too_large');
    } else {
      sendJsonError(res, 400, 'Requête illisible.', 'bad_request');
    }
    return null;
  }
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    return parsed;
  } catch {
    sendJsonError(res, 400, 'JSON invalide.', 'bad_request');
    return null;
  }
}
function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}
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
  return timingSafeTextEqual(parts[1], signValue('admin.' + parts[0]));
}
function loginRateLimited(req, kind) {
  const key = kind + ':' + clientIp(req);
  const now = Date.now();
  const bucket = loginBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= 15 * 60 * 1000) return false;
  return bucket.failures >= (kind === 'admin' ? 10 : 20);
}
function recordLoginFailure(req, kind) {
  const key = kind + ':' + clientIp(req);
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
function configBooleans() {
  return {
    guestConfigured: guestReady(),
    adminConfigured: ADMIN_CONFIGURED && !state.dataError,
    standardKeyPresent: Boolean(ENV.standardKey),
    proKeyPresent: Boolean(ENV.proKey),
    dataReady: !state.dataError,
  };
}
function publicGuestSettings() {
  return {
    guestEnabled: state.settings.guestEnabled,
    sharedCodeEnabled: state.settings.sharedCodeEnabled,
    allowedAccess: clone(state.settings.allowedAccess),
    allowedModels: state.settings.allowedModels.slice(),
    maxOutputTokens: state.settings.maxOutputTokens,
    dailyPerGuest: state.settings.dailyPerGuest,
    sessionDays: state.settings.sessionDays,
  };
}
function guestSummary(guest) {
  const now = Date.now();
  const remaining = guestTokenRemaining(guest);
  return {
    id: guest.id,
    shortId: guest.id.slice(0, 8),
    kind: guest.kind || 'shared',
    name: guest.kind === 'named' ? guest.name : null,
    codeStatus: guest.codeStatus || null,
    codeCreatedAt: guest.codeCreatedAt || null,
    codeUsedAt: guest.codeUsedAt || null,
    revokedAt: guest.revokedAt || null,
    restoredAt: guest.restoredAt || null,
    activatedAt: guest.activatedAt || null,
    tokenQuota: guest.kind === 'named' ? guest.tokenQuota : null,
    quotaRepairedAt: guest.kind === 'named' ? (guest.quotaRepairedAt || null) : null,
    tokensUsed: guest.kind === 'named' ? guest.tokensUsed : null,
    estimatedTokensUsed: guest.kind === 'named' ? (guest.estimatedTokensUsed || 0) : null,
    tokensToday: guest.kind === 'named' && guest.usage.date === todayKey()
      ? Math.max(0, Number(guest.usage.tokens) || 0) : 0,
    tokensRemaining: remaining,
    tokenQuotaPercent: guest.kind === 'named' && guest.tokenQuota
      ? Math.min(100, Math.round((guest.tokensUsed / guest.tokenQuota) * 1000) / 10)
      : null,
    hasSession: Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > now),
    createdAt: guest.createdAt,
    lastSeenAt: guest.lastSeenAt,
    expiresAt: guest.expiresAt,
    online: Boolean(guest.sessionHash) && now - guest.lastSeenAt < 45000,
    messagesToday: guest.usage.date === todayKey() ? guest.usage.count : 0,
    totalMessages: guest.totalMessages,
    generating: activeGuestGenerations.has(guest.id),
  };
}
function statsPayload() {
  refreshState();
  const statusRank = (g) => g.codeStatus === 'revoked' ? 3
    : (g.kind === 'named' && g.codeStatus === 'pending' ? 1 : 0);
  const guests = state.guests.map(guestSummary).sort((a, b) =>
    statusRank(a) - statusRank(b) ||
    String(a.name || a.shortId).localeCompare(String(b.name || b.shortId), 'fr') ||
    a.createdAt - b.createdAt);
  return {
    now: Date.now(),
    online: guests.filter((g) => g.online).length,
    activeGenerations,
    registeredGuests: occupiedGuestCount(),
    totalGuestRecords: guests.length,
    maxGuests: state.settings.maxGuests,
    messagesToday: state.usage.date === todayKey() ? state.usage.count : 0,
    tokensToday: state.usage.date === todayKey()
      ? Math.max(0, Number(state.usage.tokens) || 0) : 0,
    namedGuests: guests.filter((g) => g.kind === 'named').length,
    pendingGuests: guests.filter((g) => g.codeStatus === 'pending').length,
    revokedGuests: guests.filter((g) => g.codeStatus === 'revoked').length,
    totalTokenQuota: guests.reduce((sum, g) => sum + (g.tokenQuota || 0), 0),
    totalTokensUsed: guests.reduce((sum, g) => sum + (g.tokensUsed || 0), 0),
    totalTokensRemaining: guests.reduce((sum, g) => sum + (g.tokensRemaining || 0), 0),
    settings: clone(state.settings),
    guests,
    config: configBooleans(),
  };
}
function notifyAdmin(force) {
  if (!adminEventClients.size) return;
  const stats = statsPayload();
  // Signature sans l'horloge : on ne renvoie pas tout le dashboard toutes
  // les quelques secondes si rien n'a changé. C'était une cause directe
  // des bugs d'actualisation (cartes reconstruites, focus perdu).
  const signatureSource = Object.assign({}, stats);
  delete signatureSource.now;
  const signature = JSON.stringify(signatureSource);
  if (!force && signature === lastAdminStatsSignature) return;
  lastAdminStatsSignature = signature;
  const payload = 'event: stats\ndata: ' + JSON.stringify(stats) + '\n\n';
  for (const client of adminEventClients) {
    try { client.write(payload); } catch { adminEventClients.delete(client); }
  }
}
function scheduleAdminNotify() {
  if (adminNotifyTimer) return;
  adminNotifyTimer = setTimeout(() => {
    adminNotifyTimer = null;
    notifyAdmin();
  }, 120);
  if (adminNotifyTimer.unref) adminNotifyTimer.unref();
}
function guestEventPayload(guest) {
  return {
    authenticated: Boolean(guest),
    enabled: state.settings.guestEnabled,
    guest: guest ? guestSummary(guest) : null,
    settings: publicGuestSettings(),
  };
}
function notifyGuest(guest, eventName) {
  if (!guest) return;
  const clients = guestEventClients.get(guest.id);
  if (!clients || !clients.size) return;
  const payload = 'event: ' + (eventName || 'guest') + '\ndata: ' +
    JSON.stringify(guestEventPayload(guest)) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); } catch { clients.delete(client); }
  }
}
function notifyAllGuests(eventName) {
  for (const guest of state.guests) notifyGuest(guest, eventName);
}
function closeGuestEvents(guestId, eventName) {
  const clients = guestEventClients.get(guestId);
  if (!clients) return;
  const payload = 'event: ' + (eventName || 'revoked') + '\ndata: ' +
    JSON.stringify({ authenticated: false, enabled: state.settings.guestEnabled }) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); client.end(); } catch { /* déjà fermé */ }
  }
  guestEventClients.delete(guestId);
}
// Ping SSE léger + contrôle d'expiration de présence, sans reconstruire
// l'interface si les statistiques n'ont pas réellement changé.
setInterval(() => {
  for (const client of adminEventClients) {
    try { client.write(': ping\n\n'); } catch { adminEventClients.delete(client); }
  }
  for (const clients of guestEventClients.values()) {
    for (const client of clients) {
      try { client.write(': ping\n\n'); } catch { clients.delete(client); }
    }
  }
  if (adminEventClients.size) notifyAdmin();
}, 10000).unref();

function testUpstreamBase() {
  if (process.env.CARTEL_TEST_MODE !== '1' || process.env.NODE_ENV !== 'test') return null;
  const raw = String(process.env.CARTEL_TEST_UPSTREAM_URL || '').trim();
  if (!raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed;
}
function upstreamUrl(access, kind) {
  const testBase = testUpstreamBase();
  const suffix = kind === 'models' ? '/models' : '/chat/completions';
  if (testBase) {
    const basePath = testBase.pathname.replace(/\/+$/, '');
    return new URL(testBase.origin + basePath + suffix);
  }
  if (access === 'pro') {
    return new URL(kind === 'models'
      ? 'https://api.rev9.top/v1/models'
      : 'https://api.rev9.top/v1/chat/completions');
  }
  return new URL(kind === 'models'
    ? 'https://api.inferway.ai/v1/models'
    : 'https://api.inferway.ai/v1/chat/completions');
}
function upstreamKey(access) {
  return access === 'pro' ? ENV.proKey : ENV.standardKey;
}
function requestUpstream(access, kind, payload, callback) {
  const target = upstreamUrl(access, kind);
  const key = upstreamKey(access);
  const body = payload ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
  const transport = target.protocol === 'http:' ? http : https;
  const upstreamReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'http:' ? 80 : 443),
    path: target.pathname + target.search,
    method: kind === 'models' ? 'GET' : 'POST',
    headers: Object.assign(
      { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
      body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {}),
  }, callback);
  upstreamReq.setTimeout(kind === 'models' ? 30000 : 180000, () => {
    upstreamReq.destroy(new Error('upstream-timeout'));
  });
  if (body) upstreamReq.write(body);
  upstreamReq.end();
  return upstreamReq;
}
function fetchUpstreamModels(access) {
  return new Promise((resolve, reject) => {
    const req = requestUpstream(access, 'models', null, (upstreamRes) => {
      const chunks = [];
      let size = 0;
      upstreamRes.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 4 * 1024 * 1024) chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          const err = new Error('upstream-models');
          err.status = status;
          reject(err);
          return;
        }
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const raw = Array.isArray(data) ? data
            : (Array.isArray(data.data) ? data.data
              : (Array.isArray(data.models) ? data.models : []));
          resolve(raw.map((m) => m && typeof m.id === 'string' ? m.id : '')
            .filter(Boolean));
        } catch { reject(new Error('upstream-models-json')); }
      });
      upstreamRes.on('error', reject);
    });
    req.on('error', reject);
  });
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
function validateGuestMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1 || messages.length > 256) return null;
  let totalChars = 0;
  const clean = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
        !['system', 'user', 'assistant'].includes(message.role)) return null;
    if (typeof message.content === 'string') {
      if (!message.content.trim() && message.role !== 'assistant') return null;
      if (message.content.length > 100000) return null;
      totalChars += message.content.length;
      clean.push({ role: message.role, content: message.content });
    } else if (Array.isArray(message.content)) {
      if (message.role !== 'user' || message.content.length < 1 || message.content.length > 4) return null;
      const parts = [];
      for (const part of message.content) {
        if (!part || typeof part !== 'object') return null;
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length <= 100000) {
          totalChars += part.text.length;
          parts.push({ type: 'text', text: part.text });
        } else if (part.type === 'image_url' && part.image_url &&
            typeof part.image_url.url === 'string' &&
            /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(part.image_url.url) &&
            part.image_url.url.length <= 1500000) {
          parts.push({ type: 'image_url', image_url: { url: part.image_url.url } });
        } else return null;
      }
      clean.push({ role: message.role, content: parts });
    } else return null;
    if (totalChars > 300000) return null;
  }
  return clean;
}

async function handleGuest(req, res, pathname) {
  refreshState();
  if (pathname === '/api/guest/me') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = guestReady() ? guestFromRequest(req) : null;
    return sendJson(res, 200, {
      authenticated: Boolean(guest),
      configured: guestReady(),
      enabled: state.settings.guestEnabled,
      guest: guest ? guestSummary(guest) : null,
      settings: publicGuestSettings(),
    });
  }

  if (pathname === '/api/guest/login') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    if (!guestReady()) {
      req.resume();
      return sendJsonError(res, 503, 'L’accès invité n’est pas encore configuré.', 'guest_not_configured');
    }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    if (loginRateLimited(req, 'guest')) {
      req.resume();
      return sendJsonError(res, 429, 'Trop de tentatives. Réessaie dans quelques minutes.', 'rate_limited',
        { 'Retry-After': '900' });
    }
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const currentGuest = guestFromRequest(req);
    const namedGuest = code && code.length <= 128 ? namedGuestFromCode(code) : null;

    // Invitation personnelle : le code contient l'identifiant court de
    // l'invité, ce qui permet de vérifier un seul hash scrypt. Il est
    // consommé atomiquement à la première connexion réussie.
    if (namedGuest && verifyGuestCode(code, namedGuest.codeHash)) {
      if (namedGuest.codeStatus === 'revoked') {
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 403,
          'Cette invitation a été révoquée. Demande un nouveau code à l’administrateur.',
          'guest_invitation_revoked');
      }
      if (namedGuest.codeStatus === 'used') {
        if (currentGuest && currentGuest.id === namedGuest.id) {
          clearLoginFailures(req, 'guest');
          namedGuest.lastSeenAt = Date.now();
          try { saveState(); } catch { /* session déjà valide en mémoire */ }
          notifyAdmin();
          return sendJson(res, 200, {
            authenticated: true,
            guest: guestSummary(namedGuest),
            settings: publicGuestSettings(),
          });
        }
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 403,
          'Ce code d’invitation a déjà été utilisé. Il ne peut pas connecter un autre appareil.',
          'guest_invitation_used');
      }
      if (namedGuest.codeStatus !== 'pending') {
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 401, 'Code d’accès incorrect.', 'guest_bad_code');
      }
      clearLoginFailures(req, 'guest');
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      const previous = {
        codeStatus: namedGuest.codeStatus,
        codeUsedAt: namedGuest.codeUsedAt,
        activatedAt: namedGuest.activatedAt,
        sessionHash: namedGuest.sessionHash,
        expiresAt: namedGuest.expiresAt,
        lastSeenAt: namedGuest.lastSeenAt,
      };
      namedGuest.codeStatus = 'used';
      namedGuest.codeUsedAt = now;
      namedGuest.activatedAt = now;
      namedGuest.sessionHash = sessionHash(token);
      namedGuest.expiresAt = now + state.settings.sessionDays * 24 * 60 * 60 * 1000;
      namedGuest.lastSeenAt = now;
      try { saveState(); } catch {
        Object.assign(namedGuest, previous);
        return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
      }
      const value = namedGuest.id + '.' + token;
      notifyAdmin();
      return sendJson(res, 200, {
        authenticated: true,
        guest: guestSummary(namedGuest),
        settings: publicGuestSettings(),
      }, { 'Set-Cookie': cookieHeader(GUEST_COOKIE,
        value + '.' + signValue(value), state.settings.sessionDays * 24 * 60 * 60) });
    }

    // Compatibilité v9/v10 : le code commun reste un accès générique
    // distinct, activé par défaut et désactivable au dashboard. Désactiver
    // le code commun bloque les nouvelles connexions génériques, sans
    // déconnecter brutalement les sessions déjà ouvertes.
    if (!code || code.length > 128 || !verifyGuestCode(code, state.guestCodeHash)) {
      recordLoginFailure(req, 'guest');
      return sendJsonError(res, 401, 'Code d’accès incorrect.', 'guest_bad_code');
    }
    if (!state.settings.sharedCodeEnabled) {
      recordLoginFailure(req, 'guest');
      return sendJsonError(res, 403,
        'Le code commun est désactivé. Utilise ton code d’invitation personnel.',
        'guest_shared_code_disabled');
    }
    clearLoginFailures(req, 'guest');
    let guest = currentGuest;
    let setCookie = null;
    if (!guest) {
      if (occupiedGuestCount() >= state.settings.maxGuests) {
        return sendJsonError(res, 403,
          'Le nombre maximum d’invités est atteint. Demande à l’administrateur de libérer une place.',
          'guest_full');
      }
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      guest = {
        id: crypto.randomBytes(6).toString('hex'),
        kind: 'shared',
        name: null,
        tokenQuota: null,
        quotaRepairedAt: null,
        tokensUsed: 0,
        estimatedTokensUsed: 0,
        codeHash: null,
        codeStatus: null,
        codeCreatedAt: null,
        codeUsedAt: null,
        revokedAt: null,
        statusBeforeRevoke: null,
        restoredAt: null,
        activatedAt: now,
        sessionHash: sessionHash(token),
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now + state.settings.sessionDays * 24 * 60 * 60 * 1000,
        usage: { date: todayKey(), count: 0, tokens: 0 },
        totalMessages: 0,
      };
      state.guests.push(guest);
      try { saveState(); } catch {
        state.guests = state.guests.filter((g) => g !== guest);
        return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
      }
      const value = guest.id + '.' + token;
      setCookie = cookieHeader(GUEST_COOKIE, value + '.' + signValue(value),
        state.settings.sessionDays * 24 * 60 * 60);
    } else {
      guest.lastSeenAt = Date.now();
      try { saveState(); } catch { /* session déjà valide en mémoire */ }
    }
    notifyAdmin();
    return sendJson(res, 200, {
      authenticated: true,
      guest: guestSummary(guest),
      settings: publicGuestSettings(),
    }, setCookie ? { 'Set-Cookie': setCookie } : {});
  }

  if (pathname === '/api/guest/logout') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    const guest = guestReady() ? guestFromRequest(req) : null;
    if (guest) {
      if (guest.kind === 'named') {
        // Déconnexion = session invalidée seulement. Le code reste consommé,
        // le quota et l'historique restent attachés à l'invité nommé.
        guest.sessionHash = null;
        guest.expiresAt = null;
      } else {
        state.guests = state.guests.filter((g) => g.id !== guest.id);
      }
      try { saveState(); } catch { /* cookie effacé dans tous les cas */ }
      notifyAdmin();
    }
    return sendJson(res, 200, { authenticated: false },
      { 'Set-Cookie': clearCookieHeader(GUEST_COOKIE) });
  }

  if (pathname === '/api/guest/events') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = requireGuest(req, res);
    if (!guest) return;
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    }));
    let clients = guestEventClients.get(guest.id);
    if (!clients) { clients = new Set(); guestEventClients.set(guest.id, clients); }
    clients.add(res);
    res.write('retry: 3000\n');
    res.write('event: guest\ndata: ' + JSON.stringify(guestEventPayload(guest)) + '\n\n');
    const cleanup = () => {
      clients.delete(res);
      if (!clients.size) guestEventClients.delete(guest.id);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (pathname === '/api/guest/heartbeat') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    const guest = requireGuest(req, res);
    if (!guest) return;
    const now = Date.now();
    const shouldPersist = now - guest.lastSeenAt >= 10000;
    guest.lastSeenAt = now;
    if (shouldPersist) {
      try { saveState(); } catch { /* présence conservée en mémoire */ }
    }
    notifyAdmin();
    return sendJson(res, 200, {
      authenticated: true,
      enabled: state.settings.guestEnabled,
      guest: guestSummary(guest),
      settings: publicGuestSettings(),
    });
  }

  if (pathname === '/api/guest/models') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = requireGuest(req, res);
    if (!guest) return;
    if (!state.settings.guestEnabled) {
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    guest.lastSeenAt = Date.now();
    const accesses = {};
    const data = [];
    let lastError = null;
    for (const access of ['standard', 'pro']) {
      accesses[access] = [];
      if (!state.settings.allowedAccess[access] || !upstreamKey(access)) continue;
      try {
        const ids = await fetchUpstreamModels(access);
        accesses[access] = ids.filter((id) =>
          state.settings.allowedModels.includes(id) && !containsBrand(id));
        for (const id of accesses[access]) data.push({ id, access });
      } catch (err) { lastError = err; }
    }
    if (!data.length && lastError) {
      return sendJsonError(res, 502,
        'Impossible de charger les modèles autorisés pour le moment. Réessaie dans un moment.',
        'upstream_error');
    }
    notifyAdmin();
    return sendJson(res, 200, {
      data,
      accesses,
      allowedAccess: clone(state.settings.allowedAccess),
      allowedModels: state.settings.allowedModels.slice(),
    });
  }

  if (pathname === '/api/guest/chat') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    const guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    const body = await readJson(req, res, PROXY_MAX_BODY);
    if (!body) return;
    const access = body.access === 'pro' ? 'pro' : (body.access === 'standard' || body.access == null ? 'standard' : '');
    if (!access || !state.settings.allowedAccess[access]) {
      return sendJsonError(res, 403, 'Cet accès n’est pas autorisé pour les invités.', 'guest_access_forbidden');
    }
    if (!upstreamKey(access)) {
      return sendJsonError(res, 503, 'Cet accès invité n’est pas configuré côté serveur.', 'guest_access_not_configured');
    }
    if (typeof body.model !== 'string' || !state.settings.allowedModels.includes(body.model)) {
      return sendJsonError(res, 403, 'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    const messages = validateGuestMessages(body.messages);
    if (!messages) {
      return sendJsonError(res, 400, 'Messages invalides ou trop volumineux.', 'bad_request');
    }
    refreshState();
    const tokensRemaining = guestTokenRemaining(guest);
    if (tokensRemaining !== null && tokensRemaining <= 0) {
      return sendJsonError(res, 429,
        'Ton quota de tokens est épuisé. Demande à l’administrateur de l’augmenter.',
        'guest_token_quota_exhausted');
    }
    if (guest.usage.count >= state.settings.dailyPerGuest) {
      return sendJsonError(res, 429,
        'Limite quotidienne atteinte pour cet appareil invité. Réessaie demain.',
        'guest_daily_limit');
    }
    if (state.usage.count >= state.settings.dailyGlobal) {
      return sendJsonError(res, 429,
        'Limite quotidienne globale des invités atteinte. Réessaie demain.',
        'guest_global_limit');
    }
    if (activeGuestGenerations.has(guest.id)) {
      return sendJsonError(res, 429,
        'Une génération est déjà en cours pour cet invité. Attends sa fin.',
        'guest_busy', { 'Retry-After': '15' });
    }
    if (activeGenerations >= state.settings.maxConcurrent) {
      return sendJsonError(res, 429,
        'Trop de générations invitées en cours. Réessaie dans un moment.',
        'guest_concurrency_limit', { 'Retry-After': '15' });
    }
    const requestedTokens = Number(body.max_tokens);
    const payload = {
      model: body.model,
      messages,
      stream: body.stream !== false,
      // Le plafond de sortie est aussi borné par le restant du quota.
      // Les tokens d'entrée peuvent encore faire dépasser le quota sur la
      // génération en cours : elle se termine, puis la suivante est bloquée.
      // Cause racine v11 : sans stream_options.include_usage, un amont
      // OpenAI-compatible peut streamer la réponse sans aucun chunk
      // usage. Le serveur ne décomptait alors rien et le quota utilisé
      // restait bloqué à 0 malgré un quota correctement attribué.
      ...(body.stream !== false ? { stream_options: { include_usage: true } } : {}),
      max_tokens: Math.max(1, Math.min(
        Number.isInteger(requestedTokens) && requestedTokens > 0
          ? requestedTokens : state.settings.maxOutputTokens,
        state.settings.maxOutputTokens,
        tokensRemaining === null ? state.settings.maxOutputTokens : tokensRemaining)),
    };
    if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
      payload.temperature = Math.min(2, Math.max(0, body.temperature));
    }
    if (['low', 'medium', 'high'].includes(body.reasoning_effort)) {
      payload.reasoning_effort = body.reasoning_effort;
    }

    // Réservation atomique (processus unique) : les limites restent strictes
    // même avec des générations simultanées. Remboursée si l'amont refuse.
    guest.usage.count += 1;
    guest.totalMessages += 1;
    state.usage.count += 1;
    guest.lastSeenAt = Date.now();
    activeGenerations += 1;
    activeGuestGenerations.add(guest.id);
    try { saveState(); } catch { /* compteurs conservés en mémoire */ }
    notifyAdmin();

    let finished = false;
    let upstreamAccepted = false;
    let reportedUsageTokens = 0;
    let outputTextForEstimate = '';
    const usageValue = (usage) => {
      if (!usage || typeof usage !== 'object') return 0;
      const total = Number(usage.total_tokens ?? usage.totalTokens ?? usage.total);
      const prompt = Number(usage.prompt_tokens ?? usage.promptTokens ??
        usage.input_tokens ?? usage.inputTokens);
      const completion = Number(usage.completion_tokens ?? usage.completionTokens ??
        usage.output_tokens ?? usage.outputTokens);
      const value = Number.isFinite(total) && total > 0 ? total
        : (Number.isFinite(prompt) ? prompt : 0) +
          (Number.isFinite(completion) ? completion : 0);
      return value > 0 ? Math.floor(value) : 0;
    };
    const noteUsage = (usage) => {
      const value = usageValue(usage);
      if (value > reportedUsageTokens) reportedUsageTokens = value;
    };
    const notePayloadUsage = (payload) => {
      if (!payload || typeof payload !== 'object') return;
      noteUsage(payload.usage);
      noteUsage(payload.response && payload.response.usage);
      if (Array.isArray(payload.choices)) {
        for (const choice of payload.choices) {
          if (!choice) continue;
          noteUsage(choice.usage);
          const delta = choice.delta || choice.message || {};
          if (typeof delta.content === 'string') outputTextForEstimate += delta.content;
          if (typeof delta.reasoning_content === 'string') {
            outputTextForEstimate += delta.reasoning_content;
          }
          if (typeof delta.reasoning === 'string') outputTextForEstimate += delta.reasoning;
        }
      }
    };
    const estimateTokens = () => {
      const inputChars = messages.reduce((sum, message) => {
        if (typeof message.content === 'string') return sum + message.content.length;
        if (Array.isArray(message.content)) {
          return sum + message.content.reduce((partSum, part) =>
            partSum + (part && part.type === 'text' ? String(part.text || '').length : 1000), 0);
        }
        return sum;
      }, 0);
      // Estimation de secours uniquement, clairement comptabilisée à
      // part : environ 4 caractères par token, minimum 1. Elle évite
      // qu'un amont muet sur l'usage rende le quota inopérant.
      return Math.max(1, Math.ceil((inputChars + outputTextForEstimate.length) / 4));
    };
    const finish = (refund) => {
      if (finished) return;
      finished = true;
      activeGenerations = Math.max(0, activeGenerations - 1);
      activeGuestGenerations.delete(guest.id);
      let changed = false;
      if (refund && !upstreamAccepted) {
        guest.usage.count = Math.max(0, guest.usage.count - 1);
        guest.totalMessages = Math.max(0, guest.totalMessages - 1);
        state.usage.count = Math.max(0, state.usage.count - 1);
        changed = true;
      } else if (upstreamAccepted) {
        const exactTokens = reportedUsageTokens;
        const countedTokens = exactTokens > 0 ? exactTokens : estimateTokens();
        if (guest.kind === 'named') {
          guest.tokensUsed = Math.max(0, guest.tokensUsed || 0) + countedTokens;
          if (!exactTokens) {
            guest.estimatedTokensUsed =
              Math.max(0, guest.estimatedTokensUsed || 0) + countedTokens;
          }
          guest.usage.tokens = Math.max(0, Number(guest.usage.tokens) || 0) + countedTokens;
        }
        state.usage.tokens = Math.max(0, Number(state.usage.tokens) || 0) + countedTokens;
        guest.lastSeenAt = Date.now();
        changed = true;
      }
      if (changed) {
        try { saveState(); } catch { /* compteurs conservés en mémoire */ }
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
    };

    const upstreamReq = requestUpstream(access, 'chat', payload, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      const upType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
      if (status < 200 || status >= 300) {
        upstreamRes.resume();
        upstreamRes.on('end', () => {
          finish(true);
          if (status === 429) {
            return sendJsonError(res, 429,
              'Limite du service atteinte pour le moment. Réessaie plus tard.', 'upstream_rate_limited');
          }
          if (status === 400 || status === 403 || status === 404) {
            return sendJsonError(res, 403,
              'Ce modèle n’est pas disponible avec l’accès invité configuré.', 'upstream_model_unavailable');
          }
          return sendJsonError(res, 502,
            'Service de discussion indisponible pour le moment. Réessaie dans un moment.',
            'upstream_error');
        });
        upstreamRes.on('error', () => {
          finish(true);
          sendJsonError(res, 502, 'Service de discussion indisponible pour le moment.', 'upstream_error');
        });
        return;
      }
      upstreamAccepted = true;
      if (upType.includes('text/event-stream')) {
        res.writeHead(200, Object.assign({}, securityHeaders(), {
          'Content-Type': 'text/event-stream; charset=utf-8',
          'Cache-Control': 'no-store',
          'X-Accel-Buffering': 'no',
        }));
        // Relais en flux avec lecture des lignes SSE pour capter l'usage
        // final sans retarder ni modifier les chunks envoyés au navigateur.
        let pending = '';
        const decoder = new TextDecoder();
        const scan = (text) => {
          pending += text;
          const lines = pending.split(/\r?\n/);
          pending = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const data = trimmed.slice(5).trim();
            if (!data || data === '[DONE]') continue;
            try { notePayloadUsage(JSON.parse(data)); } catch { /* chunk non JSON ignoré */ }
          }
        };
        upstreamRes.on('data', (chunk) => {
          scan(decoder.decode(chunk, { stream: true }));
          if (!res.destroyed) res.write(chunk);
        });
        upstreamRes.on('end', () => {
          scan(decoder.decode());
          if (pending.trim().startsWith('data:')) {
            const data = pending.trim().slice(5).trim();
            if (data && data !== '[DONE]') {
              try { notePayloadUsage(JSON.parse(data)); } catch { /* ignoré */ }
            }
          }
          finish(false);
          if (!res.destroyed) res.end();
        });
        upstreamRes.on('error', () => { finish(false); res.destroy(); });
        return;
      }
      const chunks = [];
      let size = 0;
      upstreamRes.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 4 * 1024 * 1024) chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const rawText = Buffer.concat(chunks).toString('utf8');
        try { notePayloadUsage(JSON.parse(rawText)); } catch { /* réponse non JSON */ }
        finish(false);
        const text = scrubSecretsAndBrands(rawText);
        send(res, 200, text,
          upType.includes('application/json')
            ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8',
          { 'Cache-Control': 'no-store' });
      });
      upstreamRes.on('error', () => {
        finish(false);
        sendJsonError(res, 502, 'Service de discussion indisponible pour le moment.', 'upstream_error');
      });
    });
    upstreamReq.on('error', (err) => {
      const wasAccepted = upstreamAccepted;
      finish(true);
      if (res.headersSent) { res.destroy(); return; }
      if (err && err.message === 'upstream-timeout' && !wasAccepted) {
        return sendJsonError(res, 504, 'Délai dépassé côté service. Réessaie.', 'upstream_timeout');
      }
      return sendJsonError(res, 502,
        'Service de discussion indisponible pour le moment. Réessaie dans un moment.',
        'upstream_error');
    });
    req.on('aborted', () => upstreamReq.destroy());
    res.on('close', () => {
      if (!res.writableEnded) upstreamReq.destroy();
      finish(false);
    });
    return;
  }

  req.resume();
  return sendJsonError(res, 404, 'Introuvable.', 'not_found');
}

async function handleAdmin(req, res, pathname) {
  refreshState();
  if (pathname === '/api/admin/login') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    if (!ADMIN_CONFIGURED || state.dataError) {
      req.resume();
      return sendJsonError(res, 503, 'Le dashboard admin n’est pas encore configuré.', 'admin_not_configured');
    }
    if (loginRateLimited(req, 'admin')) {
      req.resume();
      return sendJsonError(res, 429, 'Trop de tentatives admin. Réessaie dans quelques minutes.',
        'rate_limited', { 'Retry-After': '900' });
    }
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > 512 || !timingSafeTextEqual(password, ENV.adminPassword)) {
      recordLoginFailure(req, 'admin');
      return sendJsonError(res, 401, 'Mot de passe admin incorrect.', 'admin_bad_password');
    }
    clearLoginFailures(req, 'admin');
    const expires = Date.now() + 12 * 60 * 60 * 1000;
    const value = String(expires);
    return sendJson(res, 200, { authenticated: true, config: configBooleans() },
      { 'Set-Cookie': cookieHeader(ADMIN_COOKIE,
        value + '.' + signValue('admin.' + value), 12 * 60 * 60) });
  }

  if (pathname === '/api/admin/logout') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    return sendJson(res, 200, { authenticated: false },
      { 'Set-Cookie': clearCookieHeader(ADMIN_COOKIE) });
  }

  if (!requireAdmin(req, res)) { req.resume(); return; }

  if (pathname === '/api/admin/me') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    return sendJson(res, 200, { authenticated: true, config: configBooleans() });
  }
  if (pathname === '/api/admin/stats') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    return sendJson(res, 200, statsPayload());
  }
  if (pathname === '/api/admin/events') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-store',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    }));
    adminEventClients.add(res);
    res.write('retry: 3000\n');
    res.write('event: stats\ndata: ' + JSON.stringify(statsPayload()) + '\n\n');
    req.on('close', () => adminEventClients.delete(res));
    res.on('close', () => adminEventClients.delete(res));
    return;
  }

  const mutationPaths = [
    '/api/admin/settings',
    '/api/admin/guest-code',
    '/api/admin/guests',
    '/api/admin/guests/revoke-all',
    '/api/admin/usage/reset',
  ];
  const guestActionMatch =
    /^\/api\/admin\/guests\/([A-Za-z0-9_-]{1,64})\/(revoke|restore|delete|rename|regenerate-code|quota|reset-tokens|disconnect)$/.exec(pathname);
  if (!mutationPaths.includes(pathname) && !guestActionMatch) {
    req.resume();
    return sendJsonError(res, 404, 'Introuvable.', 'not_found');
  }
  const expectedMethod = pathname === '/api/admin/settings' ? 'PUT' : 'POST';
  if (req.method !== expectedMethod) {
    req.resume();
    return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed',
      { Allow: expectedMethod });
  }
  if (!sameOrigin(req)) {
    req.resume();
    return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
  }

  if (pathname === '/api/admin/settings') {
    const body = await readJson(req, res, 64 * 1024);
    if (!body) return;
    let next;
    try {
      next = sanitizeSettings(Object.assign(clone(state.settings), body));
    } catch (err) {
      return sendJsonError(res, 400, err.message || 'Réglages invalides.', 'invalid_settings');
    }
    const previous = state.settings;
    state.settings = next;
    try { saveState(); } catch {
      state.settings = previous;
      return sendJsonError(res, 500, 'Impossible d’enregistrer les réglages.', 'server_error');
    }
    notifyAdmin();
    notifyAllGuests('guest');
    return sendJson(res, 200, statsPayload());
  }

  if (pathname === '/api/admin/guest-code') {
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (code.length < 8 || code.length > 128) {
      return sendJsonError(res, 400,
        'Le nouveau code commun doit contenir entre 8 et 128 caractères.', 'invalid_guest_code');
    }
    const previous = state.guestCodeHash;
    state.guestCodeHash = hashGuestCode(code);
    try { saveState(); } catch {
      state.guestCodeHash = previous;
      return sendJsonError(res, 500, 'Impossible d’enregistrer le nouveau code.', 'server_error');
    }
    notifyAdmin();
    return sendJson(res, 200, { ok: true, message: 'Code commun mis à jour.' });
  }

  if (pathname === '/api/admin/guests') {
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    let name;
    let tokenQuota;
    try {
      name = validateGuestName(body.name);
      tokenQuota = validateTokenQuota(body.tokenQuota);
    } catch (err) {
      return sendJsonError(res, 400, err.message || 'Invitation invalide.', 'invalid_guest_invitation');
    }
    refreshState();
    if (occupiedGuestCount() >= state.settings.maxGuests) {
      return sendJsonError(res, 403,
        'Le nombre maximum d’invités est atteint. Augmente la limite ou révoque un invité.',
        'guest_full');
    }
    const now = Date.now();
    let guestId = crypto.randomBytes(6).toString('hex');
    while (state.guests.some((g) => g.id.slice(0, 8) === guestId.slice(0, 8))) {
      guestId = crypto.randomBytes(6).toString('hex');
    }
    const guest = {
      id: guestId,
      kind: 'named',
      name,
      tokenQuota,
      quotaRepairedAt: null,
      tokensUsed: 0,
      estimatedTokensUsed: 0,
      codeHash: null,
      codeStatus: 'pending',
      codeCreatedAt: now,
      codeUsedAt: null,
      revokedAt: null,
      statusBeforeRevoke: null,
      restoredAt: null,
      activatedAt: null,
      sessionHash: null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: null,
      usage: { date: todayKey(), count: 0, tokens: 0 },
      totalMessages: 0,
    };
    const invitationCode = generateInvitationCode(guest);
    guest.codeHash = hashGuestCode(invitationCode);
    state.guests.push(guest);
    try { saveState(); } catch {
      state.guests = state.guests.filter((g) => g !== guest);
      return sendJsonError(res, 500, 'Impossible d’enregistrer l’invitation.', 'server_error');
    }
    notifyAdmin();
    // Le code en clair n'est renvoyé qu'ici, une seule fois. Seul son hash
    // scrypt est persisté ; il n'est jamais journalisé.
    return sendJson(res, 201, {
      guest: guestSummary(guest),
      invitationCode,
      stats: statsPayload(),
    });
  }

  if (guestActionMatch) {
    const id = guestActionMatch[1];
    const action = guestActionMatch[2];
    const guest = state.guests.find((g) => g.id === id);
    if (!guest) {
      req.resume();
      return sendJsonError(res, 404, 'Invité introuvable.', 'guest_not_found');
    }

    if (action === 'quota') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400,
          'Le quota en tokens concerne uniquement les invités nommés.', 'guest_quota_not_applicable');
      }
      let tokenQuota;
      try { tokenQuota = validateTokenQuota(body.tokenQuota); } catch (err) {
        return sendJsonError(res, 400, err.message, 'invalid_token_quota');
      }
      const previous = guest.tokenQuota;
      guest.tokenQuota = tokenQuota;
      try { saveState(); } catch {
        guest.tokenQuota = previous;
        return sendJsonError(res, 500, 'Impossible d’enregistrer le quota.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }

    if (action === 'rename') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400, 'Seul un invité nommé peut être renommé.', 'guest_rename_not_applicable');
      }
      let name;
      try { name = validateGuestName(body.name); } catch (err) {
        return sendJsonError(res, 400, err.message, 'invalid_guest_name');
      }
      const previous = guest.name;
      guest.name = name;
      try { saveState(); } catch {
        guest.name = previous;
        return sendJsonError(res, 500, 'Impossible d’enregistrer le nom.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }

    req.resume();
    if (action === 'delete') {
      const guestId = guest.id;
      state.guests = state.guests.filter((g) => g.id !== guestId);
      try { saveState(); } catch {
        state.guests.push(guest);
        return sendJsonError(res, 500, 'Impossible de supprimer l’invité.', 'server_error');
      }
      closeGuestEvents(guestId, 'deleted');
      notifyAdmin();
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'reset-tokens') {
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400, 'Seul un invité nommé possède un quota en tokens.', 'guest_quota_not_applicable');
      }
      const previous = {
        tokensUsed: guest.tokensUsed,
        estimatedTokensUsed: guest.estimatedTokensUsed,
        usageTokens: guest.usage.tokens,
      };
      guest.tokensUsed = 0;
      guest.estimatedTokensUsed = 0;
      guest.usage.tokens = 0;
      try { saveState(); } catch {
        guest.tokensUsed = previous.tokensUsed;
        guest.estimatedTokensUsed = previous.estimatedTokensUsed;
        guest.usage.tokens = previous.usageTokens;
        return sendJsonError(res, 500, 'Impossible de réinitialiser le quota.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'disconnect') {
      guest.sessionHash = null;
      guest.expiresAt = null;
      try { saveState(); } catch {
        return sendJsonError(res, 500, 'Impossible de déconnecter l’invité.', 'server_error');
      }
      closeGuestEvents(guest.id, 'revoked');
      notifyAdmin();
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'restore') {
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400, 'Seul un invité nommé révoqué peut être rétabli.', 'guest_restore_not_applicable');
      }
      if (guest.codeStatus !== 'revoked') {
        return sendJsonError(res, 409, 'Cet invité n’est pas révoqué.', 'guest_not_revoked');
      }
      if (occupiedGuestCount() >= state.settings.maxGuests) {
        return sendJsonError(res, 403,
          'Le nombre maximum d’invités est atteint. Augmente la limite avant de rétablir cet invité.',
          'guest_full');
      }
      const previous = {
        codeHash: guest.codeHash,
        codeStatus: guest.codeStatus,
        statusBeforeRevoke: guest.statusBeforeRevoke,
        codeCreatedAt: guest.codeCreatedAt,
        codeUsedAt: guest.codeUsedAt,
        revokedAt: guest.revokedAt,
        restoredAt: guest.restoredAt,
        sessionHash: guest.sessionHash,
        expiresAt: guest.expiresAt,
      };
      const wasUsed = guest.statusBeforeRevoke === 'used' ||
        (!guest.statusBeforeRevoke && Boolean(guest.codeUsedAt));
      let invitationCode = null;
      guest.revokedAt = null;
      guest.restoredAt = Date.now();
      guest.sessionHash = null;
      guest.expiresAt = null;
      if (wasUsed || !guest.codeHash) {
        // La session révoquée ne peut pas être ressuscitée : on génère
        // un nouveau code à usage unique, affiché une seule fois.
        invitationCode = generateInvitationCode(guest);
        guest.codeHash = hashGuestCode(invitationCode);
        guest.codeCreatedAt = Date.now();
        guest.codeUsedAt = null;
      }
      guest.codeStatus = 'pending';
      guest.statusBeforeRevoke = null;
      try { saveState(); } catch {
        Object.assign(guest, previous);
        return sendJsonError(res, 500, 'Impossible de rétablir l’invité.', 'server_error');
      }
      notifyAdmin();
      return sendJson(res, 200, {
        guest: guestSummary(guest),
        invitationCode,
        stats: statsPayload(),
      });
    }
    if (action === 'regenerate-code') {
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400,
          'Seul un invité nommé possède un code personnel.', 'guest_invitation_not_applicable');
      }
      if (guest.codeStatus === 'used' && guest.sessionHash &&
          guest.expiresAt && guest.expiresAt > Date.now()) {
        return sendJsonError(res, 409,
          'Cet invité est encore connecté. Déconnecte-le ou révoque-le avant de régénérer un code.',
          'guest_invitation_already_used');
      }
      const previous = {
        codeHash: guest.codeHash,
        codeStatus: guest.codeStatus,
        codeCreatedAt: guest.codeCreatedAt,
        codeUsedAt: guest.codeUsedAt,
        revokedAt: guest.revokedAt,
        statusBeforeRevoke: guest.statusBeforeRevoke,
        restoredAt: guest.restoredAt,
        sessionHash: guest.sessionHash,
        expiresAt: guest.expiresAt,
      };
      const invitationCode = generateInvitationCode(guest);
      guest.codeHash = hashGuestCode(invitationCode);
      guest.codeStatus = 'pending';
      guest.codeCreatedAt = Date.now();
      guest.codeUsedAt = null;
      guest.revokedAt = null;
      guest.statusBeforeRevoke = null;
      guest.sessionHash = null;
      guest.expiresAt = null;
      try { saveState(); } catch {
        Object.assign(guest, previous);
        return sendJsonError(res, 500, 'Impossible d’enregistrer le nouveau code.', 'server_error');
      }
      notifyAdmin();
      return sendJson(res, 200, {
        guest: guestSummary(guest),
        invitationCode,
        stats: statsPayload(),
      });
    }

    // Révocation : session coupée immédiatement. L'enregistrement reste
    // visible, clairement marqué, rétablissable (nommé) ou supprimable.
    if (guest.kind === 'named' && guest.codeStatus !== 'revoked') {
      guest.statusBeforeRevoke = guest.codeStatus;
    }
    guest.codeStatus = 'revoked';
    guest.revokedAt = Date.now();
    guest.sessionHash = null;
    guest.expiresAt = null;
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la révocation.', 'server_error');
    }
    closeGuestEvents(guest.id, 'revoked');
    notifyAdmin();
    return sendJson(res, 200, statsPayload());
  }

  req.resume();
  if (pathname === '/api/admin/guests/revoke-all') {
    for (const guest of state.guests) {
      if (guest.kind === 'named' && guest.codeStatus !== 'revoked') {
        guest.statusBeforeRevoke = guest.codeStatus;
      }
      guest.codeStatus = 'revoked';
      guest.revokedAt = Date.now();
      guest.sessionHash = null;
      guest.expiresAt = null;
      closeGuestEvents(guest.id, 'revoked');
    }
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la révocation.', 'server_error');
    }
    notifyAdmin();
    return sendJson(res, 200, statsPayload());
  }
  if (pathname === '/api/admin/usage/reset') {
    ensureUsageDate();
    state.usage.count = 0;
    state.usage.tokens = 0;
    for (const guest of state.guests) {
      guest.usage.count = 0;
      guest.usage.tokens = 0;
    }
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la réinitialisation.', 'server_error');
    }
    notifyAdmin();
    notifyAllGuests('guest');
    return sendJson(res, 200, statsPayload());
  }
  return sendJsonError(res, 404, 'Introuvable.', 'not_found');
}



/* ---------------- Serveur ---------------- */
const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/proxy/models') return handleProxy(req, res, 'models');
    if (pathname === '/api/proxy/chat') return handleProxy(req, res, 'chat');
    if (pathname.startsWith('/api/proxy/')) {
      req.resume();
      return sendJsonError(res, 404, 'Introuvable.', 'not_found');
    }
    if (pathname.startsWith('/api/guest/')) {
      return handleGuest(req, res, pathname).catch(() => {
        if (!res.headersSent) {
          sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
        } else if (!res.writableEnded) res.destroy();
      });
    }
    if (pathname.startsWith('/api/admin/')) {
      return handleAdmin(req, res, pathname).catch(() => {
        if (!res.headersSent) {
          sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
        } else if (!res.writableEnded) res.destroy();
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Méthode non autorisée', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
    }

    if (pathname === '/api/health') {
      return send(res, 200, JSON.stringify({
        ok: true,
        app: 'cartel-ai',
        version: '1.7.0',
        guestConfigured: guestReady(),
        adminConfigured: ADMIN_CONFIGURED && !state.dataError,
      }), 'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }

    if (pathname === '/' || pathname === '/invite' || pathname === '/invite/') {
      pathname = '/index.html';
    }
    if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';

    // Résolution sûre dans public/ (anti path traversal)
    const filePath = path.normalize(path.join(PUBLIC_DIR, pathname));
    if (!filePath.startsWith(PUBLIC_DIR + path.sep)) {
      return send(res, 403, 'Accès refusé', 'text/plain; charset=utf-8');
    }

    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        // SPA fallback pour les routes inconnues sans extension
        if (!path.extname(pathname)) {
          return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, data) => {
            if (e2) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
            send(res, 200, req.method === 'HEAD' ? '' : data, MIME['.html'],
              { 'Cache-Control': 'no-cache' });
          });
        }
        return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      }
      const ext = path.extname(filePath).toLowerCase();
      const type = MIME[ext] || 'application/octet-stream';
      // CSS/JS/HTML toujours revalidés : un déploiement ne doit jamais
      // mélanger nouveau HTML et ancien CSS/JS dans le cache du navigateur.
      const cache = (ext === '.html' || ext === '.css' || ext === '.js')
        ? 'no-cache' : 'public, max-age=3600';
      res.writeHead(200, Object.assign({}, securityHeaders(), {
        'Content-Type': type,
        'Content-Length': st.size,
        'Cache-Control': cache,
      }));
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    });
  } catch (e) {
    send(res, 500, 'Erreur serveur', 'text/plain; charset=utf-8');
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    const address = server.address();
    console.log('Cartel AI en écoute sur 0.0.0.0:' +
      (address && typeof address === 'object' ? address.port : PORT));
  });
}

module.exports = { server };
