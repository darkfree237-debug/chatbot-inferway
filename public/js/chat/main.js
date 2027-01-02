/* Point d'entrée du chat : assemble les modules et relie les événements. */
import { $, fill, h, icon, iconButton, mark, toast } from '../core/dom.js';
import { ACCESS_IDS, GUEST, json, serverKeys, getKey } from '../core/api.js';
import {
  activeConv, app, createConv, emit, loadAll, on, path, saveConv, setActive, sideConv, titleOf,
} from './state.js';
import { anyRunning } from './engine.js';
import { ChatView } from './view.js';
import { Composer } from './composer.js';
import { closePanel, listArtifacts, openArtifact } from './artifacts.js';
import { convMenu, initSidebar, toggleSidebar } from './sidebar.js';
import { drawSpace } from './spaces.js';
import { applyTheme, openConvSettings, openSettings } from './settings.js';
import { loadModels, openPicker } from './models.js';
import { openPalette } from './palette.js';
import { beat, startGuest } from './guest.js';
import { watchVersion } from '../core/version.js';

/* Brouillon de conversation : enregistré seulement au premier message. */
let blank = null;
const current = () => activeConv() || blank || (blank = createConv());
let view;
let composer;
let side = null; // { view, composer, conv }

/* ---------------- Accueil ---------------- */
const IDEAS = [
  { icon: 'eye', title: 'Créer une page', text: 'Crée une page web interactive, dans un seul fichier : un calculateur de devis pour un artisan, avec lignes modifiables, remise et total.' },
  { icon: 'file', title: 'Écrire un document', text: 'Écris une lettre de motivation complète et bien présentée pour un poste de ' },
  { icon: 'zip', title: 'Lancer un projet', mode: 'project', text: 'Crée un site vitrine pour un restaurant : accueil, menu, contact, avec un README.' },
  { icon: 'image', title: 'Créer une image', mode: 'image', text: 'Une affiche pour un concert de jazz au bord du fleuve, au coucher du soleil' },
];
function greeting() {
  const hour = new Date().getHours();
  const name = GUEST ? app.guest && app.guest.pseudo : app.settings.name;
  return (hour < 5 || hour >= 18 ? 'Bonsoir' : 'Bonjour') + (name ? ', ' + name : '');
}
function drawWelcome() {
  const box = $('#accueil');
  const conv = current();
  const empty = !conv.leaf && !(app.spaceId && !app.activeId);
  box.hidden = !empty;
  document.body.classList.toggle('vierge', !conv.leaf);
  if (!empty) return;
  const ready = GUEST || ACCESS_IDS.some((id) => getKey(id) || serverKeys[id]);
  const text = conv.temporary ? 'Cette conversation ne sera pas enregistrée.'
    : (app.policy && app.policy.welcome) || (ready ? 'Que veux-tu faire aujourd’hui ?' : 'Ajoute une clé pour commencer.');
  const keyState = [ready, conv.temporary, greeting(), text].join('|');
  if (box.dataset.etat === keyState) return;
  box.dataset.etat = keyState;
  fill(box, mark(72, 'assemble'), h('h1', null, greeting()), h('p', { class: 'doux' }, text),
    !ready && h('button', { type: 'button', class: 'btn primaire', onclick: () => openSettings('acces') }, icon('key', 17), 'Ajouter ma clé'),
    ready && !conv.temporary && h('div', { class: 'idees' }, IDEAS.filter((i) => composer.allowed(i.mode)).map((idea) => h('button', { type: 'button', onclick: () => {
      if (idea.mode && composer.mode !== idea.mode) composer.setMode(idea.mode);
      composer.setText(idea.text, true);
    } }, icon(idea.icon, 18), idea.title))));
}

