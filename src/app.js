'use strict';
const http = require('http');
const { APP_VERSION } = require('./config');
const { send, sendJson, sendJsonError } = require('./http');
const { handleProxy } = require('./routes/owner');
const { handleGuest } = require('./routes/guest');
const { handleAdmin } = require('./routes/admin');
const { handleStatic } = require('./routes/static');

const OWNER_ROUTES = {
  '/api/proxy/models': 'models',
  '/api/proxy/chat': 'chat',
  '/api/proxy/image': 'image',
  '/api/proxy/project': 'project',
};

function routeApi(req, res, pathname) {
  if (Object.hasOwn(OWNER_ROUTES, pathname)) return handleProxy(req, res, OWNER_ROUTES[pathname]);
  if (pathname.startsWith('/api/guest/')) return handleGuest(req, res, pathname);
  if (pathname.startsWith('/api/admin/')) return handleAdmin(req, res, pathname);
  return null;
}

async function handle(req, res) {
  const pathname = decodeURIComponent(new URL(req.url || '/', 'http://localhost').pathname);
  const api = routeApi(req, res, pathname);
  if (api) return api;
  if (pathname.startsWith('/api/') && pathname !== '/api/health') {
    req.resume();
    return sendJsonError(res, 404, 'Introuvable.', 'not_found');
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    req.resume();
    return send(res, 405, 'Méthode non autorisée', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
  }
  if (pathname === '/api/health') {
    return sendJson(res, 200, { ok: true, app: 'cartel-ai', version: APP_VERSION });
  }
  return handleStatic(req, res, pathname);
}

const server = http.createServer((req, res) => {
  handle(req, res).catch((err) => {
    // Ni contenu, ni clé, ni en-têtes : seulement l'emplacement de la panne.
    console.error('Erreur serveur', req.method, String(req.url).split('?')[0], err && err.stack);
    if (!res.headersSent) sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
    else if (!res.writableEnded) res.destroy();
  });
});

module.exports = { server };
