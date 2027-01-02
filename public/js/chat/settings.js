/* Réglages : profil, mémoire, raccourcis, accès, données. */
import { confirmBox, download, fill, h, icon, iconButton, modal, pickFiles, promptBox, toast, emblem } from '../core/dom.js';
import { ACCESS, ACCESS_IDS, GUEST, getKey, serverKeys, setKey } from '../core/api.js';
import { fmtDateTime, plural } from '../core/format.js';
import { app, deleteAll, emit, exportAll, importAll, path, saveConv, saveSettings, titleOf } from './state.js';
import { loadModels } from './models.js';
import { STYLES } from './engine.js';

export function applyTheme(choice) {
  try { if (choice) localStorage.setItem('cartel_theme', choice); choice = choice || localStorage.getItem('cartel_theme') || 'dark'; } catch { choice = choice || 'dark'; }
  const light = choice === 'light' || (choice === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
  return choice;
}
matchMedia('(prefers-color-scheme: light)').addEventListener('change', () => applyTheme());

export function exportMarkdown(conv) {
  const parts = ['# ' + titleOf(conv), 'Exporté le ' + fmtDateTime(Date.now())];
  for (const node of path(conv)) {
    const who = node.role === 'user' ? 'Moi' : 'Cartel AI' + (node.model ? ' (' + node.model.replace(/^cartel\//, '') + ')' : '');
    const files = (node.attachments || []).map((a) => '- Pièce jointe : ' + a.name).join('\n');
    parts.push('## ' + who, files, node.image ? '_Image créée : ' + node.image.prompt + '_' : '', node.content);
  }
  const name = titleOf(conv).normalize('NFD').replace(/[^\w -]/g, '').trim().replace(/\s+/g, '-').slice(0, 60) || 'conversation';
  download(parts.filter(Boolean).join('\n\n') + '\n', name + '.md', 'text/markdown;charset=utf-8');
}
const field = (label, control, hint) => h('label', { class: 'champ' }, h('span', null, label), control, hint && h('small', null, hint));
const toggle = (label, hint, value, change) => h('label', { class: 'interrupteur' }, h('span', null, label, hint && h('small', null, hint)),
  h('input', { type: 'checkbox', checked: value, onchange: (event) => change(event.target.checked) }));

/* ---------------- Onglets ---------------- */
function general() {
  const theme = applyTheme();
  const themes = h('div', { class: 'segments' });
  const drawThemes = (current) => fill(themes, [['dark', 'Sombre'], ['light', 'Clair'], ['system', 'Système']].map(([id, label]) =>
    h('button', { type: 'button', 'aria-pressed': String(id === current), onclick: () => drawThemes(applyTheme(id)) }, label)));
  drawThemes(theme);
  return h('div', { class: 'vertical large' },
    h('div', { class: 'champ' }, h('span', null, 'Thème'), themes),
    !GUEST && field('Comment t’appeler', h('input', { value: app.settings.name, maxlength: 40, onchange: (e) => saveSettings({ name: e.target.value.trim() }) })),
    field('Préférences pour toutes les réponses', h('textarea', { value: app.settings.instructions, rows: 5, maxlength: 6000,
      placeholder: 'Ex. Je suis étudiant en droit. Tutoie-moi et donne toujours un exemple.', onchange: (e) => saveSettings({ instructions: e.target.value.trim() }) })),
    field('Style par défaut', h('select', { onchange: (e) => saveSettings({ style: e.target.value }) },
      Object.entries(STYLES).map(([id, s]) => h('option', { value: id, selected: app.settings.style === id }, s.label + ' : ' + s.hint.toLowerCase()))), 'S’applique aux nouvelles conversations.'),
    toggle('Entrée envoie le message', 'Maj + Entrée pour aller à la ligne. Sans effet sur téléphone.', app.settings.enterSends, (v) => saveSettings({ enterSends: v })),
    toggle('Afficher la consommation', 'Tokens' + (GUEST ? '' : ' et coût estimé') + ' sous chaque réponse.', app.settings.showCost, (v) => { saveSettings({ showCost: v }); emit('conv-changed'); }));
}
function editableList({ items, draw, add, empty }) {
  return h('div', { class: 'vertical' }, items.length ? h('ul', { class: 'lignes' }, items.map(draw)) : h('p', { class: 'doux' }, empty), add);
}
function memory(redraw) {
  const save = (list) => { saveSettings({ memory: list }); redraw(); };
  const input = h('input', { maxlength: 300, placeholder: 'Ex. Je gère une boutique de tissus à Douala', 'aria-label': 'À retenir' });
  return h('div', { class: 'vertical' },
    h('p', { class: 'doux' }, 'Ces informations accompagnent chaque message. Tu décides de ce qui est retenu.'),
    editableList({ items: app.settings.memory, empty: 'Rien de retenu pour l’instant.',
      draw: (text, i) => h('li', null, h('span', null, icon('brain', 16), h('span', null, text)),
        iconButton('close', 'Oublier', () => save(app.settings.memory.filter((_, k) => k !== i)))),
      add: h('form', { class: 'rangee', onsubmit: (event) => {
        event.preventDefault();
        const value = input.value.trim();
        if (value) save([...app.settings.memory, value].slice(-60));
      } }, h('span', { class: 'grandit' }, input), h('button', { class: 'btn primaire', type: 'submit' }, 'Retenir')) }));
}
function shortcuts(redraw) {
  const edit = async (prompt) => {
    const name = await promptBox({ title: prompt ? 'Modifier le raccourci' : 'Nouveau raccourci', label: 'Nom, sans espace', value: prompt ? prompt.name : '', ok: 'Continuer', placeholder: 'devis' });
    if (!name) return;
    const text = await promptBox({ title: '/' + name.replace(/[\s/]+/g, '-'), label: 'Texte inséré', value: prompt ? prompt.text : '', multiline: true });
    if (!text) return;
    saveSettings({ prompts: [...app.settings.prompts.filter((p) => p !== prompt), { name: name.replace(/[\s/]+/g, '-').slice(0, 30), text }] });
    redraw();
  };
  return h('div', { class: 'vertical' },
    h('p', { class: 'doux' }, 'Tape / dans la zone de message pour retrouver tes raccourcis et les commandes fournies.'),
    editableList({ items: app.settings.prompts, empty: 'Aucun raccourci personnel.',
      draw: (p) => h('li', null, h('button', { type: 'button', onclick: () => edit(p) }, h('span', null, '/' + p.name), h('small', null, p.text.slice(0, 60))),
        iconButton('close', 'Supprimer', () => { saveSettings({ prompts: app.settings.prompts.filter((x) => x !== p) }); redraw(); })),
      add: h('div', null, h('button', { type: 'button', class: 'btn', onclick: () => edit(null) }, icon('plus', 16), 'Ajouter un raccourci')) }));
}
function accesses(redraw) {
  return h('div', { class: 'vertical large' }, ACCESS_IDS.map((id) => {
    const info = ACCESS[id];
    const input = h('input', { type: 'password', autocomplete: 'off', spellcheck: 'false', value: getKey(id), placeholder: serverKeys[id] ? 'Celle du serveur est utilisée' : 'Colle ta clé', 'aria-label': 'Clé ' + info.label });
    const status = h('p', { class: 'petit doux', role: 'status' });
    const show = () => {
      const count = app.models[id].length;
      status.textContent = app.modelErrors[id] || (count ? plural(count, 'modèle') + ' disponibles.' : serverKeys[id] || getKey(id) ? '' : 'Aucune clé.');
      status.classList.toggle('erreur-champ', Boolean(app.modelErrors[id]));
    };
    show();
    const save = async (event) => {
      event.preventDefault();
      setKey(id, input.value.trim());
      status.textContent = 'Vérification…';
      await loadModels(id);
      show();
      if (!app.modelErrors[id] && app.models[id].length) toast(info.label + ' est prêt.');
    };
    return h('form', { class: 'acces', onsubmit: save }, emblem(id, 34), h('div', { class: 'vertical' },
      h('strong', null, info.label), h('div', { class: 'rangee' }, h('span', { class: 'grandit' }, input), h('button', { type: 'submit', class: 'btn primaire' }, 'Enregistrer'),
        getKey(id) && h('button', { type: 'button', class: 'btn discret', onclick: () => { setKey(id, ''); loadModels(id); redraw(); } }, 'Retirer')), status));
  }), h('p', { class: 'doux petit' }, 'Tes clés restent dans ce navigateur. ', h('a', { href: '/admin' }, 'Connecte-toi au dashboard'), ' pour utiliser celles du serveur sans les recopier.'));
}
function data(redraw, close) {
  return h('div', { class: 'vertical large' },
    h('p', { class: 'doux' }, 'Tes conversations sont enregistrées dans ce navigateur seulement. Pour changer d’appareil, exporte-les ici puis importe-les là-bas.'),
    h('div', { class: 'rangee' },
      h('button', { type: 'button', class: 'btn', onclick: () => download(JSON.stringify(exportAll()), 'cartel-ai-conversations.json', 'application/json') }, icon('download', 16), 'Exporter tout'),
      h('button', { type: 'button', class: 'btn', onclick: async () => {
        const [file] = await pickFiles({ accept: '.json', multiple: false });
        if (!file) return;
        try { toast(plural(await importAll(JSON.parse(await file.text())), 'conversation') + ' importées.'); redraw(); } catch (err) {
          toast(err instanceof SyntaxError ? 'Ce fichier est illisible.' : err.message, 'error');
        }
      } }, icon('upload', 16), 'Importer')),
    h('div', null, h('button', { type: 'button', class: 'btn danger', onclick: async () => {
      if (await confirmBox({ title: 'Tout effacer ?', text: 'Conversations, espaces et projets seront effacés de ce navigateur. Exporte-les d’abord si tu veux les garder.', ok: 'Tout effacer' })) { await deleteAll(); close(); emit('new'); }
    } }, icon('trash', 16), 'Effacer toutes les conversations')));
}

export function openSettings(tab = 'general') {
  const TABS = [['general', 'Général', general], ['memoire', 'Mémoire', memory], ['raccourcis', 'Raccourcis', shortcuts],
    ...(GUEST ? [] : [['acces', 'Accès', accesses]]), ['donnees', 'Données', data]];
  const nav = h('div', { class: 'onglets', role: 'tablist' });
  const page = h('div', { class: 'onglet-page' });
  const box = modal({ title: 'Réglages', wide: true, body: h('div', { class: 'reglages' }, nav, page) });
  const draw = () => {
    fill(nav, TABS.map(([id, label]) => h('button', { type: 'button', role: 'tab', 'aria-selected': String(id === tab), onclick: () => { tab = id; draw(); } }, label)));
    fill(page, TABS.find(([id]) => id === tab)[2](draw, box.close));
  };
  draw();
}

/* Réglages propres à une conversation. */
export function openConvSettings(conv) {
  const save = (patch) => { Object.assign(conv, patch); if (conv.leaf) saveConv(conv); emit('conv-changed', conv); };
  const shown = h('output', null, conv.temperature == null ? 'Automatique' : String(conv.temperature).replace('.', ','));
  const range = h('input', { type: 'range', min: 0, max: 1.5, step: 0.1, value: String(conv.temperature == null ? 0.7 : conv.temperature), 'aria-label': 'Créativité',
    oninput: (event) => { shown.textContent = event.target.value.replace('.', ','); save({ temperature: Number(event.target.value) }); } });
  modal({ title: 'Réglages de la conversation', body: h('div', { class: 'vertical large' },
    field('Consigne', h('textarea', { rows: 6, maxlength: 20000, value: conv.system, placeholder: 'Ex. Joue le rôle d’un recruteur et pose-moi une question à la fois.', onchange: (e) => save({ system: e.target.value.trim() }) }), 'Suivie pour tous les messages de cette conversation.'),
    h('div', { class: 'champ' }, h('span', { class: 'rangee' }, 'Créativité', h('span', { class: 'pousse doux' }, shown)), range,
      h('div', { class: 'rangee' }, h('small', null, 'À gauche, des réponses régulières. À droite, plus variées.'),
        h('button', { type: 'button', class: 'btn compact discret pousse', onclick: () => { save({ temperature: null }); shown.textContent = 'Automatique'; } }, 'Automatique'))),
    field('Longueur maximale de la réponse, en tokens', h('input', { type: 'number', min: 16, max: 200000, value: conv.maxTokens || '', placeholder: 'Automatique', onchange: (e) => save({ maxTokens: Number(e.target.value) > 0 ? Math.round(Number(e.target.value)) : null }) }))) });
}
