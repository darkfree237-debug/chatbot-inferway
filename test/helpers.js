/* Serveur factice, démarrage de l'application et client HTTP des tests. */
'use strict';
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
    CARTEL_MAX_FREE_UNTIL: '2099-01-01',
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

module.exports = { ROOT, FAKE, ALL_RESPONSE_TEXT, startMockUpstream, startApp, stopApp, makeClient, request };
