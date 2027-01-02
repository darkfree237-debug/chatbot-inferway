/* Invités : tableau, fiche détaillée, actions groupées, invitations. */
import { confirmBox, copyText, download, fill, h, icon, iconButton, menu, modal, promptBox, toast } from '../core/dom.js';
import { ago, fmtDate, fmtDateTime, fmtInt, fold, plural } from '../core/format.js';
import { act, data, findGuest, guestAct, nameOf } from './store.js';

const view = { search: '', filter: 'active', sort: 'recent', selected: new Set() };
const DAY = 864e5;
const revoked = (g) => g.codeStatus === 'revoked';
const FILTERS = {
  active: ['Actifs', (g) => !revoked(g)],
  online: ['En ligne', (g) => g.online],
  pending: ['Code à utiliser', (g) => g.codeStatus === 'pending'],
  low: ['Bientôt à court', (g) => !revoked(g) && g.messagesRemaining <= Math.max(3, g.messageQuota * 0.1)],
  pro: ['Pro', (g) => g.proAllowed && !revoked(g)],
  revoked: ['Révoqués', revoked],
};
const SORTS = {
  recent: ['Plus récents', (a, b) => b.createdAt - a.createdAt],
  activity: ['Dernière activité', (a, b) => b.lastSeenAt - a.lastSeenAt],
  name: ['Nom', (a, b) => nameOf(a).localeCompare(nameOf(b), 'fr')],
  remaining: ['Messages restants', (a, b) => a.messagesRemaining - b.messagesRemaining],
  used: ['Les plus actifs', (a, b) => b.totalMessages - a.totalMessages],
};
const RENEWALS = { '': 'Jamais', day: 'Chaque jour', week: 'Chaque semaine', month: 'Chaque mois' };

function status(g) {
  if (revoked(g)) return ['Révoqué', 'rouge'];
  if (g.generating) return ['Réponse en cours', 'vert'];
  if (g.online) return ['En ligne', 'vert'];
  if (g.codeStatus === 'pending') return ['Code à utiliser', 'or'];
  return g.hasSession ? ['Hors ligne', ''] : ['Déconnecté', ''];
}
const gauge = (g) => {
  const share = Math.max(0, Math.min(100, (g.messagesRemaining / g.messageQuota) * 100));
  return h('span', { class: 'jauge' + (share <= 10 ? ' basse' : '') }, h('i', { style: { width: share + '%' } }));
};

