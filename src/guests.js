'use strict';
const { todayKey } = require('./util');
const crypto = require('crypto');
const { DEFAULT_MESSAGE_QUOTA, LEGACY_TOKENS_PER_MESSAGE } = require('./config');
const { containsBrand } = require('./catalog');
const { normalizePseudoKey, validatePseudo } = require('./pseudos');
const { state } = require('./store');

function guestOccupiesPlace(guest) {
  return guest.kind === 'named'
    ? guest.codeStatus !== 'revoked'
    : Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > Date.now());
}

function occupiedGuestCount() {
  return state.guests.filter(guestOccupiesPlace).length;
}

function guestMessageQuota(guest) {
  const quota = Number(guest && guest.messageQuota);
  return Number.isInteger(quota) && quota > 0 ? quota : DEFAULT_MESSAGE_QUOTA;
}

function guestMessagesUsed(guest) {
  const used = Number(guest && guest.messagesUsed);
  return Number.isInteger(used) && used >= 0 ? used : 0;
}

function guestDailyLimit(guest) {
  return guest.dailyLimit || state.settings.dailyPerGuest;
}

function guestMessagesRemaining(guest) {
  if (!guest) return 0;
  return Math.max(0, guestMessageQuota(guest) - guestMessagesUsed(guest));
}

function guestMessageQuotaRemainingPercent(guest) {
  const quota = guestMessageQuota(guest);
  return Math.min(100, Math.round((guestMessagesRemaining(guest) / quota) * 1000) / 10);
}

/* Modèle unique d'un invité, nommé ou connecté par code commun. */
function newGuest(fields) {
  const now = Date.now();
  return {
    id: '', kind: 'named', name: null, pseudo: null, pseudoHistory: [], pseudoChangedAt: null,
    proAllowed: false, messageQuota: DEFAULT_MESSAGE_QUOTA, messagesUsed: 0,
    quotaMigratedAt: null, tokenQuota: null, quotaRepairedAt: null,
    tokensUsed: 0, estimatedTokensUsed: 0,
    codeHash: null, codeStatus: null, codeCreatedAt: null, codeUsedAt: null,
    revokedAt: null, statusBeforeRevoke: null, restoredAt: null, activatedAt: null,
    sessionHash: null, createdAt: now, lastSeenAt: now, expiresAt: null,
    usage: { date: todayKey(), count: 0, tokens: 0 }, totalMessages: 0,
    note: '', tags: [], dailyLimit: null, accessUntil: null, renewal: null,
    ...fields,
  };
}

function validateGuestName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 60 || containsBrand(name)) {
    throw new Error('Le nom de l’invité doit contenir entre 1 et 60 caractères.');
  }
  return name;
}

function pseudoTaken(pseudo, exceptGuestId) {
  const key = normalizePseudoKey(pseudo);
  return state.guests.some((guest) => guest.id !== exceptGuestId &&
    guest.pseudo && normalizePseudoKey(guest.pseudo) === key);
}

function pseudoSuggestions(pseudo) {
  const base = String(pseudo || 'invite').replace(/[._-]+$/g, '').slice(0, 20) || 'invite';
  const out = [];
  for (let n = 2; out.length < 3 && n < 100; n += 1) {
    const candidate = base + n;
    try {
      const valid = validatePseudo(candidate);
      if (!pseudoTaken(valid, null)) out.push(valid);
    } catch { /* suggestion suivante */ }
  }
  return out;
}

function setGuestPseudo(guest, pseudo, by) {
  const previous = guest.pseudo || null;
  guest.pseudo = pseudo;
  guest.pseudoChangedAt = by === 'migration' ? null : Date.now();
  if (!Array.isArray(guest.pseudoHistory)) guest.pseudoHistory = [];
  if (previous !== pseudo) {
    guest.pseudoHistory.push({ pseudo, at: Date.now(), by });
    guest.pseudoHistory = guest.pseudoHistory.slice(-20);
  }
}

function guestNeedsPseudo(guest) {
  return Boolean(guest && !guest.pseudo);
}

function validateMessageQuota(value, legacyTokenQuota) {
  if (value == null && legacyTokenQuota != null) {
    const legacy = Number(legacyTokenQuota);
    if (Number.isInteger(legacy) && legacy > 0) {
      return Math.min(1000000, Math.max(1,
        Math.ceil(legacy / LEGACY_TOKENS_PER_MESSAGE)));
    }
  }
  const quota = Number(value);
  if (!Number.isInteger(quota) || quota < 1 || quota > 1000000) {
    throw new Error('Le nombre de messages doit être un entier entre 1 et 1 000 000.');
  }
  return quota;
}

function generateInvitationCode(guest) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  const raw = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
  const groups = raw.match(/.{1,4}/g).join('-');
  return 'CARTEL-' + guest.id.slice(0, 8).toUpperCase() + '-' + groups;
}

function namedGuestFromCode(code) {
  const match = /^CARTEL-([A-Za-z0-9]{8})-([A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){3})$/i.exec(code);
  if (!match) return null;
  const prefix = match[1].toLowerCase();
  return state.guests.find((guest) => guest.kind === 'named' &&
    guest.id.slice(0, 8).toLowerCase() === prefix) || null;
}

module.exports = {
  guestDailyLimit, newGuest,
  guestOccupiesPlace, occupiedGuestCount, guestMessageQuota,
  guestMessagesUsed, guestMessagesRemaining,
  guestMessageQuotaRemainingPercent, validateGuestName, pseudoTaken,
  pseudoSuggestions, setGuestPseudo, guestNeedsPseudo, validateMessageQuota,
  generateInvitationCode, namedGuestFromCode,
};
