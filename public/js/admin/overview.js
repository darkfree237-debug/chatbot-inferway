/* Vue d'ensemble : ce qui demande une action d'abord, l'activité ensuite. */
import { emblem, fill, h } from '../core/dom.js';
import { ago, fmtCompact, fmtInt, plural } from '../core/format.js';
import { act, data, loadInsights, nameOf } from './store.js';

const DAYS = [7, 30, 90];
let range = 30;
let metric = 'messages';
const METRICS = { messages: ['Messages', 'message'], tokens: ['Tokens', 'token'] };

function days(count) {
  const { history, today } = data.insights;
  const end = new Date(today + 'T12:00:00Z');
  return Array.from({ length: count }, (_, i) => {
    const date = new Date(end.getTime() - (count - 1 - i) * 864e5);
    const key = date.toISOString().slice(0, 10);
    return { key, date, ...(history[key] || { messages: 0, tokens: 0, models: {}, guests: {}, images: 0, projects: 0, errors: 0 }) };
  });
}
function chart(list) {
  const max = Math.max(...list.map((d) => d[metric]), 1);
  const step = 10 ** Math.floor(Math.log10(max));
  const top = [1, 2, 2.5, 5, 10].map((n) => n * step).find((n) => n >= max);
  const tip = h('div', { class: 'bulle-graphe', hidden: true });
  const label = (d) => d.date.toLocaleDateString('fr-FR', { weekday: 'long', day: 'numeric', month: 'long' });
  const bars = h('div', { class: 'barres', role: 'img', 'aria-label': METRICS[metric][0] + ' par jour sur ' + list.length + ' jours, maximum ' + fmtInt(max) },
    list.map((d) => h('div', { class: 'barre', onpointerenter: (event) => {
      fill(tip, h('strong', null, plural(d[metric], METRICS[metric][1])), h('span', null, label(d)),
        d.errors > 0 && h('span', null, plural(d.errors, 'échec remboursé', 'échecs remboursés')));
      tip.hidden = false;
      const box = bars.getBoundingClientRect();
      const bar = event.currentTarget.getBoundingClientRect();
      tip.style.left = Math.min(Math.max(bar.left - box.left + bar.width / 2, 90), box.width - 90) + 'px';
    } }, h('i', { style: { height: (d[metric] / top) * 100 + '%' } }))));
  bars.addEventListener('pointerleave', () => { tip.hidden = true; });
  const every = Math.ceil(list.length / (innerWidth < 700 ? 4 : 6));
  return h('div', { class: 'graphe' },
    h('div', { class: 'graphe-zone' }, [1, 0.5, 0].map((n) => h('span', { class: 'repere', style: { bottom: n * 100 + '%' } }, h('small', null, fmtCompact(top * n)))), bars, tip),
    h('div', { class: 'graphe-dates' }, list.map((d, i) => h('small', null, (list.length - 1 - i) % every === 0 ? d.date.toLocaleDateString('fr-FR', { day: 'numeric', month: 'short' }) : ''))));
}
function ranking(list, field, names) {
  const totals = new Map();
  for (const day of list) for (const [key, n] of Object.entries(day[field])) totals.set(key, (totals.get(key) || 0) + n);
  const rows = [...totals].sort((a, b) => b[1] - a[1]).slice(0, 6);
  if (!rows.length) return h('p', { class: 'doux' }, 'Aucune activité sur cette période.');
  return h('ol', { class: 'classement' }, rows.map(([key, n]) => h('li', null, h('span', null, names(key)), h('b', null, fmtInt(n)),
    h('i', { style: { width: (n / rows[0][1]) * 100 + '%' } }))));
}
function requests(stats) {
  if (!stats.requests.length) return null;
  return h('section', { class: 'bloc appel' }, h('h2', null, plural(stats.requests.length, 'demande de messages', 'demandes de messages')),
    h('ul', { class: 'demandes' }, stats.requests.map((r) => {
      const guest = stats.guests.find((g) => g.id === r.guestId);
      const amount = h('input', { type: 'number', min: 1, max: 100000, value: '50', 'aria-label': 'Messages à ajouter' });
      const answer = (verdict, text) => act('/api/admin/requests/' + r.id + '/' + verdict, { amount: Number(amount.value) }, text);
      return h('li', null, h('div', null, h('strong', null, guest ? nameOf(guest) : 'Invité supprimé'),
        h('small', null, (guest ? plural(guest.messagesRemaining, 'message restant', 'messages restants') + ', ' : '') + ago(r.at)), r.text && h('p', null, '« ' + r.text + ' »')),
      h('div', { class: 'rangee' }, amount, h('button', { type: 'button', class: 'btn primaire compact', onclick: () => answer('approve', amount.value + ' messages ajoutés.') }, 'Ajouter'),
        h('button', { type: 'button', class: 'btn compact', onclick: () => answer('dismiss', 'Demande refusée.') }, 'Refuser')));
    })));
}
function accesses(stats) {
  return h('section', { class: 'bloc' }, h('h2', null, 'Accès ouverts aux invités'), h('ul', { class: 'etats' }, stats.accessDiagnostics.map((d) => {
    const broken = d.authorized && (!d.keyPresent || (d.access === 'pro' ? d.catalogState === 'fallback' : d.lastCheck && d.lastCheck.state === 'fallback'));
    const tone = !d.authorized ? '' : broken ? 'rouge' : 'vert';
    return h('li', null, emblem(d.access, 26), h('span', null, h('strong', null, d.label), h('small', null, d.message.replace(d.label + ' : ', ''))),
      h('span', { class: 'etiquette ' + tone }, !d.authorized ? 'Fermé' : broken ? 'À vérifier' : 'Ouvert'));
  })));
}

