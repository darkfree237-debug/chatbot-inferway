'use strict';
const runtime = require('./runtime');
const { ENV, ADMIN_CONFIGURED } = require('./config');
const {
  publicModelIds, accessLabel, guestModelSummary, rememberModelMappings,
} = require('./catalog');
const {
  noteProFailure, clearProFailure, upstreamKey, fetchUpstreamModelsRaw,
} = require('./upstream');
const { todayKey } = require('./util');
const { state, guestReady } = require('./store');
const {
  guestMessageQuota, guestMessagesUsed, guestMessagesRemaining,
  guestMessageQuotaRemainingPercent, guestNeedsPseudo, guestDailyLimit,
} = require('./guests');

function configBooleans() {
  return {
    guestConfigured: guestReady(),
    adminConfigured: ADMIN_CONFIGURED && !state.dataError,
    standardKeyPresent: Boolean(ENV.standardKey),
    proKeyPresent: Boolean(ENV.proKey),
    proKeyFormat: !ENV.proKey ? 'absent'
      : (/^sk-[A-Za-z0-9_-]{8,}$/.test(ENV.proKey) ? 'expected' : 'unexpected'),
    maxKeyPresent: Boolean(ENV.maxKey),
    dataReady: !state.dataError,
  };
}
// Vue invité minimisée : uniquement ce qui concerne cet invité. Aucune
// limite globale, aucune configuration serveur, aucun réglage des autres.
function guestSelfSummary(guest) {
  if (!guest) return null;
  const named = guest.kind === 'named';
  return {
    kind: named ? 'named' : 'shared',
    name: named ? guest.name : null,
    pseudo: guest.pseudo || null,
    needsPseudo: guestNeedsPseudo(guest),
    pseudoCanChangeAt: guest.pseudo && guest.pseudoChangedAt
      ? guest.pseudoChangedAt + 30 * 24 * 60 * 60 * 1000 : null,
    proAllowed: named && guest.proAllowed === true,
    messageQuota: guestMessageQuota(guest),
    messagesUsed: guestMessagesUsed(guest),
    messagesRemaining: guestMessagesRemaining(guest),
    messageQuotaRemainingPercent: guestMessageQuotaRemainingPercent(guest),
    dailyLimit: guestDailyLimit(guest),
    renewsAt: guest.renewal ? guest.renewal.nextAt : null,
    accessUntil: guest.accessUntil || null,
    requestPending: state.requests.some((r) => r.guestId === guest.id && r.status === 'pending'),
    messagesToday: guest.usage.date === todayKey() ? guest.usage.count : 0,
  };
}

function allowedModelsForAccess(access) {
  if (access === 'max') return state.settings.allowedModelsMax;
  if (access === 'pro') return state.settings.allowedModelsPro;
  return state.settings.allowedModelsStandard;
}
// Dernier contrôle de la liste amont par accès, pour le diagnostic admin
// uniquement. Jamais renvoyé aux invités, aucun nom de fournisseur.
const lastAccessChecks = {};
/* Catalogue Pro v16 : aucun catalogue inventé ni liste manuelle. Tous les
   modèles activés pour la clé serveur sont lus en direct côté serveur,
   mis en cache brièvement pour les payloads de session, et ne sont servis
   qu'aux invités nommés autorisés individuellement. */
const PRO_CATALOG_TTL_MS = 5 * 60 * 1000;
runtime.proCatalogCache = {
  models: [], checkedAt: 0, upstreamStatus: null, state: 'unchecked',
};
let proCatalogRefreshPromise = null;

function guestProPersonAllowed(guest) {
  return Boolean(guest && guest.kind === 'named' && guest.proAllowed === true);
}

function guestProAllowed(guest) {
  return Boolean(guestProPersonAllowed(guest) &&
    state.settings.allowedAccess.pro && ENV.proKey);
}

function guestProReady(guest) {
  return guestProAllowed(guest) && runtime.proCatalogCache.models.length > 0;
}

