/* Sélecteur de modèles : classés par usage, filtrables par capacité. */
import { fill, h, icon, emblem, modal, toast } from '../core/dom.js';
import { fold, plural } from '../core/format.js';
import { modelLogo } from '../core/logos.js';
import { ACCESS, ACCESS_IDS, GUEST, call, hasAccess, json } from '../core/api.js';
import { app, emit, findModel, on, pickModel, saveSettings } from './state.js';

export const CAPS = [
  { id: 'readImages', label: 'Lit les images', icon: 'eye' },
  { id: 'readFiles', label: 'Lit les fichiers', icon: 'file' },
  { id: 'makeFiles', label: 'Crée fichiers et ZIP', icon: 'zip' },
  { id: 'makeImages', label: 'Crée des images', icon: 'image' },
  { id: 'code', label: 'Spécialiste du code', icon: 'cube' },
  { id: 'reason', label: 'Réfléchit', icon: 'brain' },
  { id: 'fast', label: 'Rapide', icon: 'send' },
];
const CATEGORIES = [
  ['reflexion', 'Réflexion', 'Sujets complexes, analyse, longs travaux'],
  ['polyvalent', 'Polyvalents', 'Écriture, questions, tâches du quotidien'],
  ['code', 'Code', 'Programmation et projets'],
  ['vision', 'Vision', 'Photos, captures, schémas'],
  ['document', 'Documents scannés', 'Lecture du texte dans une image'],
  ['image', 'Création d’images', 'À partir d’une description'],
  ['rapide', 'Rapides et légers', 'Réponses courtes, moins précis sur les sujets difficiles'],
  ['autre', 'Spécialisés', 'Usages particuliers'],
];
export const EFFORTS = { low: 'Léger', medium: 'Moyen', high: 'Élevé' };

