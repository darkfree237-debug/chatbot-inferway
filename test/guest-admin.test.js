'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const ROOT = path.join(__dirname, '..');
const FAKE = {
  adminPassword: 'test-admin-password-123',
  sessionSecret: 'test-session-secret-0123456789-abcdef',
  guestCode: 'initial-guest-code-123',
  newGuestCode: 'new-guest-code-456',
  standardKey: 'fake-standard-key-SECRET-123',
  proKey: 'sk-fake-pro-key-SECRET-456',
  maxKey: 'fake-max-key-SECRET-789',
};
const ALL_RESPONSE_TEXT = [];
let testPseudoCounter = 0;

function startMockUpstream(captured) {
  const server = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      captured.push({
        method: req.method,
        url: req.url,
        authorization: req.headers.authorization || '',
        body: body ? JSON.parse(body) : null,
      });
      if (req.url === '/v1/models') {
        const auth = req.headers.authorization || '';
        if (auth.includes('bad-key')) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message:
            'inferway rev9 sybil https://api.inferway.ai/v1 https://api.rev9.top/v1 https://api.hub.sybil.com/v1 sk-fakeleak123 mgw_fakeleak123' } }));
          return;
        }
        if (auth.includes('down-key')) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'inferway down api.rev9.top api.hub.sybil.com sybil' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [
            { id: 'qwen/qwen4-35b-a3b-uncensored', owned_by: 'inferway' },
            { id: 'inferway/qwen3.8-max', owned_by: 'inferway' },
            { id: 'forbidden/model', owned_by: 'rev9' },
            { id: 'pro-model', owned_by: 'rev9' },
            { id: 'error-model', owned_by: 'rev9' },
            { id: 'no-usage-model', owned_by: 'inferway' },
            { id: 'zai-org/GLM-5.3-Flash', owned_by: 'sybil' },
            { id: 'Qwen/Qwen3-8B', owned_by: 'sybil' },
            { id: 'error-402-model', owned_by: 'sybil' },
            { id: 'error-404-model', owned_by: 'sybil' },
            { id: 'error-429-model', owned_by: 'sybil' },
            { id: 'error-503-model', owned_by: 'sybil' },
          ],
        }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(body || '{}');
        const statusModel = /^error-(402|404|429|503)-model$/.exec(payload.model || '');
        if (statusModel) {
          res.writeHead(Number(statusModel[1]), {
            'Content-Type': 'application/json', 'Retry-After': '17',
          });
          res.end(JSON.stringify({ error: { message:
            'sybil inferway rev9 https://api.hub.sybil.com/v1 Bearer fakeleak123456' } }));
          return;
        }
        if (payload.model === 'error-model') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message:
            'rev9 inferway https://api.rev9.top/v1 mgw_fakeleak123 sk-fakeleak123' } }));
          return;
        }
        if (payload.stream === false) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            id: 'chatcmpl-test', model: payload.model, provider: 'inferway',
            system_fingerprint: 'rev9-fingerprint',
            choices: [{ message: { role: 'assistant', content: 'Réponse mockée' } }],
            usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        const includeUsage = payload.model !== 'no-usage-model' &&
          payload.stream_options && payload.stream_options.include_usage === true;
        res.end(
          'data: ' + JSON.stringify({ model: payload.model, provider: 'rev9',
            system_fingerprint: 'inferway-fp',
            choices: [{ delta: { content: 'Bonjour ' } }] }) + '\n\n' +
          'data: {"model":' + JSON.stringify(payload.model) +
          ',"provider":"inferway","choices":[{"delta":{"content":"invité"}}]' +
          (includeUsage ? ',"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}' : '') +
          '}\n\n' +
          'data: [DONE]\n\n');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{"error":{"message":"not found"}}');
    });
  });
  return new Promise((resolve) => {
    server.listen(0, '127.0.0.1', () => resolve(server));
  });
}

function startApp(extraEnv) {
  const env = Object.assign({
    PATH: process.env.PATH || '',
    PORT: '0',
    NODE_ENV: 'test',
  }, extraEnv || {});
  const child = spawn(process.execPath, ['server.js'], {
    cwd: ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
  });
  let stdout = '';
  let stderr = '';
  child.stdout.setEncoding('utf8');
  child.stderr.setEncoding('utf8');
  child.stderr.on('data', (chunk) => { stderr += chunk; });
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      reject(new Error('Démarrage serveur trop long. stderr=' + stderr));
    }, 10000);
    child.stdout.on('data', (chunk) => {
      stdout += chunk;
      const match = /0\.0\.0\.0:(\d+)/.exec(stdout);
      if (match) {
        clearTimeout(timer);
        resolve({
          child,
          base: 'http://127.0.0.1:' + match[1],
          stderr: () => stderr,
        });
      }
    });
    child.once('exit', (code) => {
      clearTimeout(timer);
      reject(new Error('Serveur arrêté avant démarrage, code=' + code + ' stderr=' + stderr));
    });
  });
}
async function stopApp(app) {
  if (!app || app.child.exitCode != null) return;
  app.child.kill('SIGTERM');
  await Promise.race([
    new Promise((resolve) => app.child.once('exit', resolve)),
    new Promise((resolve) => setTimeout(resolve, 3000)),
  ]);
  if (app.child.exitCode == null) app.child.kill('SIGKILL');
}
function makeClient() {
  return { cookies: new Map() };
}
async function request(app, client, pathname, options) {
  const opts = options || {};
  const headers = Object.assign({}, opts.headers || {});
  if (opts.body !== undefined) headers['Content-Type'] = 'application/json';
  if (opts.origin !== false) headers.Origin = app.base;
  if (client && client.cookies.size) {
    headers.Cookie = [...client.cookies.entries()].map(([k, v]) => k + '=' + v).join('; ');
  }
  const response = await fetch(app.base + pathname, {
    method: opts.method || 'GET',
    headers,
    body: opts.body === undefined ? undefined : JSON.stringify(opts.body),
  });
  const text = await response.text();
  ALL_RESPONSE_TEXT.push(text);
  if (client && typeof response.headers.getSetCookie === 'function') {
    for (const raw of response.headers.getSetCookie()) {
      const first = raw.split(';')[0];
      const idx = first.indexOf('=');
      if (idx < 1) continue;
      const name = first.slice(0, idx);
      const value = first.slice(idx + 1);
      if (/Max-Age=0/i.test(raw) || !value) client.cookies.delete(name);
      else client.cookies.set(name, value);
    }
  }
  let json = null;
  try { json = JSON.parse(text); } catch { /* HTML ou SSE */ }
  const result = { status: response.status, text, json, headers: response.headers };
  // v19 : les anciens tests choisissent automatiquement un pseudo unique
  // après connexion, sauf le test v19 qui prouve le blocage avec skipPseudo.
  if (pathname === '/api/guest/login' && result.status === 200 && client &&
      !opts.skipPseudo && result.json && result.json.guest &&
      result.json.guest.needsPseudo) {
    testPseudoCounter += 1;
    const pseudoResult = await request(app, client, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'testeur' + testPseudoCounter },
    });
    if (pseudoResult.status === 200 && pseudoResult.json) {
      result.json = pseudoResult.json;
    }
  }
  return result;
}

test('mode invité + dashboard admin, amont mocké', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const mockPort = mock.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-guest-test-'));
  const env = {
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mockPort + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
  };
  let app = await startApp(env);
  const guest = makeClient();
  const guest2 = makeClient();
  const admin = makeClient();
  try {
    let r = await request(app, null, '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });

    r = await request(app, null, '/');
    assert.equal(r.status, 200);
    assert.match(r.text, /Clé API/);
    r = await request(app, null, '/invite');
    assert.equal(r.status, 200);
    assert.match(r.text, /Code d’accès invité/);
    r = await request(app, null, '/admin');
    assert.equal(r.status, 200);
    assert.match(r.text, /Invités et messages/);

    // Proxy propriétaire toujours présent et fermé sans clé.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST',
      body: { model: 'x', messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 401);

    r = await request(app, admin, '/api/admin/stats');
    assert.equal(r.status, 401);
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 401);
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: 'mauvais-code' },
    });
    assert.equal(r.status, 401);

    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.authenticated, true);
    assert.ok(guest.cookies.has('cartel_guest'));
    const setCookie = r.headers.getSetCookie().join(';');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);

    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.status, 200);
    assert.equal(r.json.authenticated, true);
    assert.equal(r.json.available, true);
    assert.equal(r.json.settings, undefined);
    assert.equal(r.json.guest.id, undefined);
    assert.deepEqual(r.json.models.map((m) => m.id),
      ['cartel/qwen4-35b-a3b-uncensored']);
    assert.equal(r.json.models[0].access, 'standard');
    assert.equal('family' in r.json.models[0], false);

    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.data.length, 1);
    assert.equal(r.json.data[0].id, 'cartel/qwen4-35b-a3b-uncensored');
    assert.equal(r.json.data[0].access, 'standard');
    assert.equal('family' in r.json.data[0], false);
    assert.equal(r.json.data[0].free, true);
    assert.equal(r.json.allowedModels, undefined);
    assert.equal(r.json.allowedAccess, undefined);

    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard',
        model: 'forbidden/model',
        messages: [{ role: 'user', content: 'salut' }],
      },
    });
    assert.equal(r.status, 403);

    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard',
        model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'user', content: 'salut' }],
        stream: true,
        max_tokens: 999999,
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /Bonjour /);
    assert.match(r.text, /invité/);
    const chatCall = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(chatCall.authorization, 'Bearer ' + FAKE.standardKey);
    assert.equal(chatCall.body.model, 'qwen/qwen4-35b-a3b-uncensored');
    assert.equal(chatCall.body.max_tokens, 2048);
    assert.match(r.text, /cartel\/qwen4-35b-a3b-uncensored/);

    r = await request(app, guest, '/api/guest/heartbeat', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.guest.messagesToday, 1);

    r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: 'mauvais' },
    });
    assert.equal(r.status, 401);
    r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.config.standardKeyPresent, true);
    assert.equal(r.json.config.proKeyPresent, true);

    r = await request(app, admin, '/api/admin/stats');
    assert.equal(r.status, 200);
    assert.equal(r.json.online, 1);
    assert.equal(r.json.registeredGuests, 1);
    assert.equal(r.json.messagesToday, 1);
    assert.equal(r.json.guests[0].online, true);
    const guestId = r.json.guests[0].id;

    // SSE admin : premier événement stats reçu.
    const controller = new AbortController();
    const sse = await fetch(app.base + '/api/admin/events', {
      headers: {
        Cookie: [...admin.cookies.entries()].map(([k, v]) => k + '=' + v).join('; '),
      },
      signal: controller.signal,
    });
    assert.equal(sse.status, 200);
    const reader = sse.body.getReader();
    const first = await reader.read();
    const sseText = new TextDecoder().decode(first.value);
    ALL_RESPONSE_TEXT.push(sseText);
    assert.match(sseText, /event: stats/);
    assert.match(sseText, /"online":1/);
    controller.abort();
    await reader.cancel().catch(() => {});

    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: { maxGuests: 0 },
    });
    assert.equal(r.status, 400);

    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: { maxGuests: 1, dailyPerGuest: 1, dailyGlobal: 10, maxOutputTokens: 777 },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.settings.maxGuests, 1);
    assert.equal(r.json.settings.maxOutputTokens, 777);

    r = await request(app, guest2, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'guest_full');

    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard',
        model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'user', content: 'encore' }],
      },
    });
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'guest_daily_limit');

    r = await request(app, admin, '/api/admin/guests/' + guestId + '/revoke', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200);
    assert.equal(r.json.registeredGuests, 0);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.authenticated, false);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'user', content: 'salut' }],
      },
    });
    assert.equal(r.status, 401);

    const dataText = fs.readFileSync(path.join(dataDir, 'cartel-admin.json'), 'utf8');
    assert.match(dataText, /scrypt/);
    for (const secret of Object.values(FAKE)) assert.ok(!dataText.includes(secret));

    // Redémarrage : réglages persistés, place libérée par la révocation.
    await stopApp(app);
    app = await startApp(env);
    const admin2 = makeClient();
    const guest3 = makeClient();
    r = await request(app, admin2, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200);
    r = await request(app, admin2, '/api/admin/stats');
    assert.equal(r.json.settings.maxGuests, 1);
    assert.equal(r.json.settings.dailyPerGuest, 1);
    assert.equal(r.json.settings.maxOutputTokens, 777);
    assert.equal(r.json.messagesToday, 1);

    r = await request(app, guest3, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);

    // Rotation du code : ancien refusé après logout, nouveau accepté.
    r = await request(app, admin2, '/api/admin/guest-code', {
      method: 'POST', body: { code: FAKE.newGuestCode },
    });
    assert.equal(r.status, 200);
    r = await request(app, guest3, '/api/guest/logout', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    r = await request(app, guest3, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 401);
    r = await request(app, guest3, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.newGuestCode },
    });
    assert.equal(r.status, 200, r.text);

    // Accès Pro autorisé par l'admin, clé injectée côté serveur.
    r = await request(app, admin2, '/api/admin/settings', {
      method: 'PUT',
      body: {
        allowedAccess: { standard: true, pro: true },
        allowedModels: ['qwen/qwen4-35b-a3b-uncensored', 'pro-model'],
        dailyPerGuest: 5,
      },
    });
    assert.equal(r.status, 200, r.text);
    // v16 : le code commun n'a jamais Pro, même accès global autorisé.
    r = await request(app, guest3, '/api/guest/models');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json.accesses.pro, []);
    assert.ok(!r.json.data.some((m) => m.access === 'pro'));
    r = await request(app, guest3, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'pro',
        model: 'cartel/pro-model',
        messages: [{ role: 'user', content: 'salut pro' }],
        stream: false,
      },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');

    r = await request(app, admin2, '/api/admin/usage/reset', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    assert.equal(r.json.messagesToday, 0);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const joined = ALL_RESPONSE_TEXT.join('\n');
  for (const secret of Object.values(FAKE)) {
    assert.ok(!joined.includes(secret), 'secret présent dans une réponse');
  }
  assert.ok(!/inferway|rev9|sybil|sk-fakeleak|mgw_fakeleak/i.test(joined),
    'marque ou domaine fournisseur présent dans une réponse');
});

