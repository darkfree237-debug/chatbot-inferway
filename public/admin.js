'use strict';
/* Cartel AI — dashboard admin. Aucun secret n'est reçu ni affiché :
   le serveur ne renvoie que des booléens de configuration. */
const $ = (selector) => document.querySelector(selector);
const esc = (value) => String(value == null ? '' : value)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
let eventSource = null;
let pollTimer = null;
let settingsDirty = false;

async function api(path, options) {
  const response = await fetch(path, Object.assign({
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
  }, options || {}));
  const data = await response.json().catch(() => ({}));
  if (!response.ok) {
    const message = data && data.error && data.error.message
      ? data.error.message : 'Erreur du serveur (' + response.status + ').';
    const error = new Error(message);
    error.status = response.status;
    throw error;
  }
  return data;
}
function formatDate(timestamp) {
  if (!timestamp) return '—';
  return new Date(timestamp).toLocaleString('fr-FR', {
    day: '2-digit', month: '2-digit', year: 'numeric',
    hour: '2-digit', minute: '2-digit',
  });
}
function setMessage(text, isError) {
  const el = $('#dashboard-message');
  el.textContent = text || '';
  el.className = isError ? 'error' : 'success';
}
function renderStats(stats) {
  if (!stats) return;
  $('#stat-online').textContent = stats.online;
  $('#stat-generations').textContent = stats.activeGenerations;
  $('#stat-concurrency').textContent = 'maximum ' + stats.settings.maxConcurrent;
  $('#stat-guests').textContent = stats.registeredGuests + ' / ' + stats.maxGuests;
  $('#stat-messages').textContent = stats.messagesToday;
  $('#stat-global-limit').textContent = 'limite globale ' + stats.settings.dailyGlobal;

  const config = stats.config || {};
  $('#config-standard').textContent = config.standardKeyPresent ? 'Présente ✓' : 'Absente';
  $('#config-pro').textContent = config.proKeyPresent ? 'Présente ✓' : 'Absente';
  $('#config-guest').textContent = config.guestConfigured ? 'Oui ✓' : 'Non';
  $('#config-data').textContent = config.dataReady ? 'Oui ✓' : 'Problème détecté';

  const list = $('#guest-list');
  if (!stats.guests.length) {
    list.innerHTML = '<p class="muted">Aucun appareil invité enregistré pour le moment.</p>';
  } else {
    list.innerHTML = stats.guests.map((guest) => `
      <article class="guest">
        <div class="guest-main">
          <div class="guest-id">Invité ${esc(guest.shortId)}
            <span class="pill ${guest.online ? 'online' : 'offline'}">${guest.online ? 'En ligne' : 'Hors ligne'}</span>
          </div>
          <div class="guest-meta">
            Première activité : ${esc(formatDate(guest.createdAt))}<br>
            Dernière activité : ${esc(formatDate(guest.lastSeenAt))}<br>
            Messages : ${guest.messagesToday} aujourd’hui · ${guest.totalMessages} au total
          </div>
        </div>
        <button class="btn-danger btn-small" type="button" data-revoke="${esc(guest.id)}">Révoquer</button>
      </article>`).join('');
    list.querySelectorAll('[data-revoke]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('Révoquer cet invité ? Son appareil devra entrer à nouveau le code.')) return;
        try {
          const next = await api('/api/admin/guests/' + encodeURIComponent(button.dataset.revoke) + '/revoke',
            { method: 'POST', body: '{}' });
          renderStats(next);
          setMessage('Invité révoqué.');
        } catch (error) { setMessage(error.message, true); }
      });
    });
  }

  if (!settingsDirty) {
    const s = stats.settings;
    $('#set-enabled').checked = s.guestEnabled;
    $('#set-max-guests').value = s.maxGuests;
    $('#set-session-days').value = s.sessionDays;
    $('#set-daily-guest').value = s.dailyPerGuest;
    $('#set-daily-global').value = s.dailyGlobal;
    $('#set-max-tokens').value = s.maxOutputTokens;
    $('#set-max-concurrent').value = s.maxConcurrent;
    $('#set-access-standard').checked = s.allowedAccess.standard;
    $('#set-access-pro').checked = s.allowedAccess.pro;
    $('#set-models').value = s.allowedModels.join('\n');
  }
}
async function refreshStats() {
  const stats = await api('/api/admin/stats');
  renderStats(stats);
  return stats;
}
function startPolling() {
  if (pollTimer) return;
  $('#live-status').textContent = 'Temps réel en mode secours : actualisation toutes les 5 secondes.';
  pollTimer = setInterval(() => {
    refreshStats().catch(() => {});
  }, 5000);
}
function startEvents() {
  stopEvents();
  if (!window.EventSource) { startPolling(); return; }
  eventSource = new EventSource('/api/admin/events');
  eventSource.addEventListener('stats', (event) => {
    $('#live-status').textContent = 'Temps réel connecté : les chiffres se mettent à jour automatiquement.';
    try { renderStats(JSON.parse(event.data)); } catch { /* événement ignoré */ }
  });
  eventSource.onerror = () => {
    if (eventSource) eventSource.close();
    eventSource = null;
    startPolling();
  };
}
function stopEvents() {
  if (eventSource) eventSource.close();
  eventSource = null;
  if (pollTimer) clearInterval(pollTimer);
  pollTimer = null;
}
function showDashboard() {
  $('#login-card').hidden = true;
  $('#dashboard').hidden = false;
  $('#btn-logout').hidden = false;
}
function showLogin(message) {
  stopEvents();
  $('#login-card').hidden = false;
  $('#dashboard').hidden = true;
  $('#btn-logout').hidden = true;
  $('#login-error').textContent = message || '';
}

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
  try { await api('/api/admin/logout', { method: 'POST', body: '{}' }); } catch { /* cookie effacé côté navigateur au prochain login */ }
  showLogin('');
});
$('#settings-form').addEventListener('input', () => { settingsDirty = true; });
$('#settings-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#settings-error').textContent = '';
  const settings = {
    guestEnabled: $('#set-enabled').checked,
    maxGuests: Number($('#set-max-guests').value),
    sessionDays: Number($('#set-session-days').value),
    dailyPerGuest: Number($('#set-daily-guest').value),
    dailyGlobal: Number($('#set-daily-global').value),
    maxOutputTokens: Number($('#set-max-tokens').value),
    maxConcurrent: Number($('#set-max-concurrent').value),
    allowedAccess: {
      standard: $('#set-access-standard').checked,
      pro: $('#set-access-pro').checked,
    },
    allowedModels: $('#set-models').value.split(/\r?\n/).map((v) => v.trim()).filter(Boolean),
  };
  try {
    const stats = await api('/api/admin/settings', {
      method: 'PUT',
      body: JSON.stringify(settings),
    });
    settingsDirty = false;
    renderStats(stats);
    setMessage('Réglages enregistrés et appliqués immédiatement.');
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
    setMessage('Code invité changé. Révoque tous les invités si tu veux aussi couper les appareils déjà connectés.');
  } catch (error) {
    $('#code-error').textContent = error.message;
  }
});
$('#btn-revoke-all').addEventListener('click', async () => {
  if (!confirm('Révoquer tous les invités ? Tous les appareils devront entrer à nouveau le code.')) return;
  try {
    renderStats(await api('/api/admin/guests/revoke-all', { method: 'POST', body: '{}' }));
    setMessage('Tous les invités ont été révoqués.');
  } catch (error) { setMessage(error.message, true); }
});
$('#btn-reset-usage').addEventListener('click', async () => {
  if (!confirm('Réinitialiser les compteurs de messages du jour ?')) return;
  try {
    renderStats(await api('/api/admin/usage/reset', { method: 'POST', body: '{}' }));
    setMessage('Usage du jour réinitialisé.');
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
      ? 'Le dashboard n’est pas encore configuré côté serveur.'
      : '');
  }
})();