/* ---------------- Codes d'invitation ---------------- */
const link = (code) => location.origin + '/invite#' + code;
const message = (item) => 'Bonjour ' + item.guest.name + ', voici ton accès à Cartel AI : ' + link(item.invitationCode) + '\nCe lien est personnel et ne fonctionne qu’une fois.';
function showCodes(items) {
  const one = items.length === 1;
  modal({ title: one ? 'Code de ' + items[0].guest.name : items.length + ' codes créés', dismissible: true, body: h('div', { class: 'vertical' },
    h('p', { class: 'doux' }, 'Copie ' + (one ? 'ce code' : 'ces codes') + ' maintenant : ' + (one ? 'il ne sera' : 'ils ne seront') + ' plus affiché' + (one ? '' : 's') + ' ensuite. Chaque code sert une seule fois.'),
    h('ul', { class: 'codes' }, items.map((item) => h('li', null, !one && h('strong', null, item.guest.name), h('code', null, item.invitationCode),
      h('div', { class: 'rangee' },
        h('button', { type: 'button', class: 'btn compact primaire', onclick: async () => { if (await copyText(message(item))) toast('Message copié, prêt à envoyer.'); } }, icon('copy', 15), 'Copier le message'),
        h('button', { type: 'button', class: 'btn compact', onclick: async () => { if (await copyText(link(item.invitationCode))) toast('Lien copié.'); } }, 'Lien'),
        h('button', { type: 'button', class: 'btn compact', onclick: async () => { if (await copyText(item.invitationCode)) toast('Code copié.'); } }, 'Code'))))),
    !one && h('button', { type: 'button', class: 'btn', onclick: () => download('\ufeffNom;Code;Lien\n' + items.map((i) => [csv(i.guest.name), i.invitationCode, link(i.invitationCode)].join(';')).join('\n'), 'invitations-cartel-ai.csv', 'text/csv;charset=utf-8') }, icon('download', 16), 'Télécharger la liste')) });
}
// Un nom commençant par = + - @ serait exécuté comme formule par un tableur.
const csv = (value) => { const text = String(value == null ? '' : value).replace(/^([=+\-@])/, "'$1"); return /[";\n]/.test(text) ? '"' + text.replace(/"/g, '""') + '"' : text; };

const number = (label, name, value, hint, attrs) => h('label', { class: 'champ' }, h('span', null, label), h('input', { type: 'number', name, min: 1, value: value == null ? '' : String(value), ...attrs }), hint && h('small', null, hint));
const inputDate = (ts) => (ts ? new Date(ts - new Date(ts).getTimezoneOffset() * 60000).toISOString().slice(0, 10) : '');
const endOfDay = (value) => (value ? new Date(value + 'T23:59:59').getTime() : null);
function rules(g = {}) {
  return [h('div', { class: 'grille-champs' },
    number('Limite par jour', 'dailyLimit', g.dailyLimit, 'Vide : ' + data.stats.settings.dailyPerGuest + ', la limite générale', { max: 10000 }),
    h('label', { class: 'champ' }, h('span', null, 'Recharger les messages'), h('select', { name: 'renewal' }, Object.entries(RENEWALS).map(([id, label]) => h('option', { value: id, selected: ((g.renewal && g.renewal.every) || '') === id }, label)))),
    h('label', { class: 'champ' }, h('span', null, 'Fin d’accès'), h('input', { type: 'date', name: 'accessUntil', value: inputDate(g.accessUntil), min: inputDate(Date.now()) }), h('small', null, 'Vide : sans limite')),
    h('label', { class: 'champ' }, h('span', null, 'Groupes'), h('input', { name: 'tags', value: (g.tags || []).join(', '), placeholder: 'famille, travail', maxlength: 200 }))),
  h('label', { class: 'champ' }, h('span', null, 'Note privée'), h('textarea', { name: 'note', rows: 2, maxlength: 500, value: g.note || '' }))];
}
const readRules = (form) => ({ dailyLimit: form.dailyLimit.value ? Number(form.dailyLimit.value) : null, renewal: form.renewal.value || null,
  accessUntil: endOfDay(form.accessUntil.value), tags: form.tags.value, note: form.note.value });

export function inviteDialog() {
  let many = false;
  const names = h('div');
  const modes = h('div', { class: 'segments' });
  const pro = h('input', { type: 'checkbox', name: 'pro' });
  const draw = () => {
    fill(modes, [[false, 'Une personne'], [true, 'Plusieurs']].map(([value, label]) => h('button', { type: 'button', 'aria-pressed': String(many === value), onclick: () => { many = value; draw(); } }, label)));
    fill(names, many ? h('label', { class: 'champ' }, h('span', null, 'Noms, un par ligne'), h('textarea', { name: 'names', rows: 6, required: true }), h('small', null, '50 au maximum, tous avec les mêmes réglages.'))
      : h('label', { class: 'champ' }, h('span', null, 'Nom'), h('input', { name: 'name', maxlength: 60, required: true, autocomplete: 'off' })));
  };
  draw();
  const form = h('form', { id: 'form-invite', class: 'vertical', onsubmit: async (event) => {
    event.preventDefault();
    const list = many ? [...new Set(form.names.value.split('\n').map((n) => n.trim()).filter(Boolean))] : null;
    const result = await act('/api/admin/guests', { ...(many ? { names: list } : { name: form.elements.name.value }), messageQuota: Number(form.quota.value), proAllowed: pro.checked, ...readRules(form) });
    if (!result) return;
    box.close();
    showCodes(result.created || [result]);
  } }, modes, names, number('Messages', 'quota', 100, null, { max: 1000000, required: true }),
  h('label', { class: 'interrupteur' }, h('span', null, 'Autoriser Cartel Pro', h('small', null, 'Seules les personnes autorisées ici voient les modèles Pro.')), pro),
  h('details', { class: 'plus' }, h('summary', null, 'Plus de réglages'), h('div', { class: 'vertical' }, rules())));
  const box = modal({ title: 'Inviter', body: form, footer: h('button', { type: 'submit', form: 'form-invite', class: 'btn primaire' }, 'Créer l’invitation') });
  const first = form.querySelector('input[name=name]');
  if (first) first.focus();
}

/* ---------------- Actions ---------------- */
async function askAmount(title) {
  const value = await promptBox({ title, label: 'Nombre de messages à ajouter', value: '50', ok: 'Ajouter' });
  if (value === null) return null;
  const amount = Number(value);
  if (!Number.isInteger(amount) || amount < 1) { toast('Entre un nombre entier supérieur à zéro.', 'error'); return null; }
  return amount;
}
async function newCode(g, action) {
  const result = await guestAct(g.id, action);
  if (result && result.invitationCode) showCodes([result]); else if (result) toast(nameOf(g) + ' est rétabli. Son code d’origine fonctionne encore.');
}
async function remove(g) {
  if (await confirmBox({ title: 'Supprimer ' + nameOf(g) + ' ?', text: 'Son code, ses messages et sa fiche sont effacés définitivement. Ses conversations restent dans son navigateur.', ok: 'Supprimer' })) return guestAct(g.id, 'delete', {}, 'Invité supprimé.');
  return null;
}
async function revoke(g) {
  if (await confirmBox({ title: 'Révoquer ' + nameOf(g) + ' ?', text: 'Sa session est coupée tout de suite. Tu pourras le rétablir plus tard.', ok: 'Révoquer' })) return guestAct(g.id, 'revoke', {}, nameOf(g) + ' est révoqué.');
  return null;
}
function rowMenu(anchor, g) {
  const named = g.kind === 'named';
  menu(anchor, [
    { icon: 'edit', label: 'Ouvrir la fiche', run: () => openSheet(g.id) },
    !revoked(g) && { icon: 'plus', label: 'Ajouter des messages', run: async () => { const amount = await askAmount('Ajouter des messages à ' + nameOf(g)); if (amount) guestAct(g.id, 'add-messages', { amount }, amount + ' messages ajoutés.'); } },
    !revoked(g) && { icon: 'redo', label: 'Remettre le compteur à zéro', run: () => guestAct(g.id, 'reset-messages', {}, 'Compteur remis à zéro.') },
    named && !revoked(g) && { icon: 'shield', label: g.proAllowed ? 'Retirer Cartel Pro' : 'Autoriser Cartel Pro', run: () => guestAct(g.id, 'pro-access', { proAllowed: !g.proAllowed }, g.proAllowed ? 'Cartel Pro retiré.' : 'Cartel Pro autorisé.') },
    named && !revoked(g) && !g.hasSession && { icon: 'key', label: 'Nouveau code', run: () => newCode(g, 'regenerate-code') },
    '-',
    g.hasSession && { icon: 'logout', label: 'Déconnecter', run: () => guestAct(g.id, 'disconnect', {}, nameOf(g) + ' est déconnecté.') },
    revoked(g) ? named && { icon: 'redo', label: 'Rétablir', run: () => newCode(g, 'restore') } : { icon: 'close', label: 'Révoquer', danger: true, run: () => revoke(g) },
    { icon: 'trash', label: 'Supprimer', danger: true, run: () => remove(g) },
  ], { align: 'end' });
}

/* ---------------- Fiche ---------------- */
export function openSheet(id) {
  const g = findGuest(id);
  if (!g) return;
  const named = g.kind === 'named';
  const facts = h('div');
  const pro = h('input', { type: 'checkbox', checked: g.proAllowed, disabled: !named });
  const form = h('form', { id: 'form-fiche', class: 'vertical', onsubmit: async (event) => {
    event.preventDefault();
    const now = findGuest(id);
    if (!now) return;
    const steps = [];
    if (named && form.nom.value.trim() !== (now.name || '')) steps.push(['rename', { name: form.nom.value }]);
    if (form.pseudo.value.trim() !== (now.pseudo || '')) steps.push(form.pseudo.value.trim() ? ['pseudo', { pseudo: form.pseudo.value }] : ['reset-pseudo', {}]);
    if (Number(form.quota.value) !== now.messageQuota) steps.push(['quota', { messageQuota: Number(form.quota.value) }]);
    if (named && pro.checked !== now.proAllowed) steps.push(['pro-access', { proAllowed: pro.checked }]);
    const next = readRules(form);
    const same = next.dailyLimit === now.dailyLimit && (next.renewal || null) === ((now.renewal && now.renewal.every) || null) && next.note.trim() === now.note &&
      form.tags.value.trim() === now.tags.join(', ') && form.accessUntil.value === inputDate(now.accessUntil);
    if (form.accessUntil.value === inputDate(now.accessUntil)) delete next.accessUntil;
    if (!same) steps.push(['details', next]);
    for (const [action, body] of steps) if (!await guestAct(id, action, body)) return;
    if (steps.length) toast('Fiche enregistrée.');
    box.close();
  } },
  h('div', { class: 'grille-champs' },
    named && h('label', { class: 'champ' }, h('span', null, 'Nom'), h('input', { name: 'nom', value: g.name, maxlength: 60, required: true })),
    h('label', { class: 'champ' }, h('span', null, 'Pseudo'), h('input', { name: 'pseudo', value: g.pseudo || '', maxlength: 24 }), h('small', null, 'Vide : choisi à la prochaine connexion')),
    number('Messages au total', 'quota', g.messageQuota, null, { max: 1000000, required: true })),
  named && h('label', { class: 'interrupteur' }, h('span', null, 'Cartel Pro', h('small', null, 'Donne accès aux modèles Pro.')), pro), rules(g));
  const box = modal({ title: nameOf(g), wide: true, cls: 'fiche', body: [facts, form], footer: h('button', { type: 'submit', form: 'form-fiche', class: 'btn primaire' }, 'Enregistrer') });
  const [label, tone] = status(g);
  const fact = (name, value) => (value ? h('div', null, h('dt', null, name), h('dd', null, value)) : null);
  fill(facts, h('div', { class: 'fiche-haut' }, h('span', { class: 'etiquette ' + tone }, label), h('b', null, fmtInt(g.messagesRemaining)), h('span', { class: 'doux' }, 'messages restants sur ' + fmtInt(g.messageQuota)), gauge(g)),
    h('dl', { class: 'faits' }, fact('Aujourd’hui', plural(g.messagesToday, 'message')), fact('Depuis le début', plural(g.totalMessages, 'message')),
      fact('Tokens', g.tokensUsed && fmtInt(g.tokensUsed)), fact('Vu', g.activatedAt && ago(g.lastSeenAt)), fact('Créé le', fmtDate(g.createdAt)),
      fact('Première connexion', g.activatedAt && fmtDateTime(g.activatedAt)), fact('Prochaine recharge', g.renewal && fmtDateTime(g.renewal.nextAt)),
      fact('Session jusqu’au', g.hasSession && fmtDate(g.expiresAt)), fact('Révoqué le', g.revokedAt && fmtDateTime(g.revokedAt)),
      fact('Anciens pseudos', g.pseudoHistory.filter((p) => p.pseudo !== g.pseudo).map((p) => p.pseudo).join(', '))));
}

/* ---------------- Actions groupées ---------------- */
async function bulk(action, value, { confirm, done }) {
  const ids = [...view.selected].filter(findGuest);
  if (confirm && !await confirmBox({ title: confirm.title, text: confirm.text, ok: confirm.ok, danger: confirm.danger !== false })) return;
  const result = await act('/api/admin/guests/bulk', { ids, action, value });
  if (!result) return;
  view.selected.clear();
  toast(result.failed.length ? plural(result.done, 'invité') + ' : ' + done + ' Impossible pour ' + result.failed.map((f) => f.guest).join(', ') + '.' : plural(result.done, 'invité') + ' : ' + done, result.failed.length ? 'error' : 'info');
  if (result.codes.length) showCodes(result.codes);
}
function bulkBar(list) {
  const count = view.selected.size;
  const names = plural(count, 'invité');
  const button = (label, run, cls = '') => h('button', { type: 'button', class: 'btn compact ' + cls, onclick: run }, label);
  const allRevoked = list.filter((g) => view.selected.has(g.id)).every(revoked);
  return h('div', { class: 'groupe', role: 'toolbar', 'aria-label': 'Actions groupées' }, h('strong', null, plural(count, 'sélectionné')),
    !allRevoked && button('Ajouter des messages', async () => { const amount = await askAmount('Ajouter des messages à ' + names); if (amount) bulk('add-messages', { amount }, { done: amount + ' messages ajoutés.' }); }),
    !allRevoked && button('Remettre à zéro', () => bulk('reset-messages', {}, { done: 'compteur remis à zéro.' })),
    !allRevoked && button('Autoriser Pro', () => bulk('pro-access', { proAllowed: true }, { done: 'Cartel Pro autorisé.' })),
    !allRevoked && button('Retirer Pro', () => bulk('pro-access', { proAllowed: false }, { done: 'Cartel Pro retiré.' })),
    allRevoked ? button('Rétablir', () => bulk('restore', {}, { done: 'rétabli.' }))
      : button('Révoquer', () => bulk('revoke', {}, { done: 'accès révoqué.', confirm: { title: 'Révoquer ' + names + ' ?', text: 'Les sessions sont coupées tout de suite.', ok: 'Révoquer' } }), 'danger'),
    button('Supprimer', () => bulk('delete', {}, { done: 'supprimé.', confirm: { title: 'Supprimer ' + names + ' ?', text: 'Codes, messages et fiches sont effacés définitivement.', ok: 'Supprimer' } }), 'danger'),
    h('button', { type: 'button', class: 'btn compact discret pousse', onclick: () => { view.selected.clear(); redraw(); } }, 'Annuler'));
}
let redraw = () => {};

function exportCsv(list) {
  const head = ['Pseudo', 'Nom', 'État', 'Messages restants', 'Messages au total', 'Utilisés', 'Aujourd’hui', 'Pro', 'Groupes', 'Dernière activité', 'Créé le', 'Note'];
  const rows = list.map((g) => [g.pseudo, g.name, status(g)[0], g.messagesRemaining, g.messageQuota, g.messagesUsed, g.messagesToday, g.proAllowed ? 'oui' : 'non', g.tags.join(', '), g.activatedAt ? fmtDateTime(g.lastSeenAt) : '', fmtDate(g.createdAt), g.note]);
  download('\ufeff' + [head, ...rows].map((r) => r.map(csv).join(';')).join('\n'), 'invites-cartel-ai.csv', 'text/csv;charset=utf-8');
}

/* ---------------- Page ---------------- */
export function guests(page, go, options = {}) {
  if (options.filter) view.filter = options.filter;
  if (options.sort) view.sort = options.sort;
  const filters = h('div', { class: 'segments' });
  const bar = h('div');
  const body = h('tbody');
  const empty = h('div', { class: 'vide' });
  const all = h('input', { type: 'checkbox', 'aria-label': 'Tout sélectionner', onchange: () => { const list = visible(); if (all.checked) list.forEach((g) => view.selected.add(g.id)); else view.selected.clear(); draw(); } });
  const table = h('table', { class: 'invites' }, h('thead', null, h('tr', null, h('th', null, all), ['Invité', 'État', 'Messages restants', 'Aujourd’hui', 'Activité', ''].map((t) => h('th', null, t || h('span', { class: 'masque' }, 'Actions'))))), body);
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Invités'), h('div', { class: 'rangee pousse' },
    h('button', { type: 'button', class: 'btn', onclick: () => exportCsv(visible()) }, icon('download', 16), 'Exporter'), h('button', { type: 'button', class: 'btn primaire', onclick: inviteDialog }, icon('plus', 17), 'Inviter'))),
  h('div', { class: 'outils' }, h('label', { class: 'recherche' }, icon('search'), h('input', { inputmode: 'search', value: view.search, placeholder: 'Nom, pseudo, groupe ou note', 'aria-label': 'Chercher un invité', oninput: (e) => { view.search = e.target.value; draw(); } })),
    h('select', { 'aria-label': 'Trier', onchange: (e) => { view.sort = e.target.value; draw(); } }, Object.entries(SORTS).map(([id, [label]]) => h('option', { value: id, selected: view.sort === id }, label)))),
  filters, bar, h('div', { class: 'tableau-invites' }, table), empty);

  const rows = new Map();
  function visible() {
    const query = fold(view.search.trim());
    return data.stats.guests.filter((g) => FILTERS[view.filter][1](g) && (!query || fold([g.pseudo, g.name, g.shortId, g.note, ...g.tags].join(' ')).includes(query))).sort(SORTS[view.sort][1]);
  }
  function row(g) {
    const [label, tone] = status(g);
    const more = iconButton('dots', 'Actions pour ' + nameOf(g), () => rowMenu(more, findGuest(g.id) || g));
    return h('tr', { class: revoked(g) ? 'eteint' : '' },
      h('td', null, h('input', { type: 'checkbox', checked: view.selected.has(g.id), 'aria-label': 'Sélectionner ' + nameOf(g), onchange: (e) => { if (e.target.checked) view.selected.add(g.id); else view.selected.delete(g.id); draw(); } })),
      h('td', null, h('button', { type: 'button', class: 'personne', onclick: () => openSheet(g.id) }, h('span', { class: 'avatar' }, nameOf(g).slice(0, 2).toUpperCase()),
        h('span', null, h('strong', null, nameOf(g)), h('small', null, g.kind === 'shared' ? 'Code commun' : g.pseudo && g.name !== g.pseudo ? g.name : ''),
          (g.proAllowed || g.tags.length > 0) && h('span', { class: 'rangee serre' }, g.proAllowed && h('span', { class: 'etiquette rouge' }, 'Pro'), g.tags.map((t) => h('span', { class: 'etiquette' }, t)))))),
      h('td', null, h('span', { class: 'etiquette ' + tone }, label)),
      h('td', { class: 'cellule-jauge' }, h('b', null, fmtInt(g.messagesRemaining)), h('small', null, ' / ' + fmtInt(g.messageQuota)), gauge(g)),
      h('td', { 'data-nom': 'Aujourd’hui' }, fmtInt(g.messagesToday)),
      h('td', { 'data-nom': 'Activité' }, h('span', { class: 'doux' }, g.activatedAt ? ago(g.lastSeenAt) : 'Jamais connecté'), g.accessUntil && g.accessUntil - Date.now() < 7 * DAY && !revoked(g) && h('small', { class: 'bloc-or' }, 'Fin le ' + fmtDate(g.accessUntil))),
      h('td', null, more));
  }
  /* Seules les lignes modifiées sont redessinées : sélection, défilement et
     menu ouvert ne bougent pas pendant les mises à jour. */
  function draw() {
    for (const id of view.selected) if (!findGuest(id)) view.selected.delete(id);
    const list = visible();
    fill(filters, Object.entries(FILTERS).map(([id, [label, test]]) => h('button', { type: 'button', 'aria-pressed': String(view.filter === id), onclick: () => { view.filter = id; view.selected.clear(); draw(); } },
      label, h('small', { class: 'doux' }, data.stats.guests.filter(test).length || ''))));
    fill(bar, view.selected.size > 0 && bulkBar(data.stats.guests));
    all.checked = list.length > 0 && list.every((g) => view.selected.has(g.id));
    all.indeterminate = !all.checked && list.some((g) => view.selected.has(g.id));
    const keep = new Set(list.map((g) => g.id));
    for (const [id, item] of rows) if (!keep.has(id)) { item.el.remove(); rows.delete(id); }
    list.forEach((g, i) => {
      const signature = JSON.stringify([g, view.selected.has(g.id), g.activatedAt && ago(g.lastSeenAt)]);
      let item = rows.get(g.id);
      if (!item || item.signature !== signature) {
        const el = row(g);
        if (item) item.el.replaceWith(el);
        item = { el, signature };
        rows.set(g.id, item);
      }
      if (body.children[i] !== item.el) body.insertBefore(item.el, body.children[i] || null);
    });
    table.hidden = !list.length;
    fill(empty, !list.length && (data.stats.guests.length ? h('p', null, 'Aucun invité ne correspond à cette vue.')
      : [h('p', null, 'Invite une première personne : elle recevra un lien personnel, sans compte à créer.'), h('button', { type: 'button', class: 'btn primaire', onclick: inviteDialog }, 'Inviter')]));
  }
  redraw = draw;
  draw();
  if (options.open) openSheet(options.open);
  return (what) => { if (what === 'stats') draw(); };
}
