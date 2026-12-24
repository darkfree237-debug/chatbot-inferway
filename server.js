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
     jamais renvoyée dans une erreur, jamais écrite sur disque. */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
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
// à défaut, Referer, doit désigner exactement l'hôte de la requête.
function sameOrigin(req) {
  const host = req.headers.host;
  if (!host) return false;
  const candidate = req.headers.origin || req.headers.referer;
  if (!candidate) return false;
  let parsed;
  try { parsed = new URL(candidate); } catch { return false; }
  if (parsed.host !== host) return false;
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  return true;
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

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Méthode non autorisée', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
    }

    if (pathname === '/api/health') {
      return send(res, 200, JSON.stringify({ ok: true, app: 'cartel-ai' }),
        'application/json; charset=utf-8', { 'Cache-Control': 'no-store' });
    }

    if (pathname === '/') pathname = '/index.html';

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

server.listen(PORT, '0.0.0.0', () => {
  console.log('Cartel AI en écoute sur 0.0.0.0:' + PORT);
});
