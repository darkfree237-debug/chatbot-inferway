'use strict';
/* Dashboard admin : connexion, statistiques, invités, réglages, modèles,
   journal et sauvegarde. Toute modification exige la session admin et la
   même origine, et laisse une trace dans le journal. */
const crypto = require('crypto');
const { ENV, ADMIN_CONFIGURED, ADMIN_COOKIE, APP_VERSION } = require('../config');
const { sendJson, sendJsonError, readJson, sameOrigin, securityHeaders, clientIp } = require('../http');
const {
  STANDARD_CATALOG, STANDARD_IMAGE_CATALOG, MAX_CATALOG, accessLabel, containsBrand,
  publicModelSummary, rememberModelMappings, resolvePublicModel,
  STANDARD_BY_UPSTREAM_ID, MAX_BY_UPSTREAM_ID,
} = require('../catalog');
const { upstreamKey, requestUpstream, fetchUpstreamModelsRaw, neutralUpstreamError } = require('../upstream');
const { sanitizeSettings } = require('../settings');
const { clone, todayKey } = require('../util');
const { hashGuestCode, timingSafeTextEqual } = require('../codes');
const { validatePseudo } = require('../pseudos');
const {
  state, saveState, verifyPersistedGuest, refreshState, addAudit, normalizePolicy,
  normalizeState, persistedFields, replaceState, nextRenewal,
} = require('../store');
const {
  newGuest, occupiedGuestCount, validateGuestName, validateMessageQuota, pseudoTaken,
  pseudoSuggestions, setGuestPseudo, generateInvitationCode,
} = require('../guests');
const {
  adminSessionCookie, clearCookieHeader, loginRateLimited, recordLoginFailure,
  clearLoginFailures, requireAdmin,
} = require('../session');
const {
  configBooleans, allowedModelsForAccess, lastAccessChecks, refreshProCatalog, ensureGuestProCatalog,
} = require('../access');
const {
  adminEventClients, guestSummary, statsPayload, notifyAdmin, notifyGuest, notifyAllGuests,
  closeGuestEvents,
} = require('../events');

/* Erreur métier renvoyée telle quelle à l'administrateur. */
class AdminError extends Error {
  constructor(status, message, code, extra) {
    super(message);
    Object.assign(this, { status, code, extra });
  }
}

const label = (guest) => guest.pseudo || guest.name || guest.id.slice(0, 8);
const about = (guest) => ({ guestId: guest.id, guest: label(guest) });

/* Applique `change` à un objet puis enregistre ; si l'écriture échoue,
   l'objet retrouve exactement ses valeurs précédentes. */
function commit(target, change, message, verify) {
  const previous = clone(target);
  const auditLength = state.audit.length;
  const result = change();
  try {
    saveState();
    if (verify && !verify()) throw new Error('persist-verify');
    return result;
  } catch {
    for (const key of Object.keys(target)) delete target[key];
    Object.assign(target, previous);
    state.audit.length = Math.min(state.audit.length, auditLength);
    try { saveState(); } catch { /* valeur précédente conservée en mémoire */ }
    throw new AdminError(500, message, 'server_error');
  }
}

/* ---------------- Session ---------------- */

async function login(req, res) {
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
  const ok = password && password.length <= 512 && timingSafeTextEqual(password, ENV.adminPassword);
  addAudit(ok ? 'admin.login' : 'admin.login_failed', { ip: clientIp(req) });
  try { saveState(); } catch { /* journal conservé en mémoire */ }
  if (!ok) {
    recordLoginFailure(req, 'admin');
    return sendJsonError(res, 401, 'Mot de passe admin incorrect.', 'admin_bad_password');
  }
  clearLoginFailures(req, 'admin');
  return sendJson(res, 200, { authenticated: true, config: configBooleans() },
    { 'Set-Cookie': adminSessionCookie() });
}

function logout(req, res) {
  req.resume();
  return sendJson(res, 200, { authenticated: false }, { 'Set-Cookie': clearCookieHeader(ADMIN_COOKIE) });
}

/* Invalide toutes les sessions admin, puis en rouvre une pour l'appareil
   qui a fait la demande. */
function revokeAdminSessions(req, res) {
  req.resume();
  commit(state, () => {
    state.adminEpoch += 1;
    addAudit('admin.sessions_revoked');
  }, 'Impossible de déconnecter les autres appareils.');
  for (const client of adminEventClients) client.end();
  adminEventClients.clear();
  return sendJson(res, 200, { ok: true }, { 'Set-Cookie': adminSessionCookie() });
}

