/* État du chat et modèle de données.
   Une conversation est un arbre : modifier un message ou régénérer une
   réponse crée une branche, l'ancienne version reste accessible. `leaf`
   désigne la fin de la branche affichée. */
import * as db from '../core/db.js';
import { uid } from '../core/dom.js';
import { ACCESS, ACCESS_IDS, GUEST, hasAccess } from '../core/api.js';

const LS = {
  settings: GUEST ? 'cartel_reglages_invite' : 'cartel_reglages',
  active: GUEST ? 'cartel_active_invite' : 'cartel_active',
  migrated: GUEST ? 'cartel_migration_invite' : 'cartel_migration',
  oldConvs: GUEST ? 'cartel_ai_guest_conversations_v1' : 'cartel_ai_conversations_v1',
  oldActive: GUEST ? 'cartel_ai_guest_active_conversation' : 'cartel_ai_active_conversation',
};
const read = (key) => { try { return localStorage.getItem(key); } catch { return null; } };
const write = (key, value) => { try { localStorage.setItem(key, value); } catch { /* stockage indisponible */ } };

export const DEFAULT_SETTINGS = {
  name: '', instructions: '', style: 'normal', memory: [], prompts: [], favorites: [],
  access: 'standard', model: '', effort: 'medium', enterSends: true, showCost: !GUEST,
};
export const app = {
  convs: new Map(), spaces: new Map(), activeId: null, spaceId: null,
  settings: { ...DEFAULT_SETTINGS },
  models: { standard: [], pro: [], max: [] },
  modelErrors: { standard: '', pro: '', max: '' },
  guest: null, policy: null, accessState: null, // mode invité
};
try { Object.assign(app.settings, JSON.parse(read(LS.settings) || '{}')); } catch { /* réglages illisibles */ }

/* ---------------- Événements ---------------- */
const listeners = new Map();
export function on(name, fn) {
  if (!listeners.has(name)) listeners.set(name, new Set());
  listeners.get(name).add(fn);
}
export function emit(name, detail) { for (const fn of listeners.get(name) || []) fn(detail); }

export function saveSettings(patch) {
  Object.assign(app.settings, patch || {});
  write(LS.settings, JSON.stringify(app.settings));
  emit('settings');
}

