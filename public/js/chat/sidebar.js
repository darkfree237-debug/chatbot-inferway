/* Barre latérale : nouvelle conversation, espaces, historique. */
import { $, confirmBox, fill, h, icon, iconButton, mark, menu, promptBox, toast } from '../core/dom.js';
import { GUEST } from '../core/api.js';
import { app, deleteConv, emit, on, saveConv, setActive, titleOf } from './state.js';
import { isRunning } from './engine.js';
import { exportMarkdown } from './settings.js';
import { openSpace } from './spaces.js';

const mobile = () => matchMedia('(max-width: 900px)').matches;
const COLLAPSED = 'cartel_ai_sidebar_collapsed';
export function toggleSidebar(open) {
  const body = document.body.classList;
  if (mobile()) body.toggle('cote-ouvert', open);
  else {
    body.toggle('cote-replie', open === undefined ? undefined : !open);
    try { localStorage.setItem(COLLAPSED, body.contains('cote-replie') ? '1' : '0'); } catch { /* ignoré */ }
  }
}
export const closeOnMobile = () => document.body.classList.remove('cote-ouvert');

export function convMenu(anchor, conv) {
  const spaces = [...app.spaces.values()];
  menu(anchor, [
    { icon: 'pin', label: conv.pinned ? 'Désépingler' : 'Épingler', run: () => { conv.pinned = !conv.pinned; saveConv(conv); } },
    { icon: 'edit', label: 'Renommer', run: async () => {
      const title = await promptBox({ title: 'Renommer la conversation', label: 'Titre', value: titleOf(conv) });
      if (title) { conv.title = title.slice(0, 120); saveConv(conv); emit('conv-changed', conv); }
    } },
    spaces.length > 0 && { icon: 'folder', label: 'Ranger dans un espace', run: () => setTimeout(() => menu(anchor, [
      ...spaces.map((s) => ({ icon: 'folder', label: s.name, active: conv.spaceId === s.id, run: () => { conv.spaceId = s.id; saveConv(conv); emit('conv-changed', conv); } })),
      conv.spaceId && { label: 'Sortir de l’espace', run: () => { conv.spaceId = null; saveConv(conv); emit('conv-changed', conv); } }])) },
    { icon: 'download', label: 'Exporter en Markdown', run: () => exportMarkdown(conv) },
    '-',
    { icon: 'trash', label: 'Supprimer', danger: true, run: async () => {
      if (isRunning(conv)) { toast('Arrête d’abord la réponse en cours.', 'error'); return; }
      if (await confirmBox({ title: 'Supprimer cette conversation ?', text: '« ' + titleOf(conv) + ' » sera effacée de ce navigateur. Cette action est définitive.', ok: 'Supprimer' })) deleteConv(conv.id);
    } },
  ], { align: 'end' });
}
function item(conv) {
  const active = conv.id === app.activeId;
  const more = iconButton('dots', 'Options de la conversation', (event) => { event.stopPropagation(); convMenu(more, conv); });
  return h('li', { class: 'conv' + (active ? ' active' : '') },
    h('button', { type: 'button', 'aria-current': active ? 'page' : null, onclick: () => { app.spaceId = null; setActive(conv.id); closeOnMobile(); } },
      isRunning(conv) ? mark(15, 'pense') : conv.pinned ? icon('pin', 15) : null, h('span', null, titleOf(conv))), more);
}
function groups() {
  const list = [...app.convs.values()].filter((c) => c.leaf && !c.sideOf && !c.temporary).sort((a, b) => b.updatedAt - a.updatedAt);
  const day = new Date(); day.setHours(0, 0, 0, 0);
  const start = day.getTime();
  const out = [['Épinglées', []], ['Aujourd’hui', []], ['Hier', []], ['7 derniers jours', []], ['30 derniers jours', []], ['Plus ancien', []]];
  for (const c of list) {
    const age = c.updatedAt;
    out[c.pinned ? 0 : age >= start ? 1 : age >= start - 864e5 ? 2 : age >= start - 7 * 864e5 ? 3 : age >= start - 30 * 864e5 ? 4 : 5][1].push(c);
  }
  return out.filter(([, items]) => items.length);
}
export function drawList() {
  const spaces = [...app.spaces.values()].sort((a, b) => a.name.localeCompare(b.name, 'fr'));
  const list = groups();
  fill($('#historique'),
    h('section', null, h('header', null, h('h2', null, 'Espaces'), iconButton('plus', 'Nouvel espace', () => openSpace(null))),
      spaces.length > 0 && h('ul', null, spaces.map((s) => h('li', { class: 'conv' + (app.spaceId === s.id && !app.activeId ? ' active' : '') },
        h('button', { type: 'button', onclick: () => { openSpace(s.id); closeOnMobile(); } }, icon('folder', 16), h('span', null, s.name)))))),
    list.map(([label, items]) => h('section', null, h('header', null, h('h2', null, label)), h('ul', null, items.map(item)))),
    !list.length && h('p', { class: 'vide petit' }, 'Tes conversations apparaîtront ici.'));
}
export function initSidebar() {
  try { document.body.classList.toggle('cote-replie', localStorage.getItem(COLLAPSED) === '1'); } catch { /* ignoré */ }
  fill($('#cote-haut'), h('a', { href: GUEST ? '/invite' : '/', class: 'marque-lien', onclick: (event) => { event.preventDefault(); emit('new'); } },
    mark(30, 'assemble'), h('span', { class: 'nom-marque' }, 'Cartel AI')),
  iconButton('sidebar', 'Replier la barre (Ctrl+B)', () => toggleSidebar(false)));
  fill($('#cote-actions'),
    h('button', { type: 'button', class: 'cote-action neuf', onclick: () => { emit('new'); closeOnMobile(); } }, icon('plus'), h('span', null, 'Nouvelle conversation')),
    h('button', { type: 'button', class: 'cote-action', onclick: () => { emit('search'); closeOnMobile(); } }, icon('search'), h('span', null, 'Rechercher'), h('kbd', null, 'Ctrl K')));
  $('#ecran').addEventListener('click', closeOnMobile);
  for (const event of ['list', 'active', 'running', 'space']) on(event, drawList);
  drawList();
}