function events(req, res) {
  res.writeHead(200, {
    ...securityHeaders(),
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  adminEventClients.add(res);
  res.write('retry: 3000\n');
  res.write('event: stats\ndata: ' + JSON.stringify(statsPayload()) + '\n\n');
  const cleanup = () => adminEventClients.delete(res);
  req.on('close', cleanup);
  res.on('close', cleanup);
}

/* ---------------- Statistiques et journal ---------------- */

function insights(req, res) {
  const names = Object.fromEntries(state.guests.map((g) => [g.id, label(g)]));
  return sendJson(res, 200, {
    today: todayKey(),
    history: state.history,
    names,
    audit: state.audit.slice().reverse(),
    requests: state.requests.slice().reverse(),
    version: APP_VERSION,
    uptime: Math.round(process.uptime()),
    memory: process.memoryUsage().rss,
  });
}

/* ---------------- Réglages ---------------- */

/* Le dashboard manipule des identifiants publics ; un modèle lu en direct
   et absent du catalogue intégré est résolu ici. */
function toUpstreamIds(access, list) {
  return Array.isArray(list)
    ? list.map((id) => resolvePublicModel(access, upstreamKey(access), id) || id) : list;
}

async function updateSettings(req, res) {
  const body = await readJson(req, res, 64 * 1024);
  if (!body) return;
  const merged = { ...clone(state.settings), ...body };
  // Ancien client : la liste commune alimente Standard et Pro.
  if (body.allowedModels !== undefined) {
    if (body.allowedModelsStandard === undefined) merged.allowedModelsStandard = clone(body.allowedModels);
    if (body.allowedModelsPro === undefined) merged.allowedModelsPro = clone(body.allowedModels);
  }
  merged.allowedModelsStandard = toUpstreamIds('standard', merged.allowedModelsStandard);
  merged.allowedModelsMax = toUpstreamIds('max', merged.allowedModelsMax);
  let next;
  try { next = sanitizeSettings(merged); } catch (err) {
    throw new AdminError(400, err.message || 'Réglages invalides.', 'invalid_settings');
  }
  const changed = Object.keys(next).filter((key) =>
    JSON.stringify(next[key]) !== JSON.stringify(state.settings[key]));
  commit(state, () => {
    state.settings = next;
    if (changed.length) addAudit('settings.updated', { detail: changed.join(', ') });
  }, 'Impossible d’enregistrer les réglages.');
  if (state.settings.allowedAccess.pro && ENV.proKey) await refreshProCatalog(true);
  notifyAdmin();
  notifyAllGuests('guest');
  return sendJson(res, 200, statsPayload());
}

async function updatePolicy(req, res) {
  const body = await readJson(req, res, 64 * 1024);
  if (!body) return;
  const merged = { ...clone(state.policy), ...body,
    features: { ...state.policy.features, ...(body.features || {}) } };
  // Nouveau texte = nouvelle annonce, à réafficher même chez ceux qui
  // avaient fermé la précédente.
  const text = body.announcement && typeof body.announcement.text === 'string'
    ? body.announcement.text.trim() : '';
  if (text && (!state.policy.announcement || state.policy.announcement.text !== text)) {
    merged.announcement = { ...body.announcement, id: crypto.randomBytes(5).toString('hex'), at: Date.now() };
  } else if (text) {
    merged.announcement = { ...state.policy.announcement, level: body.announcement.level };
  }
  const next = normalizePolicy(merged);
  const changed = Object.keys(next).filter((key) =>
    JSON.stringify(next[key]) !== JSON.stringify(state.policy[key]));
  commit(state, () => {
    state.policy = next;
    if (changed.length) addAudit('policy.updated', { detail: changed.join(', ') });
  }, 'Impossible d’enregistrer ces réglages.');
  notifyAdmin();
  notifyAllGuests('guest');
  return sendJson(res, 200, statsPayload());
}

async function updateSharedCode(req, res) {
  const body = await readJson(req, res, 16 * 1024);
  if (!body) return;
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  if (code.length < 8 || code.length > 128) {
    throw new AdminError(400, 'Le nouveau code commun doit contenir entre 8 et 128 caractères.',
      'invalid_guest_code');
  }
  commit(state, () => {
    state.guestCodeHash = hashGuestCode(code);
    addAudit('shared_code.updated');
  }, 'Impossible d’enregistrer le nouveau code.');
  notifyAdmin();
  return sendJson(res, 200, { ok: true, message: 'Code commun mis à jour.' });
}

/* ---------------- Modèles ---------------- */

async function testPro(req, res) {
  req.resume();
  const reply = (extra) => sendJson(res, 200, { access: 'pro', ...extra, stats: statsPayload() });
  if (!ENV.proKey) {
    return reply({ ok: false, modelsCount: 0, upstreamStatus: null, keyFormat: 'absent',
      message: 'Clé Cartel Pro absente. Ajoute-la dans Altare puis redéploie.' });
  }
  const catalog = await refreshProCatalog(true);
  const ok = catalog.state === 'ok';
  notifyAdmin();
  notifyAllGuests('guest');
  return reply({ ok, modelsCount: catalog.models.length, upstreamStatus: catalog.upstreamStatus,
    keyFormat: configBooleans().proKeyFormat,
    message: ok ? 'Cartel Pro OK : ' + catalog.models.length + ' modèles.'
      : 'Cartel Pro indisponible (code ' + catalog.upstreamStatus + ').' });
}

/* Catalogue complet d'un accès, avec l'état « autorisé » de chaque modèle. */
async function catalogFor(access) {
  const keyPresent = Boolean(upstreamKey(access));
  const started = Date.now();
  let raw = [];
  let source = 'absent';
  let status = null;
  if (keyPresent) {
    try {
      raw = await fetchUpstreamModelsRaw(access, upstreamKey(access));
      source = 'live';
      status = 200;
    } catch (err) {
      source = 'fallback';
      status = (err && err.status) || 502;
    }
  }
  const latency = keyPresent ? Date.now() - started : null;
  if (source !== 'live' && access !== 'pro') {
    raw = access === 'max' ? MAX_CATALOG : [...STANDARD_CATALOG, ...STANDARD_IMAGE_CATALOG];
  }
  const byId = new Map();
  for (const item of raw) if (!byId.has(item.id)) byId.set(item.id, item);
  const allowed = access === 'pro' ? [] : allowedModelsForAccess(access);
  const missing = new Set(allowed.filter((id) => !byId.has(id)));
  for (const id of missing) byId.set(id, { id });
  const ids = rememberModelMappings(access, upstreamKey(access), [...byId.keys()]);
  const known = access === 'max' ? MAX_BY_UPSTREAM_ID : STANDARD_BY_UPSTREAM_ID;
  const allowedSet = new Set(allowed);
  const models = [...byId.values()].map((item) => ({
    ...publicModelSummary(item, access, ids.get(item.id)),
    allowed: access === 'pro' || allowedSet.has(item.id),
    missing: source === 'live' && missing.has(item.id),
    selectable: access !== 'pro' && (!containsBrand(item.id) || known.has(item.id)),
  }));
  if (access !== 'pro' && keyPresent) {
    lastAccessChecks[access] = {
      state: source === 'live' ? (missing.size ? 'different' : 'ok') : 'fallback',
      upstreamStatus: status, authorizedCount: allowed.length,
      matchedCount: allowed.length - missing.size, checkedAt: Date.now(),
    };
  }
  return { access, label: accessLabel(access), keyPresent, source, status, latency, models };
}

async function catalog(req, res) {
  const list = await Promise.all(['standard', 'pro', 'max'].map(catalogFor));
  notifyAdmin();
  return sendJson(res, 200, { catalogs: list });
}

/* Envoie un vrai mini-message au modèle pour vérifier qu'il répond. */
async function testModel(req, res) {
  const body = await readJson(req, res, 8 * 1024);
  if (!body) return;
  const access = ['standard', 'pro', 'max'].includes(body.access) ? body.access : null;
  if (!access || typeof body.model !== 'string') {
    throw new AdminError(400, 'Modèle à tester invalide.', 'bad_request');
  }
  if (!upstreamKey(access)) {
    return sendJson(res, 200, { ok: false, message: 'Clé ' + accessLabel(access) + ' absente.' });
  }
  const model = resolvePublicModel(access, upstreamKey(access), body.model);
  if (!model) throw new AdminError(404, 'Modèle introuvable. Recharge la liste.', 'unknown_model');
  const started = Date.now();
  const status = await new Promise((resolve) => {
    const upstream = requestUpstream(access, 'chat', {
      model, stream: false, max_tokens: 16, messages: [{ role: 'user', content: 'Réponds seulement : OK' }],
    }, (answer) => {
      answer.resume();
      answer.on('end', () => resolve(answer.statusCode || 502));
      answer.on('error', () => resolve(502));
    });
    const timer = setTimeout(() => { upstream.destroy(); resolve(504); }, 45000);
    upstream.on('error', () => resolve(502));
    upstream.on('close', () => clearTimeout(timer));
  });
  const ok = status >= 200 && status < 300;
  return sendJson(res, 200, {
    ok, status, latency: Date.now() - started,
    message: ok ? 'Répond correctement.' : neutralUpstreamError(status, access)[1],
  });
}

/* ---------------- Invités : création ---------------- */

function createGuest({ name, messageQuota, proAllowed, extras }) {
  let id = crypto.randomBytes(6).toString('hex');
  while (state.guests.some((g) => g.id.slice(0, 8) === id.slice(0, 8))) {
    id = crypto.randomBytes(6).toString('hex');
  }
  const guest = newGuest({ id, name, messageQuota, proAllowed, codeStatus: 'pending',
    codeCreatedAt: Date.now(), ...extras });
  const invitationCode = generateInvitationCode(guest);
  guest.codeHash = hashGuestCode(invitationCode);
  return { guest, invitationCode };
}

function parseInvitation(body) {
  try {
    if (body.proAllowed !== undefined && typeof body.proAllowed !== 'boolean') {
      throw new Error('L’autorisation Pro doit être un booléen.');
    }
    return {
      name: validateGuestName(body.name),
      messageQuota: validateMessageQuota(body.messageQuota, body.tokenQuota),
      proAllowed: body.proAllowed === true,
      extras: parseDetails(body, {}),
    };
  } catch (err) {
    throw new AdminError(400, err.message || 'Invitation invalide.', 'invalid_guest_invitation');
  }
}

/* Une ou plusieurs invitations. Le code en clair n'existe que dans cette
   réponse : seul son hash est enregistré. */
async function createGuests(req, res) {
  const body = await readJson(req, res, 64 * 1024);
  if (!body) return;
  const batch = Array.isArray(body.names);
  if (batch && (!body.names.length || body.names.length > 50)) {
    throw new AdminError(400, 'Indique entre 1 et 50 noms.', 'invalid_guest_invitation');
  }
  const invitations = (batch ? body.names : [body.name])
    .map((name) => parseInvitation({ ...body, name }));
  refreshState();
  if (occupiedGuestCount() + invitations.length > state.settings.maxGuests) {
    throw new AdminError(403,
      'Le nombre maximum d’invités est atteint. Augmente la limite ou révoque un invité.', 'guest_full');
  }
  const created = [];
  for (const invitation of invitations) {
    const item = createGuest(invitation);
    created.push(item);
    state.guests.push(item.guest);
    addAudit('guest.created', about(item.guest));
  }
  try {
    saveState();
    if (!created.every(({ guest }) => verifyPersistedGuest(guest.id,
      { proAllowed: guest.proAllowed, codeStatus: 'pending' }))) throw new Error('persist-verify');
  } catch {
    const ids = new Set(created.map(({ guest }) => guest.id));
    state.guests = state.guests.filter((g) => !ids.has(g.id));
    try { saveState(); } catch { /* invitations retirées en mémoire */ }
    throw new AdminError(500, 'Impossible d’enregistrer l’invitation.', 'server_error');
  }
  for (const { guest } of created) if (guest.proAllowed) await ensureGuestProCatalog(guest);
  notifyAdmin();
  const list = created.map(({ guest, invitationCode }) => ({ guest: guestSummary(guest), invitationCode }));
  return sendJson(res, 201, { ...list[0], ...(batch ? { created: list } : {}), stats: statsPayload() });
}

/* ---------------- Invités : actions ---------------- */

const SESSION_CLOSED = { sessionHash: null, expiresAt: null };

function requireNamed(guest, message, code) {
  if (guest.kind !== 'named') throw new AdminError(400, message, code);
}

function revokeGuest(guest) {
  if (guest.kind === 'named' && guest.codeStatus !== 'revoked') guest.statusBeforeRevoke = guest.codeStatus;
  Object.assign(guest, SESSION_CLOSED, { codeStatus: 'revoked', revokedAt: Date.now() });
}

function renewCode(guest) {
  const code = generateInvitationCode(guest);
  Object.assign(guest, { codeHash: hashGuestCode(code), codeCreatedAt: Date.now(), codeUsedAt: null });
  return code;
}

function parseDetails(body, current) {
  const out = {};
  if (body.note !== undefined) out.note = String(body.note || '').trim().slice(0, 500);
  if (body.tags !== undefined) {
    const list = Array.isArray(body.tags) ? body.tags : String(body.tags || '').split(',');
    out.tags = [...new Set(list.map((t) => String(t).trim().slice(0, 24)).filter(Boolean))].slice(0, 8);
  }
  if (body.dailyLimit !== undefined) {
    const value = body.dailyLimit === null || body.dailyLimit === '' ? null : Number(body.dailyLimit);
    if (value !== null && (!Number.isInteger(value) || value < 1 || value > 10000)) {
      throw new AdminError(400, 'La limite par jour doit être un entier entre 1 et 10 000.', 'invalid_details');
    }
    out.dailyLimit = value;
  }
  if (body.accessUntil !== undefined) {
    const value = body.accessUntil === null || body.accessUntil === '' ? null : Number(body.accessUntil);
    if (value !== null && (!Number.isFinite(value) || value <= Date.now())) {
      throw new AdminError(400, 'La date de fin d’accès doit être dans le futur.', 'invalid_details');
    }
    out.accessUntil = value;
  }
  if (body.renewal !== undefined) {
    const every = body.renewal === null || body.renewal === '' ? null : body.renewal;
    if (every !== null && !['day', 'week', 'month'].includes(every)) {
      throw new AdminError(400, 'Rythme de renouvellement invalide.', 'invalid_details');
    }
    out.renewal = !every ? null
      : (current.renewal && current.renewal.every === every ? current.renewal
        : { every, nextAt: nextRenewal(every, Date.now()) });
  }
  return out;
}

/* Chaque action : `check` refuse, `apply` modifie et peut renvoyer un code
   d'invitation, `after` prévient l'invité. */
const notify = (guest) => notifyGuest(guest, 'guest');
const cut = (guest) => closeGuestEvents(guest.id, 'revoked');
const ACTIONS = {
  details: {
    error: 'Impossible d’enregistrer la fiche.',
    apply: (guest, body) => { Object.assign(guest, parseDetails(body, guest)); },
    after: notify,
  },
  'pro-access': {
    error: 'Impossible d’enregistrer l’autorisation Pro.',
    check(guest, body) {
      requireNamed(guest, 'Seul un invité nommé peut être autorisé pour Cartel Pro.', 'guest_pro_not_applicable');
      if (typeof body.proAllowed !== 'boolean') {
        throw new AdminError(400, 'L’autorisation Pro doit être un booléen.', 'invalid_pro_access');
      }
    },
    apply: (guest, body) => { guest.proAllowed = body.proAllowed; },
    verify: (guest, body) => verifyPersistedGuest(guest.id, { proAllowed: body.proAllowed }),
    async after(guest) {
      if (guest.proAllowed && state.settings.allowedAccess.pro && ENV.proKey) await refreshProCatalog(true);
      notify(guest);
    },
  },
  pseudo: {
    error: 'Impossible d’enregistrer le pseudo.',
    check(guest, body) {
      try { body.pseudo = validatePseudo(body.pseudo); } catch (err) {
        throw new AdminError(400, err.message, 'invalid_pseudo');
      }
      if (pseudoTaken(body.pseudo, guest.id)) {
        throw new AdminError(409, 'Ce pseudo est déjà pris. Choisis-en un autre.', 'guest_pseudo_taken',
          { suggestions: pseudoSuggestions(body.pseudo) });
      }
    },
    apply: (guest, body) => setGuestPseudo(guest, body.pseudo, 'admin'),
    verify: (guest, body) => verifyPersistedGuest(guest.id, { pseudo: body.pseudo }),
    after: notify,
  },
  'reset-pseudo': {
    error: 'Impossible de réinitialiser le pseudo.',
    apply: (guest) => { Object.assign(guest, { pseudo: null, pseudoChangedAt: null }); },
    after: notify,
  },
  quota: {
    error: 'Impossible d’enregistrer les messages.',
    check(guest, body) {
      try { body.messageQuota = validateMessageQuota(body.messageQuota, body.tokenQuota); } catch (err) {
        throw new AdminError(400, err.message, 'invalid_message_quota');
      }
    },
    apply: (guest, body) => { guest.messageQuota = body.messageQuota; },
    detail: (guest) => guest.messageQuota + ' messages',
    after: notify,
  },
  'add-messages': {
    error: 'Impossible d’enregistrer les messages.',
    check(guest, body) {
      const amount = Number(body.amount);
      if (!Number.isInteger(amount) || amount < 1 || amount > 100000) {
        throw new AdminError(400, 'Le nombre de messages à ajouter est invalide.', 'invalid_message_quota');
      }
    },
    apply(guest, body) { guest.messageQuota = Math.min(1000000, guest.messageQuota + Number(body.amount)); },
    detail: (guest, body) => '+' + body.amount + ' messages',
    after: notify,
  },
  rename: {
    error: 'Impossible d’enregistrer le nom.',
    check(guest, body) {
      requireNamed(guest, 'Seul un invité nommé peut être renommé.', 'guest_rename_not_applicable');
      try { body.name = validateGuestName(body.name); } catch (err) {
        throw new AdminError(400, err.message, 'invalid_guest_name');
      }
    },
    apply: (guest, body) => { guest.name = body.name; },
    after: notify,
  },
  'reset-messages': {
    error: 'Impossible de réinitialiser les messages.',
    apply: (guest) => { guest.messagesUsed = 0; },
    after: notify,
  },
  disconnect: {
    error: 'Impossible de déconnecter l’invité.',
    apply: (guest) => { Object.assign(guest, SESSION_CLOSED); },
    after: cut,
  },
  revoke: { error: 'Impossible d’enregistrer la révocation.', apply: revokeGuest, after: cut },
  restore: {
    error: 'Impossible de rétablir l’invité.',
    check(guest) {
      requireNamed(guest, 'Seul un invité nommé révoqué peut être rétabli.', 'guest_restore_not_applicable');
      if (guest.codeStatus !== 'revoked') {
        throw new AdminError(409, 'Cet invité n’est pas révoqué.', 'guest_not_revoked');
      }
      if (occupiedGuestCount() >= state.settings.maxGuests) {
        throw new AdminError(403,
          'Le nombre maximum d’invités est atteint. Augmente la limite avant de rétablir cet invité.',
          'guest_full');
      }
    },
    apply(guest) {
      // Une session révoquée ne revient pas : un code déjà utilisé est
      // remplacé par un nouveau, affiché une seule fois.
      const used = guest.statusBeforeRevoke === 'used' ||
        (!guest.statusBeforeRevoke && Boolean(guest.codeUsedAt));
      const code = used || !guest.codeHash ? renewCode(guest) : null;
      Object.assign(guest, SESSION_CLOSED, {
        codeStatus: 'pending', statusBeforeRevoke: null, revokedAt: null, restoredAt: Date.now(),
      });
      if (guest.accessUntil && guest.accessUntil <= Date.now()) guest.accessUntil = null;
      return code;
    },
    returnsCode: true,
  },
  'regenerate-code': {
    error: 'Impossible d’enregistrer le nouveau code.',
    check(guest) {
      requireNamed(guest, 'Seul un invité nommé possède un code personnel.', 'guest_invitation_not_applicable');
      if (guest.codeStatus === 'used' && guest.sessionHash && guest.expiresAt > Date.now()) {
        throw new AdminError(409,
          'Cet invité est encore connecté. Déconnecte-le ou révoque-le avant de régénérer un code.',
          'guest_invitation_already_used');
      }
    },
    apply(guest) {
      const code = renewCode(guest);
      Object.assign(guest, SESSION_CLOSED, {
        codeStatus: 'pending', revokedAt: null, statusBeforeRevoke: null,
      });
      if (guest.accessUntil && guest.accessUntil <= Date.now()) guest.accessUntil = null;
      return code;
    },
    returnsCode: true,
  },
};
ACTIONS['reset-tokens'] = ACTIONS['reset-messages']; // ancien nom conservé

async function runAction(guest, name, body) {
  if (name === 'delete') {
    const previous = state.guests;
    state.guests = previous.filter((g) => g.id !== guest.id);
    state.requests = state.requests.filter((r) => r.guestId !== guest.id);
    addAudit('guest.delete', about(guest));
    try { saveState(); } catch {
      state.guests = previous;
      throw new AdminError(500, 'Impossible de supprimer l’invité.', 'server_error');
    }
    closeGuestEvents(guest.id, 'deleted');
    return null;
  }
  const action = ACTIONS[name];
  if (action.check) action.check(guest, body);
  const code = commit(guest, () => {
    const result = action.apply(guest, body);
    addAudit('guest.' + name, { ...about(guest),
      ...(action.detail ? { detail: action.detail(guest, body) } : {}) });
    return result || null;
  }, action.error, action.verify && (() => action.verify(guest, body)));
  if (action.after) await action.after(guest);
  return code;
}

async function guestAction(req, res, id, name) {
  const guest = state.guests.find((g) => g.id === id);
  if (!guest) {
    req.resume();
    throw new AdminError(404, 'Invité introuvable.', 'guest_not_found');
  }
  const body = await readJson(req, res, 16 * 1024);
  if (!body) return;
  const invitationCode = await runAction(guest, name, body);
  notifyAdmin();
  if (ACTIONS[name] && ACTIONS[name].returnsCode) {
    return sendJson(res, 200, { guest: guestSummary(guest), invitationCode, stats: statsPayload() });
  }
  return sendJson(res, 200, statsPayload());
}

const BULK = ['add-messages', 'reset-messages', 'pro-access', 'disconnect', 'revoke', 'restore', 'delete', 'details'];

async function bulkAction(req, res) {
  const body = await readJson(req, res, 64 * 1024);
  if (!body) return;
  if (!BULK.includes(body.action) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > 1000) {
    throw new AdminError(400, 'Action groupée invalide.', 'bad_request');
  }
  const done = [];
  const failed = [];
  const codes = [];
  for (const id of new Set(body.ids)) {
    const guest = state.guests.find((g) => g.id === id);
    if (!guest) continue;
    try {
      const code = await runAction(guest, body.action, { ...(body.value || {}) });
      done.push(id);
      if (code) codes.push({ guest: guestSummary(guest), invitationCode: code });
    } catch (err) {
      if (!(err instanceof AdminError)) throw err;
      failed.push({ guest: label(guest), message: err.message });
    }
  }
  notifyAdmin();
  return sendJson(res, 200, { done: done.length, failed, codes, stats: statsPayload() });
}

function revokeAll(req, res) {
  req.resume();
  commit(state, () => {
    for (const guest of state.guests) revokeGuest(guest);
    addAudit('guests.revoked_all', { detail: state.guests.length + ' invités' });
  }, 'Impossible d’enregistrer la révocation.');
  for (const guest of state.guests) closeGuestEvents(guest.id, 'revoked');
  notifyAdmin();
  return sendJson(res, 200, statsPayload());
}

function resetUsage(req, res) {
  req.resume();
  commit(state, () => {
    for (const usage of [state.usage, ...state.guests.map((g) => g.usage)]) {
      Object.assign(usage, { date: todayKey(), count: 0, tokens: 0 });
    }
    addAudit('usage.reset');
  }, 'Impossible d’enregistrer la réinitialisation.');
  notifyAdmin();
  notifyAllGuests('guest');
  return sendJson(res, 200, statsPayload());
}

/* ---------------- Demandes de messages ---------------- */

async function answerRequest(req, res, id, verdict) {
  const body = await readJson(req, res, 8 * 1024);
  if (!body) return;
  const request = state.requests.find((r) => r.id === id && r.status === 'pending');
  if (!request) throw new AdminError(404, 'Demande introuvable ou déjà traitée.', 'request_not_found');
  const guest = state.guests.find((g) => g.id === request.guestId);
  if (!guest) throw new AdminError(404, 'Invité introuvable.', 'guest_not_found');
  if (verdict === 'approve') await runAction(guest, 'add-messages', { amount: body.amount });
  request.status = verdict === 'approve' ? 'approved' : 'dismissed';
  request.answeredAt = Date.now();
  if (verdict === 'dismiss') addAudit('quota.dismissed', about(guest));
  try { saveState(); } catch { /* réécrit au prochain enregistrement */ }
  notifyAdmin();
  notifyGuest(guest, 'guest');
  return sendJson(res, 200, statsPayload());
}

/* ---------------- Sauvegarde ---------------- */

/* Les sessions ouvertes n'y figurent pas ; les codes n'y sont que hashés. */
function exportBackup(req, res) {
  const data = clone(persistedFields());
  for (const guest of data.guests) guest.sessionHash = null;
  delete data.adminEpoch;
  return sendJson(res, 200, { app: 'cartel-ai', exportedAt: new Date().toISOString(), version: 8, ...data },
    { 'Content-Disposition': 'attachment; filename="cartel-ai-sauvegarde-' + todayKey() + '.json"' });
}

async function importBackup(req, res) {
  const body = await readJson(req, res, 16 * 1024 * 1024);
  if (!body) return;
  if (body.app !== 'cartel-ai' || !Array.isArray(body.guests) || !body.settings) {
    throw new AdminError(400, 'Ce fichier n’est pas une sauvegarde Cartel AI.', 'invalid_backup');
  }
  let next;
  try { next = normalizeState(body); } catch {
    throw new AdminError(400, 'Sauvegarde illisible ou incomplète.', 'invalid_backup');
  }
  // Un invité présent des deux côtés garde sa session ouverte.
  const sessions = new Map(state.guests.map((g) => [g.id, g]));
  for (const guest of next.guests) {
    const current = sessions.get(guest.id);
    guest.sessionHash = current ? current.sessionHash : null;
    guest.expiresAt = current ? current.expiresAt : null;
  }
  if (!next.guestCodeHash) next.guestCodeHash = state.guestCodeHash;
  next.adminEpoch = state.adminEpoch;
  const kept = new Set(next.guests.map((g) => g.id));
  commit(state, () => {
    replaceState(next);
    addAudit('backup.restored', { detail: next.guests.length + ' invités' });
  }, 'Impossible d’enregistrer la sauvegarde.');
  for (const id of sessions.keys()) if (!kept.has(id)) closeGuestEvents(id, 'revoked');
  notifyAdmin(true);
  notifyAllGuests('guest');
  return sendJson(res, 200, statsPayload());
}

/* ---------------- Table des routes ---------------- */
const ROUTES = {
  'GET /api/admin/me': (req, res) => sendJson(res, 200, { authenticated: true, config: configBooleans() }),
  'GET /api/admin/stats': (req, res) => sendJson(res, 200, statsPayload()),
  'GET /api/admin/events': events,
  'GET /api/admin/insights': insights,
  'GET /api/admin/catalog': catalog,
  'GET /api/admin/export': exportBackup,
  'PUT /api/admin/settings': updateSettings,
  'PUT /api/admin/policy': updatePolicy,
  'POST /api/admin/guest-code': updateSharedCode,
  'POST /api/admin/pro-test': testPro,
  'POST /api/admin/test-model': testModel,
  'POST /api/admin/guests': createGuests,
  'POST /api/admin/guests/bulk': bulkAction,
  'POST /api/admin/guests/revoke-all': revokeAll,
  'POST /api/admin/usage/reset': resetUsage,
  'POST /api/admin/import': importBackup,
  'POST /api/admin/sessions/revoke': revokeAdminSessions,
};
const METHODS = new Map(Object.keys(ROUTES).map((key) => key.split(' ').reverse()));
METHODS.set('/api/admin/login', 'POST').set('/api/admin/logout', 'POST');

function allow(req, res, method) {
  if (req.method !== method) {
    req.resume();
    sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: method });
    return false;
  }
  if (method !== 'GET' && !sameOrigin(req)) {
    req.resume();
    sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    return false;
  }
  return true;
}

