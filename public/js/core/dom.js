/* Petits outils DOM. Le texte passe toujours par des nœuds texte : aucune
   chaîne venue d'un modèle ou d'un utilisateur n'est injectée en HTML. */
export const $ = (selector, root = document) => root.querySelector(selector);

export function h(tag, props, ...children) {
  const el = document.createElement(tag);
  for (const [key, value] of Object.entries(props || {})) {
    if (value == null || value === false) continue;
    if (key === 'class') el.className = value;
    else if (key === 'html') el.innerHTML = value; // réservé au HTML produit par nos modules
    else if (key === 'style' && typeof value === 'object') {
      for (const [name, v] of Object.entries(value)) el.style.setProperty(name, v);
    } else if (key === 'dataset') Object.assign(el.dataset, value);
    else if (key.startsWith('on') && typeof value === 'function') el.addEventListener(key.slice(2), value);
    else if (key in el && typeof value !== 'string') el[key] = value;
    else if (key === 'value') el.value = value;
    else el.setAttribute(key, value === true ? '' : value);
  }
  append(el, children);
  return el;
}
function append(el, children) {
  for (const child of children.flat(Infinity)) {
    if (child == null || child === false || child === '') continue;
    el.append(child instanceof Node ? child : String(child));
  }
}
export function fill(el, ...children) {
  el.replaceChildren();
  append(el, children);
  return el;
}

export const esc = (text) => String(text == null ? '' : text)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

