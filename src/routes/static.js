'use strict';
/* Pages et fichiers de l'interface.
   Au démarrage, tout le dossier public/ est lu, compressé et indexé : rien
   d'autre n'est accessible, aucun listing. Les fichiers sont servis sous
   /assets/<empreinte>/… où l'empreinte change dès qu'un octet change. Le
   navigateur peut donc les garder en cache sans jamais mélanger deux
   versions, et les pages HTML, elles, ne sont jamais mises en cache. */
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { PUBLIC_DIR, MIME, APP_VERSION, PREVIEW_CSP } = require('../config');
const { send, securityHeaders } = require('../http');

const TYPES = { ...MIME, '.mjs': MIME['.js'], '.woff2': 'font/woff2', '.webmanifest': 'application/manifest+json' };
const COMPRESSIBLE = /^(text|application\/(json|manifest)|image\/svg)/;
const PAGES = {
  '/': 'index.html', '/invite': 'index.html', '/invite/': 'index.html',
  '/admin': 'admin.html', '/admin/': 'admin.html',
};

function walk(dir, prefix = '') {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const name = prefix + entry.name;
    if (entry.isDirectory()) return walk(path.join(dir, entry.name), name + '/');
    return entry.isFile() && entry.name !== 'package.json' && TYPES[path.extname(entry.name)] ? [name] : [];
  }).sort();
}

function loadPublic() {
  const contents = walk(PUBLIC_DIR).map((name) => [name, fs.readFileSync(path.join(PUBLIC_DIR, name))]);
  const hash = crypto.createHash('sha256');
  for (const [name, body] of contents) hash.update(name).update(body);
  const build = hash.digest('hex').slice(0, 12);
  const files = new Map();
  for (const [name, raw] of contents) {
    const type = TYPES[path.extname(name)];
    const page = name.endsWith('.html');
    const body = page ? Buffer.from(raw.toString('utf8')
      .replaceAll('{{ASSETS}}', '/assets/' + build)
      .replaceAll('{{VERSION}}', APP_VERSION).replaceAll('{{BUILD}}', build)) : raw;
    files.set(name, {
      type, body,
      gzip: COMPRESSIBLE.test(type) && body.length > 800 ? zlib.gzipSync(body, { level: 9 }) : null,
    });
  }
  // Même page pour l'invité, mais une application installée depuis /invite
  // doit rouvrir /invite.
  const index = files.get('index.html');
  const guest = Buffer.from(index.body.toString('utf8').replace('marque/app.webmanifest', 'marque/invite.webmanifest'));
  files.set('invite.html', { ...index, body: guest, gzip: zlib.gzipSync(guest, { level: 9 }) });
  return { build, files };
}
const { build: BUILD, files: FILES } = loadPublic();

function sendFile(req, res, file, headers) {
  const gzip = file.gzip && /\bgzip\b/.test(String(req.headers['accept-encoding'] || ''));
  const body = gzip ? file.gzip : file.body;
  res.writeHead(200, {
    ...securityHeaders(),
    'Content-Type': file.type,
    'Content-Length': body.length,
    Vary: 'Accept-Encoding',
    ...(gzip ? { 'Content-Encoding': 'gzip' } : {}),
    ...headers,
  });
  res.end(req.method === 'HEAD' ? undefined : body);
}

function handleStatic(req, res, pathname) {
  if (Object.hasOwn(PAGES, pathname)) return sendFile(req, res, FILES.get(pathname.startsWith('/invite') ? 'invite.html' : PAGES[pathname]));
  if (pathname === '/apercu') {
    return sendFile(req, res, FILES.get('apercu.html'), {
      'Content-Security-Policy': PREVIEW_CSP, 'X-Frame-Options': 'SAMEORIGIN',
    });
  }
  const match = /^\/assets\/([a-f0-9]{12})\/(.+)$/.exec(pathname);
  const file = match && match[1] === BUILD && !match[2].endsWith('.html') ? FILES.get(match[2]) : null;
  if (!file) return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
  return sendFile(req, res, file, {
    'Cache-Control': 'public, max-age=31536000, immutable',
    Pragma: '', Expires: '', 'CDN-Cache-Control': 'public, max-age=31536000', 'Surrogate-Control': '',
    'Cloudflare-CDN-Cache-Control': 'public, max-age=31536000',
  });
}

module.exports = { handleStatic, BUILD };
