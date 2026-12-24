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
  proKey: 'fake-pro-key-SECRET-456',
};
const ALL_RESPONSE_TEXT = [];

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
        res.writeHead(200, { 'Content-Type': 'application/json' });
        res.end(JSON.stringify({
          data: [
            { id: 'qwen/qwen4-35b-a3b-uncensored' },
            { id: 'forbidden/model' },
            { id: 'pro-model' },
          ],
        }));
        return;
      }
      if (req.url === '/v1/chat/completions') {
        const payload = JSON.parse(body || '{}');
        if (payload.stream === false) {
          res.writeHead(200, { 'Content-Type': 'application/json' });
          res.end(JSON.stringify({
            choices: [{ message: { role: 'assistant', content: 'Réponse mockée' } }],
            usage: { prompt_tokens: 3, completion_tokens: 2, total_tokens: 5 },
          }));
          return;
        }
        res.writeHead(200, { 'Content-Type': 'text/event-stream' });
        res.end(
          'data: {"choices":[{"delta":{"content":"Bonjour "}}]}\n\n' +
          'data: {"choices":[{"delta":{"content":"invité"}}],"usage":{"prompt_tokens":3,"completion_tokens":2,"total_tokens":5}}\n\n' +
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
  return { status: response.status, text, json, headers: response.headers };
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
    assert.equal(r.json.ok, true);
    assert.equal(r.json.app, 'cartel-ai');
    assert.equal(r.json.guestConfigured, true);

    r = await request(app, null, '/');
    assert.equal(r.status, 200);
    assert.match(r.text, /Clé API/);
    r = await request(app, null, '/invite');
    assert.equal(r.status, 200);
    assert.match(r.text, /Code d’accès invité/);
    r = await request(app, null, '/admin');
    assert.equal(r.status, 200);
    assert.match(r.text, /Administration de l’accès invité/);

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
    assert.deepEqual(r.json.settings.allowedModels, ['qwen/qwen4-35b-a3b-uncensored']);

    r = await request(app, guest, '/api/guest/models');
    assert.equal(r.status, 200, r.text);
    assert.deepEqual(r.json.data, [
      { id: 'qwen/qwen4-35b-a3b-uncensored', access: 'standard' },
    ]);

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
        model: 'qwen/qwen4-35b-a3b-uncensored',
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
    assert.equal(chatCall.body.max_tokens, 2048);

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
        model: 'qwen/qwen4-35b-a3b-uncensored',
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
        model: 'qwen/qwen4-35b-a3b-uncensored',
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
    r = await request(app, guest3, '/api/guest/models');
    assert.equal(r.status, 200);
    assert.ok(r.json.data.some((m) => m.id === 'pro-model' && m.access === 'pro'));
    r = await request(app, guest3, '/api/guest/chat', {
      method: 'POST',
      body: {
        access: 'pro',
        model: 'pro-model',
        messages: [{ role: 'user', content: 'salut pro' }],
        stream: false,
      },
    });
    assert.equal(r.status, 200, r.text);
    const proCall = captured.filter((c) => c.url === '/v1/chat/completions').at(-1);
    assert.equal(proCall.authorization, 'Bearer ' + FAKE.proKey);
    assert.equal(proCall.body.max_tokens, 777);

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
});

test('sans configuration env : propriétaire OK, invité/admin fermés', async () => {
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-unconfigured-test-'));
  const app = await startApp({ CARTEL_DATA_DIR: dataDir });
  try {
    let r = await request(app, null, '/api/health');
    assert.equal(r.status, 200);
    assert.equal(r.json.guestConfigured, false);
    assert.equal(r.json.adminConfigured, false);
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