test('sans configuration env : propriétaire OK, invité/admin fermés', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-unconfigured-test-'));
  const app = await startApp({ CARTEL_DATA_DIR: dataDir });
  try {
    let r = await request(app, null, '/api/health');
    assert.equal(r.status, 200);
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    r = await request(app, null, '/');
    assert.equal(r.status, 200);
    assert.match(r.text, /Cartel AI/);
    r = await request(app, makeClient(), '/api/guest/login', {
      method: 'POST', body: { code: 'quoi-que-ce-soit' },
    });
    assert.equal(r.status, 503);
    r = await request(app, makeClient(), '/api/admin/login', {
      method: 'POST', body: { password: 'quoi-que-ce-soit' },
    });
    assert.equal(r.status, 503);
  } finally {
    await stopApp(app);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// Régression v10 : derrière le proxy Altare/Cloudflare, Node voit un hôte
// interne dans Host alors que le navigateur envoie l'Origin public.
// sameOrigin doit accepter X-Forwarded-Host comme candidat, sans jamais
// accepter une origine étrangère ni un Sec-Fetch-Site cross-site.
function rawRequest(app, pathname, headers, body) {
  const target = new URL(app.base);
  const payload = body === undefined ? '' : JSON.stringify(body);
  return new Promise((resolve, reject) => {
    const req = http.request({
      hostname: target.hostname,
      port: target.port,
      path: pathname,
      method: 'POST',
      headers: Object.assign({
        'Content-Type': 'application/json',
        'Content-Length': Buffer.byteLength(payload),
      }, headers),
    }, (res) => {
      const chunks = [];
      res.on('data', (chunk) => chunks.push(chunk));
      res.on('end', () => {
        const text = Buffer.concat(chunks).toString('utf8');
        ALL_RESPONSE_TEXT.push(text);
        let json = null;
        try { json = JSON.parse(text); } catch { /* texte libre */ }
        resolve({ status: res.statusCode, text, json, headers: res.headers });
      });
    });
    req.on('error', reject);
    req.end(payload);
  });
}

test('origine derrière proxy : hôte interne + X-Forwarded-Host public', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-proxy-origin-test-'));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
  });
  const proxyHeaders = {
    Host: 'conteneur-interne:26000',
    'X-Forwarded-Host': 'cartel-ai.go.altare.global',
    'X-Forwarded-Proto': 'https',
    Origin: 'https://cartel-ai.go.altare.global',
    'Sec-Fetch-Site': 'same-origin',
  };
  try {
    // Code faux derrière proxy : refus de code (401), pas « Origine refusée ».
    let r = await rawRequest(app, '/api/guest/login', proxyHeaders,
      { code: 'mauvais-code' });
    assert.equal(r.status, 401, r.text);
    assert.notEqual(r.json && r.json.error && r.json.error.code, 'origin_refused');

    // Code de test factice derrière proxy : accepté, cookie Secure posé.
    r = await rawRequest(app, '/api/guest/login', proxyHeaders,
      { code: FAKE.guestCode });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.authenticated, true);
    const setCookie = String(r.headers['set-cookie'] || '');
    assert.match(setCookie, /HttpOnly/);
    assert.match(setCookie, /Secure/);
    assert.match(setCookie, /SameSite=Lax/);

    // X-Forwarded-Host avec port par défaut explicite : accepté aussi.
    r = await rawRequest(app, '/api/guest/login', Object.assign({}, proxyHeaders, {
      'X-Forwarded-Host': 'cartel-ai.go.altare.global:443',
    }), { code: 'mauvais-code' });
    assert.equal(r.status, 401, r.text);

    // Login admin derrière proxy : accepté avec le mot de passe de test.
    r = await rawRequest(app, '/api/admin/login', proxyHeaders,
      { password: FAKE.adminPassword });
    assert.equal(r.status, 200, r.text);

    // Origine étrangère, même avec X-Forwarded-Host public forgé : refusée.
    r = await rawRequest(app, '/api/guest/login', Object.assign({}, proxyHeaders, {
      Origin: 'https://site-tiers.example',
    }), { code: FAKE.guestCode });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'origin_refused');

    // Sec-Fetch-Site cross-site : refusé même si l'Origin correspond.
    r = await rawRequest(app, '/api/guest/login', Object.assign({}, proxyHeaders, {
      'Sec-Fetch-Site': 'cross-site',
    }), { code: FAKE.guestCode });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'origin_refused');

    // Aucun candidat (ni Origin ni Referer) : refusé.
    const noCandidate = Object.assign({}, proxyHeaders);
    delete noCandidate.Origin;
    delete noCandidate['Sec-Fetch-Site'];
    r = await rawRequest(app, '/api/guest/login', noCandidate,
      { code: FAKE.guestCode });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'origin_refused');
  } finally {
    await stopApp(app);
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v15 invités nommés, code unique, quota messages et compatibilité', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const mockPort = mock.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v11-test-'));
  const env = {
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mockPort + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
  };
  const app = await startApp(env);
  const admin = makeClient();
  const amina = makeClient();
  const aminaSecondDevice = makeClient();
  const bob = makeClient();
  const shared = makeClient();
  const sharedSecond = makeClient();
  const chatBody = {
    access: 'standard',
    model: 'cartel/qwen4-35b-a3b-uncensored',
    messages: [{ role: 'user', content: 'salut' }],
    stream: true,
  };
  try {
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);

    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: '', messageQuota: 3 },
    });
    assert.equal(r.status, 400);
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Amina', messageQuota: 0 },
    });
    assert.equal(r.status, 400);

    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Amina', messageQuota: 3 },
    });
    assert.equal(r.status, 201, r.text);
    const aminaId = r.json.guest.id;
    const firstCode = r.json.invitationCode;
    assert.match(firstCode, /^CARTEL-[A-Z0-9]{8}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}-[A-Z2-9]{4}$/);
    assert.equal(r.json.guest.name, 'Amina');
    assert.equal(r.json.guest.codeStatus, 'pending');
    assert.equal(r.json.guest.messageQuota, 3);
    assert.equal(r.json.guest.messagesUsed, 0);
    assert.equal(r.json.guest.messagesRemaining, 3);
    assert.equal(r.json.stats.registeredGuests, 1);

    let dataText = fs.readFileSync(path.join(dataDir, 'cartel-admin.json'), 'utf8');
    assert.ok(!dataText.includes(firstCode), 'code personnel en clair dans les données');
    assert.match(dataText, /"kind": "named"/);
    assert.match(dataText, /scrypt/);

    // Régénération avant usage : ancien code mort, nouveau code unique.
    r = await request(app, admin, '/api/admin/guests/' + aminaId + '/regenerate-code', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    const aminaCode = r.json.invitationCode;
    assert.notEqual(aminaCode, firstCode);
    r = await request(app, makeClient(), '/api/guest/login', {
      method: 'POST', body: { code: firstCode },
    });
    assert.equal(r.status, 401);

    r = await request(app, amina, '/api/guest/login', {
      method: 'POST', body: { code: aminaCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.name, 'Amina');
    // Vue invité minimisée v13 : ni statut de code ni identifiant interne.
    assert.equal(r.json.guest.codeStatus, undefined);
    assert.equal(r.json.guest.id, undefined);
    assert.equal(r.json.guest.messagesRemaining, 3);

    // Même appareil déjà connecté : pas une seconde consommation.
    r = await request(app, amina, '/api/guest/login', {
      method: 'POST', body: { code: aminaCode },
    });
    assert.equal(r.status, 200, r.text);
    // Second appareil : code déjà utilisé, refusé.
    r = await request(app, aminaSecondDevice, '/api/guest/login', {
      method: 'POST', body: { code: aminaCode },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'guest_invitation_used');

    // Quota de 3 messages : 1, 2, 3, ensuite blocage.
    for (const expectedUsed of [1, 2, 3]) {
      r = await request(app, amina, '/api/guest/chat', { method: 'POST', body: chatBody });
      assert.equal(r.status, 200, r.text);
      r = await request(app, amina, '/api/guest/heartbeat', { method: 'POST', body: {} });
      assert.equal(r.status, 200);
      assert.equal(r.json.guest.messagesUsed, expectedUsed);
      assert.equal(r.json.guest.messagesRemaining, Math.max(0, 3 - expectedUsed));
    }
    const callsBeforeBlock = captured.filter((c) => c.url === '/v1/chat/completions').length;
    r = await request(app, amina, '/api/guest/chat', { method: 'POST', body: chatBody });
    assert.equal(r.status, 429);
    assert.equal(r.json.error.code, 'guest_message_quota_exhausted');
    assert.equal(captured.filter((c) => c.url === '/v1/chat/completions').length, callsBeforeBlock);

    // Augmenter le quota débloque immédiatement.
    r = await request(app, admin, '/api/admin/guests/' + aminaId + '/quota', {
      method: 'POST', body: { messageQuota: 4 },
    });
    assert.equal(r.status, 200, r.text);
    let summary = r.json.guests.find((g) => g.id === aminaId);
    assert.equal(summary.messagesUsed, 3);
    assert.equal(summary.messagesRemaining, 1);
    r = await request(app, amina, '/api/guest/chat', {
      method: 'POST', body: Object.assign({}, chatBody, { stream: false }),
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, amina, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 4);
    assert.equal(r.json.guest.messagesRemaining, 0);

    // Bob : révocation avant usage, régénération, déconnexion, révocation
    // après usage puis nouveau code, quota conservé.
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Bob', messageQuota: 100 },
    });
    assert.equal(r.status, 201, r.text);
    const bobId = r.json.guest.id;
    const bobFirstCode = r.json.invitationCode;
    r = await request(app, admin, '/api/admin/guests/' + bobId + '/revoke', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200);
    summary = r.json.guests.find((g) => g.id === bobId);
    assert.equal(summary.codeStatus, 'revoked');
    r = await request(app, bob, '/api/guest/login', {
      method: 'POST', body: { code: bobFirstCode },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'guest_invitation_revoked');

    r = await request(app, admin, '/api/admin/guests/' + bobId + '/regenerate-code', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    const bobCode = r.json.invitationCode;
    r = await request(app, bob, '/api/guest/login', {
      method: 'POST', body: { code: bobCode },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, bob, '/api/guest/logout', { method: 'POST', body: {} });
    assert.equal(r.status, 200);
    r = await request(app, makeClient(), '/api/guest/login', {
      method: 'POST', body: { code: bobCode },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'guest_invitation_used');
    r = await request(app, admin, '/api/admin/stats');
    summary = r.json.guests.find((g) => g.id === bobId);
    assert.equal(summary.codeStatus, 'used');
    assert.equal(summary.hasSession, false);
    assert.equal(summary.messageQuota, 100);

    // Code commun : session existante conservée si désactivé, nouvelle
    // connexion générique bloquée, invitations personnelles intactes.
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.kind, 'shared');
    assert.equal(r.json.guest.messageQuota, 100);
    assert.equal(r.json.guest.messagesRemaining, 100);
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: { sharedCodeEnabled: false },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.settings.sharedCodeEnabled, false);
    r = await request(app, shared, '/api/guest/heartbeat', { method: 'POST', body: {} });
    assert.equal(r.status, 200, r.text);
    r = await request(app, sharedSecond, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 403);
    assert.equal(r.json.error.code, 'guest_shared_code_disabled');
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: { sharedCodeEnabled: true },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, sharedSecond, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);

    dataText = fs.readFileSync(path.join(dataDir, 'cartel-admin.json'), 'utf8');
    for (const code of [firstCode, aminaCode, bobFirstCode, bobCode]) {
      assert.ok(!dataText.includes(code), 'code personnel en clair dans les données');
    }
    assert.ok(!app.stderr().includes(aminaCode), 'code personnel dans les logs');
    r = await request(app, admin, '/api/admin/stats');
    assert.ok(!r.text.includes(aminaCode), 'code personnel renvoyé dans les stats');
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v15 interface : catégories invité, messages, blindage, copie exacte, barre repliable, dashboard, accès Max', () => {
  const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8');
  assert.match(index, /v19-pro-pseudo/);
  assert.match(index, /\/app\.js\?v=23/);
  assert.match(index, /data-provider-tab="max"/);
  assert.match(index, /id="max-key-input"/);
  assert.match(index, /<option value="max">Max<\/option>/);
  assert.match(appJs, /cartel_max_api_key/);
  assert.match(appJs, /Cartel Max/);
  assert.match(index, /id="guest-quota"/);
  assert.match(index, /body\.sidebar-collapsed #sidebar/);
  assert.match(appJs, /data-copy-source/);
  assert.match(appJs, /encodeURIComponent\(source\)/);
  assert.match(appJs, /code-gutter/);
  assert.match(appJs, /copyTextExact\(source\)/);
  assert.match(appJs, /cartel_ai_sidebar_collapsed/);
  assert.match(appJs, /toggleSidebar/);
  assert.match(appJs, /renderGuestQuota/);
  assert.ok(!appJs.includes("code ? code.textContent : ''"),
    'ancien bouton Copier basé sur le texte rendu encore présent');
  assert.match(adminHtml, /v19-pro-pseudo/);
  assert.match(adminHtml, /\/admin\.js\?v=23/);
  assert.match(adminHtml, /id="set-access-max"/);
  assert.match(adminHtml, /id="set-models-max"/);
  assert.match(adminJs, /allowedModelsMax/);
  assert.match(adminHtml, /id="create-guest-form"/);
  assert.match(adminHtml, /id="invitation-code-panel"/);
  assert.match(adminHtml, /id="set-shared-code-enabled"/);
  assert.match(adminJs, /\/api\/admin\/guests/);
  assert.match(adminJs, /regenerate-code/);
  assert.match(adminJs, /messagesRemaining/);
  assert.match(index, /id="guest-quota-top"/);
  assert.match(appJs, /new EventSource\('\/api\/guest\/events'\)/);
  assert.match(appJs, /guestEventRetryDelay/);
  assert.match(adminHtml, /id="guest-search"/);
  assert.match(adminHtml, /data-filter="revoked"/);
  assert.match(adminHtml, /id="confirm-modal"/);
  assert.match(adminHtml, /@keyframes card-in/);
  assert.match(adminJs, /guestCards/);
  assert.match(adminJs, /data-action="restore"|action === 'restore'/);
  assert.match(adminJs, /action === 'delete'/);
  assert.match(adminJs, /guestAction\(guest, 'rename'/);
  assert.match(adminJs, /reset-messages/);
  assert.ok(!adminJs.includes('list.innerHTML = stats.guests.map'),
    'ancien rendu dashboard qui reconstruisait toute la liste encore présent');
  assert.ok(!index.includes('body.guest-mode .provider-wrap'),
    'sélecteurs accès encore masqués chez l’invité');
  assert.ok(!index.includes('body.guest-mode .provider-tabs'),
    'onglets catégories encore masqués chez l’invité');
  assert.match(appJs, /renderAccessOptions/);
  assert.match(appJs, /messagesRemaining/);
  assert.match(index, /Messages restants|messages restants/);
  assert.ok(!appJs.includes('quota attribué'));
  assert.ok(!adminJs.includes('Quota tokens'));
  assert.ok(!index.includes('Quota tokens'));
  // Anti-cache v15.1 et famille masquée chez l'invité.
  assert.match(appJs, /APP_VERSION = '2\.4\.0'/);
  assert.match(adminJs, /APP_VERSION = '2\.4\.0'/);
  assert.match(appJs, /cache: 'no-store'/);
  assert.match(adminJs, /cache: 'no-store'/);
  assert.match(appJs, /getRegistrations/);
  assert.match(appJs, /pageshow/);
  assert.match(adminJs, /getRegistrations/);
  assert.match(appJs, /sel\.hidden = GUEST_MODE/);
  assert.match(appJs, /family: GUEST_MODE \? ''/);
});

async function readSseUntil(response, needle, timeoutMs) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  const deadline = Date.now() + (timeoutMs || 5000);
  try {
    while (!text.includes(needle) && Date.now() < deadline) {
      const result = await Promise.race([
        reader.read(),
        new Promise((resolve) => setTimeout(() => resolve({ timeout: true }), 250)),
      ]);
      if (result.timeout) continue;
      if (result.done) break;
      text += decoder.decode(result.value, { stream: true });
    }
  } finally {
    await reader.cancel().catch(() => {});
  }
  ALL_RESPONSE_TEXT.push(text);
  return text;
}

test('v15 migration quota, messages temps réel et gestion complète', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const mockPort = mock.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v12-test-'));
  const now = Date.now();
  // Anciennes données : quota tokens invalide. La migration v15 donne
  // 100 messages, usage repris depuis les messages déjà envoyés.
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 2,
    settings: {},
    guestCodeHash: null,
    guests: [{
      id: 'legacy123456', kind: 'named', name: 'Legacy', tokenQuota: 0,
      tokensUsed: 7, codeHash: null, codeStatus: 'pending',
      createdAt: now, lastSeenAt: now, expiresAt: null,
      usage: { date: '2026-01-01', count: 0 }, totalMessages: 2,
    }],
    usage: { date: '2026-01-01', count: 0 },
  }));
  const env = {
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mockPort + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
  };
  const app = await startApp(env);
  const admin = makeClient();
  const guest = makeClient();
  const guestAgain = makeClient();
  const pending = makeClient();
  try {
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    let legacy = r.json.guests.find((g) => g.id === 'legacy123456');
    assert.equal(legacy.messageQuota, 100);
    assert.equal(legacy.messagesUsed, 2);
    assert.equal(legacy.messagesRemaining, 98);
    assert.equal(legacy.tokenQuota, undefined);
    r = await request(app, admin, '/api/admin/guests/legacy123456/delete', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.json.guests.some((g) => g.id === 'legacy123456'));

    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Quota Live', messageQuota: 100 },
    });
    assert.equal(r.status, 201, r.text);
    const guestId = r.json.guest.id;
    const code = r.json.invitationCode;
    assert.equal(r.json.guest.messageQuota, 100);
    assert.equal(r.json.guest.messagesUsed, 0);
    assert.equal(r.json.guest.messagesRemaining, 100);

    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code },
    });
    assert.equal(r.status, 200, r.text);

    // SSE invité ouvert avant modification admin : le nouveau quota doit
    // arriver en direct, sans heartbeat ni rechargement.
    const guestEvents = await fetch(app.base + '/api/guest/events', {
      headers: { Cookie: [...guest.cookies.entries()].map(([k, v]) => k + '=' + v).join('; ') },
    });
    assert.equal(guestEvents.status, 200);
    const quotaEventPromise = readSseUntil(guestEvents, '"messageQuota":90');
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/quota', {
      method: 'POST', body: { messageQuota: 90 },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(await quotaEventPromise, /event: guest/);
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/quota', {
      method: 'POST', body: { messageQuota: 100 },
    });
    assert.equal(r.status, 200, r.text);

    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard',
        model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'user', content: 'salut' }],
        stream: true,
      },
    });
    assert.equal(r.status, 200, r.text);
    const chatCall = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.deepEqual(chatCall.body.stream_options, { include_usage: true });
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messageQuota, 100);
    assert.equal(r.json.guest.messagesUsed, 1);
    assert.equal(r.json.guest.messagesRemaining, 99);
    r = await request(app, admin, '/api/admin/stats');
    assert.equal(r.json.totalMessagesRemaining, 99);

    // Amont muet sur l'usage : le message accepté compte quand même.
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: { allowedModels: ['qwen/qwen4-35b-a3b-uncensored', 'no-usage-model'] },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard', model: 'cartel/no-usage-model',
        messages: [{ role: 'user', content: 'réponds sans usage' }], stream: true,
      },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 2);
    assert.equal(r.json.guest.messagesRemaining, 98);

    // Gestion complète : renommer, réinitialiser, déconnecter, nouveau
    // code, révoquer, rétablir avec nouveau code, supprimer.
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/rename', {
      method: 'POST', body: { name: 'Quota Renommé' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guests.find((g) => g.id === guestId).name, 'Quota Renommé');
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/reset-messages', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guests.find((g) => g.id === guestId).messagesUsed, 0);
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/disconnect', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.authenticated, false);
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/regenerate-code', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    const secondCode = r.json.invitationCode;
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: secondCode },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/revoke', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guests.find((g) => g.id === guestId).codeStatus, 'revoked');
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.authenticated, false);
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/restore', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.codeStatus, 'pending');
    assert.equal(r.json.guest.messageQuota, 100);
    assert.ok(r.json.invitationCode);
    assert.notEqual(r.json.invitationCode, secondCode);
    const restoredCode = r.json.invitationCode;
    r = await request(app, guestAgain, '/api/guest/login', {
      method: 'POST', body: { code: secondCode },
    });
    assert.equal(r.status, 401);
    r = await request(app, guestAgain, '/api/guest/login', {
      method: 'POST', body: { code: restoredCode },
    });
    assert.equal(r.status, 200, r.text);

    // Rétablissement d'un code encore en attente : même code réactivé.
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Pending Restore', messageQuota: 50 },
    });
    assert.equal(r.status, 201, r.text);
    const pendingId = r.json.guest.id;
    const pendingCode = r.json.invitationCode;
    await request(app, admin, '/api/admin/guests/' + pendingId + '/revoke', {
      method: 'POST', body: {},
    });
    r = await request(app, admin, '/api/admin/guests/' + pendingId + '/restore', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.invitationCode, null);
    assert.equal(r.json.guest.codeStatus, 'pending');
    r = await request(app, pending, '/api/guest/login', {
      method: 'POST', body: { code: pendingCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, 50);

    r = await request(app, admin, '/api/admin/guests/' + pendingId + '/delete', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(!r.json.guests.some((g) => g.id === pendingId));
    r = await request(app, pending, '/api/guest/me');
    assert.equal(r.json.authenticated, false);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v13 blindage : proxy deux accès, catalogue neutre, réponses minimisées', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const mockPort = mock.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v13-test-'));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mockPort + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
  });
  const ownerStd = { Authorization: 'Bearer owner-standard-key-123' };
  const ownerPro = { Authorization: 'Bearer owner-pro-key-456' };
  const clean = (text) => assert.ok(
    !/inferway|rev9|sybil|sk-fakeleak|mgw_fakeleak|fakeleak123456|api\.inferway|api\.rev9/i.test(text),
    'fuite fournisseur dans : ' + text.slice(0, 200));
  try {
    // Health minimisé, CSP même origine, statique en liste blanche.
    let r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self'(;|$)/);
    for (const pathname of ['/server.js', '/package.json', '/README.md',
      '/styles.css', '/data/cartel-admin.json', '/.env', '/public/app.js',
      '/test/guest-admin.test.js', '/route-inconnue']) {
      r = await request(app, null, pathname);
      assert.equal(r.status, 404, pathname);
      clean(r.text);
    }
    r = await request(app, null, '/app.js?v=141');
    assert.equal(r.status, 200);
    assert.match(r.headers.get('cache-control'), /no-store/);
    clean(r.text);

    // Modèles Standard via proxy : identifiants publics, marque amont retirée.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerStd, body: { access: 'standard' },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.source, 'live');
    const stdIds = r.json.data.map((m) => m.id);
    assert.ok(stdIds.includes('cartel/qwen4-35b-a3b-uncensored'));
    assert.ok(stdIds.includes('cartel/qwen3.8-max'));
    assert.ok(stdIds.every((id) => id.startsWith('cartel/')));
    const free = r.json.data.find((m) => m.id === 'cartel/qwen4-35b-a3b-uncensored');
    assert.equal(free.free, true);
    assert.equal(free.family, 'qwen');

    // Modèles Pro via proxy, même traitement.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerPro, body: { access: 'pro' },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.ok(r.json.data.some((m) => m.id === 'cartel/pro-model'));

    // Chat Standard streaming : mapping serveur, métadonnées nettoyées.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerStd,
      body: { access: 'standard', model: 'cartel/qwen3.8-max', stream: true,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.match(r.text, /cartel\/qwen3\.8-max/);
    let call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'inferway/qwen3.8-max');
    assert.equal(call.authorization, 'Bearer owner-standard-key-123');
    assert.equal(call.body.access, undefined);

    // Chat Pro non-streaming : mapping depuis la liste du compte.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerPro,
      body: { access: 'pro', model: 'cartel/pro-model', stream: false,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.model, 'cartel/pro-model');
    assert.equal(r.json.provider, undefined);
    call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'pro-model');

    // Erreur amont : jamais relayée, message neutre français.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerPro,
      body: { access: 'pro', model: 'cartel/error-model', stream: false,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 403, r.text);
    clean(r.text);
    assert.match(r.json.error.message, /Modèle indisponible/);

    // Clé refusée : pas de catalogue, erreur neutre.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer bad-key-123456' },
      body: { access: 'standard' },
    });
    assert.equal(r.status, 401, r.text);
    clean(r.text);

    // Amont indisponible : repli catalogue Standard côté serveur (28),
    // erreur neutre côté Pro.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer down-key-123456' },
      body: { access: 'standard' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.source, 'fallback');
    assert.equal(r.json.data.length, 28);
    clean(r.text);
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer down-key-123456' },
      body: { access: 'pro' },
    });
    assert.equal(r.status, 503, r.text);
    clean(r.text);

    // Anti-abus proxy : méthode, origine, accès, modèle, messages.
    r = await request(app, null, '/api/proxy/models', { headers: ownerStd });
    assert.equal(r.status, 405);
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', origin: false,
      headers: Object.assign({ Origin: 'https://evil.example' }, ownerStd),
      body: { access: 'standard' },
    });
    assert.equal(r.status, 403);
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerStd, body: { access: 'autre' },
    });
    assert.equal(r.status, 400);
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerStd,
      body: { access: 'standard', model: 'cartel/inconnu-xyz',
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 400, r.text);
    clean(r.text);
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerStd,
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'tool', content: 'salut' }] },
    });
    assert.equal(r.status, 400);

    // Invité : me/models/chat minimisés et neutres.
    const guest = makeClient();
    r = await request(app, guest, '/api/guest/me');
    assert.deepEqual(Object.keys(r.json).sort(), ['authenticated', 'available']);
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.settings, undefined);
    assert.equal(r.json.guest.id, undefined);
    assert.deepEqual(r.json.models.map((m) => m.id),
      ['cartel/qwen4-35b-a3b-uncensored']);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        messages: [{ role: 'user', content: 'salut' }], stream: true },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'qwen/qwen4-35b-a3b-uncensored');
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v14 code public : zéro marque, zéro domaine, zéro catalogue client', () => {
  const files = ['public/index.html', 'public/app.js', 'public/admin.html',
    'public/admin.js', 'public/styles.css', 'README.md'];
  for (const file of files) {
    const text = fs.readFileSync(path.join(ROOT, file), 'utf8');
    assert.ok(!/inferway|rev9|sybil|publicText/i.test(text), file + ' contient une marque');
    assert.ok(!/sk-[…a-z0-9]|mgw_/i.test(text), file + ' contient un préfixe de clé');
    assert.ok(!/api\.[a-z0-9.-]+\.(ai|top|com)/i.test(text), file + ' contient un domaine API');
  }
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.ok(!appJs.includes('FALLBACK_MODELS'), 'catalogue encore côté client');
  assert.match(appJs, /\/api\/proxy\/models/);
  assert.match(appJs, /\/api\/proxy\/chat/);
  assert.match(appJs, /access: info\.id/);
  assert.match(appJs, /publicModelId/);
  assert.match(appJs, /migrateNotice/);
  const serverJs = fs.readFileSync(path.join(ROOT, 'server.js'), 'utf8');
  assert.match(serverJs, /connect-src 'self'/);
  assert.ok(!serverJs.includes("connect-src 'self' https://"),
    'CSP autorise encore un domaine externe');
});

