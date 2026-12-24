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
const quotaDrafts = new Map();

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
function fmtInt(value) {
  return new Intl.NumberFormat('fr-FR').format(Math.max(0, Number(value) || 0));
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
  if (!ok) throw new Error('Copie impossible dans ce navigateur.');
}
function showInvitationCode(guest, code) {
  $('#invitation-code-name').textContent = guest && guest.name ? guest.name : 'l’invité';
  $('#invitation-code-value').textContent = code;
  $('#invitation-code-panel').hidden = false;
  $('#invitation-code-panel').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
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
  list.querySelectorAll('[data-quota-input]').forEach((input) => {
    if (document.activeElement === input) quotaDrafts.set(input.dataset.quotaInput, input.value);
  });
  if (!stats.guests.length) {
    list.innerHTML = '<p class="muted">Aucun invité pour le moment. Crée une invitation nommée ci-dessus.</p>';
  } else {
    const statusLabel = { pending: 'Code en attente', used: 'Code utilisé', revoked: 'Révoqué' };
    list.innerHTML = stats.guests.map((guest) => {
      const named = guest.kind === 'named';
      const title = named ? esc(guest.name || 'Invité') : 'Accès commun ' + esc(guest.shortId);
      const quota = named
        ? `<br>Quota tokens : <strong>${fmtInt(guest.tokensUsed)} / ${fmtInt(guest.tokenQuota)}</strong> utilisés · <strong>${fmtInt(guest.tokensRemaining)} restants</strong>
           <span class="quota-bar" aria-hidden="true"><i style="width:${Math.min(100, guest.tokenQuotaPercent || 0)}%"></i></span>`
        : '<br>Quota tokens : aucun quota personnel (code commun)';
      const actions = named ? `
          <div class="quota-row">
            <input type="number" min="1" max="100000000" step="1" value="${esc(quotaDrafts.get(guest.id) || guest.tokenQuota)}"
              data-quota-input="${esc(guest.id)}" aria-label="Quota en tokens de ${title}">
            <button class="btn-ghost btn-small" type="button" data-quota-save="${esc(guest.id)}">Quota</button>
          </div>
          ${guest.codeStatus !== 'used'
            ? `<button class="btn-ghost btn-small" type="button" data-regenerate="${esc(guest.id)}">Régénérer le code</button>` : ''}
          ${guest.codeStatus !== 'revoked'
            ? `<button class="btn-danger btn-small" type="button" data-revoke="${esc(guest.id)}">Révoquer</button>` : ''}`
        : `<button class="btn-danger btn-small" type="button" data-revoke="${esc(guest.id)}">Révoquer</button>`;
      return `
      <article class="guest">
        <div class="guest-main">
          <div class="guest-id">${title}
            <span class="pill ${guest.online ? 'online' : 'offline'}">${guest.online ? 'En ligne' : 'Hors ligne'}</span>
            ${named ? `<span class="pill ${esc(guest.codeStatus)}">${esc(statusLabel[guest.codeStatus] || guest.codeStatus)}</span>` : ''}
          </div>
          <div class="guest-meta">
            ${named ? 'Invitation créée' : 'Première activité'} : ${esc(formatDate(guest.createdAt))}<br>
            Dernière activité : ${esc(formatDate(guest.lastSeenAt))}<br>
            Messages : ${guest.messagesToday} aujourd’hui · ${guest.totalMessages} au total${quota}
          </div>
        </div>
        <div class="guest-actions">${actions}</div>
      </article>`;
    }).join('');
    list.querySelectorAll('[data-quota-input]').forEach((input) => {
      input.addEventListener('input', () => quotaDrafts.set(input.dataset.quotaInput, input.value));
    });
    list.querySelectorAll('[data-quota-save]').forEach((button) => {
      button.addEventListener('click', async () => {
        const input = list.querySelector('[data-quota-input="' + CSS.escape(button.dataset.quotaSave) + '"]');
        try {
          const next = await api('/api/admin/guests/' + encodeURIComponent(button.dataset.quotaSave) + '/quota',
            { method: 'POST', body: JSON.stringify({ tokenQuota: Number(input.value) }) });
          quotaDrafts.delete(button.dataset.quotaSave);
          renderStats(next);
          setMessage('Quota en tokens mis à jour.');
        } catch (error) { setMessage(error.message, true); }
      });
    });
    list.querySelectorAll('[data-regenerate]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('Régénérer un nouveau code ? L’ancien code ne fonctionnera plus.')) return;
        try {
          const data = await api('/api/admin/guests/' + encodeURIComponent(button.dataset.regenerate) + '/regenerate-code',
            { method: 'POST', body: '{}' });
          renderStats(data.stats);
          showInvitationCode(data.guest, data.invitationCode);
          setMessage('Nouveau code généré. Copie-le maintenant, il ne sera plus affiché.');
        } catch (error) { setMessage(error.message, true); }
      });
    });
    list.querySelectorAll('[data-revoke]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (!confirm('Révoquer cet invité ? Sa session sera coupée immédiatement.')) return;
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
    $('#set-shared-code-enabled').checked = s.sharedCodeEnabled !== false;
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
$('#create-guest-form').addEventListener('submit', async (event) => {
  event.preventDefault();
  $('#create-guest-error').textContent = '';
  try {
    const data = await api('/api/admin/guests', {
      method: 'POST',
      body: JSON.stringify({
        name: $('#new-guest-name').value,
        tokenQuota: Number($('#new-guest-quota').value),
      }),
    });
    $('#new-guest-name').value = '';
    renderStats(data.stats);
    showInvitationCode(data.guest, data.invitationCode);
    setMessage('Invité créé. Copie son code maintenant : il ne sera plus affiché.');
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
    setMessage('Code commun changé. Les invitations personnelles ne sont pas concernées.');
  } catch (error) {
    $('#code-error').textContent = error.message;
  }
});
$('#btn-revoke-all').addEventListener('click', async () => {
  if (!confirm('Révoquer tous les invités ? Toutes les sessions et invitations personnelles seront coupées.')) return;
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
