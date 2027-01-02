'use strict';
/* Espace invité : connexion, profil, modèles, chat, images, projets ZIP. */
const crypto = require('crypto');
const { ENV, GUEST_COOKIE } = require('../config');
const { sendJson, sendJsonError, readJson, sameOrigin, securityHeaders } = require('../http');
const {
  publicModelIds, guestModelSummary, resolvePublicModel,
} = require('../catalog');
const {
  clearProFailure, noteProFailure, retryAfterHeader, relayUpstreamResponse,
  requestUpstream, upstreamKey, fetchUpstreamModelsRaw,
} = require('../upstream');
const { validateGuestMessages } = require('../messages');
const {
  resolveGuestImageModel, validateImageRequest, callImageUpstream, sendImageError,
} = require('../images');
const { validateProjectRequest, generateProject, sendProjectError } = require('../projects');
const { clone } = require('../util');
const { verifyGuestCode } = require('../codes');
const { normalizePseudoKey, validatePseudo } = require('../pseudos');
const {
  state, saveState, verifyPersistedGuest, guestReady, refreshState, addAudit,
} = require('../store');
const {
  newGuest, occupiedGuestCount, pseudoTaken, pseudoSuggestions, setGuestPseudo,
  namedGuestFromCode,
} = require('../guests');
const {
  signValue, cookieHeader, clearCookieHeader, sessionHash, guestFromRequest,
  loginRateLimited, recordLoginFailure, clearLoginFailures, requireGuest, requireGuestPseudo,
} = require('../session');
const {
  guestSelfSummary, allowedModelsForAccess, lastAccessChecks, guestProPersonAllowed,
  guestProAllowed, refreshProCatalog, guestAccessState, ensureGuestProCatalog,
  guestSessionPayload,
} = require('../access');
const { guestEventClients, notifyAdmin, notifyGuest } = require('../events');
const { limitError, reserveMessage } = require('../quota');

const MAX_CHAT_BODY = 2 * 1024 * 1024;
const MAX_PROJECT_BODY = 6 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;
const PRO_DOWN = 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.';

const label = (guest) => guest.pseudo || guest.name || guest.id.slice(0, 8);
const withRetry = (seconds) => (seconds ? { 'Retry-After': String(seconds) } : {});

function trySave() {
  try { saveState(); return true; } catch { return false; }
}

/* ---------------- Connexion ---------------- */

function openSession(guest) {
  const token = crypto.randomBytes(32).toString('base64url');
  const now = Date.now();
  guest.sessionHash = sessionHash(token);
  guest.expiresAt = now + state.settings.sessionDays * DAY_MS;
  guest.activatedAt = now;
  guest.lastSeenAt = now;
  const value = guest.id + '.' + token;
  return cookieHeader(GUEST_COOKIE, value + '.' + signValue(value),
    state.settings.sessionDays * 24 * 60 * 60);
}

/* Invitation personnelle : le code contient l'identifiant court de
   l'invité, un seul hash scrypt est donc vérifié. Il est consommé à la
   première connexion réussie. */
async function loginWithInvitation(req, res, guest, currentGuest) {
  const refuse = (status, message, code) => {
    recordLoginFailure(req, 'guest');
    return sendJsonError(res, status, message, code);
  };
  if (guest.codeStatus === 'revoked') {
    return refuse(403, 'Cette invitation a été révoquée. Demande un nouveau code à l’administrateur.',
      'guest_invitation_revoked');
  }
  if (guest.codeStatus === 'used') {
    if (currentGuest && currentGuest.id === guest.id) {
      clearLoginFailures(req, 'guest');
      await ensureGuestProCatalog(guest);
      guest.lastSeenAt = Date.now();
      trySave();
      notifyAdmin();
      return sendJson(res, 200, guestSessionPayload(guest));
    }
    return refuse(403, 'Ce code d’invitation a déjà été utilisé. Il ne peut pas connecter un autre appareil.',
      'guest_invitation_used');
  }
  if (guest.codeStatus !== 'pending') return refuse(401, 'Code d’accès incorrect.', 'guest_bad_code');

  clearLoginFailures(req, 'guest');
  const previous = { ...guest };
  guest.codeStatus = 'used';
  guest.codeUsedAt = Date.now();
  const cookie = openSession(guest);
  addAudit('guest.login', { guestId: guest.id, guest: label(guest) });
  if (!trySave()) {
    Object.assign(guest, previous);
    return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
  }
  await ensureGuestProCatalog(guest);
  notifyAdmin();
  return sendJson(res, 200, guestSessionPayload(guest), { 'Set-Cookie': cookie });
}

