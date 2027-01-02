'use strict';
const runtime = require('./runtime');
const { STANDARD_BY_UPSTREAM_ID, publicModelId, MAX_BY_UPSTREAM_ID, MAX_BY_PUBLIC_ID } = require('./catalog');
const { clone, todayKey } = require('./util');
const { state, refreshState, hooks } = require('./store');
const {
  occupiedGuestCount, guestMessageQuota, guestMessagesUsed,
  guestMessagesRemaining, guestMessageQuotaRemainingPercent, guestNeedsPseudo,
} = require('./guests');
const { configBooleans, accessDiagnostics, guestSessionPayload } = require('./access');

const adminEventClients = new Set();
const guestEventClients = new Map(); // guestId -> Set<res>
let lastAdminStatsSignature = '';
let adminNotifyTimer = null;

function guestSummary(guest) {
  const now = Date.now();
  const remaining = guestMessagesRemaining(guest);
  return {
    id: guest.id,
    shortId: guest.id.slice(0, 8),
    kind: guest.kind || 'shared',
    name: guest.kind === 'named' ? guest.name : null,
    pseudo: guest.pseudo || null,
    needsPseudo: guestNeedsPseudo(guest),
    pseudoHistory: Array.isArray(guest.pseudoHistory) ? guest.pseudoHistory : [],
    pseudoChangedAt: guest.pseudoChangedAt || null,
    proAllowed: guest.kind === 'named' && guest.proAllowed === true,
    codeStatus: guest.codeStatus || null,
    codeCreatedAt: guest.codeCreatedAt || null,
    codeUsedAt: guest.codeUsedAt || null,
    revokedAt: guest.revokedAt || null,
    restoredAt: guest.restoredAt || null,
    activatedAt: guest.activatedAt || null,
    messageQuota: guestMessageQuota(guest),
    messagesUsed: guestMessagesUsed(guest),
    messagesRemaining: remaining,
    messageQuotaRemainingPercent: guestMessageQuotaRemainingPercent(guest),
    hasSession: Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > now),
    createdAt: guest.createdAt,
    lastSeenAt: guest.lastSeenAt,
    expiresAt: guest.expiresAt,
    online: Boolean(guest.sessionHash) && now - guest.lastSeenAt < 45000,
    messagesToday: guest.usage.date === todayKey() ? guest.usage.count : 0,
    totalMessages: guest.totalMessages,
    generating: runtime.activeGuestGenerations.has(guest.id),
    tokensUsed: guest.tokensUsed || 0,
    note: guest.note || '',
    tags: guest.tags || [],
    dailyLimit: guest.dailyLimit || null,
    accessUntil: guest.accessUntil || null,
    renewal: guest.renewal || null,
  };
}

function statsPayload() {
  refreshState();
  const statusRank = (g) => g.codeStatus === 'revoked' ? 3
    : (g.kind === 'named' && g.codeStatus === 'pending' ? 1 : 0);
  const guests = state.guests.map(guestSummary).sort((a, b) =>
    statusRank(a) - statusRank(b) ||
    String(a.pseudo || a.name || a.shortId).localeCompare(String(b.pseudo || b.name || b.shortId), 'fr') ||
    a.createdAt - b.createdAt);
  return {
    now: Date.now(),
    online: guests.filter((g) => g.online).length,
    activeGenerations: runtime.activeGenerations,
    registeredGuests: occupiedGuestCount(),
    totalGuestRecords: guests.length,
    maxGuests: state.settings.maxGuests,
    messagesToday: state.usage.date === todayKey() ? state.usage.count : 0,
    namedGuests: guests.filter((g) => g.kind === 'named').length,
    pendingGuests: guests.filter((g) => g.codeStatus === 'pending').length,
    revokedGuests: guests.filter((g) => g.codeStatus === 'revoked').length,
    proGuests: guests.filter((g) => g.proAllowed && g.codeStatus !== 'revoked').length,
    totalMessageQuota: guests.reduce((sum, g) => sum + (g.messageQuota || 0), 0),
    totalMessagesUsed: guests.reduce((sum, g) => sum + (g.messagesUsed || 0), 0),
    totalMessagesRemaining: guests.reduce((sum, g) => sum + (g.messagesRemaining || 0), 0),
    settings: Object.assign(clone(state.settings), {
      allowedModels: state.settings.allowedModelsStandard.map((id) =>
        STANDARD_BY_UPSTREAM_ID.has(id) ? publicModelId(id) : id),
      allowedModelsStandard: state.settings.allowedModelsStandard.map((id) =>
        STANDARD_BY_UPSTREAM_ID.has(id) ? publicModelId(id) : id),
      allowedModelsPro: state.settings.allowedModelsPro.slice(),
      allowedModelsMax: state.settings.allowedModelsMax.map((id) =>
        MAX_BY_UPSTREAM_ID.has(id)
          ? [...MAX_BY_PUBLIC_ID.entries()].find(([, up]) => up === id)[0]
          : id),
    }),
    guests,
    policy: clone(state.policy),
    requests: state.requests.filter((r) => r.status === 'pending')
      .map((r) => ({ id: r.id, guestId: r.guestId, at: r.at, text: r.text })),
    tokensToday: state.usage.date === todayKey() ? state.usage.tokens || 0 : 0,
    config: configBooleans(),
    accessDiagnostics: accessDiagnostics(),
  };
}

