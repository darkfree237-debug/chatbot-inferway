'use strict';
const { sendJsonError, sendJson, readBody, rateLimited, sameOrigin } = require('../http');
const {
  STANDARD_CATALOG, MAX_CATALOG, publicModelSummary, rememberModelMappings,
  resolvePublicModel,
} = require('../catalog');
const {
  noteProFailure, clearProFailure, retryAfterHeader, sendNeutralUpstreamError,
  relayUpstreamResponse, requestUpstreamWithKey, fetchUpstreamModelsRaw,
  upstreamKey,
} = require('../upstream');
const { adminFromRequest } = require('../session');
const { sanitizeOwnerPayload } = require('../messages');
const {
  resolveOwnerImageModel, validateImageRequest, callImageUpstream,
  sendImageError,
} = require('../images');
const {
  projectError, validateProjectRequest, generateProject, sendProjectError,
} = require('../projects');

// Endpoints amont fixes, jamais construits depuis l'entrée utilisateur :
// voir upstreamUrl() plus bas, seul endroit qui connaît les domaines.
const PROXY_MAX_BODY = 2 * 1024 * 1024; // aligné sur la limite documentée : 2 Mo
/* ---------------- Génération d'image v17 ----------------
   Même origine uniquement. Le navigateur ne reçoit jamais l'URL amont :
   l'image revient en data URL après validation du type et de la taille.
   Standard et Pro ont un endpoint image documenté. Max reste fermé tant
   que ses modèles image sont « coming soon » sans endpoint documenté. */
let activeOwnerImages = 0;
let activeOwnerProjects = 0;

