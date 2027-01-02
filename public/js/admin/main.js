/* Dashboard : connexion, navigation et pages. */
import { $, emblem, fill, h, icon, mark } from '../core/dom.js';
import { json, post } from '../core/api.js';
import { watchVersion } from '../core/version.js';
import { data, onData, setStats, startLive, stopLive } from './store.js';
import { overview } from './overview.js';
import { guests } from './guests.js';
import { models } from './models.js';
import { journal, security, settings } from './settings.js';

const PAGES = {
  accueil: ['Accueil', 'chart', overview], invites: ['Invités', 'users', guests], modeles: ['Modèles', 'cube', models],
  reglages: ['Réglages', 'sliders', settings], journal: ['Journal', 'log', journal], securite: ['Sécurité', 'shield', security],
};
let update = null;
let page = 'accueil';

function go(id, options) {
  page = PAGES[id] ? id : 'accueil';
  if (location.hash.slice(1) !== page) history.pushState(null, '', '#' + page);
  const root = $('#page');
  update = PAGES[page][2](root, go, options);
  scrollTo(0, 0);
  drawRail();
}
function drawRail() {
  const { stats } = data;
  const badge = (id) => (id === 'accueil' && stats.requests.length ? h('b', { class: 'pastille', title: 'Demandes en attente' }, stats.requests.length) : id === 'invites' && stats.online ? h('small', null, stats.online + ' en ligne') : null);
  fill($('#rail'), h('a', { class: 'marque-lien', href: '#accueil', onclick: (e) => { e.preventDefault(); go('accueil'); } }, mark(30), h('span', { class: 'nom-marque' }, 'Cartel AI')),
    h('nav', { 'aria-label': 'Dashboard' }, Object.entries(PAGES).map(([id, [label, ico]]) => h('button', { type: 'button', 'aria-current': id === page ? 'page' : null, onclick: () => go(id) }, icon(ico), h('span', null, label), badge(id)))),
    h('footer', null, h('p', { class: 'direct' + (data.live ? ' oui' : '') }, h('i', { class: 'point' }), h('span', null, data.live ? 'En direct' : 'Reconnexion…')),
      !stats.settings.guestEnabled && h('p', { class: 'etiquette rouge' }, 'Accès invité coupé'),
      h('a', { href: '/' }, icon('chat', 17), h('span', null, 'Ouvrir le chat')),
      h('button', { type: 'button', onclick: async () => { await post('/api/admin/logout').catch(() => {}); stopLive(); login(); } }, icon('logout', 17), h('span', null, 'Se déconnecter'))));
}
function login(message = '') {
  document.querySelectorAll('dialog').forEach((d) => d.close());
  $('#tableau').hidden = true;
  const box = $('#connexion');
  box.hidden = false;
  const password = h('input', { type: 'password', autocomplete: 'current-password', required: true, 'aria-label': 'Mot de passe', placeholder: 'Mot de passe' });
  const error = h('p', { class: 'erreur-champ', role: 'alert' }, message);
  const sign = mark(68, 'assemble');
  fill(box, h('form', { onsubmit: async (event) => {
    event.preventDefault();
    error.textContent = '';
    sign.className = 'marque pense';
    try { await post('/api/admin/login', { password: password.value }); await enter(); } catch (err) { error.textContent = err.message; password.select(); }
    sign.className = 'marque';
  } }, sign, h('h1', null, 'Dashboard'), h('input', { type: 'text', autocomplete: 'username', value: 'admin', hidden: true }), password, error, h('button', { type: 'submit', class: 'btn primaire plein' }, 'Se connecter'), h('div', { class: 'rangee centre' }, ['standard', 'pro', 'max'].map((a) => emblem(a, 18)))));
  password.focus();
}
async function enter() {
  setStats(await json('/api/admin/stats'));
  $('#connexion').hidden = true;
  $('#tableau').hidden = false;
  startLive(() => login('Ta session est terminée. Connecte-toi à nouveau.'));
  go(location.hash.slice(1) || 'accueil');
}
onData((what) => {
  if ($('#tableau').hidden) return;
  if (what !== 'insights') drawRail();
  if (update) update(what);
});
addEventListener('popstate', () => { if (!$('#tableau').hidden) go(location.hash.slice(1)); });
watchVersion(() => Boolean($('dialog[open]')) || Boolean($('.enregistrer:not([hidden])')) || /^(INPUT|TEXTAREA)$/.test(document.activeElement.tagName));
enter().catch((err) => login(err.status === 401 ? '' : err.message));
