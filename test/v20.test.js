'use strict';
/* Nouveautés v20 : interface servie par empreinte, aperçu isolé, gestion
   avancée des invités, historique, journal et sauvegarde. */
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { ROOT, FAKE, startMockUpstream, startApp, stopApp, makeClient, request } = require('./helpers');

async function setup(seed) {
  const captured = [];
  const mock = await startMockUpstream(captured);
  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'cartel-v20-'));
  const file = path.join(dataDir, 'cartel-admin.json');
  if (seed) fs.writeFileSync(file, JSON.stringify(seed));
  const app = await startApp({
    CARTEL_DATA_DIR: dataDir, CARTEL_TEST_MODE: '1',
    CARTEL_TEST_UPSTREAM_URL: 'http://127.0.0.1:' + mock.address().port + '/v1',
    CARTEL_ADMIN_PASSWORD: FAKE.adminPassword, CARTEL_SESSION_SECRET: FAKE.sessionSecret,
    CARTEL_GUEST_CODE: FAKE.guestCode, CARTEL_STANDARD_API_KEY: FAKE.standardKey,
    CARTEL_PRO_API_KEY: FAKE.proKey, CARTEL_MAX_API_KEY: FAKE.maxKey,
  });
  const admin = makeClient();
  await request(app, admin, '/api/admin/login', { method: 'POST', body: { password: FAKE.adminPassword } });
  const api = (pathname, body = {}, method = 'POST') => request(app, admin, '/api/admin/' + pathname, { method, body });
  const get = (pathname) => request(app, admin, '/api/admin/' + pathname);
  return { app, admin, api, get, captured, dataDir, file,
    async invite(fields = {}) {
      const r = await api('guests', { name: 'Awa', messageQuota: 3, ...fields });
      assert.equal(r.status, 201, r.text);
      return r.json;
    },
    async connect(code) {
      const client = makeClient();
      const r = await request(app, client, '/api/guest/login', { method: 'POST', body: { code } });
      assert.equal(r.status, 200, r.text);
      return client;
    },
    async close() {
      await stopApp(app);
      await new Promise((resolve) => mock.close(resolve));
      fs.rmSync(dataDir, { recursive: true, force: true });
    } };
}
const chat = (app, guest, extra = {}) => request(app, guest, '/api/guest/chat', { method: 'POST', body: {
  access: 'standard', model: 'cartel/qwen4-35b-a3b-uncensored', messages: [{ role: 'user', content: 'Salut' }], ...extra } });

test('interface : fichiers par empreinte, cache immuable, aperçu isolé', async () => {
  const t = await setup();
  try {
    for (const [page, manifest] of [['/', 'app'], ['/invite', 'invite'], ['/admin', 'admin']]) {
      const r = await request(t.app, null, page);
      assert.equal(r.status, 200);
      assert.ok(!r.text.includes('{{'), 'marqueur non remplacé');
      assert.match(r.headers.get('cache-control'), /no-store/);
      assert.ok(r.text.includes('/marque/' + manifest + '.webmanifest'), page);
      const files = [...r.text.matchAll(/(?:src|href)="(\/assets\/[^"]+)"/g)].map((m) => m[1]);
      assert.ok(files.length >= 6);
      for (const file of files) {
        const asset = await request(t.app, null, file);
        assert.equal(asset.status, 200, file);
        assert.match(asset.headers.get('cache-control'), /immutable/, file);
      }
    }
    for (const bad of ['/assets/000000000000/css/base.css', '/css/base.css', '/js/chat/main.js']) {
      assert.equal((await request(t.app, null, bad)).status, 404, bad);
    }
    const preview = await request(t.app, null, '/apercu');
    const csp = preview.headers.get('content-security-policy');
    assert.match(csp, /sandbox allow-scripts/);
    assert.ok(!csp.includes('allow-same-origin'));
    assert.match(csp, /connect-src 'none'/);
    assert.ok(!/https?:/.test(csp), 'aucun domaine externe par défaut');
    const main = await request(t.app, null, '/');
    assert.match(main.headers.get('content-security-policy'), /script-src 'self'(;|$)/);
  } finally { await t.close(); }
});