const PATHS = {
  plus: '<path d="M12 5v14M5 12h14"/>',
  search: '<circle cx="11" cy="11" r="6.5"/><path d="m20 20-4.2-4.2"/>',
  sidebar: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M9.5 4.5v15"/>',
  close: '<path d="M6 6l12 12M18 6 6 18"/>',
  up: '<path d="M12 19V5M5.5 11.5 12 5l6.5 6.5"/>',
  stop: '<rect x="6.5" y="6.5" width="11" height="11" rx="2" fill="currentColor" stroke="none"/>',
  copy: '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>',
  check: '<path d="m5 12.5 4.5 4.5L19 7.5"/>',
  edit: '<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4Z"/>',
  redo: '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4.5h-4.5"/>',
  up2: '<path d="M7 11v9H4v-9zM7 11l4.2-7.2c1.6 0 2.6 1.1 2.4 2.7L13 10h6.2c1.2 0 2 1.1 1.7 2.3l-1.2 5.4c-.3 1.4-1.3 2.3-2.7 2.3H7"/>',
  down2: '<path d="M17 13V4h3v9zM17 13l-4.2 7.2c-1.6 0-2.6-1.1-2.4-2.7L11 14H4.8c-1.2 0-2-1.1-1.7-2.3l1.2-5.4C4.6 4.9 5.6 4 7 4h10"/>',
  volume: '<path d="M4 9.5v5h3.5L12 18.5v-13L7.5 9.5zM15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>',
  branch: '<circle cx="6.5" cy="5.5" r="2"/><circle cx="6.5" cy="18.5" r="2"/><circle cx="17.5" cy="8.5" r="2"/><path d="M6.5 7.5v9M17.5 10.5c0 4-11 2-11 6"/>',
  chev: '<path d="m6 9 6 6 6-6"/>',
  left: '<path d="m14.5 6-6 6 6 6"/>',
  right: '<path d="m9.5 6 6 6-6 6"/>',
  dots: '<circle cx="5.5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="18.5" cy="12" r="1.4" fill="currentColor" stroke="none"/>',
  trash: '<path d="M4.5 7h15M9.5 7V4.5h5V7M6.5 7l1 13h9l1-13M10.5 11v5M13.5 11v5"/>',
  pin: '<path d="M9 4h6l-.8 6 3.3 3.5H6.5L9.8 10zM12 13.5V20"/>',
  folder: '<path d="M3.5 7.5a2 2 0 0 1 2-2h4l2 2.5h7a2 2 0 0 1 2 2v7.5a2 2 0 0 1-2 2h-13a2 2 0 0 1-2-2z"/>',
  file: '<path d="M7 3.5h7l4.5 4.5v11a1.5 1.5 0 0 1-1.5 1.5H7A1.5 1.5 0 0 1 5.5 19V5A1.5 1.5 0 0 1 7 3.5z"/><path d="M14 3.5V8h4.5"/>',
  clip: '<path d="m19.5 11.5-7.8 7.8a4.6 4.6 0 0 1-6.5-6.5l8.2-8.2a3.1 3.1 0 0 1 4.4 4.4l-8 8a1.5 1.5 0 0 1-2.2-2.2l7.2-7.2"/>',
  image: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><circle cx="9" cy="10" r="1.6"/><path d="m4.5 17.5 4.8-4.3 3 2.6 3.2-3.3 4.5 4.4"/>',
  zip: '<path d="M5.5 5.5h13v14h-13zM5.5 9.5h13M12 9.5v2M12 13.5v2M9.5 5.5l1-2h3l1 2"/>',
  mic: '<rect x="9" y="3.5" width="6" height="11" rx="3"/><path d="M5.5 11.5a6.5 6.5 0 0 0 13 0M12 18v3"/>',
  gear: '<circle cx="12" cy="12" r="3"/><path d="M12 3v2.5M12 18.5V21M3 12h2.5M18.5 12H21M5.6 5.6l1.8 1.8M16.6 16.6l1.8 1.8M18.4 5.6l-1.8 1.8M7.4 16.6l-1.8 1.8"/>',
  download: '<path d="M12 4v11M7 10.5l5 5 5-5M4.5 19.5h15"/>',
  upload: '<path d="M12 15.5v-11M7 9l5-5 5 5M4.5 19.5h15"/>',
  spark: '<path d="M12 3.5l2 6.5 6.5 2-6.5 2-2 6.5-2-6.5-6.5-2 6.5-2z"/>',
  panel: '<rect x="3.5" y="4.5" width="17" height="15" rx="3"/><path d="M14.5 4.5v15"/>',
  chat: '<path d="M4.5 6.5a2 2 0 0 1 2-2h11a2 2 0 0 1 2 2v8a2 2 0 0 1-2 2h-6l-4.5 4v-4h-.5a2 2 0 0 1-2-2z"/>',
  eye: '<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="2.8"/>',
  ghost: '<path d="M5.5 20V11a6.5 6.5 0 0 1 13 0v9l-2.2-1.6L14.2 20 12 18.4 9.8 20l-2.1-1.6z"/><path d="M9.5 11h.01M14.5 11h.01"/>',
  users: '<circle cx="9" cy="8.5" r="3.5"/><path d="M2.5 19.5c.5-3.5 3-5.5 6.5-5.5s6 2 6.5 5.5M16 5.3a3.3 3.3 0 0 1 0 6.4M18 14.5c2 .700 3.2 2.4 3.5 5"/>',
  chart: '<path d="M4.5 19.5h15M7 16v-4M12 16V6M17 16v-7"/>',
  cube: '<path d="m12 3.5 7.5 4.2v8.6L12 20.5l-7.5-4.2V7.7zM4.5 7.7 12 12l7.5-4.3M12 12v8.5"/>',
  sliders: '<path d="M4 7h9M17 7h3M4 17h3M11 17h9"/><circle cx="15" cy="7" r="2"/><circle cx="9" cy="17" r="2"/>',
  log: '<path d="M8.5 6h11M8.5 12h11M8.5 18h11M4.5 6h.01M4.5 12h.01M4.5 18h.01"/>',
  shield: '<path d="M12 3.5 19 6v5.5c0 4.5-3 7.5-7 9-4-1.5-7-4.5-7-9V6z"/>',
  bell: '<path d="M6 16.5V11a6 6 0 0 1 12 0v5.5l1.5 1.5h-15zM10 20.5h4"/>',
  logout: '<path d="M10 4.5H6.5a2 2 0 0 0-2 2v11a2 2 0 0 0 2 2H10M15 8l4 4-4 4M19 12H9.5"/>',
  star: '<path d="m12 4 2.4 5 5.6.700-4.1 3.8 1.1 5.5-5-2.8-5 2.8 1.1-5.5L4 9.7l5.6-.700z"/>',
  brain: '<path d="M12 5.5A3 3 0 0 0 6.5 7 3.5 3.5 0 0 0 5 13a3.5 3.5 0 0 0 3.5 5.5A3 3 0 0 0 12 17.5zM12 5.5A3 3 0 0 1 17.5 7 3.5 3.5 0 0 1 19 13a3.5 3.5 0 0 1-3.5 5.5A3 3 0 0 1 12 17.5z"/>',
  expand: '<path d="M14 4.5h5.5V10M10 19.5H4.5V14M19.5 4.5 13 11M4.5 19.5 11 13"/>',
  key: '<circle cx="8" cy="15.5" r="3.5"/><path d="m10.5 13 8-8M15.5 8l2.5 2.5"/>',
  send: '<path d="M4 12 20 4.5 15.5 20l-3.8-6.3z"/>',
};
export function icon(name, size = 18) {
  return h('span', { class: 'ico', 'aria-hidden': 'true', html:
    `<svg width="${size}" height="${size}" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.7" stroke-linecap="round" stroke-linejoin="round">${PATHS[name] || ''}</svg>` });
}
/* La marque Cartel AI : trois pièces (Standard, Pro, Max) refermées en C
   autour d'un noyau, la réponse. `state` pilote l'animation :
   'assemble' (ouverture), 'pense' (la serrure tourne), 'fini' (verrouillage).
   `pieces` allume 1, 2 ou 3 pièces : c'est l'emblème de chaque accès. */
