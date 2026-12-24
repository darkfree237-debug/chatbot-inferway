'use strict';
/* Cartel AI — serveur statique Node natif, zéro dépendance.
   Écoute 0.0.0.0:$PORT (Altare App Hosting / local).
   Aucun proxy : la clé API de l'utilisateur reste dans son navigateur
   et n'est envoyée qu'à son fournisseur (api.inferway.ai ou api.rev9.top). */
const http = require('http');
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

// CSP : le navigateur ne peut appeler que les API Inferway et Rev9 en plus de cette origine.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' https://api.inferway.ai https://api.rev9.top",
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
  res.writeHead(code, Object.assign({}, securityHeaders(), {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  }, extra || {}));
  res.end(body);
}

const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);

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