test('code public : imports valides, zéro marque, zéro clé, zéro domaine', () => {
  const walk = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    (e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]));
  const files = walk(path.join(ROOT, 'public')).filter((f) => /\.(js|css|html)$/.test(f) && !f.includes('vendor'));
  assert.ok(files.length > 20);
  for (const file of [...files, path.join(ROOT, 'README.md')]) {
    const text = fs.readFileSync(file, 'utf8');
    assert.ok(!/inferway|rev9|sybil|9key/i.test(text), file + ' contient une marque');
    assert.ok(!/sk-[a-z0-9]|mgw_/i.test(text), file + ' contient un préfixe de clé');
    if (!file.endsWith('.js')) continue;
    assert.ok(!/https?:\/\//.test(text), file + ' contient une adresse externe');
    for (const [, target] of text.matchAll(/(?:from|import\() ?'(\.[^']+)'/g)) {
      assert.ok(fs.existsSync(path.resolve(path.dirname(file), target)), file + ' → ' + target);
    }
  }
});

test('modèles classés par capacité', () => {
  const { publicModelSummary } = require('../src/catalog');
  const of = (raw, access = 'max') => publicModelSummary(raw, access);
  assert.equal(of('google/nano-banana-3-4k', 'standard').category, 'image');
  assert.equal(of('google/nano-banana-3-4k', 'standard').can.makeImages, true);
  assert.equal(of('google/nano-banana-3-4k', 'standard').can.makeFiles, false);
  assert.equal(of('dots-studio/dots.ocr').category, 'document');
  assert.equal(of('Qwen/Qwen3-Coder-Next-FP8').category, 'code');
  assert.equal(of('Qwen/Qwen3-0.6B').can.makeFiles, false, 'trop petit pour un projet');
  assert.equal(of('zai-org/GLM-5.3-Flash').can.makeFiles, true);
  assert.equal(of('claude/claude-opus-4.8', 'standard').can.readImages, true);
  assert.equal(of('mrfakename/GLM-5.3-Flash-abliterated').can.fast, true);
  assert.equal(of('meta-models/abliterated-70B').can.fast, false, '« lite » dans un mot ne compte pas');
  const live = of({ id: 'vendor/neuf', vision: true, reasoning: true, context_length: 200000 }, 'pro');
  assert.deepEqual([live.category, live.can.readImages, live.can.reason], ['reflexion', true, true]);
});

test('Cartel Max n’est plus annoncé gratuit après la période de lancement', () => {
  const { execFileSync } = require('child_process');
  const free = (until) => execFileSync(process.execPath, ['-p',
    "JSON.stringify((({free,priceIn})=>({free,priceIn}))(require('./src/catalog').publicModelSummary('Qwen/Qwen3-8B','max')))"],
  { cwd: ROOT, env: { ...process.env, CARTEL_MAX_FREE_UNTIL: until } }).toString().trim();
  assert.equal(free('2001-01-01'), '{"free":false,"priceIn":null}');
  assert.equal(free('2099-01-01'), '{"free":true,"priceIn":0}');
});

test('demande de messages : envoi, doublon, accord, mise à jour', async () => {
  const t = await setup();
  try {
    const { guest, invitationCode } = await t.invite({ messageQuota: 1 });
    const awa = await t.connect(invitationCode);
    assert.equal((await chat(t.app, awa)).status, 200);
    let r = await chat(t.app, awa);
    assert.equal(r.json.error.code, 'guest_message_quota_exhausted');
    r = await request(t.app, awa, '/api/guest/request-quota', { method: 'POST', body: { text: 'Exposé' } });
    assert.equal(r.json.guest.requestPending, true);
    r = await request(t.app, awa, '/api/guest/request-quota', { method: 'POST', body: {} });
    assert.equal(r.status, 409);
    const [pending] = (await t.get('stats')).json.requests;
    assert.deepEqual([pending.guestId, pending.text], [guest.id, 'Exposé']);
    assert.equal((await t.api('requests/' + pending.id + '/approve', { amount: 0 })).status, 400);
    r = await t.api('requests/' + pending.id + '/approve', { amount: 20 });
    assert.equal(r.json.requests.length, 0);
    assert.equal(r.json.guests[0].messagesRemaining, 20);
    assert.equal((await chat(t.app, awa)).status, 200);
    assert.equal((await t.api('requests/' + pending.id + '/approve', { amount: 20 })).status, 404, 'une seule fois');
  } finally { await t.close(); }
});