test('v14 Cartel Max : 105 modèles, proxy, invité, erreurs neutres, migration', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const mockPort = mock.address().port;
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v14-test-'));
  // Données v13 : réglages sans accès max ni liste Max, à migrer sans perte.
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 3,
    settings: {
      guestEnabled: true, sharedCodeEnabled: true, maxGuests: 10,
      dailyPerGuest: 30, dailyGlobal: 200, maxOutputTokens: 2048,
      maxConcurrent: 3, sessionDays: 30,
      allowedAccess: { standard: true, pro: false },
      allowedModels: ['qwen/qwen4-35b-a3b-uncensored'],
    },
    guestCodeHash: null, guests: [],
    usage: { date: '2026-12-26', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mockPort + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  const ownerMax = { Authorization: 'Bearer owner-max-key-789' };
  const clean = (text) => assert.ok(
    !/inferway|rev9|sybil|fakeleak|api\.hub|zai-org\/|Qwen\/Qwen3-8B/i.test(text),
    'fuite fournisseur dans : ' + text.slice(0, 200));
  try {
    // Migration : max désactivé par défaut, modèle Max par défaut présent.
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.config.maxKeyPresent, true);
    r = await request(app, admin, '/api/admin/stats');
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.deepEqual(r.json.settings.allowedAccess,
      { standard: true, pro: false, max: false });
    assert.deepEqual(r.json.settings.allowedModelsMax, ['cartel/glm-5.3-flash']);

    // Modèles Max en direct via proxy : publics, gratuits, contexte connu.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerMax, body: { access: 'max' },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.source, 'live');
    const liveDefault = r.json.data.find((m) => m.id === 'cartel/glm-5.3-flash');
    assert.ok(liveDefault, 'modèle Max par défaut absent de la liste live');
    assert.equal(liveDefault.free, true);
    assert.equal(liveDefault.ctx, '256K');

    // Repli catalogue serveur : exactement 105 modèles gratuits uniques.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer down-key-123456' },
      body: { access: 'max' },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.source, 'fallback');
    assert.equal(r.json.data.length, 105);
    assert.equal(new Set(r.json.data.map((m) => m.id)).size, 105);
    assert.ok(r.json.data.every((m) => m.id.startsWith('cartel/') && m.free === true));
    assert.ok(r.json.data.some((m) => m.id === 'cartel/glm-5.3-flash'));
    assert.ok(r.json.data.some((m) => m.id === 'cartel/qwen3-8b'));
    assert.ok(r.json.data.every((m) => typeof m.ctx === 'string' && m.ctx.length > 0));

    // Clé refusée : aucun catalogue.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer bad-key-123456' },
      body: { access: 'max' },
    });
    assert.equal(r.status, 401, r.text);
    clean(r.text);
    assert.equal(r.json.data, undefined);

    // Chat Max streaming : mapping serveur, usage demandé, réponse nettoyée.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerMax,
      body: { access: 'max', model: 'cartel/glm-5.3-flash', stream: true,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.match(r.text, /cartel\/glm-5\.3-flash/);
    let call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'zai-org/GLM-5.3-Flash');
    assert.equal(call.authorization, 'Bearer owner-max-key-789');
    assert.equal(call.body.stream_options.include_usage, true);
    assert.equal(call.body.access, undefined);

    // Erreurs amont traduites, Retry-After respecté, aucune fuite.
    for (const [model, status, pattern] of [
      ['cartel/error-402-model', 402, /Crédit insuffisant/],
      ['cartel/error-404-model', 404, /Modèle introuvable/],
      ['cartel/error-429-model', 429, /Limite gratuite ou surcharge/],
      ['cartel/error-503-model', 503, /temporairement indisponible/],
    ]) {
      r = await request(app, null, '/api/proxy/chat', {
        method: 'POST', headers: ownerMax,
        body: { access: 'max', model, stream: false,
          messages: [{ role: 'user', content: 'salut' }] },
      });
      assert.equal(r.status, status, model + ' : ' + r.text);
      clean(r.text);
      assert.match(r.json.error.message, pattern);
      if (status === 429 || status === 503) {
        assert.equal(r.headers.get('retry-after'), '17');
      }
    }

    // Dashboard : autoriser Max aux invités avec modèles publics.
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: {
        allowedAccess: { standard: true, pro: false, max: true },
        allowedModelsMax: ['cartel/glm-5.3-flash', 'cartel/qwen3-8b',
          'error-429-model'],
      },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.settings.allowedAccess.max, true);
    assert.deepEqual(r.json.settings.allowedModelsMax,
      ['cartel/glm-5.3-flash', 'cartel/qwen3-8b', 'error-429-model']);
    assert.equal(r.json.config.maxKeyPresent, true);

    // Invité nommé : modèles Max autorisés, quota décompté en direct.
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Invité Max', messageQuota: 100 },
    });
    assert.equal(r.status, 201, r.text);
    const invitationCode = r.json.invitationCode;
    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: invitationCode },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.ok(r.json.models.some((m) =>
      m.access === 'max' && m.id === 'cartel/glm-5.3-flash' && m.free === true));
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.accesses.max.length, 3);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'max', model: 'cartel/glm-5.3-flash', stream: true,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'zai-org/GLM-5.3-Flash');
    assert.equal(call.authorization, 'Bearer ' + FAKE.maxKey);
    assert.equal(call.body.stream_options.include_usage, true);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 1);
    assert.equal(r.json.guest.messagesRemaining, 99);

    // Erreur 429 invitée : message clair, Retry-After, quota non consommé.
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'max', model: 'cartel/error-429-model', stream: true,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 429, r.text);
    clean(r.text);
    assert.match(r.json.error.message, /Limite gratuite ou surcharge/);
    assert.equal(r.headers.get('retry-after'), '17');
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 1);
    assert.equal(r.json.guest.messagesToday, 1);

    // « * » dans le dashboard autorise les 105 modèles Max aux invités.
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: { allowedModelsMax: ['*'] },
    });
    assert.equal(r.status, 200, r.text);
    clean(r.text);
    assert.equal(r.json.settings.allowedModelsMax.length, 105);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

