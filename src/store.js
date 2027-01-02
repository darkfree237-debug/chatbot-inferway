'use strict';
const fs = require('fs');
const crypto = require('crypto');
const {
  ENV, GUEST_CONFIGURED, DATA_DIR, DATA_FILE, DEFAULT_MESSAGE_QUOTA,
  LEGACY_TOKENS_PER_MESSAGE,
} = require('./config');
const { DEFAULT_SETTINGS, sanitizeSettings } = require('./settings');
const { clone, todayKey } = require('./util');
const { hashGuestCode } = require('./codes');
const { migrateGuestPseudos } = require('./pseudos');

const AUDIT_MAX = 600;
const REQUESTS_MAX = 200;
const HISTORY_DAYS = 120;
const DATA_VERSION = 8;

/* Réglages ajoutés en v20. Ils vivent à part de `settings` : une ancienne
   version du serveur refuse un réglage inconnu et fermerait l'accès invité.
   Ainsi, revenir à la v19 reste possible sans réparer le fichier. */
function normalizePolicy(input) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const text = (value, max) => (typeof value === 'string' ? value.trim().slice(0, max) : '');
  const ann = source.announcement;
  const features = source.features && typeof source.features === 'object' ? source.features : {};
  return {
    announcement: ann && typeof ann === 'object' && text(ann.text, 500) ? {
      id: text(ann.id, 40) || String(Date.now()),
      text: text(ann.text, 500),
      level: ['info', 'success', 'warning'].includes(ann.level) ? ann.level : 'info',
      at: Number.isFinite(ann.at) ? ann.at : Date.now(),
    } : null,
    welcome: text(source.welcome, 300),
    systemPrompt: text(source.systemPrompt, 8000),
    quotaRequests: source.quotaRequests !== false,
    features: { images: features.images !== false, projects: features.projects !== false },
  };
}

function normalizeGuestExtras(g) {
  const daily = Number(g.dailyLimit);
  const renewal = g.renewal && typeof g.renewal === 'object' ? g.renewal : null;
  return {
    note: typeof g.note === 'string' ? g.note.slice(0, 500) : '',
    tags: Array.isArray(g.tags)
      ? [...new Set(g.tags.map((t) => String(t || '').trim().slice(0, 24)).filter(Boolean))].slice(0, 8) : [],
    dailyLimit: Number.isInteger(daily) && daily > 0 ? Math.min(daily, 10000) : null,
    accessUntil: Number.isFinite(g.accessUntil) ? g.accessUntil : null,
    renewal: renewal && ['day', 'week', 'month'].includes(renewal.every) &&
      Number.isFinite(renewal.nextAt) ? { every: renewal.every, nextAt: renewal.nextAt } : null,
  };
}

function normalizeHistory(input) {
  const out = {};
  if (!input || typeof input !== 'object' || Array.isArray(input)) return out;
  const counts = (value) => Object.fromEntries(Object.entries(
    value && typeof value === 'object' ? value : {})
    .map(([k, v]) => [k, Math.max(0, Math.floor(Number(v) || 0))]));
  for (const day of Object.keys(input).filter((d) => /^\d{4}-\d{2}-\d{2}$/.test(d))
    .sort().slice(-HISTORY_DAYS)) {
    const d = input[day] || {};
    out[day] = { ...counts({ messages: d.messages, tokens: d.tokens, images: d.images,
      projects: d.projects, errors: d.errors }),
    models: counts(d.models), access: counts(d.access), guests: counts(d.guests) };
  }
  return out;
}

function cleanList(value, max, valid) {
  return (Array.isArray(value) ? value : [])
    .filter((item) => item && typeof item === 'object' && valid(item)).slice(-max);
}

function freshState() {
  return {
    version: DATA_VERSION,
    settings: clone(DEFAULT_SETTINGS),
    guestCodeHash: null,
    guests: [],
    usage: { date: todayKey(), count: 0, tokens: 0 },
    policy: normalizePolicy(null),
    history: {},
    audit: [],
    requests: [],
    adminEpoch: 0,
  };
}

/* Accepte tout fichier de données depuis la v9 et applique les migrations.
   Lève une erreur si le contenu est inexploitable. */