/* ---------------- Barre du haut ---------------- */
function drawTop() {
  const conv = activeConv();
  const bar = $('#haut');
  const files = conv ? listArtifacts(conv) : [];
  const title = conv && conv.leaf ? h('button', { type: 'button', class: 'titre-conv', onclick: (event) => convMenu(event.currentTarget, conv) },
    conv.spaceId && app.spaces.get(conv.spaceId) && h('small', null, app.spaces.get(conv.spaceId).name + ' /'), h('span', null, titleOf(conv)), icon('chev', 15)) : null;
  fill(bar,
    iconButton('sidebar', 'Ouvrir la barre (Ctrl+B)', () => toggleSidebar(true), 'ouvre-cote'), title,
    conv && conv.temporary && h('span', { class: 'etiquette' }, icon('ghost', 14), 'Temporaire'),
    h('span', { class: 'pousse' }),
    !(conv && conv.leaf) && iconButton('ghost', 'Conversation temporaire, non enregistrée', () => {
      const temporary = !current().temporary;
      startNew({ temporary });
    }, current().temporary ? 'actif' : ''),
    files.length > 0 && iconButton('panel', 'Fichiers de la conversation', () => {
      if (!$('#volet').hidden && $('#volet').dataset.contenu === 'fichier') { closePanel(); return; }
      const last = files[files.length - 1];
      const version = last.versions[last.versions.length - 1];
      openArtifact(conv, last.key, version.node, version.index);
    }),
    conv && conv.leaf && !conv.temporary && iconButton('chat', 'Chat parallèle sur cette conversation', toggleSide, side ? 'actif' : ''));
}

/* ---------------- Chat parallèle ---------------- */
function showPanel(content) {
  const panel = $('#volet');
  panel.dataset.contenu = content;
  panel.hidden = false;
  document.body.classList.add('volet-ouvert');
}
function toggleSide() {
  if (side) { closePanel(); return; }
  const main = activeConv();
  const conv = sideConv(main.id) || createConv({ sideOf: main.id, title: titleOf(main), access: main.access, model: main.model });
  showPanel('parallele');
  const scroll = h('div', { class: 'defile' });
  const foot = h('div', { class: 'volet-saisie' });
  fill($('#volet'), h('header', { class: 'volet-tete' }, h('h2', null, 'Chat parallèle'), h('span', { class: 'pousse' }), iconButton('close', 'Fermer', closePanel)),
    !conv.leaf && h('p', { class: 'volet-aide doux' }, 'Pose une question sur la conversation principale sans la modifier. Cartel AI la lit en entier.'), scroll, foot);
  side = { conv };
  side.view = new ChatView(scroll, { compact: true });
  side.composer = new Composer(foot, { getConv: () => conv, compact: true });
  side.view.show(conv);
  side.composer.input.focus();
  drawTop();
}

/* ---------------- Navigation ---------------- */
let shownId;
function showActive() {
  const conv = activeConv();
  if (conv) app.spaceId = null;
  if (!conv && blank && !blank.leaf) blank.spaceId = app.spaceId;
  composer.switchTo(shownId, app.activeId);
  shownId = app.activeId;
  view.show(conv && conv.leaf ? conv : null);
  if (side) closePanel();
  composer.draw();
  drawWelcome();
  drawTop();
  drawSpace();
  document.title = conv && conv.leaf ? titleOf(conv) + ' | Cartel AI' : 'Cartel AI';
}
function startNew(fields = {}) {
  app.spaceId = fields.spaceId || null;
  blank = createConv(fields);
  if (app.activeId === null) { showActive(); emit('space'); } else setActive(null);
  if (matchMedia('(hover: hover)').matches) composer.input.focus();
}
function fork({ conv, node }) {
  const copy = { ...structuredClone(conv), id: createConv().id, title: titleOf(conv) + ' (suite)', pinned: false, createdAt: Date.now(), updatedAt: Date.now() };
  const kept = path(copy, node.id);
  copy.nodes = Object.fromEntries(kept.map((n) => [n.id, n]));
  copy.leaf = node.id;
  saveConv(copy);
  setActive(copy.id);
  toast('Nouvelle conversation créée à partir d’ici.');
}