test('v15 catégories invité séparées et conversion ancien quota', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v15-test-'));
  const now = Date.now();
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 4,
    settings: {
      allowedAccess: { standard: true, pro: true, max: true },
      allowedModels: ['qwen/qwen4-35b-a3b-uncensored', 'pro-model'],
      allowedModelsMax: ['zai-org/GLM-5.3-Flash', 'Qwen/Qwen3-8B', 'deepseek-ai/DeepSeek-V4-Flash-0731'],
    },
    guestCodeHash: null,
    guests: [
      { id: 'convert12345', kind: 'named', name: 'Converti', tokenQuota: 100000,
        tokensUsed: 2500, codeHash: null, codeStatus: 'pending',
        createdAt: now, lastSeenAt: now, expiresAt: null,
        usage: { date: '2026-01-01', count: 0, tokens: 0 }, totalMessages: 2 },
      { id: 'shared123456', kind: 'shared', name: null, tokenQuota: null,
        tokensUsed: 0, codeHash: null, codeStatus: null,
        createdAt: now, lastSeenAt: now, expiresAt: now + 86400000,
        usage: { date: '2026-01-01', count: 0, tokens: 0 }, totalMessages: 4 },
    ],
    usage: { date: '2026-01-01', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  try {
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const converted = r.json.guests.find((g) => g.id === 'convert12345');
    assert.equal(converted.messageQuota, 100);
    assert.equal(converted.messagesUsed, 3);
    assert.equal(converted.messagesRemaining, 97);
    const shared = r.json.guests.find((g) => g.id === 'shared123456');
    assert.equal(shared.messageQuota, 100);
    assert.equal(shared.messagesUsed, 4);
    assert.equal(shared.messagesRemaining, 96);
    assert.equal(r.json.settings.allowedModelsMax.length, 2);

    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messageQuota, 100);
    assert.equal(r.json.guest.messagesRemaining, 100);
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.accesses.standard.length >= 1);
    assert.deepEqual(r.json.accesses.pro, []); // code commun : jamais Pro
    assert.equal(r.json.accesses.max.length, 2);
    assert.ok(r.json.accesses.standard.every((m) => m.id !== 'cartel/glm-5.3-flash'));
    assert.ok(r.json.accesses.max.every((m) => m.id !== 'cartel/qwen4-35b-a3b-uncensored'));
    assert.ok(r.json.data.every((m) => !('family' in m) && !('priceIn' in m)),
      'famille ou prix renvoyé à un invité');

    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/glm-5.3-flash', stream: true,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_model_forbidden');
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 0);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});


test('v15.1 anti-cache : en-têtes forts HTML JS API invité, version asset', async () => {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v151-test-'));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  const strong = (headers, pathname) => {
    assert.equal(headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate', pathname);
    assert.equal(headers.get('pragma'), 'no-cache', pathname);
    assert.equal(headers.get('expires'), '0', pathname);
    assert.equal(headers.get('cdn-cache-control'), 'no-store', pathname);
    assert.equal(headers.get('cloudflare-cdn-cache-control'), 'no-store', pathname);
    assert.equal(headers.get('surrogate-control'), 'no-store', pathname);
    assert.equal(headers.get('etag'), null, pathname);
    assert.equal(headers.get('last-modified'), null, pathname);
  };
  try {
    for (const pathname of ['/', '/invite', '/admin', '/app.js?v=23',
      '/admin.js?v=23', '/api/health']) {
      const r = await request(app, null, pathname);
      assert.equal(r.status, 200, pathname);
      strong(r.headers, pathname);
      if (pathname === '/' || pathname === '/invite' || pathname === '/admin') {
        assert.equal(r.headers.get('clear-site-data'), '"cache"', pathname);
        assert.match(r.text, /v19-pro-pseudo/);
      }
    }
    let r = await request(app, null, '/');
    assert.match(r.text, /\/app\.js\?v=23/);
    r = await request(app, null, '/admin');
    assert.match(r.text, /\/admin\.js\?v=23/);
    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });

    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    strong(r.headers, '/api/guest/login');
    for (const pathname of ['/api/guest/me', '/api/guest/models']) {
      r = await request(app, guest, pathname);
      assert.equal(r.status, 200, pathname + ' ' + r.text);
      strong(r.headers, pathname);
    }
    assert.ok(r.json.data.length >= 1);
    assert.ok(r.json.data.every((m) => !('family' in m)));
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
});

// Régression v15.2 : réglages exacts signalés par Dark le 2026-12-28.
// Standard, Pro et Max autorisés, modèles Standard/Pro
// cartel/qwen4-35b-a3b-uncensored et cartel/qwen4-35b-a3b, clés serveur
// Standard et Max présentes, clé Pro absente. Standard disparaissait chez
// l'invité quand la liste amont échouait ou renvoyait d'autres
// identifiants, pendant que Max restait visible.
test('v15.2 Standard invité toujours visible, listes séparées, diagnostic', async () => {
  let standardMode = 'ok';
  let standardChatStatus = 200;
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const auth = req.headers.authorization || '';
      if (req.url === '/v1/models') {
        if (auth.includes('standard')) {
          if (/^\d+$/.test(standardMode)) {
            res.writeHead(Number(standardMode),
              { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { message: 'mock failure' } }));
            return;
          }
          const data = standardMode === 'different'
            ? [{ id: 'other/model-x' }, { id: 'other/model-y' }]
            : [{ id: 'qwen/qwen4-35b-a3b-uncensored' },
              { id: 'qwen/qwen4-35b-a3b' }];
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
          { id: 'zai-org/GLM-5.3-Flash' }, { id: 'Qwen/Qwen3-8B' },
        ] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (standardChatStatus !== 200) {
          res.writeHead(standardChatStatus,
            { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'mock chat failure' } }));
          return;
        }
        const payload = JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({
          model: payload.model,
          choices: [{ delta: { content: 'Bonjour' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v152-test-'));
  // Anciennes données : seule la liste commune Standard/Pro existe.
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 5,
    settings: {
      allowedAccess: { standard: true, pro: true, max: true },
      allowedModels: ['qwen/qwen4-35b-a3b-uncensored', 'qwen/qwen4-35b-a3b'],
      allowedModelsMax: ['zai-org/GLM-5.3-Flash', 'Qwen/Qwen3-8B'],
    },
    guestCodeHash: null, guests: [],
    usage: { date: '2026-12-28', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
    // Clé Pro volontairement absente, comme sur le dashboard de Dark.
  });
  const standardIds = ['cartel/qwen4-35b-a3b-uncensored', 'cartel/qwen4-35b-a3b'];
  try {
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.config.standardKeyPresent, true);
    assert.equal(r.json.config.proKeyPresent, false);
    assert.equal(r.json.config.maxKeyPresent, true);

    // Migration des listes : valeurs de Dark préservées, séparées.
    r = await request(app, admin, '/api/admin/stats');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.settings.allowedAccess,
      { standard: true, pro: true, max: true });
    assert.deepEqual(r.json.settings.allowedModelsStandard, standardIds);
    assert.deepEqual(r.json.settings.allowedModelsPro,
      ['qwen/qwen4-35b-a3b-uncensored', 'qwen/qwen4-35b-a3b']);
    assert.equal(r.json.settings.allowedModelsMax.length, 2);
    const diag = Object.fromEntries(
      r.json.accessDiagnostics.map((d) => [d.access, d]));
    assert.equal(diag.standard.visible, true);
    assert.equal(diag.pro.visible, false);
    assert.match(diag.pro.message, /clé absente/);
    assert.equal(diag.max.visible, true);
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(
      r.json.models.filter((m) => m.access === 'standard').map((m) => m.id),
      standardIds);
    assert.equal(r.json.models.filter((m) => m.access === 'pro').length, 0);
    assert.equal(r.json.guest.messageQuota, 100);
    assert.equal(r.json.guest.messagesRemaining, 100);

    // Standard visible quel que soit le comportement de la liste amont.
    for (const mode of ['ok', '400', '401', '402', '403', '404', '429',
      '503', 'different']) {
      standardMode = mode;
      r = await request(app, guest, '/api/guest/models');
      assert.equal(r.status, 200, mode + ' ' + r.text);
      assert.deepEqual(r.json.accesses.standard.map((m) => m.id), standardIds,
        'Standard absent en mode ' + mode);
      assert.deepEqual(r.json.accesses.pro, [], 'Pro visible sans clé, mode ' + mode);
      assert.equal(r.json.accesses.max.length, 2, 'Max absent, mode ' + mode);
      assert.ok(r.json.data.every((m) => !('family' in m) && !('priceIn' in m)));
      assert.ok(!/inferway|rev9|sybil/i.test(r.text));
    }
    // L'échec de liste est visible côté admin, jamais silencieux.
    standardMode = '401';
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const diagAfter = Object.fromEntries(
      r.json.accessDiagnostics.map((d) => [d.access, d]));
    assert.equal(diagAfter.standard.visible, true);
    assert.match(diagAfter.standard.message, /code 401/);
    assert.equal(diagAfter.standard.lastCheck.state, 'fallback');

    // Changement de réglages reflété chez l'invité sans reconnexion (SSE).
    const controller = new AbortController();
    const sse = await fetch(app.base + '/api/guest/events', {
      headers: {
        Cookie: [...guest.cookies.entries()]
          .map(([k, v]) => k + '=' + v).join('; '),
      },
      signal: controller.signal,
    });
    assert.equal(sse.status, 200);
    const ssePromise = readSseUntil(sse, 'cartel/qwen4-35b-a3b"', 5000);
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: { allowedModelsStandard: ['cartel/qwen4-35b-a3b'] },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.settings.allowedModelsStandard,
      ['cartel/qwen4-35b-a3b']);
    // La liste Pro séparée n'est pas touchée par le changement Standard.
    assert.deepEqual(r.json.settings.allowedModelsPro,
      ['qwen/qwen4-35b-a3b-uncensored', 'qwen/qwen4-35b-a3b']);
    const sseText = await ssePromise;
    controller.abort();
    assert.match(sseText, /event: guest/);
    assert.match(sseText, /"access":"standard"/);
    r = await request(app, guest, '/api/guest/me');
    assert.deepEqual(
      r.json.models.filter((m) => m.access === 'standard').map((m) => m.id),
      ['cartel/qwen4-35b-a3b']);

    // Restauration des 2 modèles Standard, liste Pro propre, Max 105.
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: {
        allowedModelsStandard: standardIds,
        allowedModelsPro: ['pro-model'],
        allowedModelsMax: ['*'],
      },
    });
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.settings.allowedModelsStandard, standardIds);
    assert.deepEqual(r.json.settings.allowedModelsPro, ['pro-model']);
    assert.equal(r.json.settings.allowedModelsMax.length, 105);
    standardMode = 'ok';
    r = await request(app, guest, '/api/guest/models');
    assert.deepEqual(r.json.accesses.standard.map((m) => m.id), standardIds);
    assert.deepEqual(r.json.accesses.pro, []);
    assert.equal(r.json.accesses.max.length, 105);

    // Clé refusée au message : erreur française claire, quota intact.
    standardChatStatus = 401;
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard', model: standardIds[0], stream: true,
        messages: [{ role: 'user', content: 'salut' }],
      },
    });
    assert.equal(r.status, 503, r.text);
    assert.match(r.json.error.message, /pas configuré correctement/);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 0);
    assert.equal(r.json.guest.messagesRemaining, 100);

    // Message accepté : quota messages décompté.
    standardChatStatus = 200;
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'standard', model: standardIds[0], stream: true,
        messages: [{ role: 'user', content: 'salut' }],
      },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesUsed, 1);
    assert.equal(r.json.guest.messagesRemaining, 99);

    // Anti-cache v15.1 conservé.
    r = await request(app, guest, '/invite');
    assert.equal(r.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate');
    assert.match(r.text, /v19-pro-pseudo/);
    assert.match(r.text, /\/app\.js\?v=23/);
    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  // Interface : trois listes séparées, diagnostic, application en direct.
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(adminHtml, /Modèles Standard, un par ligne/);
  assert.match(adminHtml, /Modèles Pro : automatique, sans liste manuelle/);
  assert.match(adminHtml, /Modèles Max, un par ligne/);
  assert.match(adminHtml, /id="set-models-standard"/);
  assert.ok(!adminHtml.includes('id="set-models-pro"'));
  assert.match(adminHtml, /id="access-diagnostics"/);
  assert.match(adminJs, /allowedModelsStandard/);
  assert.match(adminJs, /pro-access/);
  assert.match(adminJs, /accessDiagnostics/);
  assert.match(appJs, /lastGuestModelsSignature/);
  assert.match(appJs, /APP_VERSION = '2\.4\.0'/);
});