async function login(req, res) {
  if (!guestReady()) {
    req.resume();
    return sendJsonError(res, 503, 'L’accès invité n’est pas encore configuré.', 'guest_not_configured');
  }
  if (!state.settings.guestEnabled) {
    req.resume();
    return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
  }
  if (loginRateLimited(req, 'guest')) {
    req.resume();
    return sendJsonError(res, 429, 'Trop de tentatives. Réessaie dans quelques minutes.', 'rate_limited',
      { 'Retry-After': '900' });
  }
  const body = await readJson(req, res, 16 * 1024);
  if (!body) return;
  const code = typeof body.code === 'string' ? body.code.trim() : '';
  const currentGuest = guestFromRequest(req);
  const invited = code && code.length <= 128 ? namedGuestFromCode(code) : null;
  if (invited && verifyGuestCode(code, invited.codeHash)) {
    return loginWithInvitation(req, res, invited, currentGuest);
  }

  // Code commun : accès générique, désactivable au dashboard sans couper
  // les sessions déjà ouvertes.
  if (!code || code.length > 128 || !verifyGuestCode(code, state.guestCodeHash)) {
    recordLoginFailure(req, 'guest');
    return sendJsonError(res, 401, 'Code d’accès incorrect.', 'guest_bad_code');
  }
  if (!state.settings.sharedCodeEnabled) {
    recordLoginFailure(req, 'guest');
    return sendJsonError(res, 403,
      'Le code commun est désactivé. Utilise ton code d’invitation personnel.',
      'guest_shared_code_disabled');
  }
  clearLoginFailures(req, 'guest');
  if (currentGuest) {
    currentGuest.lastSeenAt = Date.now();
    trySave();
    notifyAdmin();
    return sendJson(res, 200, guestSessionPayload(currentGuest));
  }
  if (occupiedGuestCount() >= state.settings.maxGuests) {
    return sendJsonError(res, 403,
      'Le nombre maximum d’invités est atteint. Demande à l’administrateur de libérer une place.',
      'guest_full');
  }
  const guest = newGuest({ id: crypto.randomBytes(6).toString('hex'), kind: 'shared' });
  const cookie = openSession(guest);
  state.guests.push(guest);
  addAudit('guest.login', { guestId: guest.id, guest: 'code commun' });
  if (!trySave()) {
    state.guests = state.guests.filter((g) => g !== guest);
    return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
  }
  notifyAdmin();
  return sendJson(res, 200, guestSessionPayload(guest), { 'Set-Cookie': cookie });
}

function logout(req, res) {
  req.resume();
  const guest = guestFromRequest(req);
  if (guest) {
    // Le code d'un invité nommé reste consommé, son quota lui reste attaché.
    if (guest.kind === 'named') {
      guest.sessionHash = null;
      guest.expiresAt = null;
    } else {
      state.guests = state.guests.filter((g) => g.id !== guest.id);
    }
    trySave();
    notifyAdmin();
  }
  return sendJson(res, 200, { authenticated: false },
    { 'Set-Cookie': clearCookieHeader(GUEST_COOKIE) });
}

/* ---------------- Profil et présence ---------------- */

async function me(req, res) {
  const guest = guestFromRequest(req);
  if (guest) await ensureGuestProCatalog(guest);
  return sendJson(res, 200, guestSessionPayload(guest));
}