async function handleProxy(req, res, kind) {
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
  // Sans clé jointe, l'administrateur connecté utilise les clés du serveur.
  const useServerKeys = !auth && adminFromRequest(req);
  if (!match && !useServerKeys) {
    req.resume();
    return sendJsonError(res, 401, 'Clé API manquante ou mal formée.', 'missing_key');
  }
  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  if (!ctype.startsWith('application/json')) {
    req.resume();
    return sendJsonError(res, 400, 'Corps JSON requis.', 'bad_request');
  }
  let body;
  try {
    body = await readBody(req, PROXY_MAX_BODY);
  } catch (err) {
    if (err && err.code === 'too-big') {
      return sendJsonError(res, 413, 'Requête trop volumineuse (limite 2 Mo).', 'too_large');
    }
    return sendJsonError(res, 400, 'Requête illisible.', 'bad_request');
  }
  let payload;
  try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {
    return sendJsonError(res, 400, 'JSON invalide.', 'bad_request');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJsonError(res, 400, 'Requête invalide.', 'bad_request');
  }
  // Accès neutre uniquement ; absent = compatibilité ancien client (Pro).
  const access = payload.access == null ? 'pro' : payload.access;
  if (access !== 'standard' && access !== 'pro' && access !== 'max') {
    return sendJsonError(res, 400, 'Accès invalide.', 'bad_request');
  }

  const key = match ? match[1] : upstreamKey(access);
  if (!key) {
    return sendJsonError(res, 401, 'Aucune clé enregistrée sur le serveur pour cet accès.', 'missing_key');
  }

  if (kind === 'models') {
    let rawModels;
    try {
      rawModels = await fetchUpstreamModelsRaw(access, key);
    } catch (err) {
      const status = err && err.status ? err.status : 502;
      // Repli catalogue serveur (Standard ou Max) uniquement sur
      // indisponibilité amont, jamais sur clé refusée : un visiteur sans
      // clé valide ne reçoit pas le catalogue.
      const fallbackCatalog = access === 'standard' ? STANDARD_CATALOG
        : (access === 'max' ? MAX_CATALOG : null);
      if (fallbackCatalog && ![400, 401, 402, 403, 404, 429].includes(status)) {
        const ids = rememberModelMappings(access, key,
          fallbackCatalog.map((m) => m.id));
        return sendJson(res, 200, {
          data: fallbackCatalog.map((m) => publicModelSummary(m, access, ids.get(m.id))),
          source: 'fallback',
        });
      }
      return sendNeutralUpstreamError(res, status, err && err.retryAfter, access);
    }
    const upstreamIds = rawModels
      .map((m) => m && typeof m.id === 'string' ? m.id : '')
      .filter(Boolean);
    const ids = rememberModelMappings(access, key, upstreamIds);
    const seen = new Set();
    const data = [];
    for (const raw of rawModels) {
      if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
      seen.add(raw.id);
      data.push(publicModelSummary(raw, access, ids.get(raw.id)));
    }
    return sendJson(res, 200, { data, source: 'live' });
  }

  if (kind === 'image') {
    try {
      const resolved = await resolveOwnerImageModel(access, key, payload.model);
      const request = validateImageRequest(access, payload, resolved.summary);
      if (activeOwnerImages >= 5) {
        return sendJsonError(res, 429,
          'Trop de générations d’image en cours. Réessaie dans un moment.',
          'image_concurrency_limit', { 'Retry-After': '15' });
      }
      activeOwnerImages += 1;
      try {
        const result = await callImageUpstream(access, key,
          resolved.upstreamId, request.prompt, request.size, resolved.publicId);
        return sendJson(res, 200, result);
      } finally {
        activeOwnerImages = Math.max(0, activeOwnerImages - 1);
      }
    } catch (err) {
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'owner');
      return sendImageError(res, err, access, false);
    }
  }

  if (kind === 'project') {
    try {
      const request = validateProjectRequest(payload);
      const publicId = request.model;
      let upstreamModel = resolvePublicModel(access, key, publicId);
      let summary = null;
      if (!upstreamModel) {
        const rawModels = await fetchUpstreamModelsRaw(access, key);
        const ids = rememberModelMappings(access, key,
          rawModels.map((m) => m && typeof m.id === 'string' ? m.id : '').filter(Boolean));
        upstreamModel = resolvePublicModel(access, key, publicId);
        const raw = rawModels.find((m) => ids.get(m.id) === publicId);
        if (raw) summary = publicModelSummary(raw, access, publicId);
      } else {
        summary = publicModelSummary(upstreamModel, access, publicId);
      }
      if (!upstreamModel) {
        throw projectError(400,
          'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
          'unknown_model');
      }
      if (summary && summary.imageGeneration === true) {
        throw projectError(400,
          'Ce modèle génère des images. Choisis un modèle de discussion pour créer un projet.',
          'project_model_unsupported');
      }
      if (activeOwnerProjects >= 3) {
        throw projectError(429,
          'Trop de projets en cours. Réessaie dans un moment.',
          'project_concurrency_limit', '15');
      }
      activeOwnerProjects += 1;
      try {
        const result = await generateProject(access, key, upstreamModel, publicId, request);
        return sendJson(res, 200, result);
      } finally {
        activeOwnerProjects = Math.max(0, activeOwnerProjects - 1);
      }
    } catch (err) {
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'owner');
      return sendProjectError(res, err, access, false);
    }
  }

  // Chat : identifiant public résolu côté serveur, jamais relayé tel quel.
  if (typeof payload.model !== 'string' || !payload.model.trim() ||
      payload.model.length > 200 ||
      !Array.isArray(payload.messages) ||
      payload.messages.length < 1) {
    return sendJsonError(res, 400, 'Requête invalide : modèle et messages requis.', 'bad_request');
  }
  const publicId = payload.model.trim();
  let upstreamModel = resolvePublicModel(access, key, publicId);
  if (!upstreamModel) {
    // Conversation existante ou serveur redémarré : on reconstruit le
    // mapping depuis la liste du compte, avec la clé du propriétaire.
    try {
      const rawModels = await fetchUpstreamModelsRaw(access, key);
      rememberModelMappings(access, key,
        rawModels.map((m) => m && typeof m.id === 'string' ? m.id : '').filter(Boolean));
      upstreamModel = resolvePublicModel(access, key, publicId);
    } catch (err) {
      return sendNeutralUpstreamError(res, err && err.status ? err.status : 502,
        err && err.retryAfter, access);
    }
  }
  if (!upstreamModel) {
    return sendJsonError(res, 400,
      'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
      'unknown_model');
  }
  const cleanPayload = sanitizeOwnerPayload(payload, upstreamModel, access);
  if (!cleanPayload) {
    return sendJsonError(res, 400, 'Messages invalides ou trop volumineux.', 'bad_request');
  }
  let upstreamReq = null;
  const sendOwnerAttempt = (attemptPayload, strippedRetryDone, transientRetryDone) => {
    upstreamReq = requestUpstreamWithKey(access, 'chat', key, attemptPayload,
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          const retryAfter = upstreamRes.headers['retry-after'];
          upstreamRes.resume();
          upstreamRes.on('end', () => {
            // Retry unique avant génération : si un modèle Pro refuse
            // max_tokens en 400, on réessaie sans ce seul paramètre
            // optionnel. Aucun contenu n'a été reçu ni affiché.
            if (access === 'pro' && status === 400 && !strippedRetryDone &&
                Object.prototype.hasOwnProperty.call(attemptPayload, 'max_tokens') &&
                !res.destroyed) {
              const stripped = Object.assign({}, attemptPayload);
              delete stripped.max_tokens;
              sendOwnerAttempt(stripped, true, transientRetryDone);
              return;
            }
            // Retry unique documenté avant génération : erreurs
            // temporaires seulement, Retry-After court honoré.
            const retrySeconds = Number(retryAfterHeader(retryAfter) || 0);
            if (access === 'pro' && !transientRetryDone &&
                [429, 500, 502, 503, 504].includes(status) &&
                retrySeconds <= 2 && !res.destroyed) {
              setTimeout(() => sendOwnerAttempt(attemptPayload,
                strippedRetryDone, true), retrySeconds ? retrySeconds * 1000 : 300);
              return;
            }
            if (access === 'pro') noteProFailure(status, 'owner');
            sendNeutralUpstreamError(res, status, retryAfter, access);
          });
          upstreamRes.on('error', () => {
            if (access === 'pro') noteProFailure(502, 'owner');
            sendNeutralUpstreamError(res, 502, null, access);
          });
          return;
        }
        if (access === 'pro') clearProFailure();
        relayUpstreamResponse(req, res, upstreamRes, { key, publicId });
      });
    upstreamReq.on('error', (err) => {
      if (res.headersSent) { res.destroy(); return; }
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      if (access === 'pro') noteProFailure(status, 'owner');
      sendNeutralUpstreamError(res, status, null, access);
    });
  };
  sendOwnerAttempt(cleanPayload, false, false);
  req.on('aborted', () => { if (upstreamReq) upstreamReq.destroy(); });
  res.on('close', () => {
    if (!res.writableEnded && upstreamReq) upstreamReq.destroy();
  });
}

module.exports = {
  PROXY_MAX_BODY, activeOwnerImages, activeOwnerProjects, handleProxy,
};