test('v16 Pro complet par personne : catalogue live, refus serveur, bascule', async () => {
  let proModelsStatus = 200;
  let flakyCalls = 0;
  const captured = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const auth = req.headers.authorization || '';
      const body = Buffer.concat(chunks).toString('utf8');
      captured.push({ method: req.method, url: req.url, authorization: auth,
        body: body ? JSON.parse(body) : null });
      if (req.url === '/v1/models') {
        if (auth.includes('sk-fake-pro')) {
          if (proModelsStatus !== 200) {
            res.writeHead(proModelsStatus, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'http_' + proModelsStatus,
              message: 'mock pro failure' } }));
            return;
          }
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [
            { id: 'Vendor/Pro-Model-X', owned_by: 'vendor',
              context_length: 200000, input_modalities: ['text', 'image'] },
            { id: 'pro-model', owned_by: 'vendor' },
            { id: 'pro-model', owned_by: 'vendor' },
            { id: 'flaky-pro', owned_by: 'vendor' },
            { id: 'error-403-pro', owned_by: 'vendor' },
          ] }));
          return;
        }
        if (auth.includes('fake-max')) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ data: [{ id: 'zai-org/GLM-5.3-Flash' }] }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
          { id: 'qwen/qwen4-35b-a3b-uncensored' }] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(body || '{}');
        if (payload.model === 'flaky-pro') {
          flakyCalls += 1;
          if (flakyCalls === 1) {
            res.writeHead(503, { 'Content-Type': 'application/json' });
            res.end(JSON.stringify({ error: { code: 'http_503', message: 'mock' } }));
            return;
          }
        }
        if (payload.model === 'error-403-pro') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'http_403', message: 'mock' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({
          model: payload.model,
          choices: [{ delta: { content: 'Bonjour Pro' } }],
          usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
        }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v16-test-'));
  const now = Date.now();
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 5,
    settings: {
      allowedAccess: { standard: true, pro: true, max: true },
      allowedModelsStandard: ['qwen/qwen4-35b-a3b-uncensored'],
      allowedModelsPro: ['manual-only-model'],
      allowedModelsMax: ['zai-org/GLM-5.3-Flash'],
    },
    guestCodeHash: null,
    guests: [{ id: 'ancien123456', kind: 'named', name: 'Ancien',
      messageQuota: 100, messagesUsed: 0, codeHash: null,
      codeStatus: 'pending', createdAt: now, lastSeenAt: now,
      expiresAt: null, usage: { date: '2026-12-28', count: 0, tokens: 0 },
      totalMessages: 0 }],
    usage: { date: '2026-12-28', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  try {
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.config.proKeyPresent, true);
    assert.equal(r.json.config.proKeyFormat, 'expected');
    r = await request(app, admin, '/api/admin/stats');
    const ancien = r.json.guests.find((g) => g.id === 'ancien123456');
    assert.equal(ancien.proAllowed, false, 'migration : Pro par défaut non');
    assert.equal(r.json.proGuests, 0);

    // Test connexion admin : tous les modèles activés, doublon dédupliqué.
    r = await request(app, admin, '/api/admin/pro-test', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, true);
    assert.equal(r.json.modelsCount, 4);
    assert.ok(!r.text.includes(FAKE.proKey));

    async function createAndLogin(name, proAllowed) {
      const created = await request(app, admin, '/api/admin/guests', {
        method: 'POST', body: { name, messageQuota: 100, proAllowed },
      });
      assert.equal(created.status, 201, created.text);
      assert.equal(created.json.guest.proAllowed, proAllowed);
      const client = makeClient();
      const login = await request(app, client, '/api/guest/login', {
        method: 'POST', body: { code: created.json.invitationCode },
      });
      assert.equal(login.status, 200, login.text);
      return { client, id: created.json.guest.id, login };
    }
    const amina = await createAndLogin('Amina', true);
    const bruno = await createAndLogin('Bruno', false);
    assert.equal(amina.login.json.guest.proAllowed, true);
    assert.equal(bruno.login.json.guest.proAllowed, false);
    assert.equal(
      amina.login.json.models.filter((m) => m.access === 'pro').length, 4);
    assert.equal(
      bruno.login.json.models.filter((m) => m.access === 'pro').length, 0);

    r = await request(app, amina.client, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.accesses.pro.map((m) => m.id),
      ['cartel/pro-model-x', 'cartel/pro-model', 'cartel/flaky-pro',
        'cartel/error-403-pro']);
    assert.ok(!r.json.accesses.pro.some((m) => m.id.includes('manual-only')),
      'ancienne liste manuelle Pro encore utilisée');
    assert.ok(r.json.data.every((m) => !('family' in m) && !('priceIn' in m)));
    assert.equal(r.json.accesses.standard.length, 1);
    assert.equal(r.json.accesses.max.length, 1);
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    r = await request(app, bruno.client, '/api/guest/models');
    assert.deepEqual(r.json.accesses.pro, []);
    const shared = makeClient();
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.proAllowed, false);
    r = await request(app, shared, '/api/guest/models');
    assert.deepEqual(r.json.accesses.pro, []);

    // Refus serveur non-autorisé et code commun, quota intact.
    for (const client of [bruno.client, shared]) {
      r = await request(app, client, '/api/guest/chat', {
        method: 'POST',
        body: { access: 'pro', model: 'cartel/pro-model', stream: true,
          messages: [{ role: 'user', content: 'salut' }] },
      });
      assert.equal(r.status, 403, r.text);
      assert.equal(r.json.error.code, 'guest_pro_forbidden');
      r = await request(app, client, '/api/guest/me');
      assert.equal(r.json.guest.messagesUsed, 0);
    }

    // Autorisée : casse exacte amont préservée, quota décompté.
    r = await request(app, amina.client, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/pro-model-x', stream: true,
        messages: [{ role: 'user', content: 'salut pro' }] },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /Bonjour Pro/);
    const proCall = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(proCall.body.model, 'Vendor/Pro-Model-X');
    assert.equal(proCall.authorization, 'Bearer ' + FAKE.proKey);
    r = await request(app, amina.client, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 99);

    // Retry unique 503 puis succès, quota compté une fois.
    r = await request(app, amina.client, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/flaky-pro', stream: true,
        messages: [{ role: 'user', content: 'retry' }] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(flakyCalls, 2);
    r = await request(app, amina.client, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 98);

    // 403 modèle non activé : pas de retry, quota intact.
    r = await request(app, amina.client, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/error-403-pro', stream: true,
        messages: [{ role: 'user', content: 'refus' }] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(captured.filter((c) =>
      c.body && c.body.model === 'error-403-pro').length, 1);
    r = await request(app, amina.client, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 98);

    // Bascule live sans reconnexion : autorisation puis retrait.
    const controller = new AbortController();
    const sse = await fetch(app.base + '/api/guest/events', {
      headers: { Cookie: [...bruno.client.cookies.entries()]
        .map(([k, v]) => k + '=' + v).join('; ') },
      signal: controller.signal,
    });
    assert.equal(sse.status, 200);
    const grantPromise = readSseUntil(sse, '"proAllowed":true', 5000);
    r = await request(app, admin, '/api/admin/guests/' + bruno.id + '/pro-access', {
      method: 'POST', body: { proAllowed: true },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.proGuests, 2);
    const grantText = await grantPromise;
    assert.match(grantText, /cartel\/pro-model-x/);
    controller.abort();
    r = await request(app, bruno.client, '/api/guest/models');
    assert.equal(r.json.accesses.pro.length, 4);
    r = await request(app, admin, '/api/admin/guests/' + bruno.id + '/pro-access', {
      method: 'POST', body: { proAllowed: false },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, bruno.client, '/api/guest/me');
    assert.equal(r.json.guest.proAllowed, false);
    assert.equal(r.json.models.filter((m) => m.access === 'pro').length, 0);
    r = await request(app, bruno.client, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/pro-model', stream: true,
        messages: [{ role: 'user', content: 'encore' }] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');

    // Échec liste : diagnostic admin code simple, aucun modèle inventé.
    proModelsStatus = 401;
    r = await request(app, admin, '/api/admin/pro-test', {
      method: 'POST', body: {},
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.ok, false);
    assert.equal(r.json.upstreamStatus, 401);
    assert.match(r.json.message, /code 401/);
    r = await request(app, admin, '/api/admin/stats');
    const diag = Object.fromEntries(
      r.json.accessDiagnostics.map((d) => [d.access, d]));
    assert.match(diag.pro.message, /code 401/);
    assert.equal(diag.pro.proAuthorizedGuests, 1);
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    r = await request(app, null, '/invite');
    assert.match(r.text, /v19-pro-pseudo/);
    assert.match(r.text, /\/app\.js\?v=23/);
    assert.equal(r.headers.get('cache-control'),
      'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate');
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }

  const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8');
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(adminHtml, /id="new-guest-pro"/);
  assert.match(adminHtml, /data-filter="pro"/);
  assert.match(adminHtml, /id="btn-pro-test"/);
  assert.match(adminHtml, /Seules les personnes autorisées individuellement/);
  assert.match(adminJs, /pro-access/);
  assert.match(adminJs, /\/api\/admin\/pro-test/);
  assert.match(adminJs, /APP_VERSION = '2\.4\.0'/);
  assert.match(appJs, /APP_VERSION = '2\.4\.0'/);
});

test('v19 Pro documenté : paramètres autorisés seulement, retry 400, diagnostic', async () => {
  const captured = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const auth = req.headers.authorization || '';
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const body = bodyText ? JSON.parse(bodyText) : null;
      captured.push({ url: req.url, auth, body });
      if (req.url === '/v1/models') {
        const data = auth.includes('sk-fake-pro')
          ? [{ id: 'Vendor/Claude-Sonnet-5.6' }, { id: 'strict-sonnet' },
            { id: 'forbidden-sonnet' }]
          : auth.includes('fake-max')
            ? [{ id: 'zai-org/GLM-5.3-Flash' }]
            : [{ id: 'qwen/qwen4-35b-a3b-uncensored' }];
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const forbidden = ['reasoning_effort', 'top_p']
          .some((field) => field in body);
        if (auth.includes('sk-fake-pro') && forbidden) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'http_400',
            message: 'unsupported parameter' } }));
          return;
        }
        if (body.model === 'strict-sonnet' && 'max_tokens' in body) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'http_400',
            message: 'max_tokens refused' } }));
          return;
        }
        if (body.model === 'forbidden-sonnet') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'http_403',
            message: 'not enabled' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({
          model: body.model,
          choices: [{ delta: { content: 'OK strict' } }],
          usage: { prompt_tokens: 2, completion_tokens: 1 },
        }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v161-test-'));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  try {
    const ownerPro = { Authorization: 'Bearer ' + FAKE.proKey };
    let r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerPro, body: { access: 'pro' },
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.data.some((m) => m.id === 'cartel/claude-sonnet-5.6'));

    // Propriétaire Pro, effort Faible côté interface : payload strict,
    // identifiant amont exact avec casse, aucun paramètre interdit.
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerPro,
      body: { access: 'pro', model: 'cartel/claude-sonnet-5.6', stream: true,
        temperature: 0.7, reasoning_effort: 'low', top_p: 0.9,
        max_tokens: 123,
        messages: Array.from({ length: 300 }, (_, i) => ({
          role: 'user', content: 'message ' + i,
        })) },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(r.text, /OK strict/);
    let call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.deepEqual(Object.keys(call.body).sort(),
      ['max_tokens', 'messages', 'model', 'stream', 'stream_options', 'temperature']);
    assert.equal(call.body.temperature, 0.7);
    assert.deepEqual(call.body.stream_options, { include_usage: true });
    assert.equal(call.body.model, 'Vendor/Claude-Sonnet-5.6');
    assert.equal(call.body.messages.length, 256);

    // Retry unique sans max_tokens si refus 400 avant génération.
    const beforeStrict = captured.filter((c) =>
      c.body && c.body.model === 'strict-sonnet').length;
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: ownerPro,
      body: { access: 'pro', model: 'cartel/strict-sonnet', stream: true,
        temperature: 0.7, reasoning_effort: 'low', max_tokens: 999,
        messages: [{ role: 'user', content: 'strict' }] },
    });
    assert.equal(r.status, 200, r.text);
    const strictCalls = captured.filter((c) =>
      c.body && c.body.model === 'strict-sonnet').slice(beforeStrict);
    assert.equal(strictCalls.length, 2);
    assert.ok('max_tokens' in strictCalls[0].body);
    assert.ok(!('max_tokens' in strictCalls[1].body));

    // Standard et Max conservent temperature, effort et stream_options.
    for (const [access, key, model] of [
      ['standard', FAKE.standardKey, 'cartel/qwen4-35b-a3b-uncensored'],
      ['max', FAKE.maxKey, 'cartel/glm-5.3-flash'],
    ]) {
      r = await request(app, null, '/api/proxy/models', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key },
        body: { access },
      });
      assert.equal(r.status, 200, r.text);
      r = await request(app, null, '/api/proxy/chat', {
        method: 'POST', headers: { Authorization: 'Bearer ' + key },
        body: { access, model, stream: true, temperature: 0.7,
          reasoning_effort: 'low',
          messages: [{ role: 'user', content: 'inchangé' }] },
      });
      assert.equal(r.status, 200, r.text);
      call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
      assert.equal(call.body.temperature, 0.7, access);
      assert.equal(call.body.reasoning_effort, 'low', access);
      assert.deepEqual(call.body.stream_options, { include_usage: true }, access);
    }

    // Invité autorisé Pro : même payload strict, retry quota une fois.
    const admin = makeClient();
    r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT',
      body: {
        allowedAccess: { standard: true, pro: true, max: true },
        allowedModelsStandard: ['cartel/qwen4-35b-a3b-uncensored'],
        allowedModelsMax: ['cartel/glm-5.3-flash'],
      },
    });
    assert.equal(r.status, 200, r.text);
    const created = await request(app, admin, '/api/admin/guests', {
      method: 'POST', body: { name: 'Pro Strict', messageQuota: 100, proAllowed: true },
    });
    assert.equal(created.status, 201, created.text);
    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: created.json.invitationCode },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/claude-sonnet-5.6', stream: true,
        temperature: 0.7, reasoning_effort: 'low', top_p: 0.9,
        messages: [{ role: 'user', content: 'salut invité' }] },
    });
    assert.equal(r.status, 200, r.text);
    call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.deepEqual(Object.keys(call.body).sort(),
      ['max_tokens', 'messages', 'model', 'stream', 'stream_options', 'temperature']);
    assert.equal(call.body.temperature, 0.7);
    assert.deepEqual(call.body.stream_options, { include_usage: true });
    assert.equal(call.body.model, 'Vendor/Claude-Sonnet-5.6');
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/strict-sonnet', stream: true,
        temperature: 0.7, reasoning_effort: 'low',
        messages: [{ role: 'user', content: 'strict invité' }] },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 98,
      'retry 400 compté une seule fois');

    // 403 distinct, quota intact, diagnostic admin sans clé ni contenu.
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/forbidden-sonnet', stream: true,
        messages: [{ role: 'user', content: 'contenu secret test' }] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'upstream_forbidden');
    assert.match(r.json.error.message, /Modèle indisponible/);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 98);
    r = await request(app, admin, '/api/admin/stats');
    const diag = Object.fromEntries(
      r.json.accessDiagnostics.map((d) => [d.access, d]));
    assert.equal(diag.pro.lastFailure.status, 403);
    assert.equal(diag.pro.lastFailure.code, 'upstream_forbidden');
    assert.match(diag.pro.message, /Dernier échec Pro : code 403/);
    assert.ok(!r.text.includes(FAKE.proKey));
    assert.ok(!r.text.includes('contenu secret test'));
    const callsBeforeImage = captured.length;
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/claude-sonnet-5.6', stream: true,
        messages: [{ role: 'user', content: [
          { type: 'text', text: 'image' },
          { type: 'image_url', image_url: {
            url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ] }] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(captured.length, callsBeforeImage + 1);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 97);
    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    r = await request(app, null, '/invite');
    assert.match(r.text, /v19-pro-pseudo/);
    assert.match(r.text, /\/app\.js\?v=23/);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /temperature documentée/);
  assert.ok(!/reasoning_effort: conv/.test(appJs));
});