/* ---------------- Modèles ---------------- */
export const findModel = (access, id) => (app.models[access] || []).find((m) => m.id === id) || null;
export function modelOf(conv) {
  return findModel(conv.access, conv.model) ||
    { id: conv.model, label: String(conv.model || '').replace(/^cartel\//, ''), can: {}, unknown: true };
}
/* Meilleur modèle disponible pour un besoin : `test(model)`. On préfère
   l'accès en cours, puis les favoris, puis le modèle par défaut. */
export function pickModel(test = (m) => !m.can.makeImages, preferred = app.settings.access) {
  const order = [preferred, ...ACCESS_IDS.filter((a) => a !== preferred)];
  for (const access of order) {
    const list = (app.models[access] || []).filter(test);
    if (!list.length) continue;
    const best = list.find((m) => app.settings.favorites.includes(access + ':' + m.id)) ||
      list.find((m) => m.id === app.settings.model) || list.find((m) => m.id === ACCESS[access].defaultModel) || list[0];
    return { access, model: best.id };
  }
  return null;
}

/* ---------------- Conversations ---------------- */
export function createConv(fields = {}) {
  const last = app.settings;
  const choice = findModel(last.access, last.model) ? { access: last.access, model: last.model }
    : pickModel() || { access: last.access, model: last.model || ACCESS[last.access].defaultModel };
  return {
    id: uid(), title: '', titled: false, spaceId: app.spaceId, pinned: false, temporary: false,
    ...choice, effort: last.effort, style: last.style, system: '', temperature: null, maxTokens: null,
    nodes: {}, leaf: null, createdAt: Date.now(), updatedAt: Date.now(), ...fields,
  };
}
export const activeConv = () => app.convs.get(app.activeId) || null;
export const sideConv = (parentId) => [...app.convs.values()].find((c) => c.sideOf === parentId) || null;
export function setActive(id) {
  app.activeId = id;
  const conv = app.convs.get(id);
  if (conv && !conv.temporary) write(LS.active, id);
  emit('active');
}
export async function saveConv(conv) {
  if (!app.convs.has(conv.id)) app.convs.set(conv.id, conv);
  emit('list');
  if (conv.temporary) return;
  try { await db.put('conversations', conv); } catch {
    emit('storage-full');
  }
}
export async function deleteConv(id) {
  const side = sideConv(id);
  if (side) await deleteConv(side.id);
  const conv = app.convs.get(id);
  app.convs.delete(id);
  await db.remove('conversations', id).catch(() => {});
  for (const node of Object.values(conv ? conv.nodes : {})) {
    if (node.project) await db.remove('fichiers', node.project.id).catch(() => {});
  }
  forgetOld((c) => c.id !== id);
  if (app.activeId === id) setActive(null);
  emit('list');
}
export async function deleteAll() {
  app.convs.clear(); app.spaces.clear();
  await Promise.all(['conversations', 'espaces', 'fichiers'].map((s) => db.clear(s)));
  forgetOld(() => false);
  app.spaceId = null;
  setActive(null);
  emit('list');
}
/* L'ancienne copie v19 sert de filet de sécurité ; une suppression doit
   aussi l'effacer. */
function forgetOld(keep) {
  try {
    const old = JSON.parse(read(LS.oldConvs) || '[]');
    const next = old.filter(keep);
    if (next.length) write(LS.oldConvs, JSON.stringify(next)); else localStorage.removeItem(LS.oldConvs);
  } catch { /* aucune ancienne copie */ }
}

/* ---------------- Arbre des messages ---------------- */
export function path(conv, from = conv.leaf) {
  const out = [];
  for (let node = conv.nodes[from]; node && out.length < 5000; node = conv.nodes[node.parent]) out.push(node);
  return out.reverse();
}
export const childrenOf = (conv, parent) => Object.values(conv.nodes)
  .filter((n) => n.parent === parent).sort((a, b) => a.at - b.at);
export const siblings = (conv, node) => childrenOf(conv, node.parent).filter((n) => n.role === node.role);
export function addNode(conv, fields) {
  const node = { id: uid(), parent: conv.leaf, role: 'user', content: '', at: Date.now(), ...fields };
  conv.nodes[node.id] = node;
  conv.leaf = node.id;
  conv.updatedAt = Date.now();
  return node;
}
/* Affiche une autre version : on redescend jusqu'à la fin de sa branche. */
export function showBranch(conv, node) {
  let current = node;
  for (let next = current; next;) { current = next; next = childrenOf(conv, current.id).pop(); }
  conv.leaf = current.id;
}
export function removeNode(conv, id) {
  for (const child of childrenOf(conv, id)) removeNode(conv, child.id);
  if (conv.leaf === id) conv.leaf = conv.nodes[id].parent;
  delete conv.nodes[id];
}
export const plainTitle = (text) => {
  const line = String(text || '').replace(/[#*`>_]/g, '').replace(/\s+/g, ' ').trim();
  if (line.length <= 56) return line;
  return line.slice(0, 56).replace(/\s+\S*$/, '') + '…';
};
export const titleOf = (conv) => conv.title || 'Nouvelle conversation';

/* ---------------- Chargement et reprise de la v19 ---------------- */
function publicId(id) {
  const raw = String(id || '').trim();
  if (!raw || raw.startsWith('cartel/')) return raw;
  const slug = raw.split('/').filter(Boolean).pop().toLowerCase().replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 80);
  return 'cartel/' + (slug || 'modele');
}
const accessId = (id) => (ACCESS[id] ? id : 'standard');

export function fromV19(old) {
  const build = (source, extra) => {
    const conv = { ...createConv({}), ...extra, access: accessId(source.provider), model: publicId(source.model), nodes: {}, leaf: null, spaceId: null };
    let at = old.createdAt || Date.now();
    for (const m of source.messages || []) {
      if (!m || (m.role !== 'user' && m.role !== 'assistant')) continue;
      at += 1;
      const node = { id: uid(), parent: conv.leaf, role: m.role, content: String(m.content || ''), at };
      if (m.image) node.attachments = [{ kind: 'image', name: 'image', data: m.image }];
      if (m.role === 'assistant') {
        Object.assign(node, { access: accessId(m.provider || source.provider), model: publicId(m.model || source.model) });
        if (m.reasoning) node.reasoning = String(m.reasoning);
        if (m.usage) node.usage = m.usage;
        if (m.cost) node.cost = m.cost;
        if (m.generatedImage) node.image = { data: m.generatedImage, prompt: m.imagePrompt || '', size: m.imageSize || '' };
        if (m.projectFiles) {
          node.project = { id: uid(), prompt: m.projectPrompt || '', fileName: m.projectFileName || 'projet.zip',
            zipSize: m.projectZipSize || 0, files: m.projectFiles, changes: m.projectChanges || {}, warnings: m.projectWarnings || [] };
        }
      }
      conv.nodes[node.id] = node;
      conv.leaf = node.id;
    }
    return conv;
  };
  const main = build(old, {
    id: String(old.id), title: old.title === 'Nouvelle conversation' ? '' : String(old.title || ''), titled: true,
    system: String(old.system || ''), temperature: typeof old.temperature === 'number' && old.temperature !== 0.7 ? old.temperature : null,
    maxTokens: Number(old.maxTokens) || null, createdAt: old.createdAt || Date.now(), updatedAt: old.updatedAt || Date.now(),
  });
  const out = main.leaf ? [main] : [];
  if (main.leaf && old.side && Array.isArray(old.side.messages) && old.side.messages.length) {
    const side = build(old.side, { id: uid(), title: main.title, sideOf: main.id, updatedAt: main.updatedAt });
    if (side.leaf) out.push(side);
  }
  return out;
}

export async function loadAll() {
  await db.openDb();
  const [convs, spaces] = await Promise.all([db.all('conversations'), db.all('espaces')]).catch(() => [[], []]);
  for (const space of spaces) app.spaces.set(space.id, space);
  for (const conv of convs) app.convs.set(conv.id, conv);
  if (!read(LS.migrated)) {
    let failed = false;
    try {
      const old = JSON.parse(read(LS.oldConvs) || '[]');
      for (const item of Array.isArray(old) ? old : []) {
        if (!item || !item.id || app.convs.has(String(item.id))) continue;
        for (const conv of fromV19(item)) {
          app.convs.set(conv.id, conv);
          await db.put('conversations', conv);
        }
      }
      const active = read(LS.oldActive);
      if (active && !read(LS.active)) write(LS.active, active);
    } catch { failed = true; }
    if (!failed && db.persistent) write(LS.migrated, '1');
  }
  // Une génération interrompue par la fermeture de l'onglet est close ici.
  for (const conv of app.convs.values()) {
    for (const node of Object.values(conv.nodes)) if (node.streaming) { node.streaming = false; node.stopped = true; }
  }
  const last = app.convs.get(read(LS.active));
  app.activeId = last && !last.sideOf ? last.id : null;
}

/* ---------------- Sauvegarde complète ---------------- */
export function exportAll() {
  const convs = [...app.convs.values()].filter((c) => !c.temporary);
  return { app: 'cartel-ai-chat', version: 1, exportedAt: new Date().toISOString(),
    conversations: convs, espaces: [...app.spaces.values()],
    reglages: { ...app.settings } };
}
export async function importAll(data) {
  if (!data || data.app !== 'cartel-ai-chat' || !Array.isArray(data.conversations)) {
    throw new Error('Ce fichier n’est pas une sauvegarde de conversations Cartel AI.');
  }
  let count = 0;
  for (const space of data.espaces || []) {
    if (!space || !space.id) continue;
    app.spaces.set(space.id, space);
    await db.put('espaces', space);
  }
  for (const conv of data.conversations) {
    if (!conv || typeof conv.id !== 'string' || !conv.nodes || typeof conv.nodes !== 'object') continue;
    const current = app.convs.get(conv.id);
    if (current && current.updatedAt >= conv.updatedAt) continue;
    app.convs.set(conv.id, conv);
    await db.put('conversations', conv);
    count += 1;
  }
  emit('list');
  return count;
}

/* ---------------- Espaces ---------------- */
export async function saveSpace(space) {
  app.spaces.set(space.id, space);
  emit('list');
  await db.put('espaces', space).catch(() => emit('storage-full'));
}
export async function deleteSpace(id) {
  app.spaces.delete(id);
  await db.remove('espaces', id).catch(() => {});
  for (const conv of app.convs.values()) {
    if (conv.spaceId === id) { conv.spaceId = null; await saveConv(conv); }
  }
  if (app.spaceId === id) app.spaceId = null;
  emit('list');
}
export { hasAccess };