async function changePseudo(req, res, guest) {
  const body = await readJson(req, res, 16 * 1024);
  if (!body) return;
  let pseudo;
  try { pseudo = validatePseudo(body.pseudo); } catch (err) {
    return sendJsonError(res, 400, err.message, 'invalid_pseudo');
  }
  if (guest.pseudo && normalizePseudoKey(guest.pseudo) === normalizePseudoKey(pseudo)) {
    return sendJson(res, 200, guestSessionPayload(guest));
  }
  // Premier choix libre, puis un changement tous les 30 jours.
  if (guest.pseudo && guest.pseudoChangedAt && Date.now() - guest.pseudoChangedAt < 30 * DAY_MS) {
    return sendJsonError(res, 429,
      'Tu pourras changer de pseudo dans 30 jours. Demande à l’administrateur si besoin.',
      'guest_pseudo_cooldown');
  }
  if (pseudoTaken(pseudo, guest.id)) {
    return sendJson(res, 409, {
      error: { message: 'Ce pseudo est déjà pris. Choisis-en un autre.', code: 'guest_pseudo_taken' },
      suggestions: pseudoSuggestions(pseudo),
    });
  }
  const previous = {
    pseudo: guest.pseudo,
    pseudoChangedAt: guest.pseudoChangedAt,
    pseudoHistory: clone(guest.pseudoHistory || []),
  };
  setGuestPseudo(guest, pseudo, 'guest');
  guest.lastSeenAt = Date.now();
  if (!trySave() || !verifyPersistedGuest(guest.id, { pseudo })) {
    Object.assign(guest, previous);
    trySave();
    return sendJsonError(res, 500, 'Impossible d’enregistrer ton pseudo.', 'server_error');
  }
  notifyAdmin();
  notifyGuest(guest, 'guest');
  return sendJson(res, 200, guestSessionPayload(guest));
}

async function events(req, res, guest) {
  await ensureGuestProCatalog(guest);
  if (res.destroyed || res.writableEnded) return;
  res.writeHead(200, {
    ...securityHeaders(),
    'Content-Type': 'text/event-stream; charset=utf-8',
    'X-Accel-Buffering': 'no',
    Connection: 'keep-alive',
  });
  let clients = guestEventClients.get(guest.id);
  if (!clients) { clients = new Set(); guestEventClients.set(guest.id, clients); }
  clients.add(res);
  res.write('retry: 3000\n');
  res.write('event: guest\ndata: ' + JSON.stringify(guestSessionPayload(guest)) + '\n\n');
  const cleanup = () => {
    clients.delete(res);
    if (!clients.size && guestEventClients.get(guest.id) === clients) guestEventClients.delete(guest.id);
  };
  req.on('close', cleanup);
  res.on('close', cleanup);
}

async function heartbeat(req, res, guest) {
  req.resume();
  await ensureGuestProCatalog(guest);
  const now = Date.now();
  const shouldPersist = now - guest.lastSeenAt >= 10000;
  guest.lastSeenAt = now;
  if (shouldPersist) trySave();
  notifyAdmin();
  return sendJson(res, 200, guestSessionPayload(guest));
}

async function requestQuota(req, res, guest) {
  const body = await readJson(req, res, 8 * 1024);
  if (!body) return;
  if (!state.policy.quotaRequests) {
    return sendJsonError(res, 403, 'Les demandes de messages sont désactivées.', 'guest_requests_disabled');
  }
  if (state.requests.some((r) => r.guestId === guest.id && r.status === 'pending')) {
    return sendJsonError(res, 409, 'Ta demande est déjà envoyée. Attends la réponse de l’administrateur.',
      'guest_request_pending');
  }
  // Une demande par heure : évite de submerger l'administrateur après un refus.
  const last = state.requests.filter((r) => r.guestId === guest.id).pop();
  if (last && Date.now() - last.at < 60 * 60 * 1000) {
    return sendJsonError(res, 429, 'Tu as déjà fait une demande récemment. Réessaie dans une heure.',
      'guest_request_cooldown');
  }
  const text = typeof body.text === 'string' ? body.text.trim().slice(0, 300) : '';
  state.requests.push({
    id: crypto.randomBytes(6).toString('hex'), guestId: guest.id, at: Date.now(), text, status: 'pending',
  });
  state.requests = state.requests.slice(-200);
  addAudit('quota.requested', { guestId: guest.id, guest: label(guest) });
  trySave();
  notifyAdmin();
  return sendJson(res, 200, guestSessionPayload(guest));
}

/* ---------------- Modèles ---------------- */