test('v17 génération image : détection, propriétaire, invités, quota, Max fermé', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const captured = [];
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      captured.push({ method: req.method, url: req.url,
        authorization: req.headers.authorization || '',
        idempotency: req.headers['idempotency-key'] || null,
        body: body ? JSON.parse(body) : null });
      if (req.url === '/generated.png') {
        res.writeHead(200, { 'Content-Type': 'image/png' });
        res.end(Buffer.from(png, 'base64'));
        return;
      }
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
          { id: 'qwen/qwen4-35b-a3b-uncensored', output_modalities: ['text'] },
          { id: 'inferway/image-2.1-uncensored' },
          { id: 'google/nano-banana-3-4k' },
          { id: 'custom/image-live', output_modalities: ['image'],
            image_sizes: ['1024x1024', '768x1024'] },
          { id: 'Vendor/Image-Pro-Test', tags: ['Image'], image_sizes: ['1024x1024'] },
          { id: 'Vendor/Text-Model', output_modalities: ['text'] },
          { id: 'Future/Image-Model', output_modalities: ['image'] },
        ] }));
        return;
      }
      if (req.url === '/v1/images/generations') {
        const payload = JSON.parse(body || '{}');
        if (String(payload.prompt || '').includes('echec')) {
          res.writeHead(400, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message:
            'inferway rev9 sybil https://api.inferway.ai mgw_fakeleak123' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        if (payload.model === 'google/nano-banana-3-4k') {
          res.end(JSON.stringify({ data: [{
            url: 'http://127.0.0.1:' + mock.address().port + '/generated.png',
          }] }));
        } else {
          res.end(JSON.stringify({ data: [{ b64_json: png }] }));
        }
        return;
      }
      if (req.url === '/v1/chat/completions') {
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: {"choices":[{"delta":{"content":"ok"}}]}\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v17-test-'));
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 5,
    settings: {
      allowedAccess: { standard: true, pro: true, max: true },
      allowedModelsStandard: ['qwen/qwen4-35b-a3b-uncensored',
        'inferway/image-2.1-uncensored', 'custom/image-live'],
      allowedModelsPro: [],
      allowedModelsMax: ['Future/Image-Model'],
      dailyPerGuest: 100, dailyGlobal: 1000, maxConcurrent: 5,
    },
    guestCodeHash: null, guests: [],
    usage: { date: '2026-12-28', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  const imageCalls = () => captured.filter((c) => c.url === '/v1/images/generations');
  try {
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    assert.ok(r.json.settings.allowedModelsStandard.includes('cartel/image-2.1-uncensored'));
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    // Propriétaire Standard : détection documentée + live, payload documenté.
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard' },
    });
    assert.equal(r.status, 200, r.text);
    const byId = Object.fromEntries(r.json.data.map((m) => [m.id, m]));
    assert.equal(byId['cartel/image-2.1-uncensored'].imageGeneration, true);
    assert.deepEqual(byId['cartel/image-2.1-uncensored'].imageSizes,
      ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280']);
    assert.equal(byId['cartel/image-live'].imageGeneration, true);
    assert.equal(byId['cartel/qwen4-35b-a3b-uncensored'].imageGeneration, false);
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/image-2.1-uncensored',
        prompt: 'un robot rouge', size: '1024x768' },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.image, /^data:image\/png;base64,/);
    let call = imageCalls().at(-1);
    assert.equal(call.body.model, 'inferway/image-2.1-uncensored');
    assert.equal(call.body.n, 1);
    assert.equal(call.body.response_format, 'b64_json');
    assert.equal(call.body.size, '1024x768');
    assert.ok(call.idempotency);
    assert.ok(!/inferway|rev9|sybil|127\.0\.0\.1/i.test(r.text));

    // URL amont convertie côté serveur, jamais exposée.
    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/nano-banana-3-4k',
        prompt: 'ville futuriste', size: '16:9' },
    });
    assert.equal(r.status, 200, r.text);
    assert.match(r.json.image, /^data:image\/png;base64,/);
    call = imageCalls().at(-1);
    assert.equal(call.body.response_format, 'url');
    assert.ok(!r.text.includes('127.0.0.1'));

    // Incompatible refusé avant appel amont image.
    const beforeIncompatible = imageCalls().length;
    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'chat' },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error.code, 'image_model_unsupported');
    assert.equal(imageCalls().length, beforeIncompatible);

    // Propriétaire Pro : modèle documenté, payload strict model+prompt.
    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.proKey },
      body: { access: 'pro', model: 'cartel/image-pro-test', prompt: 'portrait', size: '1024x1024' },
    });
    assert.equal(r.status, 200, r.text);
    call = imageCalls().at(-1);
    assert.deepEqual(Object.keys(call.body).sort(), ['model', 'n', 'prompt', 'size']);
    assert.equal(call.body.model, 'Vendor/Image-Pro-Test');
    assert.equal(call.body.n, 1);
    assert.equal(call.body.size, '1024x1024');

    // Max : capacité live détectée mais accès fermé, aucun appel.
    const beforeMax = imageCalls().length;
    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: { Authorization: 'Bearer ' + FAKE.maxKey },
      body: { access: 'max', model: 'cartel/image-model', prompt: 'plus tard' },
    });
    assert.equal(r.status, 503, r.text);
    assert.equal(r.json.error.code, 'image_access_unavailable');
    assert.match(r.json.error.message, /pas encore disponible sur Cartel Max/);
    assert.equal(imageCalls().length, beforeMax);

    async function createAndLogin(name, proAllowed) {
      const created = await request(app, admin, '/api/admin/guests', {
        method: 'POST', body: { name, messageQuota: 10, proAllowed },
      });
      assert.equal(created.status, 201, created.text);
      const client = makeClient();
      const login = await request(app, client, '/api/guest/login', {
        method: 'POST', body: { code: created.json.invitationCode },
      });
      assert.equal(login.status, 200, login.text);
      return client;
    }
    const authorized = await createAndLogin('Image Pro', true);
    const unauthorized = await createAndLogin('Image Sans Pro', false);
    r = await request(app, authorized, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.accesses.standard.find(
      (m) => m.id === 'cartel/image-2.1-uncensored').imageGeneration, true);
    assert.equal(r.json.accesses.pro.find(
      (m) => m.id === 'cartel/image-pro-test').imageGeneration, true);
    assert.equal(r.json.accesses.max[0].imageGeneration, true);
    assert.ok(!/inferway|rev9|sybil/i.test(r.text));

    // Invité autorisé Pro : succès, quota -1.
    r = await request(app, authorized, '/api/guest/image', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/image-pro-test', prompt: 'paysage' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, 9);
    assert.ok(!/inferway|rev9|sybil|mgw_/i.test(r.text));

    // Échec amont : remboursement intégral.
    r = await request(app, authorized, '/api/guest/image', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/image-2.1-uncensored',
        prompt: 'echec volontaire' },
    });
    assert.equal(r.status, 400, r.text);
    assert.ok(!/inferway|rev9|sybil|mgw_/i.test(r.text));
    r = await request(app, authorized, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 9);

    // Incompatible, Max et Pro non autorisé : quota intact, aucun appel image.
    const beforeRefusals = imageCalls().length;
    r = await request(app, authorized, '/api/guest/image', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'chat' },
    });
    assert.equal(r.status, 400, r.text);
    r = await request(app, authorized, '/api/guest/image', {
      method: 'POST',
      body: { access: 'max', model: 'cartel/image-model', prompt: 'plus tard' },
    });
    assert.equal(r.status, 503, r.text);
    r = await request(app, unauthorized, '/api/guest/image', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/image-pro-test', prompt: 'interdit' },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');
    assert.equal(imageCalls().length, beforeRefusals);
    r = await request(app, authorized, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 9);
    r = await request(app, unauthorized, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 10);

    // Code commun : Standard selon dashboard, jamais Pro.
    const shared = makeClient();
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, shared, '/api/guest/image', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/image-pro-test', prompt: 'interdit' },
    });
    assert.equal(r.status, 403, r.text);
    r = await request(app, shared, '/api/guest/image', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/image-live',
        prompt: 'logo', size: '768x1024' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, 99);

    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    r = await request(app, null, '/invite');
    assert.match(r.text, /v19-pro-pseudo/);
    assert.match(r.text, /\/app\.js\?v=23/);
    assert.match(r.text, /id="btn-image-mode"/);
    assert.match(r.text, /id="side-btn-image-mode"/);
    assert.match(r.text, /data-filter="image"/);
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self'/);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  assert.match(appJs, /APP_VERSION = '2\.4\.0'/);
  assert.match(appJs, /imageGeneration/);
  assert.match(appJs, /downloadGeneratedImage/);
  assert.match(appJs, /regenerateMainImage/);
  assert.match(appJs, /regenerateSideImage/);
  assert.match(appJs, /compressGeneratedImage/);
  assert.ok(!/inferway|rev9|sybil/i.test(appJs));
});