function notifyAdmin(force) {
  if (!adminEventClients.size) return;
  const stats = statsPayload();
  // Signature sans l'horloge : on ne renvoie pas tout le dashboard toutes
  // les quelques secondes si rien n'a changé. C'était une cause directe
  // des bugs d'actualisation (cartes reconstruites, focus perdu).
  const signatureSource = Object.assign({}, stats);
  delete signatureSource.now;
  const signature = JSON.stringify(signatureSource);
  if (!force && signature === lastAdminStatsSignature) return;
  lastAdminStatsSignature = signature;
  const payload = 'event: stats\ndata: ' + JSON.stringify(stats) + '\n\n';
  for (const client of adminEventClients) {
    try { client.write(payload); } catch { adminEventClients.delete(client); }
  }
}

function scheduleAdminNotify() {
  if (adminNotifyTimer) return;
  adminNotifyTimer = setTimeout(() => {
    adminNotifyTimer = null;
    notifyAdmin();
  }, 120);
  if (adminNotifyTimer.unref) adminNotifyTimer.unref();
}

function guestEventPayload(guest) {
  return guestSessionPayload(guest);
}

function notifyGuest(guest, eventName) {
  if (!guest) return;
  const clients = guestEventClients.get(guest.id);
  if (!clients || !clients.size) return;
  const payload = 'event: ' + (eventName || 'guest') + '\ndata: ' +
    JSON.stringify(guestEventPayload(guest)) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); } catch { clients.delete(client); }
  }
}

function notifyAllGuests(eventName) {
  for (const guest of state.guests) notifyGuest(guest, eventName);
}

function closeGuestEvents(guestId, eventName) {
  const clients = guestEventClients.get(guestId);
  if (!clients) return;
  const payload = 'event: ' + (eventName || 'revoked') + '\ndata: ' +
    JSON.stringify({ authenticated: false, available: false }) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); client.end(); } catch { /* déjà fermé */ }
  }
  guestEventClients.delete(guestId);
}
// Ping SSE léger + contrôle d'expiration de présence, sans reconstruire
// l'interface si les statistiques n'ont pas réellement changé.
setInterval(() => {
  for (const client of adminEventClients) {
    try { client.write(': ping\n\n'); } catch { adminEventClients.delete(client); }
  }
  for (const clients of guestEventClients.values()) {
    for (const client of clients) {
      try { client.write(': ping\n\n'); } catch { clients.delete(client); }
    }
  }
  if (adminEventClients.size) notifyAdmin();
}, 10000).unref();

hooks.onAccessEnded = (guest) => closeGuestEvents(guest.id, 'revoked');

module.exports = {
  adminEventClients, guestEventClients, lastAdminStatsSignature,
  adminNotifyTimer, guestSummary, statsPayload, notifyAdmin,
  scheduleAdminNotify, guestEventPayload, notifyGuest, notifyAllGuests,
  closeGuestEvents,
};
