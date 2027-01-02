'use strict';
const { URL } = require('url');
const { NO_CACHE_HEADERS, CSP } = require('./config');

function securityHeaders() {
  return Object.assign({}, NO_CACHE_HEADERS, {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(self), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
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
    extra || {});
}

function sendJson(res, code, value, extra) {
  send(res, code, JSON.stringify(value), 'application/json; charset=utf-8',
    extra || {});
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

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return (req.socket && req.socket.remoteAddress) || 'inconnu';
}
const PROXY_RATE_LIMIT = 120;           // aligné sur la limite documentée : 120 req/min
const PROXY_RATE_WINDOW_MS = 60 * 1000;
const rateBuckets = new Map(); // ip -> { windowStart, count }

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

module.exports = {
  securityHeaders, send, sendJsonError, sendJson, readBody, readJson,
  parseCookies, clientIp, PROXY_RATE_LIMIT, PROXY_RATE_WINDOW_MS, rateBuckets,
  rateLimited, firstForwardedValue, sameOrigin,
};