/* Une liste venue d'un ancien serveur n'a pas encore de classement. */
function normalize(model) {
  if (!model || typeof model.id !== 'string') return null;
  const can = model.can || { readImages: model.vision === true, readFiles: model.imageGeneration !== true,
    makeFiles: model.imageGeneration !== true, makeImages: model.imageGeneration === true, reason: model.reasoning === true };
  return { category: 'polyvalent', ...model, label: model.label || model.id.replace(/^cartel\//, ''), can,
    imageSizes: Array.isArray(model.imageSizes) ? model.imageSizes : [] };
}
export function setModels(access, list) {
  const seen = new Set();
  app.models[access] = (list || []).map(normalize).filter((m) => m && !seen.has(m.id) && seen.add(m.id));
  emit('models');
}

export async function loadModels(only) {
  if (GUEST) {
    const data = await json('/api/guest/models');
    for (const access of ACCESS_IDS) setModels(access, (data.accesses || {})[access]);
    app.accessState = data.accessState || app.accessState;
    emit('models');
    return;
  }
  await Promise.all((only ? [only] : ACCESS_IDS).map(async (access) => {
    app.modelErrors[access] = '';
    if (!hasAccess(access)) { setModels(access, []); return; }
    try {
      const data = await (await call('models', access, {})).json();
      setModels(access, data.data);
      if (!app.models[access].length) app.modelErrors[access] = 'Aucun modèle pour le moment.';
    } catch (err) { app.modelErrors[access] = err.message; emit('models'); }
  }));
}

/* Onglets visibles : chez un invité, seulement les accès ouverts pour lui. */
export function visibleAccess() {
  if (!GUEST) return ACCESS_IDS;
  return ACCESS_IDS.filter((id) => app.models[id].length || (id === 'pro' && app.accessState && app.accessState.pro && app.accessState.pro.authorized));
}
const price = (m) => {
  if (m.free) return h('span', { class: 'etiquette vert' }, 'Gratuit');
  if (typeof m.priceIn !== 'number' || typeof m.priceOut !== 'number') return null;
  const f = (n) => n.toLocaleString('fr-FR', { maximumFractionDigits: 3 });
  return h('small', { class: 'prix', title: 'Prix par million de tokens : entrée, puis sortie' }, f(m.priceIn) + ' $ / ' + f(m.priceOut) + ' $');
};

/* Ouvre le sélecteur. `need` présélectionne une capacité ; `pick` reçoit
   { access, model }. */
export function openPicker({ access, model, effort, need, pick, onEffort }) {
  const tabs = visibleAccess();
  let tab = tabs.includes(access) ? access : tabs[0] || 'standard';
  let cap = need || null;
  if (need && !(app.models[tab] || []).some((m) => m.can[need])) {
    tab = tabs.find((t) => app.models[t].some((m) => m.can[need])) || tab;
  }
  let onlyFree = false;
  const search = h('input', { type: 'text', inputmode: 'search', placeholder: 'Chercher un modèle', 'aria-label': 'Chercher un modèle', oninput: () => draw() });
  const tabsEl = h('div', { class: 'segments', role: 'group', 'aria-label': 'Accès' });
  const capsEl = h('div', { class: 'filtres' });
  const list = h('div', { class: 'modeles' });
  const foot = h('div', { class: 'modeles-effort' });
  const box = modal({ title: 'Choisir un modèle', wide: true, cls: 'choix-modele', body: [
    h('div', { class: 'modeles-haut' }, tabs.length > 1 && tabsEl, h('label', { class: 'recherche' }, icon('search'), search), capsEl), list, foot],
  onClose: () => off() });
  const redraw = () => draw();
  on('models', redraw);
  const off = () => { closed = true; };
  let closed = false;

  const row = (m) => {
    const key = tab + ':' + m.id;
    const star = h('button', { type: 'button', class: 'btn-ico etoile', 'aria-pressed': String(app.settings.favorites.includes(key)),
      'aria-label': 'Favori', title: 'Favori', onclick: () => {
        const favs = app.settings.favorites;
        saveSettings({ favorites: favs.includes(key) ? favs.filter((f) => f !== key) : [...favs, key] });
        draw();
      } }, icon('star', 17));
    const selected = m.id === model && tab === access;
    return h('div', { class: 'modele' + (selected ? ' choisi' : '') },
      h('button', { type: 'button', class: 'modele-choix', 'aria-pressed': String(selected), onclick: () => { box.close(); pick({ access: tab, model: m.id }); } },
        modelLogo(m, 20),
        h('span', { class: 'modele-nom' }, h('strong', null, m.label),
          h('span', { class: 'capacites' }, CAPS.filter((c) => m.can[c.id]).map((c) => h('span', { class: c.id === cap ? 'vise' : '' }, icon(c.icon, 14), c.label)))),
        h('span', { class: 'modele-infos' }, price(m), m.ctx && h('small', { title: 'Quantité de texte que le modèle peut lire en une fois' }, 'Mémoire ' + m.ctx))),
      star);
  };
  function draw() {
    if (closed) return;
    const all = app.models[tab] || [];
    fill(tabsEl, tabs.map((id) => h('button', { type: 'button', 'aria-pressed': String(id === tab), onclick: () => { tab = id; draw(); } },
      emblem(id, 17), ACCESS[id].short, h('small', { class: 'doux' }, app.models[id].length || ''))));
    fill(capsEl, CAPS.filter((c) => all.some((m) => m.can[c.id])).map((c) => h('button', { type: 'button', class: 'puce', 'aria-pressed': String(cap === c.id),
      onclick: () => { cap = cap === c.id ? null : c.id; draw(); } }, icon(c.icon, 15), c.label)),
    all.some((m) => m.free) && all.some((m) => !m.free) && h('button', { type: 'button', class: 'puce', 'aria-pressed': String(onlyFree), onclick: () => { onlyFree = !onlyFree; draw(); } }, 'Gratuit'));
    const query = fold(search.value);
    const items = all.filter((m) => (!cap || m.can[cap]) && (!onlyFree || m.free) && (!query || fold(m.label + ' ' + (m.family || '')).includes(query)));
    const favorites = items.filter((m) => app.settings.favorites.includes(tab + ':' + m.id));
    const groups = [favorites.length && !query ? ['Favoris', '', favorites] : null,
      ...CATEGORIES.map(([id, label, hint]) => [label, hint, items.filter((m) => m.category === id && (query || !favorites.includes(m)))])].filter((g) => g && g[2].length);
    const problem = app.modelErrors[tab] || (GUEST && tab === 'pro' && !all.length && app.accessState && app.accessState.pro && app.accessState.pro.message);
    fill(list, problem && h('div', { class: 'erreur' }, h('p', null, problem)),
      !GUEST && !hasAccess(tab) && h('div', { class: 'vide' }, h('p', null, 'Ajoute ta clé ' + ACCESS[tab].label + ' pour voir ses modèles.'),
        h('button', { type: 'button', class: 'btn primaire', onclick: () => { box.close(); emit('open-settings', 'acces'); } }, 'Ajouter ma clé')),
      groups.map(([label, hint, models]) => h('section', null, h('header', null, h('h3', null, label), hint && h('small', null, hint)), models.map(row))),
      all.length > 0 && !items.length && h('p', { class: 'vide' }, 'Aucun modèle ne correspond. Retire un filtre ou change d’accès.'));
    const current = findModel(access, model);
    fill(foot, onEffort && current && current.can.reason && access !== 'pro' && [h('span', null, 'Effort de réflexion de ' + current.label),
      h('div', { class: 'segments' }, Object.entries(EFFORTS).map(([id, label]) => h('button', { type: 'button', 'aria-pressed': String(effort === id),
        onclick: () => { effort = id; onEffort(id); draw(); } }, label)))]);
    foot.hidden = !foot.childElementCount;
  }
  draw();
  if (!GUEST && hasAccess(tab) && !app.models[tab].length) loadModels(tab);
  const chosen = list.querySelector('.choisi');
  if (chosen && !need) chosen.scrollIntoView({ block: 'center' });
  if (matchMedia('(hover: hover)').matches) search.focus();
}

/* Passe à un modèle capable de `cap` s'il le faut. Renvoie false si aucun
   modèle ne convient. */
export function ensureCapable(conv, cap) {
  const current = findModel(conv.access, conv.model);
  if (current && current.can[cap]) return true;
  const choice = pickModel((m) => m.can[cap], conv.access);
  if (!choice) return false;
  Object.assign(conv, choice);
  toast('Modèle changé pour ' + findModel(choice.access, choice.model).label + ' : ' + CAPS.find((c) => c.id === cap).label.toLowerCase() + '.');
  emit('conv-changed', conv);
  return true;
}
export const modelCount = () => plural(ACCESS_IDS.reduce((n, a) => n + app.models[a].length, 0), 'modèle');