function normalizeState(parsed) {
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad-state');
  const state = freshState();
  const parsedSettings = parsed.settings &&
    typeof parsed.settings === 'object' ? parsed.settings : {};
  const settingsBase = clone(DEFAULT_SETTINGS);
  // Migration v15.2 : anciennes données avec la seule liste commune.
  // Elle alimente Standard et Pro avant l'application des défauts,
  // pour ne pas écraser les modèles déjà autorisés par l'admin.
  if (parsedSettings.allowedModels !== undefined) {
    if (parsedSettings.allowedModelsStandard === undefined) {
      settingsBase.allowedModelsStandard = clone(parsedSettings.allowedModels);
    }
    if (parsedSettings.allowedModelsPro === undefined) {
      settingsBase.allowedModelsPro = clone(parsedSettings.allowedModels);
    }
  }
  state.settings = sanitizeSettings(
    Object.assign(settingsBase, parsedSettings));
  if (parsed.guestCodeHash && typeof parsed.guestCodeHash === 'object') {
    state.guestCodeHash = parsed.guestCodeHash;
  }
  if (Array.isArray(parsed.guests)) {
    state.guests = parsed.guests.filter((g) => g && typeof g === 'object' &&
      typeof g.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(g.id) &&
      Number.isFinite(g.createdAt)).map((g) => {
      const named = g.kind === 'named';
      const legacyTokenQuota = Number(g.tokenQuota);
      const legacyTokensUsed = named
        ? Math.max(0, Math.floor(Number(g.tokensUsed) || 0)) : 0;
      const totalMessages = Math.max(0, Math.floor(Number(g.totalMessages) || 0));
      // Migration v15 : le quota invité est en messages. Un ancien
      // quota tokens est converti à 1 message pour 1 000 tokens,
      // arrondi au supérieur (100 000 -> 100 messages). Sans ancien
      // quota valide, chaque invité reçoit 100 messages : jamais de
      // barre vide ni de quota à zéro. L'usage reprend le plus grand
      // entre messages déjà envoyés et usage tokens converti.
      const storedMessageQuota = Number(g.messageQuota);
      const hasMessageQuota = Number.isInteger(storedMessageQuota) &&
        storedMessageQuota > 0 && storedMessageQuota <= 1000000;
      const messageQuota = hasMessageQuota ? storedMessageQuota
        : (named && Number.isInteger(legacyTokenQuota) && legacyTokenQuota > 0
          ? Math.min(1000000, Math.max(1,
              Math.ceil(legacyTokenQuota / LEGACY_TOKENS_PER_MESSAGE)))
          : DEFAULT_MESSAGE_QUOTA);
      const storedMessagesUsed = Number(g.messagesUsed);
      const messagesUsed = Number.isInteger(storedMessagesUsed) &&
          storedMessagesUsed >= 0
        ? storedMessagesUsed
        : Math.max(totalMessages,
            named ? Math.ceil(legacyTokensUsed / LEGACY_TOKENS_PER_MESSAGE) : 0);
      const codeStatus = ['pending', 'used', 'revoked'].includes(g.codeStatus)
        ? g.codeStatus : (named ? 'revoked' : null);
      return {
        id: g.id,
        kind: named ? 'named' : 'shared',
        name: named ? String(g.name || 'Invité').slice(0, 60) : null,
        pseudo: typeof g.pseudo === 'string' && g.pseudo.trim()
          ? g.pseudo.trim().slice(0, 24) : null,
        pseudoHistory: Array.isArray(g.pseudoHistory)
          ? g.pseudoHistory.filter((h) => h && typeof h === 'object' &&
              typeof h.pseudo === 'string').slice(-20).map((h) => ({
              pseudo: h.pseudo.slice(0, 24),
              at: Number.isFinite(h.at) ? h.at : null,
              by: ['guest', 'admin', 'migration'].includes(h.by) ? h.by : 'guest',
            })) : [],
        pseudoChangedAt: Number.isFinite(g.pseudoChangedAt)
          ? g.pseudoChangedAt : null,
        // v16 : Pro par personne, défaut non autorisé. Le code commun
        // n'a jamais Pro, même si d'anciennes données disent le contraire.
        proAllowed: named && g.proAllowed === true,
        messageQuota,
        messagesUsed,
        quotaMigratedAt: hasMessageQuota
          ? (Number.isFinite(g.quotaMigratedAt) ? g.quotaMigratedAt : null)
          : Date.now(),
        // Anciens champs conservés dans les données pour retour arrière,
        // mais plus utilisés ni affichés.
        tokenQuota: named && Number.isInteger(legacyTokenQuota) && legacyTokenQuota > 0
          ? legacyTokenQuota : null,
        quotaRepairedAt: Number.isFinite(g.quotaRepairedAt) ? g.quotaRepairedAt : null,
        estimatedTokensUsed: named ? Math.max(0, Math.floor(Number(g.estimatedTokensUsed) || 0)) : 0,
        tokensUsed: legacyTokensUsed,
        codeHash: named && g.codeHash && typeof g.codeHash === 'object'
          ? g.codeHash : null,
        codeStatus,
        statusBeforeRevoke: ['pending', 'used'].includes(g.statusBeforeRevoke)
          ? g.statusBeforeRevoke : null,
        restoredAt: Number.isFinite(g.restoredAt) ? g.restoredAt : null,
        codeCreatedAt: Number.isFinite(g.codeCreatedAt) ? g.codeCreatedAt : null,
        codeUsedAt: Number.isFinite(g.codeUsedAt) ? g.codeUsedAt : null,
        revokedAt: Number.isFinite(g.revokedAt) ? g.revokedAt : null,
        activatedAt: Number.isFinite(g.activatedAt) ? g.activatedAt : null,
        sessionHash: typeof g.sessionHash === 'string' ? g.sessionHash : null,
        createdAt: g.createdAt,
        lastSeenAt: Number.isFinite(g.lastSeenAt) ? g.lastSeenAt : g.createdAt,
        expiresAt: Number.isFinite(g.expiresAt) ? g.expiresAt : null,
        usage: g.usage && typeof g.usage === 'object'
          ? { date: String(g.usage.date || todayKey()),
              count: Math.max(0, Number(g.usage.count) || 0),
              tokens: Math.max(0, Number(g.usage.tokens) || 0) }
          : { date: todayKey(), count: 0, tokens: 0 },
        totalMessages,
        ...normalizeGuestExtras(g),
      };
    });
  }
  migrateGuestPseudos(state.guests);
  state.policy = normalizePolicy(parsed.policy);
  state.history = normalizeHistory(parsed.history);
  state.audit = cleanList(parsed.audit, AUDIT_MAX, (e) => Number.isFinite(e.at) && typeof e.type === 'string');
  state.requests = cleanList(parsed.requests, REQUESTS_MAX, (r) =>
    typeof r.id === 'string' && typeof r.guestId === 'string');
  state.adminEpoch = Math.max(0, Math.floor(Number(parsed.adminEpoch) || 0));
  if (parsed.usage && typeof parsed.usage === 'object') {
    state.usage = { date: String(parsed.usage.date || todayKey()),
      count: Math.max(0, Number(parsed.usage.count) || 0),
      tokens: Math.max(0, Number(parsed.usage.tokens) || 0) };
  }
  return state;
}