async function refreshProCatalog(force) {
  if (!ENV.proKey) {
    runtime.proCatalogCache = { models: [], checkedAt: Date.now(),
      upstreamStatus: null, state: 'absent' };
    return runtime.proCatalogCache;
  }
  if (!force && runtime.proCatalogCache.state === 'ok' &&
      Date.now() - runtime.proCatalogCache.checkedAt < PRO_CATALOG_TTL_MS) {
    return runtime.proCatalogCache;
  }
  // Échec récent : on ne martèle pas l'amont à chaque heartbeat, mais
  // l'état d'indisponibilité reste transmis à l'invité autorisé.
  if (!force && runtime.proCatalogCache.state === 'fallback' &&
      Date.now() - runtime.proCatalogCache.checkedAt < 60 * 1000) {
    return runtime.proCatalogCache;
  }
  if (proCatalogRefreshPromise) return proCatalogRefreshPromise;
  proCatalogRefreshPromise = (async () => {
    try {
      const rawModels = await fetchUpstreamModelsRaw('pro', ENV.proKey);
      const seen = new Set();
      const unique = [];
      for (const raw of rawModels) {
        if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue;
        seen.add(raw.id);
        unique.push(raw);
      }
      const ids = rememberModelMappings('pro', ENV.proKey,
        unique.map((m) => m.id));
      const models = unique.map((raw) => Object.assign(
        guestModelSummary(raw, 'pro', ids.get(raw.id)), { access: 'pro' }));
      runtime.proCatalogCache = { models, checkedAt: Date.now(),
        upstreamStatus: 200, state: 'ok' };
      clearProFailure();
      lastAccessChecks.pro = { state: 'ok', upstreamStatus: 200,
        authorizedCount: models.length, matchedCount: models.length,
        checkedAt: runtime.proCatalogCache.checkedAt };
    } catch (err) {
      const status = err && err.status ? err.status : 502;
      // Aucun modèle inventé : on garde seulement le dernier catalogue
      // réellement lu, s'il existe, et l'échec reste visible côté admin.
      runtime.proCatalogCache = { models: runtime.proCatalogCache.models,
        checkedAt: Date.now(), upstreamStatus: status, state: 'fallback' };
      noteProFailure(status, 'models');
      lastAccessChecks.pro = { state: 'fallback', upstreamStatus: status,
        authorizedCount: runtime.proCatalogCache.models.length,
        matchedCount: 0, checkedAt: runtime.proCatalogCache.checkedAt };
    }
    return runtime.proCatalogCache;
  })();
  try { return await proCatalogRefreshPromise; }
  finally { proCatalogRefreshPromise = null; }
}

function accessDiagnostics() {
  return ['standard', 'pro', 'max'].map((access) => {
    const label = accessLabel(access);
    const authorized = Boolean(state.settings.allowedAccess[access]);
    const keyPresent = Boolean(upstreamKey(access));
    const models = access === 'pro'
      ? runtime.proCatalogCache.models : (allowedModelsForAccess(access) || []);
    const check = lastAccessChecks[access] || null;
    const proAuthorizedGuests = access === 'pro'
      ? state.guests.filter((g) => g.kind === 'named' &&
          g.proAllowed === true && g.codeStatus !== 'revoked').length
      : null;
    let visible = false;
    let message;
    if (access === 'pro' && authorized && keyPresent) {
      if (runtime.proCatalogCache.state === 'ok' && models.length) {
        visible = true;
        message = label + ' : ' + models.length + ' modèles, ' +
          proAuthorizedGuests + ' personne' +
          (proAuthorizedGuests > 1 ? 's autorisées.' : ' autorisée.');
      } else if (runtime.proCatalogCache.state === 'fallback') {
        visible = true;
        message = label + ' : indisponible (code ' +
          runtime.proCatalogCache.upstreamStatus + '), ' + proAuthorizedGuests +
          ' personne' + (proAuthorizedGuests > 1 ? 's autorisées.' : ' autorisée.');
      } else {
        visible = true;
        message = label + ' : clique « Tester Cartel Pro ».';
      }
      if (ENV.proKey && !/^sk-[A-Za-z0-9_-]{8,}$/.test(ENV.proKey)) {
        message += ' Format de clé inattendu.';
      }
      if (runtime.lastProFailure) {
        message += ' Dernier échec Pro : code ' + runtime.lastProFailure.status +
          ' (' + runtime.lastProFailure.code + ').';
      }
    } else if (!authorized) {
      message = label + ' : désactivé pour les invités.';
      visible = access === 'pro' && proAuthorizedGuests > 0;
    } else if (!keyPresent) {
      message = access === 'pro'
        ? label + ' : clé absente. Ajoute-la dans Altare puis redéploie.'
        : label + ' : clé absente.';
      visible = access === 'pro' && proAuthorizedGuests > 0;
    } else if (!models.length) {
      message = label + ' : aucun modèle.';
    } else {
      visible = true;
      message = label + ' : ' + models.length +
        (models.length > 1 ? ' modèles.' : ' modèle.');
      if (check && check.state === 'fallback') {
        message += ' Indisponible (code ' + check.upstreamStatus + ').';
      } else if (check && check.state === 'different') {
        message += ' Certains modèles sont indisponibles.';
      }
    }
    return {
      access, label, authorized, keyPresent,
      modelsCount: models.length, visible, message,
      ready: access === 'pro'
        ? Boolean(authorized && keyPresent && models.length) : visible,
      catalogState: access === 'pro' ? runtime.proCatalogCache.state : null,
      upstreamStatus: access === 'pro' ? runtime.proCatalogCache.upstreamStatus : null,
      proAuthorizedGuests,
      keyFormat: access === 'pro' ? configBooleans().proKeyFormat : null,
      lastCheck: check,
      lastFailure: access === 'pro' ? runtime.lastProFailure : null,
    };
  });
}