async function handleAdmin(req, res, pathname) {
  refreshState();
  const open = pathname === '/api/admin/login' || pathname === '/api/admin/logout';
  if (open) {
    if (!allow(req, res, 'POST')) return;
    return pathname.endsWith('login') ? login(req, res) : logout(req, res);
  }
  if (!requireAdmin(req, res)) { req.resume(); return; }

  const onGuest = /^\/api\/admin\/guests\/([A-Za-z0-9_-]{1,64})\/([a-z-]+)$/.exec(pathname);
  const onRequest = /^\/api\/admin\/requests\/([a-f0-9]{12})\/(approve|dismiss)$/.exec(pathname);
  const isGuestAction = onGuest && (onGuest[2] === 'delete' || Object.hasOwn(ACTIONS, onGuest[2]));
  const method = METHODS.get(pathname) || (isGuestAction || onRequest ? 'POST' : null);
  if (!method) {
    req.resume();
    return sendJsonError(res, 404, 'Introuvable.', 'not_found');
  }
  if (!allow(req, res, method)) return;
  try {
    if (isGuestAction) return await guestAction(req, res, onGuest[1], onGuest[2]);
    if (onRequest) return await answerRequest(req, res, onRequest[1], onRequest[2]);
    return await ROUTES[method + ' ' + pathname](req, res);
  } catch (err) {
    if (!(err instanceof AdminError)) throw err;
    return sendJson(res, err.status, { error: { message: err.message, code: err.code }, ...(err.extra || {}) });
  }
}

module.exports = { handleAdmin };