function loadState() {
  try {
    if (!fs.existsSync(DATA_FILE)) return freshState();
    const raw = fs.readFileSync(DATA_FILE, 'utf8');
    const parsed = JSON.parse(raw);
    const next = normalizeState(parsed);
    // Copie de sécurité unique avant la première écriture au nouveau format.
    if (Number(parsed.version) < DATA_VERSION) {
      const backup = DATA_FILE.replace(/\.json$/, '') + '.avant-v20.json';
      try { if (!fs.existsSync(backup)) fs.writeFileSync(backup, raw, { mode: 0o600 }); } catch { /* disque en lecture seule */ }
    }
    return next;
  } catch {
    // Fichier illisible/corrompu : mode propriétaire inchangé, invité/admin
    // restent fermés jusqu'à réparation du fichier de données.
    return Object.assign(freshState(), { dataError: true });
  }
}
const state = loadState();

function persistedFields() {
  const { settings, guestCodeHash, guests, usage, policy, history, audit, requests, adminEpoch } = state;
  return { settings, guestCodeHash, guests, usage, policy, history, audit, requests, adminEpoch };
}

function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  const body = JSON.stringify({
    version: DATA_VERSION,
    ...persistedFields(),
  }) + '\n';
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
  try { fs.chmodSync(DATA_FILE, 0o600); } catch { /* système de fichiers sans chmod */ }
}
if (GUEST_CONFIGURED && !state.dataError && !state.guestCodeHash) {
  try {
    state.guestCodeHash = hashGuestCode(ENV.guestCode);
    saveState();
  } catch {
    state.dataError = true;
  }
}