function authorizedGuestModels(guest) {
  const models = [];
  for (const access of ['standard', 'max']) {
    if (!state.settings.allowedAccess[access] || !upstreamKey(access)) continue;
    const allowed = [...new Set(allowedModelsForAccess(access))];
    const ids = publicModelIds(allowed);
    for (const upstreamId of allowed) {
      models.push(Object.assign(
        guestModelSummary(upstreamId, access, ids.get(upstreamId)), { access }));
    }
  }
  // Pro : tous les modèles du catalogue lu en direct, uniquement pour
  // cette personne si elle est autorisée individuellement.
  if (guestProAllowed(guest)) {
    for (const model of runtime.proCatalogCache.models) models.push(Object.assign({}, model));
  }
  return models;
}
/* État d'accès transmis à cet invité uniquement (v17.1). Une personne
   nommée autorisée Pro voit toujours l'onglet Pro : prêt avec ses
   modèles, ou indisponible temporairement en mots simples si le serveur
   est incomplet (clé absente, accès global coupé, catalogue en échec).
   Aucun détail de configuration ne part vers l'invité ; le diagnostic
   précis reste au dashboard. Non autorisé et code commun : rien. */
function guestAccessState(guest) {
  const models = authorizedGuestModels(guest);
  const count = (access) => models.filter((m) => m.access === access).length;
  const proPerson = guestProPersonAllowed(guest);
  const proModels = guestProAllowed(guest) ? count('pro') : 0;
  const proReady = proModels > 0 && runtime.proCatalogCache.state === 'ok';
  const proDegraded = proModels > 0 && runtime.proCatalogCache.state !== 'ok';
  return {
    standard: { available: count('standard') > 0, modelsCount: count('standard') },
    pro: {
      authorized: proPerson,
      available: proModels > 0,
      state: !proPerson ? 'not_authorized'
        : (proReady ? 'ready' : (proDegraded ? 'degraded' : 'unavailable')),
      modelsCount: proModels,
      message: proPerson && !proReady
        ? 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.'
        : '',
    },
    max: { available: count('max') > 0, modelsCount: count('max') },
  };
}

async function ensureGuestProCatalog(guest) {
  if (guestProAllowed(guest)) await refreshProCatalog(false);
}

function guestSessionPayload(guest) {
  if (!guest) {
    return {
      authenticated: false,
      available: Boolean(guestReady() && state.settings.guestEnabled),
    };
  }
  return {
    authenticated: true,
    available: Boolean(state.settings.guestEnabled),
    guest: guestSelfSummary(guest),
    models: authorizedGuestModels(guest),
    accesses: guestAccessState(guest),
    policy: {
      announcement: state.policy.announcement,
      welcome: state.policy.welcome,
      quotaRequests: state.policy.quotaRequests,
      features: state.policy.features,
    },
  };
}

module.exports = {
  configBooleans, guestSelfSummary, allowedModelsForAccess, lastAccessChecks,
  PRO_CATALOG_TTL_MS, proCatalogRefreshPromise, guestProPersonAllowed,
  guestProAllowed, guestProReady, refreshProCatalog, accessDiagnostics,
  authorizedGuestModels, guestAccessState, ensureGuestProCatalog,
  guestSessionPayload,
};
