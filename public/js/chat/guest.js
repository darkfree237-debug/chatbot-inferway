/* Mode invité : connexion par code, pseudo, messages restants, annonces.
   Le serveur pousse chaque changement (quota, modèles, annonce) ; un rappel
   toutes les 15 secondes prend le relais si le flux est coupé. */
import { $, fill, h, icon, mark, menu, modal, toast } from '../core/dom.js';
import { json, post } from '../core/api.js';
import { fmtDate, fmtInt, plural } from '../core/format.js';
import { app, deleteAll, emit, on } from './state.js';
import { loadModels, setModels } from './models.js';
import { openSettings } from './settings.js';

let source = null;
let timer = null;
let retry = 1000;
let signature = '';
let gate = null;

function apply(data) {
  if (!data || !data.authenticated) return;
  app.guest = data.guest;
  app.policy = data.policy || app.policy;
  app.accessState = data.accesses;
  app.guestAvailable = data.available;
  const next = JSON.stringify([data.models.map((m) => m.access + m.id + m.imageGeneration), data.accesses]);
  if (next !== signature) {
    signature = next;
    for (const access of ['standard', 'pro', 'max']) setModels(access, data.models.filter((m) => m.access === access));
  }
  drawAccount();
  drawAnnouncement();
  emit('guest');
  if (app.guest.needsPseudo) askPseudo();
}
function stopLive() {
  clearInterval(timer);
  timer = null;
  if (source) source.close();
  source = null;
}
function startLive() {
  if (!timer) timer = setInterval(beat, 15000);
  if (source) return;
  source = new EventSource('/api/guest/events');
  source.addEventListener('guest', (event) => { retry = 1000; apply(JSON.parse(event.data)); });
  const ended = () => { stopLive(); app.guest = null; showLogin('Ton accès a été fermé. Entre un nouveau code.'); };
  source.addEventListener('revoked', ended);
  source.addEventListener('deleted', ended);
  source.onerror = () => {
    source.close();
    source = null;
    setTimeout(() => { if (app.guest && !source) startLive(); }, retry);
    retry = Math.min(15000, retry * 2);
  };
}
export async function beat() {
  try { apply(await post('/api/guest/heartbeat')); } catch (err) {
    if (err.status === 401 && app.guest) { stopLive(); app.guest = null; showLogin('Ta session est terminée. Entre à nouveau ton code.'); }
  }
}

/* ---------------- Écrans d'entrée ---------------- */
function screen(content) {
  if (gate) gate.remove();
  gate = h('div', { class: 'entree' }, h('div', { class: 'entree-carte' }, mark(76, 'assemble'), content));
  document.body.append(gate);
}
function leaveScreen() { if (gate) gate.remove(); gate = null; }

export function showLogin(message = '') {
  const input = h('input', { name: 'code', autocomplete: 'one-time-code', autocapitalize: 'characters', spellcheck: 'false', required: true, maxlength: 128, placeholder: 'Ton code', 'aria-label': 'Code d’accès' });
  const error = h('p', { class: 'erreur-champ', role: 'alert' }, message);
  const button = h('button', { type: 'submit', class: 'btn primaire plein' }, 'Entrer');
  screen([h('h1', { class: 'nom-marque' }, 'Cartel AI'), h('p', { class: 'doux' }, 'Entre le code d’accès que tu as reçu.'),
    h('form', { class: 'vertical', onsubmit: async (event) => {
      event.preventDefault();
      error.textContent = '';
      button.disabled = true;
      gate.querySelector('.marque').className = 'marque pense';
      try { await enter(await post('/api/guest/login', { code: input.value.trim() })); } catch (err) {
        error.textContent = err.message;
        button.disabled = false;
        if (gate) gate.querySelector('.marque').className = 'marque';
        input.select();
      }
    } }, input, error, button)]);
  // Lien d'invitation : le code est après « # », donc jamais transmis au serveur ni journalisé.
  const code = decodeURIComponent(location.hash.slice(1));
  if (/^CARTEL-/i.test(code)) { input.value = code; history.replaceState(null, '', location.pathname); }
  input.focus();
}
function askPseudo(change) {
  if (gate && gate.dataset.pseudo) return;
  const input = h('input', { autocomplete: 'nickname', required: true, minlength: 3, maxlength: 24, value: change ? app.guest.pseudo || '' : '', 'aria-label': 'Pseudo' });
  const error = h('p', { class: 'erreur-champ', role: 'alert' });
  const ideas = h('div', { class: 'rangee centre' });
  screen([h('h1', null, change ? 'Changer de pseudo' : 'Choisis ton pseudo'),
    h('p', { class: 'doux' }, change ? 'Un changement est possible tous les 30 jours.' : '3 à 24 caractères : lettres, chiffres, point ou tiret.'),
    h('form', { class: 'vertical', onsubmit: async (event) => {
      event.preventDefault();
      fill(ideas);
      error.textContent = '';
      try {
        const data = await post('/api/guest/pseudo', { pseudo: input.value });
        leaveScreen();
        apply(data);
        emit('ready');
      } catch (err) {
        error.textContent = err.message;
        fill(ideas, ((err.data && err.data.suggestions) || []).map((s) => h('button', { type: 'button', class: 'puce', onclick: () => { input.value = s; input.focus(); } }, s)));
      }
    } }, input, error, ideas, h('button', { type: 'submit', class: 'btn primaire plein' }, change ? 'Enregistrer' : 'Continuer'),
    change && h('button', { type: 'button', class: 'btn discret plein', onclick: leaveScreen }, 'Annuler'))]);
  gate.dataset.pseudo = '1';
  input.focus();
}
async function enter(data) {
  leaveScreen();
  apply(data);
  startLive();
  if (!app.guest.needsPseudo) emit('ready');
  await loadModels().catch((err) => toast(err.message, 'error'));
}
export async function startGuest() {
  try {
    const data = await json('/api/guest/me');
    if (data.authenticated) await enter(data);
    else showLogin(data.available === false ? 'L’accès invité est fermé pour le moment.' : '');
  } catch { showLogin('Connexion impossible. Vérifie ta connexion puis recharge la page.'); }
}