const PIECES = ['M77.5 34.1 68 17.6H36.5', 'M28.9 23 13.5 50 28.9 77', 'M36.5 82.4H68L77.5 65.9'];
export function mark(size = 28, state = '', pieces = 3) {
  return h('span', { class: 'marque ' + state, 'aria-hidden': 'true', style: { '--taille': size + 'px' }, html:
    `<svg viewBox="0 0 100 100"><g class="anneau">${PIECES.map((d, i) =>
      `<path class="piece p${i + 1}${i < pieces ? '' : ' eteinte'}" d="${d}"/>`).join('')}</g>` +
    '<path class="noyau" d="M50 34.5 63.4 42.25V57.75L50 65.5 36.6 57.75V42.25Z"/></svg>' });
}
export const emblem = (access, size = 18) => mark(size, 'embleme', { standard: 1, pro: 2, max: 3 }[access] || 3);
export function iconButton(name, label, onclick, cls = '') {
  return h('button', { type: 'button', class: 'btn-ico ' + cls, title: label, 'aria-label': label, onclick }, icon(name));
}

/* ---------------- Notifications ---------------- */
export function toast(text, kind = 'info', action) {
  let zone = $('#notifications');
  if (!zone) {
    zone = h('div', { id: 'notifications', role: 'status', 'aria-live': 'polite' });
    document.body.append(zone);
  }
  const el = h('div', { class: 'notif ' + kind }, h('span', null, text),
    action && h('button', { type: 'button', onclick: () => { el.remove(); action.run(); } }, action.label));
  zone.append(el);
  setTimeout(() => el.remove(), action ? 8000 : (kind === 'error' ? 6500 : 3200));
}

/* ---------------- Fenêtres ---------------- */
export function modal({ title, body, footer, wide, onClose, dismissible = true, cls = '' }) {
  const previous = document.activeElement;
  const dialog = h('dialog', { class: 'fenetre ' + (wide ? 'large ' : '') + cls });
  const close = () => dialog.close();
  fill(dialog, h('div', { class: 'fenetre-corps' },
    h('header', null, h('h2', null, title), dismissible && iconButton('close', 'Fermer', close)),
    h('div', { class: 'fenetre-contenu' }, body),
    footer && h('footer', null, footer)));
  dialog.addEventListener('click', (event) => { if (dismissible && event.target === dialog) close(); });
  dialog.addEventListener('cancel', (event) => { if (!dismissible) event.preventDefault(); });
  dialog.addEventListener('close', () => {
    dialog.remove();
    if (onClose) onClose();
    if (previous && previous.isConnected) previous.focus();
  });
  document.body.append(dialog);
  dialog.showModal();
  return { dialog, close };
}
export function confirmBox({ title, text, ok = 'Confirmer', danger = true }) {
  return new Promise((resolve) => {
    let answer = false;
    const box = modal({
      title, body: h('p', { class: 'doux' }, text), onClose: () => resolve(answer),
      footer: [
        h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Annuler'),
        h('button', { type: 'button', class: danger ? 'btn danger' : 'btn primaire', autofocus: true,
          onclick: () => { answer = true; box.close(); } }, ok),
      ],
    });
  });
}
export function promptBox({ title, label, value = '', ok = 'Enregistrer', multiline, placeholder }) {
  return new Promise((resolve) => {
    let answer = null;
    const input = h(multiline ? 'textarea' : 'input', { value, placeholder, rows: multiline ? 5 : null });
    const form = h('form', { id: 'form-saisie', onsubmit: (event) => {
      event.preventDefault();
      answer = input.value.trim();
      box.close();
    } }, h('label', { class: 'champ' }, h('span', null, label), input));
    const box = modal({ title, body: form, onClose: () => resolve(answer), footer: [
      h('button', { type: 'button', class: 'btn', onclick: () => box.close() }, 'Annuler'),
      h('button', { type: 'submit', class: 'btn primaire', form: 'form-saisie' }, ok),
    ] });
    input.focus();
    if (!multiline) input.select();
  });
}