async function models(req, res, guest) {
  if (!state.settings.guestEnabled) {
    return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
  }
  guest.lastSeenAt = Date.now();
  const accesses = { standard: [], pro: [], max: [] };
  await Promise.all(['standard', 'max'].map(async (access) => {
    if (!state.settings.allowedAccess[access] || !upstreamKey(access)) return;
    const allowed = [...new Set(allowedModelsForAccess(access))];
    if (!allowed.length) return;
    const publicIds = publicModelIds(allowed);
    // Les modèles autorisés par l'admin sont la source de vérité : la liste
    // du service ne sert qu'à enrichir leurs métadonnées, jamais à les
    // faire disparaître. L'échec reste visible dans le diagnostic admin.
    const rawById = new Map();
    let upstreamStatus = 200;
    try {
      for (const raw of await fetchUpstreamModelsRaw(access, upstreamKey(access))) {
        if (!rawById.has(raw.id)) rawById.set(raw.id, raw);
      }
    } catch (err) {
      upstreamStatus = (err && err.status) || 502;
    }
    const matched = allowed.filter((id) => rawById.has(id)).length;
    lastAccessChecks[access] = {
      state: upstreamStatus !== 200 ? 'fallback' : (matched === allowed.length ? 'ok' : 'different'),
      upstreamStatus,
      authorizedCount: allowed.length,
      matchedCount: matched,
      checkedAt: Date.now(),
    };
    accesses[access] = allowed.map((id) =>
      guestModelSummary(rawById.get(id) || id, access, publicIds.get(id)));
  }));
  // Pro : tous les modèles de la clé serveur, uniquement pour une personne
  // autorisée individuellement.
  if (guestProAllowed(guest)) {
    const catalog = await refreshProCatalog(true);
    accesses.pro = catalog.models.map(({ access, ...summary }) => summary);
  }
  const data = ['standard', 'max', 'pro'].flatMap((access) =>
    accesses[access].map((summary) => ({ ...summary, access })));
  notifyAdmin();
  return sendJson(res, 200, { data, accesses, accessState: guestAccessState(guest) });
}

/* ---------------- Générations ---------------- */

/* Contrôles communs avant lecture du corps. */
function canGenerate(req, res, guest, feature) {
  let error = null;
  if (!state.settings.guestEnabled) {
    error = ['L’accès invité est temporairement coupé.', 'guest_disabled'];
  } else if (feature && state.policy.features[feature] === false) {
    error = [feature === 'images'
      ? 'La génération d’image est désactivée pour les invités.'
      : 'La création de projets est désactivée pour les invités.', 'guest_feature_disabled'];
  }
  if (error) {
    req.resume();
    sendJsonError(res, 403, error[0], error[1]);
    return false;
  }
  if (!requireGuestPseudo(guest, res)) { req.resume(); return false; }
  return true;
}

/* Accès demandé, ou null si une erreur a été renvoyée. Cartel Pro est
   réservé aux invités nommés autorisés un par un ; pour eux, un serveur
   incomplet est annoncé comme indisponible, jamais comme un refus. */
function resolveAccess(res, guest, body) {
  const access = ['standard', 'pro', 'max'].includes(body.access) ? body.access
    : (body.access == null ? 'standard' : '');
  if (access === 'pro' && !guestProPersonAllowed(guest)) {
    sendJsonError(res, 403,
      'Cartel Pro est réservé aux personnes autorisées. Demande à l’administrateur.',
      'guest_pro_forbidden');
    return null;
  }
  if (!access || !state.settings.allowedAccess[access] || !upstreamKey(access)) {
    if (access === 'pro') sendJsonError(res, 503, PRO_DOWN, 'guest_pro_unavailable');
    else {
      sendJsonError(res, 403, 'Cet accès n’est pas autorisé pour les invités.',
        'guest_access_forbidden');
    }
    return null;
  }
  return access;
}