export function overview(page, go) {
  const top = h('div');
  const figures = h('section', { class: 'chiffres' });
  const activity = h('section', { class: 'bloc' });
  const left = h('section', { class: 'bloc' });
  const right = h('section', { class: 'bloc' });
  const now = h('section', { class: 'bloc' });
  const access = h('div');
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Vue d’ensemble')), top, figures, activity, h('div', { class: 'deux' }, left, right), h('div', { class: 'deux' }, now, access));

  let requestKey = '';
  function live() {
    const s = data.stats;
    // Le montant en cours de saisie n'est pas effacé par une mise à jour.
    const key = s.requests.map((r) => r.id).join();
    if (key !== requestKey || !top.childElementCount) { requestKey = key; fill(top, requests(s)); }
    const figure = (value, label, detail, target) => h('button', { type: 'button', onclick: () => go(...target) }, h('b', null, value), h('span', null, label), h('small', null, detail));
    fill(figures,
      figure(fmtInt(s.online), 'en ligne', s.activeGenerations ? plural(s.activeGenerations, 'réponse en cours', 'réponses en cours') : 'aucune réponse en cours', ['invites', { filter: 'online' }]),
      figure(fmtInt(s.messagesToday), 'messages aujourd’hui', 'sur ' + fmtInt(s.settings.dailyGlobal) + ' par jour', ['reglages']),
      figure(fmtInt(s.registeredGuests), s.registeredGuests < 2 ? 'place utilisée' : 'places utilisées', 'sur ' + fmtInt(s.maxGuests), ['invites']),
      figure(fmtInt(s.totalMessagesRemaining), 'messages restants', 'chez tous les invités', ['invites', { sort: 'remaining' }]));
    const online = s.guests.filter((g) => g.online);
    fill(now, h('h2', null, 'En ce moment'), online.length ? h('ul', { class: 'etats' }, online.slice(0, 8).map((g) => h('li', null,
      h('button', { type: 'button', onclick: () => go('invites', { open: g.id }) }, h('i', { class: 'point' }), h('strong', null, nameOf(g)), h('small', null, g.generating ? 'attend une réponse' : plural(g.messagesToday, 'message') + ' aujourd’hui')))))
      : h('p', { class: 'doux' }, 'Personne n’est connecté.'));
    fill(access, accesses(s));
  }
  function history() {
    if (!data.insights) return;
    const list = days(range);
    const sum = (key) => list.reduce((n, d) => n + d[key], 0);
    const extras = [[sum('images'), 'image'], [sum('projects'), 'projet'], [sum('errors'), 'échec remboursé', 'échecs remboursés']].filter(([n]) => n).map((x) => plural(...x)).join(', ');
    fill(activity, h('header', null, h('div', null, h('h2', null, plural(sum(metric), METRICS[metric][1]) + ' en ' + range + ' jours'), extras && h('small', null, 'Dont ' + extras)),
      h('div', { class: 'rangee pousse' },
        h('div', { class: 'segments' }, Object.entries(METRICS).map(([id, [label]]) => h('button', { type: 'button', 'aria-pressed': String(metric === id), onclick: () => { metric = id; history(); } }, label))),
        h('div', { class: 'segments' }, DAYS.map((n) => h('button', { type: 'button', 'aria-pressed': String(range === n), onclick: () => { range = n; history(); } }, n + ' j'))))),
    sum('messages') ? chart(list) : h('p', { class: 'vide' }, 'L’activité s’affichera ici dès le premier message d’un invité.'));
    fill(left, h('h2', null, 'Invités les plus actifs'), ranking(list, 'guests', (id) => data.insights.names[id] || 'Invité supprimé'));
    fill(right, h('h2', null, 'Modèles les plus utilisés'), ranking(list, 'models', (id) => id.replace(/^cartel\//, '')));
  }
  live();
  history();
  loadInsights().catch(() => {});
  let lastCount = data.stats.messagesToday;
  return (what) => {
    if (what === 'stats') {
      live();
      if (data.stats.messagesToday !== lastCount) { lastCount = data.stats.messagesToday; loadInsights().catch(() => {}); }
    }
    if (what === 'insights') history();
  };
}
