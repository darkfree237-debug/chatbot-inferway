/* Fichiers produits par le modèle : pages, dessins, documents, tableaux et
   code long. Chacun a une carte dans la conversation et s'ouvre dans le
   volet de droite, avec aperçu, code, versions et téléchargements. */
import { $, copyButton, download, fill, h, icon, iconButton, menu, toast } from '../core/dom.js';
import { fileNameFor, highlight, parseBlocks, renderMarkdown } from '../core/markdown.js';
import { parseCsv, toDocx, toXlsx } from '../core/office.js';
import { app, emit, on, path } from './state.js';

const KINDS = {
  html: { label: 'Page interactive', icon: 'eye' }, svg: { label: 'Dessin', icon: 'image' },
  markdown: { label: 'Document', icon: 'file' }, csv: { label: 'Tableau', icon: 'chart' },
};
const alias = { htm: 'html', md: 'markdown', xml: 'xml' };
const kindOf = (block) => {
  const lang = alias[block.lang] || block.lang;
  return lang === 'xml' && /^\s*<svg/i.test(block.code) ? 'svg' : lang;
};
/* Un bloc devient un fichier s'il porte un nom, ou s'il est assez long pour
   mériter un aperçu. */
function isArtifact(block) {
  const kind = kindOf(block);
  const lines = block.code.split('\n').length;
  if (KINDS[kind]) return Boolean(block.title) || lines >= 12;
  return Boolean(block.title) && lines >= 25;
}
const titleFor = (block) => block.title ||
  ((/<title>([^<]{1,80})<\/title>/i.exec(block.code) || /^#\s+(.{1,80})$/m.exec(block.code) || [])[1] || '').trim() ||
  (KINDS[kindOf(block)] || { label: 'Code' }).label;

/* Tous les fichiers de la branche affichée, regroupés par nom : deux blocs
   du même nom sont deux versions. */
export function listArtifacts(conv) {
  const groups = new Map();
  for (const node of path(conv)) {
    if (node.role !== 'assistant' || !node.content) continue;
    parseBlocks(node.content).forEach((block, index) => {
      if (block.html !== undefined || !isArtifact(block)) return;
      const kind = kindOf(block);
      const title = titleFor(block);
      const key = kind + ':' + title.toLowerCase();
      if (!groups.has(key)) groups.set(key, { key, kind, title, versions: [] });
      groups.get(key).versions.push({ node: node.id, index, block: { ...block, lang: kind, title } });
    });
  }
  return [...groups.values()];
}

/* Carte affichée à la place du bloc de code dans la réponse. */
export function artifactCard(conv, node) {
  return (block, index) => {
    if (!isArtifact(block)) return null;
    const kind = kindOf(block);
    const info = KINDS[kind] || { label: 'Code ' + block.lang, icon: 'file' };
    const lines = block.code.split('\n').length;
    const writing = !block.closed && node.streaming;
    const title = titleFor(block);
    if (writing && state.conv === conv && state.follow) queueMicrotask(() => refreshPanel());
    return {
      signature: [title, kind, writing, writing ? Math.floor(lines / 5) : lines].join('|'),
      element: () => h('button', { type: 'button', class: 'carte-fichier' + (writing ? ' ecrit' : ''), dataset: { bloc: index },
        onclick: () => openArtifact(conv, kind + ':' + title.toLowerCase(), node.id, index) },
      h('span', { class: 'carte-ico' }, icon(info.icon, 22)),
      h('span', { class: 'carte-texte' }, h('strong', null, title),
        h('small', null, writing ? 'Écriture… ' + lines + ' lignes' : info.label)),
      h('span', { class: 'carte-ouvrir' }, writing ? '' : 'Ouvrir')),
    };
  };
}

/* ---------------- Volet ---------------- */
const state = { conv: null, key: null, version: 0, tab: 'apercu', follow: true, width: null };
const panel = () => $('#volet');
export const panelOpen = () => !panel().hidden && panel().dataset.contenu === 'fichier';

export function openArtifact(conv, key, nodeId, index) {
  const group = listArtifacts(conv).find((g) => g.key === key);
  if (!group) return;
  const at = group.versions.findIndex((v) => v.node === nodeId && v.index === index);
  Object.assign(state, { conv, key, version: at < 0 ? group.versions.length - 1 : at, follow: false });
  state.tab = KINDS[group.kind] ? 'apercu' : 'code';
  emit('panel', 'fichier');
  refreshPanel(true);
}
/* Ouvre le volet tout seul quand un fichier commence à s'écrire, sur grand
   écran seulement. */
export function followWriting(conv, node) {
  if (innerWidth < 1100 || !node.streaming) return;
  const groups = listArtifacts(conv);
  const group = groups.find((g) => g.versions.some((v) => v.node === node.id && !v.block.closed));
  if (!group || (state.key === group.key && state.conv === conv && panelOpen() && state.writing === node.id)) return;
  Object.assign(state, { conv, key: group.key, version: group.versions.length - 1, tab: 'code', follow: true, writing: node.id });
  emit('panel', 'fichier');
  refreshPanel(true);
}
export function closePanel() {
  panel().hidden = true;
  document.body.classList.remove('volet-ouvert');
  emit('panel-closed');
}

/* Script ajouté aux pages : remonte les erreurs et remplace le stockage,
   indisponible dans l'espace isolé, par une version en mémoire. */
const HELPER = '<script>(function(){var s=function(){var d={};return{getItem:function(k){return k in d?d[k]:null},setItem:function(k,v){d[k]=String(v)},removeItem:function(k){delete d[k]},clear:function(){d={}},key:function(i){return Object.keys(d)[i]||null},get length(){return Object.keys(d).length}}};["localStorage","sessionStorage"].forEach(function(n){try{window[n].length}catch(e){Object.defineProperty(window,n,{value:s()})}});addEventListener("error",function(e){parent.postMessage({type:"apercu-erreur",texte:String(e.message||"Erreur")},"*")});addEventListener("click",function(e){var a=e.target.closest&&e.target.closest("a[href]");if(a&&a.getAttribute("href").charAt(0)!=="#")e.preventDefault()})})()<' + '/script>';
function withHelper(html) {
  if (/<head[^>]*>/i.test(html)) return html.replace(/<head[^>]*>/i, (m) => m + HELPER);
  if (/<!doctype[^>]*>/i.test(html)) return html.replace(/<!doctype[^>]*>/i, (m) => m + HELPER);
  return '<!DOCTYPE html><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">' + HELPER + html;
}
export function previewFrame(html, onError) {
  const frame = h('iframe', { class: 'cadre', title: 'Aperçu', sandbox: 'allow-scripts allow-modals allow-forms allow-pointer-lock', src: '/apercu' });
  const listen = (event) => {
    if (!frame.isConnected) { removeEventListener('message', listen); return; }
    if (event.source !== frame.contentWindow || !event.data) return;
    if (event.data.type === 'apercu-pret') frame.contentWindow.postMessage({ html: withHelper(html) }, '*');
    if (event.data.type === 'apercu-erreur' && onError) onError(String(event.data.texte).slice(0, 300));
  };
  addEventListener('message', listen);
  return frame;
}
const svgPage = (svg) => '<!DOCTYPE html><style>html,body{margin:0;height:100%}body{display:grid;place-items:center;background:#fff}svg{max-width:94vw;max-height:94vh;width:auto;height:auto}</style>' + svg;

function preview(group, version) {
  const { code } = version.block;
  if (group.kind === 'markdown') {
    const page = h('article', { class: 'md papier' });
    renderMarkdown(page, code);
    return h('div', { class: 'volet-defile' }, page);
  }
  if (group.kind === 'csv') {
    const [head = [], ...rows] = parseCsv(code);
    return h('div', { class: 'volet-defile' }, h('div', { class: 'md' }, h('div', { class: 'tableau' }, h('table', null,
      h('thead', null, h('tr', null, head.map((c) => h('th', null, c)))),
      h('tbody', null, rows.slice(0, 1000).map((r) => h('tr', null, head.map((_, i) => h('td', null, r[i] || ''))))))),
    rows.length > 1000 && h('p', { class: 'doux' }, 'Les 1 000 premières lignes sont affichées, le fichier téléchargé est complet.')));
  }
  const notice = h('div', { class: 'erreur-apercu', hidden: true });
  const frame = previewFrame(group.kind === 'svg' ? svgPage(code) : code, (text) => {
    if (!notice.hidden) return;
    fill(notice, h('span', null, 'Erreur dans la page : ' + text), h('button', { type: 'button', class: 'btn compact',
      onclick: () => emit('ask', 'La page « ' + group.title + ' » affiche cette erreur : ' + text + '. Corrige-la et renvoie le fichier complet.') }, 'Demander la correction'));
    notice.hidden = false;
  });
  return h('div', { class: 'volet-cadre' }, notice, frame);
}
function downloads(anchor, group, version) {
  const { block } = version;
  const base = fileNameFor(block).replace(/\.\w+$/, '');
  const raw = { icon: 'download', label: { html: 'Page web (.html)', svg: 'Dessin (.svg)', markdown: 'Texte Markdown (.md)', csv: 'Tableau (.csv)' }[group.kind] || 'Fichier source',
    run: () => download((group.kind === 'csv' ? '\ufeff' : '') + block.code, fileNameFor(block)) };
  const items = [raw];
  if (group.kind === 'markdown') {
    items.unshift({ icon: 'file', label: 'Document Word (.docx)', run: () => download(toDocx(block.code), base + '.docx') });
    items.push({ icon: 'download', label: 'Imprimer ou enregistrer en PDF', run: () => printDocument(block.code) });
  }
  if (group.kind === 'csv') items.unshift({ icon: 'chart', label: 'Classeur Excel (.xlsx)', run: () => download(toXlsx(block.code, group.title), base + '.xlsx') });
  if (group.kind === 'svg') items.push({ icon: 'image', label: 'Image (.png)', run: () => svgToPng(block.code, base + '.png') });
  if (items.length === 1) raw.run(); else menu(anchor, items, { align: 'end' });
}
function printDocument(code) {
  const page = h('div', { id: 'impression', class: 'md' });
  renderMarkdown(page, code);
  document.body.append(page);
  document.body.classList.add('imprime');
  const done = () => { page.remove(); document.body.classList.remove('imprime'); };
  addEventListener('afterprint', done, { once: true });
  setTimeout(() => print(), 250);
}
function svgToPng(code, name) {
  const img = new Image();
  const source = /xmlns=/.test(code) ? code : code.replace(/<svg/i, '<svg xmlns="http:' + '//www.w3.org/2000/svg"');
  img.onload = () => {
    const ratio = (img.naturalHeight || 800) / (img.naturalWidth || 800);
    const canvas = h('canvas', { width: 1600, height: Math.round(1600 * ratio) });
    canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
    canvas.toBlob((blob) => (blob ? download(blob, name) : toast('Conversion impossible.', 'error')));
  };
  img.onerror = () => toast('Ce dessin contient une erreur, conversion impossible.', 'error');
  img.src = 'data:image/svg+xml;charset=utf-8,' + encodeURIComponent(source);
}

let shown = '';
export function refreshPanel(force) {
  if (!panelOpen() || !state.conv) return;
  const group = listArtifacts(state.conv).find((g) => g.key === state.key);
  if (!group) { closePanel(); return; }
  if (state.follow) state.version = group.versions.length - 1;
  const version = group.versions[Math.min(state.version, group.versions.length - 1)];
  const writing = !version.block.closed;
  if (!writing && state.follow) { state.tab = KINDS[group.kind] ? 'apercu' : 'code'; state.follow = false; force = true; }
  const canPreview = Boolean(KINDS[group.kind]) && !writing;
  const tab = canPreview ? state.tab : 'code';
  const signature = [group.key, state.version, group.versions.length, tab, writing].join('|');
  const code = panel().querySelector('.volet-code code');
  if (!force && signature === shown && writing && code) {
    const box = code.closest('.volet-code');
    const stick = box.scrollHeight - box.scrollTop - box.clientHeight < 80;
    code.textContent = version.block.code;
    if (stick) box.scrollTop = box.scrollHeight;
    return;
  }
  if (!force && signature === shown) return;
  shown = signature;
  const step = (delta) => { state.version += delta; state.follow = false; refreshPanel(true); };
  const tabButton = (id, label) => h('button', { type: 'button', 'aria-pressed': String(tab === id), disabled: id === 'apercu' && !canPreview,
    onclick: () => { state.tab = id; refreshPanel(true); } }, label);
  const save = iconButton('download', 'Télécharger', () => downloads(save, group, version));
  fill(panel(),
    h('header', { class: 'volet-tete' },
      h('h2', { title: group.title }, group.title),
      group.versions.length > 1 && h('span', { class: 'versions' },
        h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Version précédente', disabled: state.version === 0, onclick: () => step(-1) }, icon('left', 16)),
        h('span', null, 'v' + (state.version + 1) + ' sur ' + group.versions.length),
        h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Version suivante', disabled: state.version >= group.versions.length - 1, onclick: () => step(1) }, icon('right', 16))),
      h('span', { class: 'pousse' }),
      KINDS[group.kind] && h('div', { class: 'segments' }, tabButton('apercu', 'Aperçu'), tabButton('code', 'Code')),
      copyButton(() => version.block.code, 'Copier'), save,
      canPreview && tab === 'apercu' && iconButton('expand', 'Plein écran', () => {
        const target = panel().querySelector('.cadre, .volet-defile');
        if (target && target.requestFullscreen) target.requestFullscreen().catch(() => {});
      }),
      iconButton('close', 'Fermer le volet', closePanel)),
    tab === 'apercu' ? preview(group, version)
      : h('div', { class: 'volet-code' }, h('pre', null, writing ? h('code', null, version.block.code)
        : h('code', { html: highlight(version.block.code, group.kind) }))));
}
on('node', ({ conv, node }) => {
  if (conv.id !== app.activeId) return;
  if (node.streaming) followWriting(conv, node);
  if (state.conv === conv) refreshPanel();
});
on('active', () => { if (panelOpen() && state.conv && state.conv.id !== app.activeId) closePanel(); });