/* Identifiant public → identifiant réel, résolu côté serveur uniquement. */
async function resolveGuestModel(res, access, requested) {
  const forbidden = () => {
    sendJsonError(res, 403, 'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    return null;
  };
  if (typeof requested !== 'string' || !requested) return forbidden();
  if (access === 'pro') {
    let upstreamId = resolvePublicModel('pro', ENV.proKey, requested);
    if (!upstreamId) {
      const catalog = await refreshProCatalog(true);
      upstreamId = resolvePublicModel('pro', ENV.proKey, requested);
      if (!upstreamId && catalog.state === 'fallback' && !catalog.models.length) {
        sendJsonError(res, 502, PRO_DOWN, 'upstream_unavailable');
        return null;
      }
    }
    return upstreamId ? { upstreamId, publicId: requested } : forbidden();
  }
  const allowed = allowedModelsForAccess(access);
  const publicIds = publicModelIds(allowed);
  const upstreamId = allowed.find((id) => publicIds.get(id) === requested) ||
    (allowed.includes(requested) ? requested : null);
  return upstreamId ? { upstreamId, publicId: publicIds.get(upstreamId) } : forbidden();
}

function refuseLimit(res, error) {
  return sendJsonError(res, 429, error.message, error.code, withRetry(error.retryAfter));
}

async function image(req, res, guest) {
  if (!canGenerate(req, res, guest, 'images')) return;
  const body = await readJson(req, res, 64 * 1024);
  if (!body) return;
  const access = resolveAccess(res, guest, body);
  if (!access) return;
  let resolved;
  let request;
  try {
    resolved = await resolveGuestImageModel(guest, access, body.model);
    request = validateImageRequest(access, body, resolved.summary);
  } catch (err) {
    return sendImageError(res, err, access, true);
  }
  const limit = limitError(guest, access);
  if (limit) return refuseLimit(res, limit);
  const reservation = reserveMessage(guest, { access, model: resolved.publicId, kind: 'image' });
  try {
    const result = await callImageUpstream(access, upstreamKey(access),
      resolved.upstreamId, request.prompt, request.size, resolved.publicId);
    reservation.settle();
    return sendJson(res, 200, { ...result, guest: guestSelfSummary(guest) });
  } catch (err) {
    reservation.refund();
    if (access === 'pro' && err && err.status) noteProFailure(err.status, 'guest');
    return sendImageError(res, err, access, true);
  }
}

async function project(req, res, guest) {
  if (!canGenerate(req, res, guest, 'projects')) return;
  const body = await readJson(req, res, MAX_PROJECT_BODY);
  if (!body) return;
  const access = resolveAccess(res, guest, body);
  if (!access) return;
  let request;
  try { request = validateProjectRequest(body); } catch (err) {
    return sendProjectError(res, err, access, true);
  }
  const model = await resolveGuestModel(res, access, request.model);
  if (!model) return;
  const summary = access === 'pro'
    ? (await refreshProCatalog(false)).models.find((m) => m.id === model.publicId)
    : guestModelSummary(model.upstreamId, access, model.publicId);
  if (summary && summary.imageGeneration === true) {
    return sendJsonError(res, 400,
      'Ce modèle génère des images. Choisis un modèle de discussion pour créer un projet.',
      'project_model_unsupported');
  }
  const limit = limitError(guest, access);
  if (limit) return refuseLimit(res, limit);
  const reservation = reserveMessage(guest, { access, model: model.publicId, kind: 'project' });
  try {
    const result = await generateProject(
      access, upstreamKey(access), model.upstreamId, model.publicId, request);
    reservation.settle();
    return sendJson(res, 200, { ...result, guest: guestSelfSummary(guest) });
  } catch (err) {
    reservation.refund();
    if (access === 'pro' && err && err.status) noteProFailure(err.status, 'guest');
    return sendProjectError(res, err, access, true);
  }
}

/* Compte les tokens annoncés par le service, ou les estime (environ
   4 caractères par token) quand il reste muet. */
function usageMeter(messages) {
  let reported = 0;
  let outputChars = 0;
  const pick = (usage, ...keys) => {
    for (const key of keys) {
      const value = Number(usage[key]);
      if (Number.isFinite(value) && value > 0) return value;
    }
    return 0;
  };
  const note = (usage) => {
    if (!usage || typeof usage !== 'object') return;
    const total = pick(usage, 'total_tokens', 'totalTokens', 'total') ||
      pick(usage, 'prompt_tokens', 'promptTokens', 'input_tokens', 'inputTokens') +
      pick(usage, 'completion_tokens', 'completionTokens', 'output_tokens', 'outputTokens');
    reported = Math.max(reported, Math.floor(total));
  };
  return {
    onPayload(payload) {
      if (!payload || typeof payload !== 'object') return;
      note(payload.usage);
      note(payload.response && payload.response.usage);
      for (const choice of Array.isArray(payload.choices) ? payload.choices : []) {
        if (!choice) continue;
        note(choice.usage);
        const delta = choice.delta || choice.message || {};
        for (const text of [delta.content, delta.reasoning_content, delta.reasoning]) {
          if (typeof text === 'string') outputChars += text.length;
        }
      }
    },
    result() {
      if (reported) return { tokens: reported, estimated: false };
      const inputChars = messages.reduce((sum, { content }) => sum + (typeof content === 'string'
        ? content.length
        : content.reduce((n, part) => n + (part.type === 'text' ? part.text.length : 1000), 0)), 0);
      return { tokens: Math.max(1, Math.ceil((inputChars + outputChars) / 4)), estimated: true };
    },
  };
}

function sendChatFailure(res, status, access, retryAfter) {
  const known = {
    400: [400, 'Demande refusée. Choisis un autre modèle.', 'upstream_bad_request'],
    401: [503, 'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.',
      'guest_access_not_configured'],
    402: [402, 'Solde ou crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.',
      'upstream_payment_required'],
    403: [403, 'Modèle indisponible. Choisis un autre modèle.', 'upstream_forbidden'],
    404: [404, 'Modèle introuvable. Choisis un autre modèle.', 'upstream_not_found'],
    413: [413, 'Conversation trop volumineuse. Commence une nouvelle conversation ou raccourcis l’image.',
      'upstream_too_large'],
    429: [429, access === 'max'
      ? 'Limite gratuite ou surcharge temporaire atteinte sur Cartel Max. Réessaie plus tard ou change de modèle.'
      : 'Limite du service atteinte pour le moment. Réessaie plus tard.', 'upstream_rate_limited'],
  };
  for (const code of [502, 503, 504]) {
    known[code] = [code, 'Service de discussion temporairement indisponible. Réessaie dans un moment.',
      'upstream_unavailable'];
  }
  const [code, message, errCode] = known[status] ||
    [502, 'Service de discussion indisponible pour le moment. Réessaie dans un moment.', 'upstream_error'];
  return sendJsonError(res, code, message, errCode, withRetry(retryAfter));
}

/* Consigne de l'administrateur placée en tête, avant toute consigne venue
   du navigateur. */
function withAdminPrompt(messages) {
  const prompt = state.policy.systemPrompt;
  if (!prompt) return messages;
  const [first, ...rest] = messages;
  if (first.role === 'system' && typeof first.content === 'string') {
    return [{ role: 'system', content: prompt + '\n\n' + first.content }, ...rest];
  }
  return [{ role: 'system', content: prompt }, ...messages];
}

async function chat(req, res, guest) {
  if (!canGenerate(req, res, guest)) return;
  const body = await readJson(req, res, MAX_CHAT_BODY);
  if (!body) return;
  const access = resolveAccess(res, guest, body);
  if (!access) return;
  const model = await resolveGuestModel(res, access, body.model);
  if (!model) return;
  const cleanMessages = validateGuestMessages(body.messages);
  if (!cleanMessages) {
    return sendJsonError(res, 400, 'Messages invalides ou trop volumineux.', 'bad_request');
  }
  const messages = withAdminPrompt(cleanMessages);
  const limit = limitError(guest, access, true);
  if (limit) return refuseLimit(res, limit);

  const ceiling = state.settings.maxOutputTokens;
  const requested = Number(body.max_tokens);
  const payload = {
    model: model.upstreamId,
    messages,
    stream: body.stream !== false,
    max_tokens: Number.isInteger(requested) && requested > 0 ? Math.min(requested, ceiling) : ceiling,
  };
  if (payload.stream) payload.stream_options = { include_usage: true };
  if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
    payload.temperature = Math.min(2, Math.max(0, body.temperature));
  }
  // Cartel Pro : effort non documenté, jamais envoyé.
  if (access !== 'pro' && ['low', 'medium', 'high'].includes(body.reasoning_effort)) {
    payload.reasoning_effort = body.reasoning_effort;
  }

  const reservation = reserveMessage(guest, { access, model: model.publicId, kind: 'chat' });
  const meter = usageMeter(messages);
  let upstreamReq = null;
  let accepted = false;
  let attempts = 0;
  let strippedRetry = false;
  const settle = () => reservation.settle(meter.result());

  const onRefused = (status, retryAfter) => {
    // Un seul réessai sans max_tokens si Pro le refuse, puis un seul réessai
    // sur erreur temporaire, toujours avant la moindre réponse envoyée.
    if (access === 'pro' && status === 400 && !strippedRetry && 'max_tokens' in payload && !res.destroyed) {
      strippedRetry = true;
      delete payload.max_tokens;
      return attempt();
    }
    if (attempts === 1 && [429, 500, 502, 503, 504].includes(status) &&
        (!retryAfter || Number(retryAfter) <= 2) && !res.destroyed) {
      return setTimeout(attempt, retryAfter ? Number(retryAfter) * 1000 : 300);
    }
    reservation.refund();
    if (access === 'pro') noteProFailure(status, 'guest');
    return sendChatFailure(res, status, access, retryAfter);
  };

  const attempt = () => {
    if (res.destroyed) return;
    attempts += 1;
    upstreamReq = requestUpstream(access, 'chat', payload, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      if (status < 200 || status >= 300) {
        const retryAfter = retryAfterHeader(upstreamRes.headers['retry-after']);
        upstreamRes.resume();
        upstreamRes.on('end', () => onRefused(status, retryAfter));
        upstreamRes.on('error', () => {
          reservation.refund();
          sendChatFailure(res, 502, access);
        });
        return;
      }
      accepted = true;
      if (access === 'pro') clearProFailure();
      relayUpstreamResponse(req, res, upstreamRes, {
        key: upstreamKey(access),
        publicId: model.publicId,
        onPayload: meter.onPayload,
        onEnd: settle,
        onError: settle,
      });
    });
    upstreamReq.on('error', (err) => {
      if (accepted) settle(); else reservation.refund();
      if (res.headersSent) { res.destroy(); return; }
      if (err && err.message === 'upstream-timeout' && !accepted) {
        sendJsonError(res, 504, 'Délai dépassé côté service. Réessaie.', 'upstream_timeout');
      } else sendChatFailure(res, 500, access);
    });
  };
  attempt();
  req.on('aborted', () => { if (upstreamReq) upstreamReq.destroy(); });
  res.on('close', () => {
    if (!res.writableEnded && upstreamReq) upstreamReq.destroy();
    if (accepted) settle(); else reservation.refund();
  });
}