test('création par lot, actions groupées, limites par personne', async () => {
  const t = await setup();
  try {
    let r = await t.api('guests', { names: ['A', 'B', 'C'], messageQuota: 10, tags: 'famille, test', dailyLimit: 1 });
    assert.equal(r.status, 201);
    assert.equal(new Set(r.json.created.map((c) => c.invitationCode)).size, 3);
    const ids = r.json.created.map((c) => c.guest.id);
    assert.deepEqual(r.json.created[0].guest.tags, ['famille', 'test']);
    assert.equal((await t.api('guests', { names: Array(9).fill('X'), messageQuota: 1 })).status, 403, 'places');
    const a = await t.connect(r.json.created[0].invitationCode);
    assert.equal((await chat(t.app, a)).status, 200);
    assert.equal((await chat(t.app, a)).json.error.code, 'guest_daily_limit');
    r = await t.api('guests/bulk', { ids, action: 'add-messages', value: { amount: 5 } });
    assert.equal(r.json.done, 3);
    assert.ok(r.json.stats.guests.every((g) => g.messageQuota === 15));
    r = await t.api('guests/bulk', { ids, action: 'revoke' });
    assert.equal(r.json.stats.revokedGuests, 3);
    assert.equal((await chat(t.app, a)).status, 401);
    r = await t.api('guests/bulk', { ids, action: 'restore' });
    assert.equal(r.json.codes.length, 1, 'seul le code déjà utilisé est remplacé');
    assert.equal((await t.api('guests/bulk', { ids, action: 'inconnue' })).status, 400);
    assert.equal((await t.api('guests/' + ids[0] + '/details', { accessUntil: 5 })).status, 400);
  } finally { await t.close(); }
});

test('fin d’accès et recharge automatique, migration v19 avec copie de sécurité', async () => {
  const base = { kind: 'named', codeStatus: 'used', createdAt: 1, messageQuota: 10, messagesUsed: 9, totalMessages: 9 };
  const seed = { version: 7, settings: { maxGuests: 12 }, guests: [
    { ...base, id: 'aaaaaaaaaaaa', name: 'Fini', accessUntil: 1000 },
    { ...base, id: 'bbbbbbbbbbbb', name: 'Recharge', renewal: { every: 'month', nextAt: 1000 } },
    { ...base, id: 'cccccccccccc', name: 'Ancien' }] };
  const t = await setup(seed);
  try {
    const stats = (await t.get('stats')).json;
    const by = (name) => stats.guests.find((g) => g.name === name);
    assert.equal(stats.settings.maxGuests, 12);
    assert.equal(by('Fini').codeStatus, 'revoked');
    assert.equal(by('Recharge').messagesUsed, 0);
    assert.ok(by('Recharge').renewal.nextAt > Date.now());
    assert.equal(by('Ancien').messagesUsed, 9);
    const backup = JSON.parse(fs.readFileSync(path.join(t.dataDir, 'cartel-admin.avant-v20.json'), 'utf8'));
    assert.deepEqual(backup, seed);
  } finally { await t.close(); }
});

test('personnalisation : consigne, annonce, fonctions coupées', async () => {
  const t = await setup();
  try {
    const { invitationCode } = await t.invite();
    const awa = await t.connect(invitationCode);
    await t.api('policy', { systemPrompt: 'Consigne admin', welcome: 'Salut', features: { images: false },
      announcement: { text: 'Maintenance', level: 'warning' } }, 'PUT');
    let r = await request(t.app, awa, '/api/guest/me');
    assert.equal(r.json.policy.announcement.text, 'Maintenance');
    assert.equal(r.json.policy.welcome, 'Salut');
    assert.ok(!r.text.includes('Consigne admin'), 'consigne jamais envoyée à l’invité');
    await chat(t.app, awa, { messages: [{ role: 'system', content: 'Locale' }, { role: 'user', content: 'Salut' }] });
    const sent = t.captured.filter((c) => c.url.endsWith('/chat/completions')).pop().body;
    assert.equal(sent.messages[0].content, 'Consigne admin\n\nLocale');
    r = await request(t.app, awa, '/api/guest/image', { method: 'POST', body: { model: 'x', prompt: 'y' } });
    assert.equal(r.json.error.code, 'guest_feature_disabled');
    const id = (await t.get('stats')).json.policy.announcement.id;
    r = await t.api('policy', { announcement: { text: 'Maintenance', level: 'info' } }, 'PUT');
    assert.equal(r.json.policy.announcement.id, id, 'même texte : pas de nouvelle annonce');
  } finally { await t.close(); }
});

