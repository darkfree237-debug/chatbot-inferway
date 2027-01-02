/* Recherche et actions rapides (Ctrl+K) : titres et contenu de toutes les
   conversations. */
import { fill, h, icon, modal } from '../core/dom.js';
import { ago, fold } from '../core/format.js';
import { app, setActive, titleOf } from './state.js';

function excerpt(conv, query) {
  for (const node of Object.values(conv.nodes)) {
    const at = fold(node.content).indexOf(query);
    if (at < 0) continue;
    const from = Math.max(0, at - 40);
    return [(from ? '…' : '') + node.content.slice(from, at), h('mark', null, node.content.slice(at, at + query.length)), node.content.slice(at + query.length, at + query.length + 70)];
  }
  return null;
}
export function openPalette(actions) {
  let selected = 0;
  const input = h('input', { type: 'text', inputmode: 'search', placeholder: 'Chercher dans tes conversations', 'aria-label': 'Rechercher', oninput: () => { selected = 0; draw(); } });
  const list = h('div', { class: 'palette-liste', role: 'listbox' });
  const box = modal({ title: 'Rechercher', cls: 'palette', body: [h('label', { class: 'recherche' }, icon('search'), input), list] });
  const run = (fn) => { box.close(); fn(); };
  function draw() {
    const query = fold(input.value.trim());
    const convs = [...app.convs.values()].filter((c) => c.leaf && !c.sideOf).sort((a, b) => b.updatedAt - a.updatedAt);
    const found = [];
    for (const conv of convs) {
      const inTitle = fold(titleOf(conv)).includes(query);
      const text = query.length > 1 ? excerpt(conv, query) : null;
      if (!query || inTitle || text) found.push({ icon: 'chat', label: titleOf(conv), detail: text, side: ago(conv.updatedAt), run: () => { app.spaceId = null; setActive(conv.id); } });
      if (found.length >= 30) break;
    }
    const items = [...actions.filter((a) => !query || fold(a.label).includes(query)), ...found];
    fill(list, items.map((item, i) => h('button', { type: 'button', role: 'option', 'aria-selected': String(i === selected), onclick: () => run(item.run) },
      icon(item.icon, 17), h('span', null, item.label, item.detail && h('small', null, item.detail)), item.side && h('small', { class: 'pousse' }, item.side))),
    !items.length && h('p', { class: 'vide' }, 'Aucun résultat.'));
  }
  input.addEventListener('keydown', (event) => {
    const count = list.querySelectorAll('button').length;
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      if (!count) return;
      selected = (selected + (event.key === 'ArrowDown' ? 1 : -1) + count) % count;
      [...list.children].forEach((el, i) => el.setAttribute('aria-selected', String(i === selected)));
      list.children[selected].scrollIntoView({ block: 'nearest' });
    }
    if (event.key === 'Enter') { event.preventDefault(); const el = list.children[selected]; if (el && el.click) el.click(); }
  });
  draw();
  input.focus();
}