/* ---------------- Table des routes ---------------- */
const ROUTES = {
  '/api/guest/me': { method: 'GET', handler: me },
  '/api/guest/login': { method: 'POST', handler: login },
  '/api/guest/logout': { method: 'POST', handler: logout },
  '/api/guest/pseudo': { method: 'POST', auth: true, handler: changePseudo },
  '/api/guest/events': { method: 'GET', auth: true, handler: events },
  '/api/guest/heartbeat': { method: 'POST', auth: true, handler: heartbeat },
  '/api/guest/request-quota': { method: 'POST', auth: true, handler: requestQuota },
  '/api/guest/models': { method: 'GET', auth: true, handler: models },
  '/api/guest/image': { method: 'POST', auth: true, handler: image },
  '/api/guest/project': { method: 'POST', auth: true, handler: project },
  '/api/guest/chat': { method: 'POST', auth: true, handler: chat },
};

async function handleGuest(req, res, pathname) {
  refreshState();
  const route = Object.hasOwn(ROUTES, pathname) ? ROUTES[pathname] : null;
  if (!route) {
    req.resume();
    return sendJsonError(res, 404, 'Introuvable.', 'not_found');
  }
  if (req.method !== route.method) {
    req.resume();
    return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: route.method });
  }
  if (route.method !== 'GET' && !sameOrigin(req)) {
    req.resume();
    return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
  }
  let guest = null;
  if (route.auth) {
    guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
  }
  return route.handler(req, res, guest);
}

module.exports = { handleGuest };