/* ---------------- Compte et messages restants ---------------- */
function drawAccount() {
  const g = app.guest;
  if (!g) return;
  const share = g.messageQuota ? Math.max(0, Math.min(100, (g.messagesRemaining / g.messageQuota) * 100)) : 0;
  const low = g.messagesRemaining <= Math.max(3, g.messageQuota * 0.1);
  const button = h('button', { type: 'button', class: 'compte', 'aria-haspopup': 'menu', onclick: () => menu(button, [
    h('div', { class: 'menu-info' }, h('strong', null, plural(g.messagesRemaining, 'message restant', 'messages restants')),
      h('small', null, 'Aujourd’hui : ' + g.messagesToday + ' sur ' + fmtInt(g.dailyLimit)),
      g.renewsAt && h('small', null, 'Recharge le ' + fmtDate(g.renewsAt)), g.accessUntil && h('small', null, 'Accès jusqu’au ' + fmtDate(g.accessUntil))),
    '-',
    app.policy && app.policy.quotaRequests && { icon: 'bell', label: g.requestPending ? 'Demande envoyée' : 'Demander des messages', disabled: g.requestPending, run: requestQuota },
    { icon: 'gear', label: 'Réglages', run: () => openSettings() },
    { icon: 'edit', label: 'Changer de pseudo', run: () => askPseudo(true) },
    { icon: 'logout', label: 'Se déconnecter', run: logout },
  ]) }, h('span', { class: 'avatar' }, (g.pseudo || g.name || 'I').slice(0, 2).toUpperCase()),
  h('span', { class: 'compte-texte' }, h('strong', null, g.pseudo || g.name || 'Invité'),
    h('small', null, plural(g.messagesRemaining, 'message restant', 'messages restants')),
    h('span', { class: 'jauge' + (low ? ' basse' : ''), role: 'meter', 'aria-valuemin': 0, 'aria-valuemax': g.messageQuota, 'aria-valuenow': g.messagesRemaining, 'aria-label': 'Messages restants' }, h('i', { style: { width: share + '%' } }))));
  fill($('#cote-pied'), button);
  const top = $('#quota-haut');
  top.hidden = !low;
  top.textContent = plural(g.messagesRemaining, 'message restant', 'messages restants');
}
export function requestQuota() {
  if (!app.policy || !app.policy.quotaRequests) { toast('Tu n’as plus de messages. Demande à l’administrateur de t’en ajouter.', 'error'); return; }
  if (app.guest.requestPending) { toast('Ta demande est déjà envoyée.'); return; }
  const input = h('textarea', { rows: 3, maxlength: 300, placeholder: 'Ex. J’ai un exposé à finir cette semaine' });
  const box = modal({ title: 'Demander des messages', body: h('form', { id: 'form-demande', class: 'vertical', onsubmit: async (event) => {
    event.preventDefault();
    try {
      apply(await post('/api/guest/request-quota', { text: input.value }));
      box.close();
      toast('Demande envoyée. Tes messages s’ajouteront ici dès l’accord de l’administrateur.');
    } catch (err) { toast(err.message, 'error'); }
  } }, h('p', { class: 'doux' }, 'Il te reste ' + plural(app.guest.messagesRemaining, 'message') + '.'), h('label', { class: 'champ' }, h('span', null, 'Un mot pour l’administrateur (facultatif)'), input)),
  footer: h('button', { type: 'submit', form: 'form-demande', class: 'btn primaire' }, 'Envoyer la demande') });
}
async function logout() {
  const wipe = h('input', { type: 'checkbox' });
  const ok = await new Promise((resolve) => {
    let answer = false;
    const box = modal({ title: 'Se déconnecter ?', onClose: () => resolve(answer), body: h('div', { class: 'vertical' },
      app.guest.kind === 'named' && h('p', { class: 'doux' }, 'Ton code ne sert qu’une fois : il faudra en demander un nouveau pour revenir.'),
      h('label', { class: 'rangee' }, wipe, 'Effacer aussi mes conversations de cet appareil')),
    footer: [h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Annuler'), h('button', { type: 'button', class: 'btn primaire', onclick: () => { answer = true; box.close(); } }, 'Se déconnecter')] });
  });
  if (!ok) return;
  await post('/api/guest/logout').catch(() => {});
  if (wipe.checked) await deleteAll();
  stopLive();
  app.guest = null;
  signature = '';
  showLogin();
}

/* ---------------- Annonce ---------------- */
function drawAnnouncement() {
  const box = $('#annonce');
  const a = app.policy && app.policy.announcement;
  let closed = null;
  try { closed = localStorage.getItem('cartel_annonce_vue'); } catch { /* ignoré */ }
  box.hidden = !a || closed === a.id;
  if (box.hidden) return;
  box.className = 'annonce ' + a.level;
  fill(box, icon('bell', 17), h('p', null, a.text), h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Fermer l’annonce', onclick: () => {
    try { localStorage.setItem('cartel_annonce_vue', a.id); } catch { /* ignoré */ }
    box.hidden = true;
  } }, icon('close', 16)));
}
on('request-quota', requestQuota);