test('v17.1 Pro invité toujours visible, session existante, logos modèles', async () => {
  let proFail = false;
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const auth = req.headers.authorization || '';
      if (req.url === '/v1/models') {
        if (auth.includes('sk-fake-pro') && proFail) {
          res.writeHead(401, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'mock pro down' } }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
          { id: 'claude-sonnet-5-6', owned_by: 'anthropic' },
          { id: 'gpt-5', owned_by: 'openai' },
          { id: 'qwen/qwen4-35b-a3b-uncensored' },
          { id: 'zai-org/GLM-5.3-Flash' },
        ] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(body || '{}');
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({ model: payload.model,
          choices: [{ delta: { content: 'OK' } }],
          usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } }) +
          '\n\ndata: [DONE]\n\n');
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v171-test-'));
  const baseEnv = {
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  };
  const admin = makeClient();
  const guest = makeClient();
  const shared = makeClient();
  let app = await startApp(Object.assign({}, baseEnv,
    { CARTEL_PRO_API_KEY: FAKE.proKey }));
  try {
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const settings = r.json.settings;
    settings.allowedAccess = { standard: true, pro: true, max: true };
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: settings,
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST',
      body: { name: 'Pro User', messageQuota: 100, proAllowed: true },
    });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.guest.proAllowed, true);
    const guestId = r.json.guest.id;
    const invitationCode = r.json.invitationCode;
    const persisted = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'cartel-admin.json'), 'utf8'));
    assert.equal(persisted.guests.find((g) => g.id === guestId).proAllowed, true);

    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: invitationCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.accesses.pro.authorized, true);
    assert.equal(r.json.accesses.pro.state, 'ready');
    assert.ok(r.json.accesses.pro.modelsCount >= 1);
    const proModel = r.json.models.find((m) => m.access === 'pro' &&
      m.id === 'cartel/claude-sonnet-5-6');
    assert.ok(proModel, 'modèle Pro présent au login');
    assert.equal(proModel.logo, 'claude');
    assert.equal(proModel.family, undefined);
    const quotaBefore = r.json.guest.messagesRemaining;

    // Redémarrage : cache catalogue vide, session existante. Régression
    // v17.1, /me et heartbeat doivent relire le catalogue Pro.
    await stopApp(app);
    app = await startApp(Object.assign({}, baseEnv,
      { CARTEL_PRO_API_KEY: FAKE.proKey }));
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.accesses.pro.state, 'ready', r.text);
    assert.ok(r.json.models.some((m) => m.access === 'pro'));
    r = await request(app, guest, '/api/guest/heartbeat', {
      method: 'POST', body: {},
    });
    assert.equal(r.json.accesses.pro.state, 'ready', r.text);

    // Catalogue en échec après redémarrage : onglet visible, état simple.
    await stopApp(app);
    proFail = true;
    app = await startApp(Object.assign({}, baseEnv,
      { CARTEL_PRO_API_KEY: FAKE.proKey }));
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.accesses.pro.authorized, true);
    assert.equal(r.json.accesses.pro.state, 'unavailable');
    assert.match(r.json.accesses.pro.message, /temporairement indisponible/);
    assert.equal(r.json.models.filter((m) => m.access === 'pro').length, 0);
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.json.accessState.pro.state, 'unavailable');
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/claude-sonnet-5-6',
        messages: [{ role: 'user', content: 'salut' }], stream: true },
    });
    assert.ok([502, 503].includes(r.status), r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, quotaBefore);

    // Clé serveur absente : autorisé voit indisponible, admin voit la cause.
    await stopApp(app);
    proFail = false;
    app = await startApp(baseEnv);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.accesses.pro.authorized, true);
    assert.equal(r.json.accesses.pro.state, 'unavailable');
    r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const diag = r.json.accessDiagnostics.find((d) => d.access === 'pro');
    assert.equal(diag.keyPresent, false);
    assert.equal(diag.ready, false);
    assert.equal(diag.proAuthorizedGuests, 1);
    assert.match(diag.message, /clé absente/);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/claude-sonnet-5-6',
        messages: [{ role: 'user', content: 'salut' }], stream: true },
    });
    assert.equal(r.status, 503, r.text);
    assert.equal(r.json.error.code, 'guest_pro_unavailable');

    // Code commun : jamais Pro, refus serveur, quota intact.
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.accesses.pro.authorized, false);
    assert.equal(r.json.accesses.pro.state, 'not_authorized');
    assert.equal(r.json.models.filter((m) => m.access === 'pro').length, 0);
    const sharedQuota = r.json.guest.messagesRemaining;
    r = await request(app, shared, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/claude-sonnet-5-6',
        messages: [{ role: 'user', content: 'salut' }], stream: true },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');
    r = await request(app, shared, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, sharedQuota);

    // Édition autorisation persistée et relue, bascule live.
    r = await request(app, admin,
      '/api/admin/guests/' + guestId + '/pro-access', {
        method: 'POST', body: { proAllowed: false },
      });
    assert.equal(r.status, 200, r.text);
    let stored = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'cartel-admin.json'), 'utf8'));
    assert.equal(stored.guests.find((g) => g.id === guestId).proAllowed, false);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.accesses.pro.state, 'not_authorized');
    r = await request(app, admin,
      '/api/admin/guests/' + guestId + '/pro-access', {
        method: 'POST', body: { proAllowed: true },
      });
    assert.equal(r.status, 200, r.text);
    stored = JSON.parse(fs.readFileSync(
      path.join(dataDir, 'cartel-admin.json'), 'utf8'));
    assert.equal(stored.guests.find((g) => g.id === guestId).proAllowed, true);

    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  // Logos intégrés localement, aucun appel externe.
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  assert.match(appJs, /MODEL_LOGOS/);
  for (const key of ['claude', 'openai', 'gemini', 'meta', 'qwen',
    'deepseek', 'mistral', 'glm', 'nvidia', 'microsoft', 'kimi',
    'perplexity', 'minimax', 'xiaomi']) {
    assert.match(appJs, new RegExp(key + ": \\{ label:"), 'logo ' + key);
  }
  assert.match(appJs, /xai: \{ label: "xAI"[^}]*monogram:/);
  assert.match(appJs, /cohere: \{ label: "Cohere"[^}]*monogram:/);
  assert.match(appJs, /flux: \{ label: "FLUX"[^}]*monogram:/);
  assert.match(appJs, /modelLogoHtml/);
  assert.match(appJs, /guestProAuthorized/);
  assert.match(index, /id="model-btn-logo"/);
  assert.match(index, /id="side-model-logo"/);
  assert.match(index, /v19-pro-pseudo/);
  assert.ok(!/https?:\/\//.test(appJs), 'aucune URL externe dans app.js');
  assert.ok(!/inferway|rev9|sybil/i.test(appJs));
  // Indications techniques bizarres interdites dans l'interface publique.
  const adminJs = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8');
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  const forbidden = /avec ta clé|chargés en direct|chargé en direct|depuis ton compte|quota attribué|clé serveur|liste en direct|solde requis|accessibles avec|enregistrée dans ce navigateur|stockée uniquement|passent par le serveur|session privée|activés pour la clé|chargés automatiquement|tester la connexion|catalogue/i;
  for (const [name, text] of [['app.js', appJs], ['index.html', index],
    ['admin.js', adminJs], ['admin.html', adminHtml], ['README.md', readme]]) {
    assert.ok(!forbidden.test(text), 'phrase interdite dans ' + name);
  }
  assert.match(appJs, /list0\.length \+ ' modèle'/);
});

