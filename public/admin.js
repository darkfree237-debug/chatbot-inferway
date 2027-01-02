'use strict';
/* Cartel AI — dashboard admin v16.
   Rendu stable : les cartes utilisateurs sont créées une fois puis mises
   à jour en place. Les événements temps réel ne reconstruisent plus toute
   la liste, donc focus, brouillons, scroll et animations restent propres.
   Aucun secret n'est reçu ni affiché. */
const APP_VERSION = '2.4.0';
const $ = (selector) => document.querySelector(selector);
/* Anti-cache v15.1 : aucun service worker, aucun Cache Storage, requêtes
   no-store, rechargement unique si un onglet restauré exécute une ancienne
   version, sauf réglages non enregistrés. Session admin jamais effacée. */
async function purgeBrowserCaches() {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister().catch(() => false)));
    }
  } catch { /* aucun service worker : cas normal */ }
  try {
    if ('caches' in window && window.caches.keys) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch { /* Cache Storage indisponible */ }
}
let versionCheckRunning = false;
async function checkServedVersion() {
  if (versionCheckRunning || settingsDirty) return;
  versionCheckRunning = true;
  try {
    const res = await fetch('/api/health?check=' + Date.now(), {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const served = data && typeof data.version === 'string' ? data.version : '';
    if (!served || served === APP_VERSION || settingsDirty) return;
    const guard = 'cartel_ai_reloaded_for_' + served;
    try {
      if (sessionStorage.getItem(guard)) return;
      sessionStorage.setItem(guard, '1');
    } catch { /* sessionStorage indisponible */ }
    window.location.reload();
  } catch { /* hors ligne */ }
  finally { versionCheckRunning = false; }
}
purgeBrowserCaches();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) checkServedVersion();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkServedVersion();
});
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');

let eventSource = null;
let pollTimer = null;
let reconnectTimer = null;
let reconnectDelay = 1000;
let settingsDirty = false;
let currentStats = null;
let activeFilter = 'all';
let searchText = '';
let guestSort = 'recent';
const guestCards = new Map(); // id -> { el, refs, signature }
const editDrafts = new Map(); // id -> { name, messageQuota, proAllowed }
const editingGuests = new Set();
const busyGuests = new Set();
let confirmResolver = null;

async function api(path, options) {
  const response = await fetch(path, Object.assign({
    credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  }, options || {}));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data && data.error && data.error.message
      ? data.error.message : 'Une erreur est survenue. Réessaie.';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}
function fmtInt(value) {
  return new Intl.NumberFormat('fr-FR').format(Math.max(0, Number(value) || 0));
}
function formatDate(timestamp) {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}
function relativeTime(timestamp) {
  if (!timestamp) return 'jamais';
  const seconds = Math.max(0, Math.floor((Date.now() - timestamp) / 1000));
  if (seconds < 45) return 'à l’instant';
  if (seconds < 3600) return 'il y a ' + Math.max(1, Math.floor(seconds / 60)) + ' min';
  if (seconds < 86400) return 'il y a ' + Math.floor(seconds / 3600) + ' h';
  return 'il y a ' + Math.floor(seconds / 86400) + ' j';
}
async function copyTextExact(text) {
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(text);
    return;
  }
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('Copie impossible.');
}
function toast(text, type) {
  const box = $('#toasts');
  const el = document.createElement('div');
  el.className = 'toast ' + (type || 'success');
  el.textContent = text;
  box.appendChild(el);
  setTimeout(() => {
    el.style.opacity = '0';
    el.style.transform = 'translateX(18px)';
    setTimeout(() => el.remove(), 260);
  }, 4200);
}
function setMessage(text, isError) {
  if (!text) return;
  toast(text, isError ? 'error' : 'success');
}
function askConfirm(title, text, okLabel) {
  $('#confirm-title').textContent = title;
  $('#confirm-text').textContent = text;
  $('#confirm-ok').textContent = okLabel || 'Confirmer';
  $('#confirm-modal').hidden = false;
  $('#confirm-cancel').focus();
  return new Promise((resolve) => { confirmResolver = resolve; });
}
function closeConfirm(value) {
  $('#confirm-modal').hidden = true;
  if (confirmResolver) confirmResolver(Boolean(value));
  confirmResolver = null;
}
$('#confirm-cancel').addEventListener('click', () => closeConfirm(false));
$('#confirm-ok').addEventListener('click', () => closeConfirm(true));
$('#confirm-modal').addEventListener('click', (event) => {
  if (event.target === event.currentTarget) closeConfirm(false);
});
document.addEventListener('keydown', (event) => {
  if (event.key === 'Escape' && !$('#confirm-modal').hidden) closeConfirm(false);
});