function bind() {
  on('active', showActive);
  on('space', () => { if (blank) blank.spaceId = app.spaceId; drawWelcome(); drawTop(); });
  on('new', () => startNew());
  on('fork', fork);
  on('panel', (content) => { if (side) { side = null; } showPanel(content); drawTop(); });
  on('panel-closed', () => { side = null; drawTop(); });
  on('sent', (conv) => {
    // Premier message : le brouillon devient une vraie conversation.
    if (conv === blank) {
      blank = null;
      composer.drafts.delete(null);
      app.spaceId = null;
      shownId = conv.id;
      view.conv = conv;
      setActive(conv.id);
    }
    drawWelcome();
    drawTop();
  });
  on('node', ({ conv, node }) => { if (conv.id === app.activeId && !node.streaming) drawTop(); });
  on('running', () => { if (GUEST && !anyRunning()) beat(); });
  on('conv-changed', () => { view.render(true); drawTop(); drawWelcome(); });
  on('settings', drawWelcome);
  on('guest', drawWelcome);
  on('ready', () => { drawWelcome(); composer.draw(); });
  on('models', () => {
    // Un modèle retiré entre-temps est remplacé par un modèle disponible.
    const conv = current();
    if (!conv.leaf && app.models[conv.access].length && !app.models[conv.access].some((m) => m.id === conv.model)) Object.assign(conv, pickChat());
    if (!conv.leaf && !app.models[conv.access].length) Object.assign(conv, pickChat());
    if (GUEST && conv.leaf && !app.models[conv.access].some((m) => m.id === conv.model)) Object.assign(conv, pickChat());
    composer.draw();
  });
  on('open-models', (conv) => {
    if (conv.pick) openPicker({ access: conv.access, model: conv.model, effort: conv.effort, need: conv.need, pick: conv.pick });
    else composer.pickModel();
  });
  on('open-settings', openSettings);
  on('open-conv-settings', openConvSettings);
  on('ask', (text) => composer.setText(text, true));
  on('search', search);
  on('storage-full', () => toast('Espace de stockage plein : exporte puis supprime d’anciennes conversations.', 'error', { label: 'Ouvrir', run: () => openSettings('donnees') }));

  document.addEventListener('keydown', (event) => {
    const command = event.ctrlKey || event.metaKey;
    const key = event.key.toLowerCase();
    if (command && key === 'k') { event.preventDefault(); if (!$('dialog[open]')) search(); }
    if (command && key === 'b') { event.preventDefault(); toggleSidebar(); }
    if (command && event.shiftKey && key === 'o') { event.preventDefault(); startNew(); }
    if (event.key === 'Escape' && !$('dialog[open]') && !$('#volet').hidden && innerWidth < 900) closePanel();
  });
  // Écrire n'importe où sur la page place le texte dans la zone de message.
  document.addEventListener('keypress', (event) => {
    if (event.ctrlKey || event.metaKey || event.altKey || event.key.length !== 1 || $('dialog[open]') || $('.entree')) return;
    if (/^(INPUT|TEXTAREA|SELECT|BUTTON|SUMMARY)$/.test(document.activeElement.tagName)) return;
    composer.input.focus();
  });
  addEventListener('beforeunload', (event) => { if (anyRunning()) event.preventDefault(); });
}
function pickChat() {
  const settings = app.settings;
  const usable = (access, id) => app.models[access].some((m) => m.id === id && !m.can.makeImages);
  if (usable(settings.access, settings.model)) return { access: settings.access, model: settings.model };
  const fresh = createConv();
  return { access: fresh.access, model: fresh.model };
}
function search() {
  openPalette([
    { icon: 'plus', label: 'Nouvelle conversation', run: () => startNew() },
    { icon: 'ghost', label: 'Conversation temporaire', run: () => startNew({ temporary: true }) },
    { icon: 'sliders', label: 'Changer de modèle', run: () => composer.pickModel() },
    { icon: 'gear', label: 'Réglages', run: () => openSettings() },
  ]);
}
function ownerAccount() {
  fill($('#cote-pied'), h('button', { type: 'button', class: 'compte', onclick: () => openSettings() },
    h('span', { class: 'avatar' }, app.settings.name ? app.settings.name.slice(0, 2).toUpperCase() : icon('gear', 17)),
    h('span', { class: 'compte-texte' }, h('strong', null, app.settings.name || 'Réglages'), h('small', null, 'Propriétaire'))),
  h('a', { class: 'btn-ico', href: '/admin', title: 'Dashboard', 'aria-label': 'Ouvrir le dashboard' }, icon('chart')));
}

async function start() {
  applyTheme();
  document.body.classList.toggle('invite', GUEST);
  await loadAll();
  view = new ChatView($('#defile'));
  view.onscroll = (atEnd) => { $('#vers-bas').hidden = atEnd; };
  $('#vers-bas').append(icon('chev', 20));
  $('#vers-bas').addEventListener('click', () => view.toEnd(true));
  composer = new Composer($('#saisie'), { getConv: current });
  initSidebar();
  bind();
  showActive();
  document.body.classList.remove('charge');
  watchVersion(() => anyRunning() || composer.dirty);
  if (GUEST) { await startGuest(); return; }
  ownerAccount();
  on('settings', ownerAccount);
  try {
    const { config } = await json('/api/admin/me');
    Object.assign(serverKeys, { standard: config.standardKeyPresent, pro: config.proKeyPresent, max: config.maxKeyPresent });
  } catch { /* pas connecté au dashboard : clés du navigateur uniquement */ }
  await loadModels();
  drawWelcome();
}
start();