test('historique et journal : usage compté, échecs remboursés, rien de privé', async () => {
  const t = await setup();
  try {
    const { guest, invitationCode } = await t.invite();
    await t.api('settings', { allowedModelsStandard: ['cartel/qwen4-35b-a3b-uncensored', 'error-model'] }, 'PUT');
    const awa = await t.connect(invitationCode);
    await chat(t.app, awa, { messages: [{ role: 'user', content: 'TEXTE-PRIVÉ' }] });
    await chat(t.app, awa, { model: 'error-model' });
    const r = await t.get('insights');
    const day = r.json.history[r.json.today];
    assert.deepEqual([day.messages, day.tokens, day.errors], [1, 5, 1]);
    assert.deepEqual(day.models, { 'cartel/qwen4-35b-a3b-uncensored': 1 });
    assert.deepEqual(day.guests, { [guest.id]: 1 });
    assert.ok(['guest.created', 'guest.login', 'settings.updated', 'admin.login'].every((type) => r.json.audit.some((e) => e.type === type)));
    assert.ok(!fs.readFileSync(t.file, 'utf8').includes('TEXTE-PRIVÉ'));
  } finally { await t.close(); }
});

test('sauvegarde : aller-retour, session gardée, fichier invalide refusé', async () => {
  const t = await setup();
  try {
    const { invitationCode } = await t.invite();
    const awa = await t.connect(invitationCode);
    const backup = (await t.get('export')).json;
    assert.ok(!JSON.stringify(backup).includes(invitationCode));
    assert.ok(backup.guests.every((g) => g.sessionHash === null));
    const extra = await t.invite({ name: 'En trop' });
    const other = await t.connect(extra.invitationCode);
    let r = await t.api('import', backup);
    assert.deepEqual(r.json.guests.map((g) => g.name), ['Awa']);
    assert.equal((await chat(t.app, awa)).status, 200);
    assert.equal((await chat(t.app, other)).status, 401);
    for (const bad of [{}, { app: 'autre', guests: [], settings: {} }, { app: 'cartel-ai', guests: [], settings: { inconnu: 1 } }]) {
      r = await t.api('import', bad);
      assert.equal(r.json.error.code, 'invalid_backup');
    }
    assert.equal((await t.get('stats')).json.guests.length, 1, 'rien n’a changé');
  } finally { await t.close(); }
});

test('sessions admin : fermeture à distance, clés du serveur réservées à l’admin', async () => {
  const t = await setup();
  try {
    const second = makeClient();
    await request(t.app, second, '/api/admin/login', { method: 'POST', body: { password: FAKE.adminPassword } });
    assert.equal((await t.api('sessions/revoke')).status, 200);
    assert.equal((await request(t.app, second, '/api/admin/stats')).status, 401);
    assert.equal((await t.get('stats')).status, 200);
    const models = (client, headers) => request(t.app, client, '/api/proxy/models', { method: 'POST', body: { access: 'standard' }, headers });
    assert.equal((await models(t.admin)).status, 200);
    assert.equal(t.captured.pop().authorization, 'Bearer ' + FAKE.standardKey);
    assert.equal((await models(null)).status, 401);
    const { invitationCode } = await t.invite();
    assert.equal((await models(await t.connect(invitationCode))).status, 401, 'un invité n’y a pas droit');
    const foreign = await request(t.app, t.admin, '/api/proxy/models', { method: 'POST', body: { access: 'standard' }, origin: false });
    assert.equal(foreign.status, 403);
  } finally { await t.close(); }
});

test('mot de passe admin : changer d’adresse IP ne contourne pas la limite', async () => {
  const t = await setup();
  try {
    let last;
    for (let i = 0; i < 201; i += 1) {
      last = await request(t.app, null, '/api/admin/login', { method: 'POST', body: { password: 'non' + i },
        headers: { 'X-Forwarded-For': '10.0.' + (i >> 8) + '.' + (i & 255) } });
    }
    assert.equal(last.status, 429);
    assert.equal((await t.get('stats')).status, 200, 'session ouverte non affectée');
  } finally { await t.close(); }
});
