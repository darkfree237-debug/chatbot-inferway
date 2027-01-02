'use strict';
/* Comptage des messages invités : contrôle des limites, réservation avant
   l'appel, remboursement en cas d'échec. Une seule implémentation pour le
   chat, les images et les projets ZIP. */
const runtime = require('./runtime');
const { state, saveState, refreshState, historyDay } = require('./store');
const { guestMessagesRemaining, guestMessagesUsed, guestDailyLimit } = require('./guests');
const { notifyAdmin, notifyGuest } = require('./events');

// Limites numériques Pro non publiées et clé gratuite plafonnée par jour :
// plafonds prudents côté serveur, 20/min par personne et 100/min pour
// l'ensemble des invités Pro, pour protéger le quota partagé.
const proGuestRate = new Map(); // guestId -> timestamps
let proGlobalRate = [];

function proRateRetryAfter(guestId) {
  const now = Date.now();
  const windowStart = now - 60 * 1000;
  proGlobalRate = proGlobalRate.filter((t) => t > windowStart);
  const mine = (proGuestRate.get(guestId) || []).filter((t) => t > windowStart);
  proGuestRate.set(guestId, mine);
  if (mine.length >= 20) {
    return Math.max(1, Math.ceil((mine[0] + 60000 - now) / 1000));
  }
  if (proGlobalRate.length >= 100) {
    return Math.max(1, Math.ceil((proGlobalRate[0] + 60000 - now) / 1000));
  }
  mine.push(now);
  proGlobalRate.push(now);
  return 0;
}

/* Renvoie null si la demande peut partir, sinon l'erreur à renvoyer. */
function limitError(guest, access, chat) {
  refreshState();
  const refuse = (message, code, retryAfter) => ({ message, code, retryAfter });
  if (guestMessagesRemaining(guest) <= 0) {
    return refuse('Tu n’as plus de messages. Demande à l’administrateur de t’en ajouter.',
      'guest_message_quota_exhausted');
  }
  if (guest.usage.count >= guestDailyLimit(guest)) {
    return refuse('Limite quotidienne atteinte pour cet appareil invité. Réessaie demain.',
      'guest_daily_limit');
  }
  if (state.usage.count >= state.settings.dailyGlobal) {
    return refuse('Limite quotidienne globale des invités atteinte. Réessaie demain.',
      'guest_global_limit');
  }
  if (runtime.activeGuestGenerations.has(guest.id)) {
    return refuse('Une génération est déjà en cours pour cet invité. Attends sa fin.',
      'guest_busy', 15);
  }
  if (runtime.activeGenerations >= state.settings.maxConcurrent) {
    return refuse('Trop de générations invitées en cours. Réessaie dans un moment.',
      'guest_concurrency_limit', 15);
  }
  if (access === 'pro') {
    const wait = proRateRetryAfter(guest.id);
    if (wait) {
      return refuse('Trop de ' + (chat ? 'messages' : 'demandes') +
        ' Cartel Pro en peu de temps. Attends un moment puis réessaie.',
      'guest_pro_rate_limited', wait);
    }
  }
  return null;
}

function persist() {
  try { saveState(); } catch { /* compteurs conservés en mémoire */ }
}

function publish(guest) {
  notifyAdmin();
  notifyGuest(guest, 'guest');
}

/* Réserve 1 message de façon atomique (processus unique). L'objet renvoyé
   clôt la réservation une seule fois : settle() garde le message compté,
   refund() le rend. */
function reserveMessage(guest, { access, model, kind }) {
  guest.usage.count += 1;
  guest.messagesUsed = guestMessagesUsed(guest) + 1;
  guest.totalMessages += 1;
  state.usage.count += 1;
  guest.lastSeenAt = Date.now();
  runtime.activeGenerations += 1;
  runtime.activeGuestGenerations.add(guest.id);
  persist();
  publish(guest);

  let closed = false;
  const close = (apply) => {
    if (closed) return;
    closed = true;
    runtime.activeGenerations = Math.max(0, runtime.activeGenerations - 1);
    runtime.activeGuestGenerations.delete(guest.id);
    apply();
    persist();
    publish(guest);
  };
  return {
    refund: () => close(() => {
      guest.usage.count = Math.max(0, guest.usage.count - 1);
      guest.messagesUsed = Math.max(0, guestMessagesUsed(guest) - 1);
      guest.totalMessages = Math.max(0, guest.totalMessages - 1);
      state.usage.count = Math.max(0, state.usage.count - 1);
      historyDay().errors += 1;
    }),
    settle: ({ tokens = 0, estimated = false } = {}) => close(() => {
      guest.lastSeenAt = Date.now();
      if (tokens && guest.kind === 'named') {
        guest.tokensUsed = Math.max(0, guest.tokensUsed || 0) + tokens;
        guest.usage.tokens = Math.max(0, Number(guest.usage.tokens) || 0) + tokens;
        if (estimated) guest.estimatedTokensUsed = Math.max(0, guest.estimatedTokensUsed || 0) + tokens;
      }
      state.usage.tokens = Math.max(0, Number(state.usage.tokens) || 0) + tokens;
      const day = historyDay();
      const bump = (table, key) => { table[key] = (table[key] || 0) + 1; };
      day.messages += 1;
      day.tokens += tokens;
      if (kind === 'image') day.images += 1;
      if (kind === 'project') day.projects += 1;
      bump(day.models, model || 'inconnu');
      bump(day.access, access);
      bump(day.guests, guest.id);
    }),
  };
}

module.exports = { limitError, reserveMessage };