test('v18 projets ZIP : génération, modification, sécurité, quota, Pro par personne', async () => {
  const zlib = require('zlib');
  const captured = [];
  const projectJson = (files, name) => JSON.stringify({
    projectName: name || 'mon-projet',
    summary: 'Projet prêt.',
    files,
    deleted: [],
  });
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = Buffer.concat(chunks).toString('utf8');
      const payload = body ? JSON.parse(body) : null;
      captured.push({ url: req.url, auth: req.headers.authorization || '', payload });
      if (req.url === '/v1/models') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [
          { id: 'qwen/qwen4-35b-a3b-uncensored' },
          { id: 'inferway/image-2.1-uncensored' },
          { id: 'claude-sonnet-5-6', owned_by: 'anthropic' },
          { id: 'zai-org/GLM-5.3-Flash' },
        ] }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const text = payload.messages.map((m) => m.content).join('\n');
        if (text.includes('ECHEC-PROJET')) {
          res.writeHead(503, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { message: 'mock down' } }));
          return;
        }
        let content;
        if (text.includes('FORMAT-REPAIR') && payload.messages.length <= 2) {
          content = 'Voici le projet, sans format.';
        } else if (text.includes('TRAVERSAL-OUTPUT')) {
          content = projectJson([{ path: '../evil.js', content: 'x' }]);
        } else if (text.includes('MODIFIER-PROJET')) {
          content = projectJson([
            { path: 'README.md', content: '# Projet\n' },
            { path: 'src/index.js', content: 'export const value = 2;\n' },
            { path: 'src/new.js', content: 'export const added = true;\n' },
          ], 'projet-modifie');
        } else {
          content = projectJson([
            { path: 'README.md', content: '# Mon projet\n\nLance `npm start`.\n' },
            { path: 'package.json', content: '{\n  "name": "mon-projet",\n  "type": "module"\n}\n' },
            { path: 'src/index.js', content: 'export function main() {\n  return {\n    ok: true,\n  };\n}\n' },
          ]);
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          choices: [{ message: { role: 'assistant', content } }],
          usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        }));
        return;
      }
      res.writeHead(404, { 'Content-Type': 'application/json' });
      res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v18-test-'));
  const env = {
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  };
  const unzip = (base64) => {
    const zip = Buffer.from(base64, 'base64');
    const files = {};
    let offset = 0;
    while (offset + 30 <= zip.length && zip.readUInt32LE(offset) === 0x04034b50) {
      const method = zip.readUInt16LE(offset + 8);
      const compressedSize = zip.readUInt32LE(offset + 18);
      const nameLength = zip.readUInt16LE(offset + 26);
      const extraLength = zip.readUInt16LE(offset + 28);
      const name = zip.toString('utf8', offset + 30, offset + 30 + nameLength);
      const start = offset + 30 + nameLength + extraLength;
      const data = zip.subarray(start, start + compressedSize);
      files[name] = (method === 8 ? zlib.inflateRawSync(data) : data).toString('utf8');
      offset = start + compressedSize;
    }
    return files;
  };
  const app = await startApp(env);
  const admin = makeClient();
  const guest = makeClient();
  const shared = makeClient();
  try {
    let r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });

    // Propriétaire : projet multi-fichiers, ZIP décompressé exact.
    r = await request(app, null, '/api/proxy/project', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'Crée une petite app Node complète.', files: [] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.fileName, 'mon-projet.zip');
    assert.equal(r.json.files.length, 3);
    const unzipped = unzip(r.json.zipBase64);
    assert.equal(unzipped['src/index.js'],
      'export function main() {\n  return {\n    ok: true,\n  };\n}\n');
    assert.match(unzipped['package.json'], /"name": "mon-projet"/);
    assert.ok(r.json.zipSize > 100);

    // Traversée en entrée refusée avant tout appel de génération.
    const callsBefore = captured.filter((c) => c.url === '/v1/chat/completions').length;
    r = await request(app, null, '/api/proxy/project', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'Modifie.',
        files: [{ path: '../secret.js', content: 'x' }] },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error.code, 'project_path_refused');
    assert.equal(captured.filter((c) => c.url === '/v1/chat/completions').length,
      callsBefore);

    // Traversée produite par le modèle refusée, aucun ZIP renvoyé.
    r = await request(app, null, '/api/proxy/project', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'TRAVERSAL-OUTPUT', files: [] },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.zipBase64, undefined);

    // Modèle image refusé pour les fichiers.
    r = await request(app, null, '/api/proxy/project', {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + FAKE.standardKey },
      body: { access: 'standard', model: 'cartel/image-2.1-uncensored',
        prompt: 'Crée un projet.', files: [] },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error.code, 'project_model_unsupported');

    // Réglages invité : trois accès, modèles Standard et Max autorisés.
    r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const settings = r.json.settings;
    settings.allowedAccess = { standard: true, pro: true, max: true };
    settings.allowedModelsStandard = ['qwen/qwen4-35b-a3b-uncensored'];
    settings.allowedModels = settings.allowedModelsStandard;
    settings.allowedModelsMax = ['zai-org/GLM-5.3-Flash'];
    r = await request(app, admin, '/api/admin/settings', {
      method: 'PUT', body: settings,
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST',
      body: { name: 'Pro Projet', messageQuota: 100, proAllowed: true },
    });
    assert.equal(r.status, 201, r.text);
    const invitationCode = r.json.invitationCode;
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: invitationCode },
    });
    assert.equal(r.status, 200, r.text);
    let quota = r.json.guest.messagesRemaining;
    const proModel = r.json.models.find((m) => m.access === 'pro');
    assert.ok(proModel);
    assert.equal(proModel.files, true);

    // Invité Pro autorisé : 1 projet = 1 message, payload Pro strict.
    const proCallsBefore = captured.length;
    r = await request(app, guest, '/api/guest/project', {
      method: 'POST',
      body: { access: 'pro', model: proModel.id,
        prompt: 'Crée un projet complet.', files: [] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, quota - 1);
    quota -= 1;
    const proChat = captured.slice(proCallsBefore)
      .find((c) => c.url === '/v1/chat/completions');
    assert.ok(proChat);
    assert.equal(proChat.payload.stream, false);
    assert.equal(proChat.payload.temperature, 0.2);
    assert.equal(proChat.payload.reasoning_effort, undefined);
    assert.equal(proChat.payload.top_p, undefined);

    // Modification Standard : inchangé conservé, résumé des changements.
    r = await request(app, guest, '/api/guest/project', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'MODIFIER-PROJET : passe value à 2 et ajoute new.js.',
        files: [
          { path: 'README.md', content: '# Projet\n' },
          { path: 'src/index.js', content: 'export const value = 1;\n' },
          { path: 'src/old.js', content: 'export const old = true;\n' },
        ] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, quota - 1);
    quota -= 1;
    assert.deepEqual(r.json.changes.added, ['src/new.js']);
    assert.deepEqual(r.json.changes.modified, ['src/index.js']);
    assert.deepEqual(r.json.changes.removed, ['src/old.js']);
    assert.deepEqual(r.json.changes.unchanged, ['README.md']);
    assert.equal(unzip(r.json.zipBase64)['README.md'], '# Projet\n');

    // Réparation de format dans la même demande : quota compté une fois.
    const repairCallsBefore = captured
      .filter((c) => c.url === '/v1/chat/completions').length;
    r = await request(app, guest, '/api/guest/project', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'FORMAT-REPAIR crée un projet.', files: [] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, quota - 1);
    quota -= 1;
    assert.equal(captured.filter((c) => c.url === '/v1/chat/completions').length,
      repairCallsBefore + 2);

    // Échec amont : quota remboursé.
    r = await request(app, guest, '/api/guest/project', {
      method: 'POST',
      body: { access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored',
        prompt: 'ECHEC-PROJET', files: [] },
    });
    assert.equal(r.status, 503, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, quota);

    // Code commun : Standard autorisé, Pro toujours refusé, quota intact.
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode },
    });
    assert.equal(r.status, 200, r.text);
    const sharedQuota = r.json.guest.messagesRemaining;
    r = await request(app, shared, '/api/guest/project', {
      method: 'POST',
      body: { access: 'pro', model: proModel.id,
        prompt: 'Crée un projet.', files: [] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');
    r = await request(app, shared, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, sharedQuota);
    r = await request(app, shared, '/api/guest/project', {
      method: 'POST',
      body: { access: 'max', model: 'cartel/glm-5.3-flash',
        prompt: 'Crée un projet complet.', files: [] },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, sharedQuota - 1);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const appJs = fs.readFileSync(path.join(ROOT, 'public', 'app.js'), 'utf8');
  const index = fs.readFileSync(path.join(ROOT, 'public', 'index.html'), 'utf8');
  const readme = fs.readFileSync(path.join(ROOT, 'README.md'), 'utf8');
  assert.match(index, /v19-pro-pseudo/);
  assert.match(index, /\/app\.js\?v=23/);
  assert.match(index, /id="btn-project-mode"/);
  assert.match(index, /id="side-btn-project-mode"/);
  assert.match(index, /id="project-file-input"/);
  assert.match(index, /data-filter="files">Fichiers/);
  assert.match(appJs, /\/api\/proxy\/project/);
  assert.match(appJs, /\/api\/guest\/project/);
  assert.match(appJs, /readProjectZip/);
  assert.match(appJs, /downloadProject/);
  assert.match(appJs, /Télécharger le ZIP/);
  assert.match(readme, /Projets ZIP/);
  assert.ok(!/https?:\/\//.test(appJs), 'aucune URL externe dans app.js');
  assert.ok(!/inferway|rev9|sybil/i.test(appJs));
  const forbidden = /avec ta clé|chargés en direct|chargé en direct|depuis ton compte|quota attribué|clé serveur|liste en direct|solde requis|accessibles avec|enregistrée dans ce navigateur|stockée uniquement|passent par le serveur|session privée|activés pour la clé|chargés automatiquement|tester la connexion|catalogue/i;
  for (const [name, text] of [['app.js', appJs], ['index.html', index],
    ['README.md', readme]]) {
    assert.ok(!forbidden.test(text), 'phrase interdite dans ' + name);
  }
});

test('v19 Pro nouveau service et pseudo invité unique', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8Xw8AAwMCAO+ip1sAAAAASUVORK5CYII=';
  const captured = [];
  const errorCounts = new Map();
  const mock = http.createServer((req, res) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => {
      const auth = req.headers.authorization || '';
      const bodyText = Buffer.concat(chunks).toString('utf8');
      const body = bodyText ? JSON.parse(bodyText) : null;
      captured.push({ url: req.url, auth, body });
      if (req.url === '/v1/models') {
        let data;
        if (auth.includes('sk-free-test')) {
          data = [{ id: 'gpt-6.2-sol', tags: ['Text'] }];
        } else if (auth.includes('sk-fake-pro')) {
          data = [
            { id: 'gpt-6.2-sol', tags: ['Text'] },
            { id: 'Vendor/Text-Pro', tags: ['Text'] },
            { id: 'Vendor/Image-Pro-Test', tags: ['Image'],
              image_sizes: ['1024x1024'] },
            { id: 'forbidden-pro', tags: ['Text'] },
            { id: 'error-429-pro', tags: ['Text'] },
            { id: 'error-500-pro', tags: ['Text'] },
          ];
        } else if (auth.includes('fake-max')) {
          data = [{ id: 'zai-org/GLM-5.3-Flash' }];
        } else {
          data = [{ id: 'qwen/qwen4-35b-a3b-uncensored' }];
        }
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        if (auth.includes('sk-free-test') && body.model !== 'gpt-6.2-sol') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'free_token_model_not_allowed',
            message: '9key https://api.9key.cc/v1 sk-fakeleak123' } }));
          return;
        }
        if (body.model === 'forbidden-pro') {
          res.writeHead(403, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({ error: { code: 'model_not_allowed',
            message: '9key https://api.9key.cc/v1' } }));
          return;
        }
        const errorMatch = /^error-(429|500)-pro$/.exec(body.model || '');
        if (errorMatch) {
          const count = (errorCounts.get(body.model) || 0) + 1;
          errorCounts.set(body.model, count);
          if (count === 1) {
            res.writeHead(Number(errorMatch[1]), {
              'Content-Type': 'application/json', 'Retry-After': '0',
            });
            res.end(JSON.stringify({ error: { message: '9key temporaire' } }));
            return;
          }
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end('data: ' + JSON.stringify({
          model: body.model,
          choices: [{ delta: { content: 'OK v19' } }],
          usage: { prompt_tokens: 2, completion_tokens: 1, total_tokens: 3 },
        }) + '\n\ndata: [DONE]\n\n');
        return;
      }
      if (req.url === '/v1/images/generations') {
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({ data: [{ b64_json: png }] }));
        return;
      }
      res.writeHead(404); res.end('{}');
    });
  });
  await new Promise((resolve) => mock.listen(0, '127.0.0.1', resolve));
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v19-test-'));
  const oldGuest = (id, name, createdAt, extra) => Object.assign({
    id, kind: 'named', name, proAllowed: false, messageQuota: 100,
    messagesUsed: 0, codeStatus: 'used', codeHash: null, sessionHash: null,
    createdAt, lastSeenAt: createdAt, expiresAt: null,
    usage: { date: '2027-01-02', count: 0, tokens: 0 }, totalMessages: 0,
  }, extra || {});
  fs.writeFileSync(path.join(dataDir, 'cartel-admin.json'), JSON.stringify({
    version: 6,
    settings: {
      allowedAccess: { standard: true, pro: true, max: true },
      allowedModelsStandard: ['cartel/qwen4-35b-a3b-uncensored'],
      allowedModelsMax: ['cartel/glm-5.3-flash'],
      dailyPerGuest: 100, dailyGlobal: 1000, maxConcurrent: 5,
      maxGuests: 35,
    },
    guestCodeHash: null,
    guests: [
      oldGuest('old-amina-1', 'Amina', 1000),
      oldGuest('old-amina-2', 'Amina', 2000,
        { messageQuota: 77, messagesUsed: 3, totalMessages: 3 }),
      oldGuest('old-elise', 'Élise', 3000),
    ],
    usage: { date: '2027-01-02', count: 0, tokens: 0 },
  }));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir,
    CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword,
    CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode,
    CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey,
    CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  try {
    const admin = makeClient();
    let r = await request(app, admin, '/api/admin/login', {
      method: 'POST', body: { password: FAKE.adminPassword },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, admin, '/api/admin/stats');
    const byId = Object.fromEntries(r.json.guests.map((g) => [g.id, g]));
    assert.equal(byId['old-amina-1'].pseudo, 'Amina');
    assert.equal(byId['old-amina-2'].pseudo, null);
    assert.equal(byId['old-amina-2'].needsPseudo, true);
    assert.equal(byId['old-amina-2'].messagesRemaining, 74);
    assert.equal(byId['old-elise'].pseudo, 'Élise');
    assert.ok(byId['old-elise'].pseudoHistory.some((h) => h.by === 'migration'));

    // Admin peut donner un pseudo au doublon migré.
    r = await request(app, admin, '/api/admin/guests/old-amina-2/pseudo', {
      method: 'POST', body: { pseudo: 'Amina2' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guests.find((g) => g.id === 'old-amina-2').pseudo, 'Amina2');

    // Nouveau nommé Pro : pseudo obligatoire avant toute génération.
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST',
      body: { name: 'Nouveau', messageQuota: 10, proAllowed: true },
    });
    assert.equal(r.status, 201, r.text);
    assert.equal(r.json.guest.pseudo, null);
    assert.equal(r.json.guest.needsPseudo, true);
    const guestId = r.json.guest.id;
    const guest = makeClient();
    r = await request(app, guest, '/api/guest/login', {
      method: 'POST', body: { code: r.json.invitationCode }, skipPseudo: true,
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.needsPseudo, true);
    for (const [pathname, body] of [
      ['/api/guest/chat', { access: 'pro', model: 'cartel/text-pro',
        messages: [{ role: 'user', content: 'salut' }], stream: true }],
      ['/api/guest/image', { access: 'pro', model: 'cartel/image-pro-test',
        prompt: 'portrait', size: '1024x1024' }],
      ['/api/guest/project', { access: 'pro', model: 'cartel/text-pro',
        prompt: 'projet' }],
    ]) {
      r = await request(app, guest, pathname, { method: 'POST', body });
      assert.equal(r.status, 409, pathname + ' ' + r.text);
      assert.equal(r.json.error.code, 'guest_pseudo_required');
    }
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 10);

    // Unicité casse et accents ignorés, suggestions libres.
    r = await request(app, guest, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'elise' },
    });
    assert.equal(r.status, 409, r.text);
    assert.equal(r.json.error.code, 'guest_pseudo_taken');
    assert.ok(r.json.suggestions.length >= 1);
    r = await request(app, guest, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'Nouveau237' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.pseudo, 'Nouveau237');
    assert.equal(r.json.guest.needsPseudo, false);

    // Code commun : même obligation, doublon refusé.
    const shared = makeClient();
    r = await request(app, shared, '/api/guest/login', {
      method: 'POST', body: { code: FAKE.guestCode }, skipPseudo: true,
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.needsPseudo, true);
    r = await request(app, shared, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'nouveau237' },
    });
    assert.equal(r.status, 409, r.text);
    assert.ok(r.json.suggestions.includes('nouveau2372'));
    r = await request(app, shared, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'Shared237' },
    });
    assert.equal(r.status, 200, r.text);

    // Pro autorisé : chat et image taguée, quota -1 chacun.
    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.json.accesses.pro.find(
      (m) => m.id === 'cartel/image-pro-test').imageGeneration, true);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/text-pro', stream: true,
        temperature: 0.4, reasoning_effort: 'low', top_p: 0.9,
        messages: [{ role: 'user', content: 'salut' }] },
    });
    assert.equal(r.status, 200, r.text);
    let call = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(call.body.model, 'Vendor/Text-Pro');
    assert.equal(call.body.temperature, 0.4);
    assert.deepEqual(call.body.stream_options, { include_usage: true });
    assert.ok(!('reasoning_effort' in call.body));
    assert.ok(!('top_p' in call.body));
    r = await request(app, guest, '/api/guest/image', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/image-pro-test',
        prompt: 'portrait', size: '1024x1024' },
    });
    assert.equal(r.status, 200, r.text);
    assert.equal(r.json.guest.messagesRemaining, 8);
    call = captured.filter((c) => c.url === '/v1/images/generations').at(-1);
    assert.deepEqual(call.body, { model: 'Vendor/Image-Pro-Test',
      prompt: 'portrait', n: 1, size: '1024x1024' });

    // Non autorisé Pro : refus serveur, quota intact.
    r = await request(app, admin, '/api/admin/guests', {
      method: 'POST',
      body: { name: 'Sans Pro', messageQuota: 10, proAllowed: false },
    });
    const sansPro = makeClient();
    r = await request(app, sansPro, '/api/guest/login', {
      method: 'POST', body: { code: r.json.invitationCode },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, sansPro, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/text-pro', stream: true,
        messages: [{ role: 'user', content: 'interdit' }] },
    });
    assert.equal(r.status, 403, r.text);
    assert.equal(r.json.error.code, 'guest_pro_forbidden');
    r = await request(app, sansPro, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 10);

    // Propriétaire : catalogue, retry erreurs temporaires, clé gratuite.
    const ownerPro = { Authorization: 'Bearer ' + FAKE.proKey };
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: ownerPro, body: { access: 'pro' },
    });
    assert.equal(r.status, 200, r.text);
    assert.ok(r.json.data.some((m) => m.id === 'cartel/gpt-6.2-sol'));
    assert.ok(!/9key|api\.9key/i.test(r.text));
    for (const model of ['cartel/error-429-pro', 'cartel/error-500-pro']) {
      r = await request(app, null, '/api/proxy/chat', {
        method: 'POST', headers: ownerPro,
        body: { access: 'pro', model, stream: true,
          messages: [{ role: 'user', content: 'retry' }] },
      });
      assert.equal(r.status, 200, model + ' ' + r.text);
      assert.match(r.text, /OK v19/);
    }
    const freeHeaders = { Authorization: 'Bearer sk-free-test' };
    r = await request(app, null, '/api/proxy/models', {
      method: 'POST', headers: freeHeaders, body: { access: 'pro' },
    });
    assert.deepEqual(r.json.data.map((m) => m.id), ['cartel/gpt-6.2-sol']);
    const imageCallsBefore = captured.filter(
      (c) => c.url === '/v1/images/generations').length;
    r = await request(app, null, '/api/proxy/image', {
      method: 'POST', headers: freeHeaders,
      body: { access: 'pro', model: 'cartel/image-pro-test',
        prompt: 'portrait', size: '1024x1024' },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(captured.filter(
      (c) => c.url === '/v1/images/generations').length, imageCallsBefore);
    r = await request(app, null, '/api/proxy/chat', {
      method: 'POST', headers: freeHeaders,
      body: { access: 'pro', model: 'cartel/text-pro', stream: true,
        messages: [{ role: 'user', content: 'autre modèle' }] },
    });
    assert.equal(r.status, 400, r.text);
    assert.equal(r.json.error.code, 'unknown_model');
    assert.ok(!/9key|api\.9key|sk-/i.test(r.text));

    // Dashboard : renommer, historique, réinitialiser, rechoix immédiat.
    r = await request(app, admin, '/api/admin/guests/' + guestId + '/pseudo', {
      method: 'POST', body: { pseudo: 'Renomme237' },
    });
    assert.equal(r.status, 200, r.text);
    let guestStats = r.json.guests.find((g) => g.id === guestId);
    assert.equal(guestStats.pseudo, 'Renomme237');
    assert.ok(guestStats.pseudoHistory.some((h) => h.pseudo === 'Nouveau237'));
    assert.ok(guestStats.pseudoHistory.some((h) => h.pseudo === 'Renomme237'));
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.pseudo, 'Renomme237');
    r = await request(app, admin,
      '/api/admin/guests/' + guestId + '/reset-pseudo',
      { method: 'POST', body: {} });
    assert.equal(r.status, 200, r.text);
    guestStats = r.json.guests.find((g) => g.id === guestId);
    assert.equal(guestStats.needsPseudo, true);
    assert.ok(guestStats.pseudoHistory.length >= 2);
    r = await request(app, guest, '/api/guest/chat', {
      method: 'POST',
      body: { access: 'pro', model: 'cartel/text-pro', stream: true,
        messages: [{ role: 'user', content: 'bloqué' }] },
    });
    assert.equal(r.status, 409, r.text);
    r = await request(app, guest, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'Final237' },
    });
    assert.equal(r.status, 200, r.text);
    r = await request(app, guest, '/api/guest/me');
    assert.equal(r.json.guest.messagesRemaining, 8);
    // Changement volontaire suivant : anti-abus 30 jours.
    r = await request(app, guest, '/api/guest/pseudo', {
      method: 'POST', body: { pseudo: 'Autre237' },
    });
    assert.equal(r.status, 429, r.text);
    assert.equal(r.json.error.code, 'guest_pseudo_cooldown');

    r = await request(app, null, '/api/health');
    assert.deepEqual(r.json, { ok: true, app: 'cartel-ai', version: '2.4.0' });
    r = await request(app, null, '/invite');
    assert.match(r.text, /v19-pro-pseudo/);
    assert.match(r.text, /\/app\.js\?v=23/);
    assert.match(r.text, /id="guest-pseudo-overlay"/);
    assert.match(r.headers.get('content-security-policy'), /connect-src 'self'/);
  } finally {
    await stopApp(app);
    await new Promise((resolve) => mock.close(resolve));
    fs.rmSync(dataDir, { recursive: true, force: true });
  }
  const publicText = ['public/index.html', 'public/app.js',
    'public/admin.html', 'public/admin.js', 'README.md']
    .map((file) => fs.readFileSync(path.join(ROOT, file), 'utf8')).join('\n');
  assert.ok(!/9key|rev9|inferway|sybil|api\.9key|kira/i.test(publicText));
  assert.ok(!/sk-[a-z0-9]|mgw_/i.test(publicText));
  const adminHtml = fs.readFileSync(path.join(ROOT, 'public', 'admin.html'), 'utf8');
  const adminJs = fs.readFileSync(path.join(ROOT, 'public', 'admin.js'), 'utf8');
  assert.match(adminHtml, /data-filter="pseudo"/);
  assert.match(adminHtml, /id="guest-sort"/);
  assert.match(adminJs, /normalizeSearch/);
  assert.match(adminJs, /reset-pseudo/);
  assert.match(adminJs, /pseudoHistory/);
});