function verifyPersistedGuest(guestId, expected) {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const stored = Array.isArray(parsed.guests)
      ? parsed.guests.find((g) => g && g.id === guestId) : null;
    if (!stored) return false;
    return Object.entries(expected || {}).every(([key, value]) =>
      stored[key] === value);
  } catch { return false; }
}

function guestReady() {
  return GUEST_CONFIGURED && !state.dataError && Boolean(state.guestCodeHash);
}

function ensureUsageDate() {
  const today = todayKey();
  let changed = false;
  if (state.usage.date !== today) {
    state.usage = { date: today, count: 0, tokens: 0 };
    changed = true;
  }
  for (const guest of state.guests) {
    if (guest.usage.date !== today) {
      guest.usage = { date: today, count: 0, tokens: 0 };
      changed = true;
    }
  }
  return changed;
}

/* Prochaine échéance d'un renouvellement automatique de messages. */
function nextRenewal(every, from) {
  const date = new Date(from);
  if (every === 'day') date.setUTCDate(date.getUTCDate() + 1);
  else if (every === 'week') date.setUTCDate(date.getUTCDate() + 7);
  else {
    const day = date.getUTCDate();
    date.setUTCMonth(date.getUTCMonth() + 1, 1);
    const last = new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth() + 1, 0)).getUTCDate();
    date.setUTCDate(Math.min(day, last));
  }
  return date.getTime();
}

function addAudit(type, detail) {
  state.audit.push({ at: Date.now(), type, ...(detail || {}) });
  if (state.audit.length > AUDIT_MAX) state.audit.splice(0, state.audit.length - AUDIT_MAX);
}

/* Appelé quand un accès arrive à sa date de fin, pour couper aussi les
   flux temps réel ouverts (branché par events.js). */
const hooks = { onAccessEnded: () => {} };

function pruneGuests() {
  const now = Date.now();
  let changed = false;
  state.guests = state.guests.filter((guest) => {
    if (guest.accessUntil && guest.accessUntil <= now && guest.codeStatus !== 'revoked') {
      guest.statusBeforeRevoke = guest.kind === 'named' ? guest.codeStatus : null;
      guest.codeStatus = 'revoked';
      guest.revokedAt = now;
      guest.sessionHash = null;
      guest.expiresAt = null;
      addAudit('access.ended', { guestId: guest.id, guest: guest.pseudo || guest.name });
      hooks.onAccessEnded(guest);
      changed = true;
    }
    if (guest.renewal && guest.renewal.nextAt <= now && guest.codeStatus !== 'revoked') {
      guest.messagesUsed = 0;
      while (guest.renewal.nextAt <= now) {
        guest.renewal.nextAt = nextRenewal(guest.renewal.every, guest.renewal.nextAt);
      }
      addAudit('quota.renewed', { guestId: guest.id, guest: guest.pseudo || guest.name });
      changed = true;
    }
    if (!guest.expiresAt || guest.expiresAt > now) return true;
    changed = true;
    if (guest.kind === 'named') {
      // L'invitation nommée, son quota et son historique survivent à
      // l'expiration de session ; seul l'appareil connecté est déconnecté.
      guest.sessionHash = null;
      guest.expiresAt = null;
      return true;
    }
    return false;
  });
  return changed;
}

function refreshState() {
  const dateChanged = ensureUsageDate();
  const guestsChanged = pruneGuests();
  if ((dateChanged || guestsChanged) && guestReady()) {
    // Un échec ponctuel du disque ne doit pas fermer l'accès : la valeur
    // reste en mémoire et sera réécrite au prochain enregistrement.
    try { saveState(); } catch { /* réessayé au prochain enregistrement */ }
  }
}

/* Journée en cours dans l'historique d'usage. */
function historyDay() {
  const key = todayKey();
  if (!state.history[key]) {
    state.history[key] = { messages: 0, tokens: 0, images: 0, projects: 0, errors: 0,
      models: {}, access: {}, guests: {} };
    const days = Object.keys(state.history).sort();
    for (const old of days.slice(0, Math.max(0, days.length - HISTORY_DAYS))) delete state.history[old];
  }
  return state.history[key];
}

function replaceState(next) {
  for (const key of Object.keys(persistedFields())) state[key] = next[key];
  delete state.dataError;
}

module.exports = {
  state, saveState, normalizeState, normalizePolicy, normalizeGuestExtras, persistedFields,
  replaceState, verifyPersistedGuest, guestReady, ensureUsageDate, refreshState,
  nextRenewal, addAudit, historyDay, hooks,
};