function animateNumber(el, value, suffix) {
  if (!el) return;
  const target = Math.max(0, Number(value) || 0);
  const current = Number(el.dataset.numericValue || 0);
  el.dataset.numericValue = String(target);
  if (current === target || window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
    el.textContent = fmtInt(target) + (suffix || '');
    return;
  }
  const started = performance.now();
  const duration = 520;
  const frame = (now) => {
    const progress = Math.min(1, (now - started) / duration);
    const eased = 1 - Math.pow(1 - progress, 3);
    const shown = Math.round(current + (target - current) * eased);
    el.textContent = fmtInt(shown) + (suffix || '');
    if (progress < 1 && Number(el.dataset.numericValue) === target) {
      requestAnimationFrame(frame);
    }
  };
  requestAnimationFrame(frame);
}
function showInvitationCode(guest, code) {
  $('#invitation-code-name').textContent = guest && guest.name ? guest.name : 'l’invité';
  $('#invitation-code-value').textContent = code;
  const panel = $('#invitation-code-panel');
  panel.hidden = false;
  panel.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
function setLiveState(state, text) {
  const pill = $('#live-pill');
  pill.className = 'live-pill ' + state;
  $('#live-status').textContent = text;
}

function guestTitle(guest) {
  return guest.pseudo ? '@' + guest.pseudo
    : (guest.kind === 'named' ? (guest.name || 'Invité') : 'Invité ' + guest.shortId);
}
function normalizeSearch(value) {
  return String(value || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function statusLabel(guest) {
  if (guest.codeStatus === 'revoked') return 'Révoqué';
  if (guest.kind !== 'named') return 'Code commun';
  return { pending: 'En attente', used: 'Actif' }[guest.codeStatus] || 'Actif';
}
function matchesFilter(guest) {
  if (activeFilter === 'active' && guest.codeStatus === 'revoked') return false;
  if (activeFilter === 'pending' && guest.codeStatus !== 'pending') return false;
  if (activeFilter === 'revoked' && guest.codeStatus !== 'revoked') return false;
  if (activeFilter === 'online' && !guest.online) return false;
  if (activeFilter === 'pro' && !guest.proAllowed) return false;
  if (activeFilter === 'pseudo' && !guest.needsPseudo) return false;
  if (!searchText) return true;
  return normalizeSearch(guestTitle(guest) + ' ' + (guest.pseudo || '') + ' ' +
    (guest.name || '') + ' ' + guest.shortId + ' ' + statusLabel(guest) +
    (guest.proAllowed ? ' pro autorisé' : '') +
    (guest.needsPseudo ? ' pseudo à choisir' : '')).includes(searchText);
}
function createGuestCard(guest) {
  const el = document.createElement('article');
  el.className = 'guest enter';
  el.dataset.guestId = guest.id;
  el.innerHTML = `
    <div class="guest-top">
      <span class="avatar" data-ref="avatar" aria-hidden="true">I</span>
      <div class="guest-title">
        <div class="guest-name" data-ref="name"></div>
        <div class="guest-sub" data-ref="sub"></div>
        <div class="pills">
          <span class="pill offline" data-ref="online-pill">Hors ligne</span>
          <span class="pill used" data-ref="status-pill">Actif</span>
          <span class="pill generating" data-ref="generating-pill" hidden>Réponse…</span>
          <span class="pill pro" data-ref="pro-pill" hidden>Pro autorisé</span>
          <span class="pill pseudo" data-ref="pseudo-pill" hidden>Pseudo à choisir</span>
        </div>
      </div>
    </div>
    <div class="quota-box">
      <div class="quota-head"><strong>Messages</strong><span data-ref="quota-percent">0 %</span></div>
      <div class="quota-numbers"><b data-ref="quota-remaining">0</b><span data-ref="quota-detail">restants</span></div>
      <div class="quota-bar" aria-hidden="true"><i data-ref="quota-fill"></i></div>
      <div class="quota-meta" data-ref="quota-meta"></div>
    </div>
    <div class="metrics">
      <div class="metric"><b data-ref="messages-today">0</b><span>messages aujourd’hui</span></div>
      <div class="metric"><b data-ref="messages-remaining">0</b><span>messages restants</span></div>
      <div class="metric"><b data-ref="messages-total">0</b><span>messages au total</span></div>
    </div>
    <div class="guest-dates" data-ref="dates"></div>
    <div class="guest-history" data-ref="pseudo-history"></div>
    <div class="guest-actions" data-ref="actions"></div>
    <div class="edit-panel" data-ref="edit-panel" hidden>
      <div class="edit-grid">
        <label class="field"><span>Nom pour te repérer</span>
          <input type="text" maxlength="60" data-edit-name aria-label="Nom de l’invité"></label>
        <label class="field"><span>Pseudo</span>
          <input type="text" maxlength="24" data-edit-pseudo aria-label="Pseudo de l’invité" placeholder="Pseudo à choisir"></label>
        <label class="field"><span>Nombre de messages</span>
          <input type="number" min="1" max="1000000" step="1" data-edit-quota aria-label="Nombre de messages"></label>
      </div>
      <label class="check" data-ref="edit-pro-wrap"><input type="checkbox" data-edit-pro>
        <span>Autoriser Cartel Pro<small>Seule cette personne verra Pro et tous ses modèles.</small></span></label>
      <div class="quick-actions">
        <button class="btn-ghost btn-small" type="button" data-action="quota-add" data-amount="10">+10</button>
        <button class="btn-ghost btn-small" type="button" data-action="quota-add" data-amount="50">+50</button>
        <button class="btn-ghost btn-small" type="button" data-action="quota-add" data-amount="100">+100</button>
        <button class="btn-ghost btn-small" type="button" data-action="reset-messages">Réinitialiser les messages utilisés</button>
        <button class="btn-ghost btn-small" type="button" data-action="reset-pseudo">Réinitialiser le pseudo</button>
      </div>
      <div class="actions">
        <button class="btn-primary btn-small" type="button" data-action="save-edit">Enregistrer</button>
        <button class="btn-ghost btn-small" type="button" data-action="cancel-edit">Annuler</button>
      </div>
    </div>`;
  const refs = {};
  el.querySelectorAll('[data-ref]').forEach((node) => { refs[node.dataset.ref] = node; });
  refs.editName = el.querySelector('[data-edit-name]');
  refs.editPseudo = el.querySelector('[data-edit-pseudo]');
  refs.editQuota = el.querySelector('[data-edit-quota]');
  refs.editPro = el.querySelector('[data-edit-pro]');
  const record = { el, refs, signature: '' };
  guestCards.set(guest.id, record);
  setTimeout(() => el.classList.remove('enter'), 650);
  return record;
}
function actionButton(action, label, className) {
  return '<button class="' + className + ' btn-small" type="button" data-action="' +
    action + '">' + label + '</button>';
}
function renderGuestActions(record, guest) {
  const busy = busyGuests.has(guest.id);
  const named = guest.kind === 'named';
  const revoked = guest.codeStatus === 'revoked';
  const buttons = [];
  buttons.push(actionButton('edit', editingGuests.has(guest.id) ? 'Fermer l’édition' : 'Modifier', 'btn-ghost'));
  if (revoked && named) buttons.push(actionButton('restore', 'Rétablir', 'btn-soft'));
  if (named && !revoked && (guest.codeStatus === 'pending' || !guest.hasSession)) {
    buttons.push(actionButton('regenerate', guest.codeStatus === 'pending' ? 'Régénérer le code' : 'Nouveau code', 'btn-ghost'));
  }
  if (!revoked && guest.hasSession) buttons.push(actionButton('disconnect', 'Déconnecter', 'btn-ghost'));
  if (!revoked) buttons.push(actionButton('revoke', 'Révoquer', 'btn-danger'));
  buttons.push(actionButton('delete', 'Supprimer', 'btn-danger'));
  const html = buttons.join('');
  if (record.refs.actions.innerHTML !== html) record.refs.actions.innerHTML = html;
  record.refs.actions.querySelectorAll('button').forEach((button) => { button.disabled = busy; });
}
function updateGuestCard(guest) {
  const record = guestCards.get(guest.id) || createGuestCard(guest);
  const { el, refs } = record;
  const named = guest.kind === 'named';
  const revoked = guest.codeStatus === 'revoked';
  el.classList.toggle('revoked', revoked);
  el.classList.toggle('online', Boolean(guest.online));
  el.hidden = !matchesFilter(guest);

  const title = guestTitle(guest);
  refs.avatar.textContent = (guest.pseudo || title).replace(/[^\p{L}\p{N}]/gu, '').slice(0, 2).toUpperCase() || 'I';
  refs.name.textContent = title;
  refs.sub.textContent = guest.needsPseudo ? 'Pseudo à choisir'
    : (named && guest.name && guest.name !== guest.pseudo ? guest.name + ' · Code personnel'
      : (named ? 'Code personnel' : 'Code commun'));
  refs['online-pill'].className = 'pill ' + (guest.online ? 'online' : 'offline');
  refs['online-pill'].textContent = guest.online ? 'En ligne' : 'Hors ligne';
  refs['status-pill'].className = 'pill ' + (guest.codeStatus || 'used');
  refs['status-pill'].textContent = statusLabel(guest);
  refs['generating-pill'].hidden = !guest.generating;
  refs['pro-pill'].hidden = !guest.proAllowed;
  refs['pseudo-pill'].hidden = !guest.needsPseudo;

  {
    const total = Math.max(1, Number(guest.messageQuota) || 100);
    const used = Math.max(0, Number(guest.messagesUsed) || 0);
    const remaining = Math.max(0, Number(guest.messagesRemaining) || 0);
    const percent = Math.min(100, Math.max(0,
      Number(guest.messageQuotaRemainingPercent) || (remaining / total) * 100));
    refs['quota-percent'].textContent = fmtInt(remaining) + ' / ' + fmtInt(total);
    animateNumber(refs['quota-remaining'], remaining);
    refs['quota-detail'].textContent = 'messages restants';
    const fill = refs['quota-fill'];
    fill.style.width = percent + '%';
    fill.className = remaining <= 0 ? 'empty' : (percent <= 20 ? 'low' : '');
    refs['quota-meta'].textContent = fmtInt(used) + ' utilisés' +
      (revoked ? ' · accès coupé' : '');
  }
  animateNumber(refs['messages-today'], guest.messagesToday);
  animateNumber(refs['messages-remaining'], guest.messagesRemaining || 0);
  animateNumber(refs['messages-total'], guest.totalMessages);
  refs.dates.innerHTML =
    'Créé le ' + esc(formatDate(guest.createdAt)) + '<br>' +
    'Dernière activité : ' + esc(relativeTime(guest.lastSeenAt)) +
    (guest.revokedAt ? '<br>Révoqué le ' + esc(formatDate(guest.revokedAt)) : '');
  const history = Array.isArray(guest.pseudoHistory) ? guest.pseudoHistory : [];
  refs['pseudo-history'].textContent = history.length
    ? 'Historique pseudo : ' + history.slice(-5).map((item) =>
        '@' + item.pseudo + (item.at ? ' (' + formatDate(item.at) + ')' : '')).join(' → ')
    : '';

  const editing = editingGuests.has(guest.id);
  refs['edit-panel'].hidden = !editing;
  refs.editName.closest('.field').hidden = !named;
  refs['edit-pro-wrap'].hidden = !named;
  if (editing) {
    const draft = editDrafts.get(guest.id) || {};
    if (document.activeElement !== refs.editName) {
      refs.editName.value = draft.name != null ? draft.name : (guest.name || '');
    }
    if (document.activeElement !== refs.editPseudo) {
      refs.editPseudo.value = draft.pseudo != null ? draft.pseudo : (guest.pseudo || '');
    }
    if (document.activeElement !== refs.editQuota) {
      refs.editQuota.value = draft.messageQuota != null ? draft.messageQuota : guest.messageQuota;
    }
    if (document.activeElement !== refs.editPro) {
      refs.editPro.checked = draft.proAllowed != null
        ? Boolean(draft.proAllowed) : Boolean(guest.proAllowed);
    }
  }
  renderGuestActions(record, guest);
  return record;
}
function renderGuests(stats) {
  const list = $('#guest-list');
  const seen = new Set();
  const ordered = [];
  const sortedGuests = [...stats.guests].sort((a, b) => {
    if (guestSort === 'pseudo') return String(a.pseudo || a.name || '')
      .localeCompare(String(b.pseudo || b.name || ''), 'fr');
    if (guestSort === 'quota') return (b.messagesRemaining || 0) - (a.messagesRemaining || 0);
    if (guestSort === 'activity') return (b.lastSeenAt || 0) - (a.lastSeenAt || 0);
    return (b.createdAt || 0) - (a.createdAt || 0);
  });
  for (const guest of sortedGuests) {
    seen.add(guest.id);
    ordered.push(updateGuestCard(guest));
  }
  for (const [id, record] of [...guestCards.entries()]) {
    if (!seen.has(id)) {
      record.el.remove();
      guestCards.delete(id);
      editDrafts.delete(id);
      editingGuests.delete(id);
      busyGuests.delete(id);
    }
  }
  // Réordonne seulement si nécessaire : aucun saut pendant l'édition.
  let cursor = list.firstElementChild;
  for (const record of ordered) {
    if (cursor !== record.el) list.insertBefore(record.el, cursor);
    cursor = record.el.nextElementSibling;
  }
  let empty = list.querySelector('.empty');
  const visibleCount = stats.guests.filter(matchesFilter).length;
  if (!visibleCount) {
    if (!empty) {
      empty = document.createElement('div');
      empty.className = 'empty';
      list.appendChild(empty);
    }
    empty.textContent = stats.guests.length
      ? 'Aucun invité trouvé.'
      : 'Aucun invité pour le moment.';
    empty.hidden = false;
  } else if (empty) {
    empty.hidden = true;
  }
  $('#count-all').textContent = stats.guests.length;
  $('#count-active').textContent = stats.guests.filter((g) => g.codeStatus !== 'revoked').length;
  $('#count-pending').textContent = stats.guests.filter((g) => g.codeStatus === 'pending').length;
  $('#count-online').textContent = stats.guests.filter((g) => g.online).length;
  $('#count-revoked').textContent = stats.guests.filter((g) => g.codeStatus === 'revoked').length;
  $('#count-pro').textContent = stats.guests.filter((g) => g.proAllowed).length;
  $('#count-pseudo').textContent = stats.guests.filter((g) => g.needsPseudo).length;
}
function renderSettings(stats) {
  if (settingsDirty) return;
  const form = $('#settings-form');
  if (form.contains(document.activeElement)) return;
  const s = stats.settings;
  $('#set-enabled').checked = s.guestEnabled;
  $('#set-shared-code-enabled').checked = s.sharedCodeEnabled !== false;
  $('#set-max-guests').value = s.maxGuests;
  $('#set-session-days').value = s.sessionDays;
  $('#set-daily-guest').value = s.dailyPerGuest;
  $('#set-daily-global').value = s.dailyGlobal;
  $('#set-max-tokens').value = s.maxOutputTokens;
  $('#set-max-concurrent').value = s.maxConcurrent;
  $('#set-access-standard').checked = s.allowedAccess.standard;
  $('#set-access-pro').checked = s.allowedAccess.pro;
  $('#set-access-max').checked = !!(s.allowedAccess && s.allowedAccess.max);
  $('#set-models-standard').value =
    (s.allowedModelsStandard || s.allowedModels || []).join('\n');
  $('#set-models-max').value = (s.allowedModelsMax || []).join('\n');
}
function renderStats(stats) {
  if (!stats) return;
  currentStats = stats;
  animateNumber($('#stat-online'), stats.online);
  animateNumber($('#stat-generations'), stats.activeGenerations);
  $('#stat-concurrency').textContent = 'maximum ' + stats.settings.maxConcurrent;
  $('#stat-guests').textContent = fmtInt(stats.registeredGuests) + ' / ' + fmtInt(stats.maxGuests);
  $('#stat-guests-sub').textContent = fmtInt(stats.revokedGuests || 0) + ' révoqués';
  animateNumber($('#stat-messages'), stats.messagesToday);
  $('#stat-global-limit').textContent = 'limite globale ' + fmtInt(stats.settings.dailyGlobal);
  animateNumber($('#stat-tokens'), stats.totalMessagesRemaining || 0);
  $('#stat-tokens-sub').textContent = 'sur ' + fmtInt(stats.totalMessageQuota || 0) + ' messages';
  $('#updated-at').textContent = 'Mis à jour à ' + new Date(stats.now || Date.now())
    .toLocaleTimeString('fr-FR', { hour: '2-digit', minute: '2-digit', second: '2-digit' });

  const config = stats.config || {};
  $('#config-standard').textContent = config.standardKeyPresent ? 'Présente ✓' : 'Absente';
  $('#config-pro').textContent = config.proKeyPresent ? 'Présente ✓' : 'Absente';
  $('#config-max').textContent = config.maxKeyPresent ? 'Présente ✓' : 'Absente';
  $('#config-guest').textContent = config.guestConfigured ? 'Oui ✓' : 'Non';
  $('#config-data').textContent = config.dataReady ? 'Oui ✓' : 'Problème';
  const diagnostics = $('#access-diagnostics');
  if (diagnostics) {
    diagnostics.textContent = '';
    for (const item of stats.accessDiagnostics || []) {
      const li = document.createElement('li');
      li.dataset.access = item.access || '';
      li.dataset.ready = item.ready ? 'true' : 'false';
      li.textContent = (item.ready ? '✓ ' : '⚠ ') + item.message;
      diagnostics.appendChild(li);
    }
  }

  renderGuests(stats);
  renderSettings(stats);
}
async function refreshStats() {
  const stats = await api('/api/admin/stats');
  renderStats(stats);
  return stats;
}
function startPolling() {
  if (pollTimer) return;
  setLiveState('connecting', 'Connexion…');
  pollTimer = setInterval(() => { refreshStats().catch(() => {}); }, 5000);
}
function stopPolling() {
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
function startEvents() {
  stopEvents(false);
  if (!window.EventSource) { startPolling(); return; }
  setLiveState('connecting', 'Connexion…');
  const source = new EventSource('/api/admin/events');
  eventSource = source;
  source.addEventListener('open', () => {
    reconnectDelay = 1000;
    stopPolling();
    setLiveState('', 'En direct');
  });
  source.addEventListener('stats', (event) => {
    reconnectDelay = 1000;
    stopPolling();
    setLiveState('', 'En direct');
    try { renderStats(JSON.parse(event.data)); } catch { /* événement ignoré */ }
  });
  source.onerror = () => {
    if (eventSource === source) eventSource = null;
    source.close();
    setLiveState('offline', 'Reconnexion…');
    startPolling();
    if (reconnectTimer) return;
    reconnectTimer = setTimeout(() => {
      reconnectTimer = null;
      if (!$('#dashboard').hidden) startEvents();
    }, reconnectDelay);
    reconnectDelay = Math.min(15000, reconnectDelay * 2);
  };
}
function stopEvents(stopPoll) {
  if (eventSource) eventSource.close();
  eventSource = null;
  if (reconnectTimer) clearTimeout(reconnectTimer);
  reconnectTimer = null;
  if (stopPoll !== false) stopPolling();
}
function showDashboard() {
  $('#login-card').hidden = true;
  $('#dashboard').hidden = false;
  $('#btn-logout').hidden = false;
}
function showLogin(message) {
  stopEvents(true);
  setLiveState('connecting', 'Connexion…');
  $('#login-card').hidden = false;
  $('#dashboard').hidden = true;
  $('#btn-logout').hidden = true;
  $('#login-error').textContent = message || '';
}

async function guestAction(guest, action, options) {
  const opts = options || {};
  if (busyGuests.has(guest.id)) return null;
  busyGuests.add(guest.id);
  if (currentStats) renderGuests(currentStats);
  try {
    const data = await api('/api/admin/guests/' + encodeURIComponent(guest.id) + '/' + action, {
      method: 'POST',
      body: JSON.stringify(opts.body || {}),
    });
    renderStats(data.stats || data);
    return data;
  } finally {
    busyGuests.delete(guest.id);
    if (currentStats) renderGuests(currentStats);
  }
}

$('#guest-list').addEventListener('input', (event) => {
  const card = event.target.closest('[data-guest-id]');
  if (!card) return;
  const id = card.dataset.guestId;
  const draft = editDrafts.get(id) || {};
  if (event.target.matches('[data-edit-name]')) draft.name = event.target.value;
  if (event.target.matches('[data-edit-pseudo]')) draft.pseudo = event.target.value;
  if (event.target.matches('[data-edit-quota]')) draft.messageQuota = event.target.value;
  if (event.target.matches('[data-edit-pro]')) draft.proAllowed = event.target.checked;
  editDrafts.set(id, draft);
});
$('#guest-list').addEventListener('change', (event) => {
  const card = event.target.closest('[data-guest-id]');
  if (!card || !event.target.matches('[data-edit-pro]')) return;
  const draft = editDrafts.get(card.dataset.guestId) || {};
  draft.proAllowed = event.target.checked;
  editDrafts.set(card.dataset.guestId, draft);
});
$('#guest-list').addEventListener('click', async (event) => {
  const button = event.target.closest('[data-action]');
  if (!button || !currentStats) return;
  const card = button.closest('[data-guest-id]');
  const guest = currentStats.guests.find((item) => item.id === card.dataset.guestId);
  if (!guest) return;
  const action = button.dataset.action;
  try {
    if (action === 'edit') {
      if (editingGuests.has(guest.id)) editingGuests.delete(guest.id);
      else {
        editingGuests.add(guest.id);
        editDrafts.set(guest.id, { name: guest.name || '', pseudo: guest.pseudo || '',
          messageQuota: guest.messageQuota, proAllowed: Boolean(guest.proAllowed) });
      }
      renderGuests(currentStats);
      return;
    }
    if (action === 'cancel-edit') {
      editingGuests.delete(guest.id);
      editDrafts.delete(guest.id);
      renderGuests(currentStats);
      return;
    }
    if (action === 'quota-add') {
      const draft = editDrafts.get(guest.id) || { name: guest.name, pseudo: guest.pseudo || '',
        messageQuota: guest.messageQuota, proAllowed: Boolean(guest.proAllowed) };
      draft.messageQuota = Math.min(1000000,
        Math.max(1, Number(draft.messageQuota) || guest.messageQuota || 0) + Number(button.dataset.amount));
      editDrafts.set(guest.id, draft);
      renderGuests(currentStats);
      return;
    }
    if (action === 'save-edit') {
      const draft = editDrafts.get(guest.id) || {};
      const name = String(draft.name == null ? guest.name : draft.name).trim();
      const messageQuota = Number(draft.messageQuota == null ? guest.messageQuota : draft.messageQuota);
      if (guest.kind === 'named' && name && name !== guest.name) {
        await guestAction(guest, 'rename', { body: { name } });
      }
      let latest = currentStats.guests.find((item) => item.id === guest.id) || guest;
      const pseudo = String(draft.pseudo == null ? (latest.pseudo || '') : draft.pseudo).trim();
      if (pseudo && pseudo !== (latest.pseudo || '')) {
        await guestAction(latest, 'pseudo', { body: { pseudo } });
        latest = currentStats.guests.find((item) => item.id === guest.id) || latest;
      }
      if (messageQuota !== latest.messageQuota) {
        await guestAction(latest, 'quota', { body: { messageQuota } });
        latest = currentStats.guests.find((item) => item.id === guest.id) || latest;
      }
      const proAllowed = draft.proAllowed != null
        ? Boolean(draft.proAllowed) : Boolean(latest.proAllowed);
      if (latest.kind === 'named' && proAllowed !== Boolean(latest.proAllowed)) {
        await guestAction(latest, 'pro-access', { body: { proAllowed } });
      }
      editingGuests.delete(guest.id);
      editDrafts.delete(guest.id);
      if (currentStats) renderGuests(currentStats);
      setMessage('Invité mis à jour.');
      return;
    }
    if (action === 'restore') {
      if (!await askConfirm('Rétablir ' + guestTitle(guest) + ' ?',
        'Ses messages sont conservés. Un nouveau code peut être affiché une seule fois.',
        'Rétablir')) return;
      const data = await guestAction(guest, 'restore');
      if (data && data.invitationCode) {
        showInvitationCode(data.guest, data.invitationCode);
      } else {
        setMessage('Invité rétabli.');
      }
      return;
    }
    if (action === 'regenerate') {
      if (!await askConfirm('Régénérer le code ?',
        'L’ancien code ne fonctionnera plus. Le nouveau code sera affiché une seule fois.',
        'Régénérer')) return;
      const data = await guestAction(guest, 'regenerate-code');
      if (data) {
        showInvitationCode(data.guest, data.invitationCode);
      }
      return;
    }
    if (action === 'disconnect') {
      if (!await askConfirm('Déconnecter ' + guestTitle(guest) + ' ?',
        'Il sera déconnecté. Ses messages sont conservés.',
        'Déconnecter')) return;
      await guestAction(guest, 'disconnect');
      setMessage('Invité déconnecté.');
      return;
    }
    if (action === 'reset-messages') {
      if (!await askConfirm('Réinitialiser les messages utilisés ?',
        'Tous ses messages redeviendront disponibles.',
        'Réinitialiser')) return;
      await guestAction(guest, 'reset-messages');
      setMessage('Messages réinitialisés.');
      return;
    }
    if (action === 'reset-pseudo') {
      if (!await askConfirm('Réinitialiser le pseudo de ' + guestTitle(guest) + ' ?',
        'Il devra choisir un nouveau pseudo. Son historique reste visible.',
        'Réinitialiser')) return;
      await guestAction(guest, 'reset-pseudo');
      setMessage('Pseudo réinitialisé.');
      return;
    }
    if (action === 'revoke') {
      if (!await askConfirm('Révoquer ' + guestTitle(guest) + ' ?',
        'Son accès sera coupé. Tu pourras le rétablir ou le supprimer.',
        'Révoquer')) return;
      await guestAction(guest, 'revoke');
      setMessage('Invité révoqué.');
      return;
    }
    if (action === 'delete') {
      if (!await askConfirm('Supprimer définitivement ' + guestTitle(guest) + ' ?',
        'Cette action est définitive.',
        'Supprimer définitivement')) return;
      await guestAction(guest, 'delete');
      setMessage('Invité supprimé définitivement.');
    }
  } catch (error) {
    setMessage(error.message, true);
  }
});
document.querySelectorAll('[data-filter]').forEach((button) => {
  button.addEventListener('click', () => {
    activeFilter = button.dataset.filter;
    document.querySelectorAll('[data-filter]').forEach((item) =>
      item.classList.toggle('active', item === button));
    if (currentStats) renderGuests(currentStats);
  });
});
$('#guest-search').addEventListener('input', (event) => {
  searchText = normalizeSearch(event.target.value.trim());
  if (currentStats) renderGuests(currentStats);
});

$('#guest-sort').addEventListener('change', (event) => {
  guestSort = event.target.value;
  if (currentStats) renderGuests(currentStats);
});
$('#login-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#login-error').textContent = '';
  try {
    await api('/api/admin/login', {
      method: 'POST',
      body: JSON.stringify({ password: $('#admin-password').value }),
    });
    $('#admin-password').value = '';
    showDashboard();
    await refreshStats();
    startEvents();
  } catch (error) {
    $('#login-error').textContent = error.message;
  }
});
$('#btn-logout').addEventListener('click', async () => {
  try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch { /* session locale fermée */ }
  showLogin('');
});
$('#create-guest-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#create-guest-error').textContent = '';
  try {
    const data = await api('/api/admin/guests', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#new-guest-name').value,
        messageQuota: Number($('#new-guest-quota').value),
        proAllowed: $('#new-guest-pro').checked,
      }),
    });
    $('#new-guest-name').value = '';
    $('#new-guest-pro').checked = false;
    activeFilter = 'all';
    searchText = '';
    $('#guest-search').value = '';
    document.querySelectorAll('[data-filter]').forEach((item) =>
      item.classList.toggle('active', item.dataset.filter === 'all'));
    renderStats(data.stats);
    showInvitationCode(data.guest, data.invitationCode);
  } catch (error) {
    $('#create-guest-error').textContent = error.message;
  }
});
$('#btn-copy-invitation').addEventListener('click', async () => {
  try {
    await copyTextExact($('#invitation-code-value').textContent);
    setMessage('Code d’invitation copié.');
  } catch (error) { setMessage(error.message, true); }
});
$('#btn-hide-invitation').addEventListener('click', () => {
  $('#invitation-code-panel').hidden = true;
  $('#invitation-code-value').textContent = '';
});
$('#btn-pro-test').addEventListener('click', async () => {
  const button = $('#btn-pro-test');
  const result = $('#pro-test-result');
  button.disabled = true;
  result.textContent = 'Test en cours…';
  try {
    const data = await api('/api/admin/pro-test', { method: 'POST', body: '{}' });
    if (data.stats) renderStats(data.stats);
    result.textContent = data.message || '';
    setMessage(data.message || 'Test Pro terminé.', !data.ok);
  } catch (error) {
    result.textContent = error.message;
    setMessage(error.message, true);
  } finally {
    button.disabled = false;
  }
});
$('#settings-form').addEventListener('input', () => { settingsDirty = true; });
$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#settings-error').textContent = '';
  const settings = {
    guestEnabled: $('#set-enabled').checked,
    sharedCodeEnabled: $('#set-shared-code-enabled').checked,
    maxGuests: Number($('#set-max-guests').value),
    sessionDays: Number($('#set-session-days').value),
    dailyPerGuest: Number($('#set-daily-guest').value),
    dailyGlobal: Number($('#set-daily-global').value),
    maxOutputTokens: Number($('#set-max-tokens').value),
    maxConcurrent: Number($('#set-max-concurrent').value),
    allowedAccess: {
      standard: $('#set-access-standard').checked,
      pro: $('#set-access-pro').checked,
      max: $('#set-access-max').checked,
    },
    allowedModelsStandard: $('#set-models-standard').value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean),
    allowedModelsMax: $('#set-models-max').value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean),
  };
  try {
    const stats = await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    settingsDirty = false;
    renderStats(stats);
    setMessage('Réglages enregistrés.');
  } catch (error) {
    $('#settings-error').textContent = error.message;
  }
});
$('#code-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#code-error').textContent = '';
  try {
    await api('/api/admin/guest-code', {
      method: 'POST',
      body: JSON.stringify({ code: $('#new-guest-code').value }),
    });
    $('#new-guest-code').value = '';
    setMessage('Code commun changé.');
  } catch (error) {
    $('#code-error').textContent = error.message;
  }
});
$('#btn-revoke-all').addEventListener('click', async () => {
  if (!await askConfirm('Révoquer tous les invités ?',
    'Tous les accès seront coupés.',
    'Tout révoquer')) return;
  try {
    renderStats(await api('/api/admin/guests/revoke-all', { method: 'POST', body: '{}' }));
    setMessage('Tous les invités ont été révoqués.');
  } catch (error) { setMessage(error.message, true); }
});
$('#btn-reset-usage').addEventListener('click', async () => {
  if (!await askConfirm('Réinitialiser l’usage du jour ?',
    'Les messages du jour repartiront à zéro.',
    'Réinitialiser')) return;
  try {
    renderStats(await api('/api/admin/usage/reset', { method: 'POST', body: '{}' }));
    setMessage('Messages du jour réinitialisés.');
  } catch (error) { setMessage(error.message, true); }
});

(async () => {
  try {
    await api('/api/admin/me');
    showDashboard();
    await refreshStats();
    startEvents();
  } catch (error) {
    showLogin(error.status === 503
      ? 'Le dashboard n’est pas encore prêt.'
      : '');
  }
})();
