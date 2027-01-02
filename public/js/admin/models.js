/* Modèles : quels accès et quels modèles les invités peuvent utiliser. */
import { emblem, fill, h, icon, iconButton, toast } from '../core/dom.js';
import { fold, plural } from '../core/format.js';
import { modelLogo } from '../core/logos.js';
import { json, post } from '../core/api.js';
import { act, data } from './store.js';

const CAPS = [['readImages', 'Lit les images', 'eye'], ['readFiles', 'Lit les fichiers', 'file'], ['makeFiles', 'Crée fichiers et ZIP', 'zip'],
  ['makeImages', 'Crée des images', 'image'], ['code', 'Code', 'cube'], ['reason', 'Réfléchit', 'brain'], ['fast', 'Rapide', 'send']];
const ORDER = { reflexion: 'Réflexion', polyvalent: 'Polyvalents', code: 'Code', vision: 'Vision', document: 'Documents scannés', image: 'Création d’images', rapide: 'Rapides et légers', autre: 'Spécialisés' };
let catalogs = null;
let tab = 'standard';

export function models(page) {
  const draft = { standard: null, max: null };
  let cap = null;
  let query = '';
  const tests = new Map();
  const tabs = h('div', { class: 'segments' });
  const head = h('div');
  const caps = h('div', { class: 'filtres' });
  const list = h('div', { class: 'liste-modeles' });
  const save = h('div', { class: 'enregistrer', hidden: true });
  const refresh = h('button', { type: 'button', class: 'btn', onclick: load }, icon('redo', 16), 'Actualiser');
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Modèles'), h('div', { class: 'pousse' }, refresh)), tabs, head,
    h('label', { class: 'recherche' }, icon('search'), h('input', { inputmode: 'search', placeholder: 'Chercher un modèle', 'aria-label': 'Chercher un modèle', oninput: (e) => { query = fold(e.target.value); draw(); } })), caps, list, save);

  async function load() {
    refresh.disabled = true;
    try {
      catalogs = Object.fromEntries((await json('/api/admin/catalog')).catalogs.map((c) => [c.access, c]));
      for (const id of ['standard', 'max']) draft[id] = new Set(catalogs[id].models.filter((m) => m.allowed).map((m) => m.id));
    } catch (err) { toast(err.message, 'error'); }
    refresh.disabled = false;
    draw();
  }
  const changed = (id) => catalogs && id !== 'pro' && (() => {
    const before = catalogs[id].models.filter((m) => m.allowed).map((m) => m.id);
    return before.length !== draft[id].size || before.some((m) => !draft[id].has(m));
  })();
  async function toggleAccess(id, value) {
    const allowedAccess = { ...data.stats.settings.allowedAccess, [id]: value };
    await act('/api/admin/settings', { allowedAccess }, catalogs[id].label + (value ? ' est ouvert aux invités.' : ' est fermé aux invités.'), 'PUT');
    draw();
  }
  async function submit() {
    const body = {};
    for (const id of ['standard', 'max']) {
      if (!changed(id)) continue;
      if (!draft[id].size) { toast('Garde au moins un modèle ' + catalogs[id].label + '. Pour tout fermer, coupe l’accès.', 'error'); return; }
      if (id === 'standard' && draft[id].size > 100) { toast('100 modèles Standard au maximum.', 'error'); return; }
      body[id === 'max' ? 'allowedModelsMax' : 'allowedModelsStandard'] = [...draft[id]];
    }
    if (await act('/api/admin/settings', body, 'Modèles enregistrés.', 'PUT')) {
      for (const id of Object.keys(draft)) for (const m of catalogs[id].models) m.allowed = draft[id].has(m.id);
      draw();
    }
  }
  async function test(id, model) {
    const key = id + model;
    tests.set(key, { wait: true });
    draw();
    try { tests.set(key, await post('/api/admin/test-model', { access: id, model })); } catch (err) { tests.set(key, { ok: false, message: err.message }); }
    draw();
  }
  function row(c, m) {
    const on = c.access === 'pro' || draft[c.access].has(m.id);
    const result = tests.get(c.access + m.id);
    return h('div', { class: 'ligne-modele' + (on ? '' : ' eteint') }, modelLogo(m, 18),
      h('label', null, h('span', null, h('strong', null, m.label), h('span', { class: 'capacites' }, CAPS.filter(([k]) => m.can[k]).map(([k, label, ico]) => h('span', { class: cap === k ? 'vise' : '' }, icon(ico, 14), label))),
        m.missing && h('small', { class: 'bloc-or' }, 'Absent de la liste du service en ce moment'),
        result && h('small', { class: result.wait ? 'doux' : result.ok ? 'bloc-vert' : 'erreur-champ' }, result.wait ? 'Test en cours…' : result.ok ? 'Répond en ' + (result.latency / 1000).toFixed(1).replace('.', ',') + ' s' : result.message)),
      h('small', { class: 'doux pousse' }, m.free ? 'Gratuit' : typeof m.priceOut === 'number' ? m.priceIn.toLocaleString('fr-FR') + ' $ / ' + m.priceOut.toLocaleString('fr-FR') + ' $' : ''),
      c.access !== 'pro' && h('span', { class: 'interrupteur' }, h('input', { type: 'checkbox', checked: on, disabled: !m.selectable, onchange: (e) => { if (e.target.checked) draft[c.access].add(m.id); else draft[c.access].delete(m.id); draw(); } }))),
      !m.can.makeImages && c.keyPresent ? iconButton('send', 'Tester ' + m.label + ' avec un vrai message', () => test(c.access, m.id)) : h('span', { class: 'vide-ico' }));
  }
  function draw() {
    fill(tabs, ['standard', 'pro', 'max'].map((id) => h('button', { type: 'button', 'aria-pressed': String(id === tab), onclick: () => { tab = id; cap = null; draw(); } }, emblem(id, 17), { standard: 'Standard', pro: 'Pro', max: 'Max' }[id], changed(id) && h('i', { class: 'point rouge' }))));
    if (!catalogs) { fill(list, h('p', { class: 'vide' }, 'Lecture des modèles…')); return; }
    const c = catalogs[tab];
    const people = data.stats.proGuests;
    const state = !c.keyPresent ? 'Aucune clé enregistrée. Ajoute ' + { standard: 'CARTEL_STANDARD_API_KEY', pro: 'CARTEL_PRO_API_KEY', max: 'CARTEL_MAX_API_KEY' }[tab] + ' dans Altare puis redéploie.'
      : c.source === 'live' ? plural(c.models.length, 'modèle') + ', liste lue en ' + (c.latency / 1000).toFixed(1).replace('.', ',') + ' s.' : 'Le service ne répond pas (code ' + c.status + ').' + (tab === 'pro' ? '' : ' Voici la liste connue.');
    fill(head, h('div', { class: 'bloc acces-tete' }, emblem(tab, 40), h('label', { class: 'interrupteur' }, h('span', null, c.label + ' ouvert aux invités', h('small', null, state),
      tab === 'pro' && h('small', null, plural(people, 'personne autorisée', 'personnes autorisées') + '. L’autorisation se donne dans la fiche de chaque invité, et tous les modèles Pro sont alors inclus.')),
    h('input', { type: 'checkbox', checked: data.stats.settings.allowedAccess[tab], onchange: (e) => toggleAccess(tab, e.target.checked) }))));
    fill(caps, CAPS.filter(([k]) => c.models.some((m) => m.can[k])).map(([k, label, ico]) => h('button', { type: 'button', class: 'puce', 'aria-pressed': String(cap === k), onclick: () => { cap = cap === k ? null : k; draw(); } }, icon(ico, 15), label)));
    const shown = c.models.filter((m) => (!cap || m.can[cap]) && (!query || fold(m.label + ' ' + m.family).includes(query)));
    const pickable = shown.filter((m) => m.selectable);
    const scroll = scrollY;
    fill(list, tab !== 'pro' && c.models.length > 0 && h('div', { class: 'rangee' }, h('span', { class: 'doux' }, plural(draft[tab].size, 'modèle autorisé', 'modèles autorisés')), h('span', { class: 'pousse' }),
      h('button', { type: 'button', class: 'btn compact', onclick: () => { pickable.forEach((m) => draft[tab].add(m.id)); draw(); } }, 'Autoriser la sélection affichée'),
      h('button', { type: 'button', class: 'btn compact', onclick: () => { pickable.forEach((m) => draft[tab].delete(m.id)); draw(); } }, 'Tout retirer')),
    Object.entries(ORDER).map(([id, label]) => { const group = shown.filter((m) => m.category === id); return group.length && h('section', null, h('h2', null, label), group.map((m) => row(c, m))); }),
    !shown.length && h('p', { class: 'vide' }, c.models.length ? 'Aucun modèle ne correspond.' : 'Aucun modèle à afficher.'));
    scrollTo(0, scroll);
    const dirty = changed('standard') || changed('max');
    save.hidden = !dirty;
    fill(save, h('span', null, 'Modifications non enregistrées'), h('button', { type: 'button', class: 'btn compact pousse', onclick: () => { for (const id of Object.keys(draft)) draft[id] = new Set(catalogs[id].models.filter((m) => m.allowed).map((m) => m.id)); draw(); } }, 'Annuler'), h('button', { type: 'button', class: 'btn compact primaire', onclick: submit }, 'Enregistrer'));
  }
  draw();
  load();
  return null;
}