/* ---------------- Menus ---------------- */
let openMenu = null;
export function menu(anchor, items, { align = 'start', cls = '' } = {}) {
  if (openMenu) { const same = openMenu.anchor === anchor; openMenu.close(); if (same) return; }
  const list = h('div', { class: 'menu ' + cls, role: 'menu' }, items.filter(Boolean).map((item) => {
    if (item === '-') return h('hr');
    if (item instanceof Node) return item;
    return h('button', { type: 'button', role: 'menuitem', class: (item.danger ? 'danger ' : '') + (item.active ? 'actif' : ''),
      disabled: item.disabled, onclick: () => { close(); item.run(); } },
    item.icon && icon(item.icon, 17), h('span', null, item.label, item.hint && h('small', null, item.hint)),
    item.active && icon('check', 16));
  }));
  const host = anchor.closest('dialog') || document.body;
  host.append(list);
  const place = () => {
    const a = anchor.getBoundingClientRect();
    const m = list.getBoundingClientRect();
    const x = align === 'end' ? a.right - m.width : a.left;
    const below = a.bottom + 6 + m.height < innerHeight;
    list.style.left = Math.max(8, Math.min(x, innerWidth - m.width - 8)) + 'px';
    list.style.top = Math.max(8, below ? a.bottom + 6 : a.top - m.height - 6) + 'px';
  };
  const close = () => {
    list.remove();
    anchor.setAttribute('aria-expanded', 'false');
    document.removeEventListener('pointerdown', outside, true);
    document.removeEventListener('keydown', keys, true);
    openMenu = null;
  };
  const outside = (event) => {
    if (!list.contains(event.target) && !anchor.contains(event.target)) close();
  };
  const keys = (event) => {
    const buttons = [...list.querySelectorAll('button:not(:disabled)')];
    const index = buttons.indexOf(document.activeElement);
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); close(); anchor.focus(); }
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      buttons[(index + step + buttons.length) % buttons.length].focus();
    }
  };
  place();
  anchor.setAttribute('aria-expanded', 'true');
  document.addEventListener('pointerdown', outside, true);
  document.addEventListener('keydown', keys, true);
  const first = list.querySelector('button, input');
  if (first && matchMedia('(hover: hover)').matches) first.focus();
  openMenu = { anchor, close };
  return openMenu;
}

/* ---------------- Divers ---------------- */
export async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    const area = h('textarea', { value: text, style: { position: 'fixed', opacity: '0' } });
    document.body.append(area);
    area.select();
    const ok = document.execCommand('copy');
    area.remove();
    return ok;
  }
}
export function copyButton(getText, label = 'Copier') {
  const button = iconButton('copy', label, async () => {
    const ok = await copyText(getText());
    if (!ok) return toast('Copie impossible. Sélectionne le texte à la main.', 'error');
    button.replaceChildren(icon('check'));
    setTimeout(() => button.replaceChildren(icon('copy')), 1400);
  });
  return button;
}
export function download(content, name, type = 'text/plain;charset=utf-8') {
  const blob = content instanceof Blob ? content : new Blob([content], { type });
  const url = URL.createObjectURL(blob);
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 10000);
}
export function pickFiles({ accept, multiple = true } = {}) {
  return new Promise((resolve) => {
    const input = h('input', { type: 'file', accept, multiple, hidden: true });
    document.body.append(input);
    const done = (files) => { input.remove(); resolve(files); };
    input.addEventListener('change', () => done([...input.files]));
    input.addEventListener('cancel', () => done([]));
    input.click();
  });
}
export const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
export function debounce(fn, ms) {
  let timer;
  return (...args) => { clearTimeout(timer); timer = setTimeout(() => fn(...args), ms); };
}
