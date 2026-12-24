'use strict';
/* Chatbot Inferway — logique navigateur, zéro dépendance.
   La clé API reste dans localStorage et n'est envoyée qu'à api.inferway.ai. */
const API_BASE = 'https://api.inferway.ai/v1';
const LS_KEY = 'inferway_api_key';
const LS_CONVS = 'inferway_conversations_v1';
const LS_ACTIVE = 'inferway_active_conversation';
const FREE_MODELS = ['qwen/qwen4-35b-a3b', 'qwen/qwen4-35b-a3b-uncensored'];
const DEFAULT_MODEL = 'qwen/qwen4-35b-a3b-uncensored';

/* Liste vérifiée dans la console Inferway le 2026-12-24 (repli hors ligne).
   prix = USD par million de tokens [entrée, sortie] */
const FALLBACK_MODELS = [
  ['inferway/qwen3.8-max', '1M', 1, 1, 2.00, 6.00],
  ['qwen/qwen4-35b-a3b', '262K', 1, 1, 0.15, 0.60],
  ['qwen/qwen4-35b-a3b-uncensored', '262K', 1, 0, 0.15, 0.60],
  ['claude/claude-fable-5', '1M', 1, 1, 10.00, 50.00],
  ['claude/claude-opus-4.8', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-sonnet-5', '1M', 1, 1, 3.00, 15.00],
  ['claude/claude-opus-4.7', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-opus-4.6', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-sonnet-4.6', '1M', 1, 1, 3.00, 15.00],
  ['deepseek/deepseek-v4-pro', '1M', 0, 1, 0.435, 0.87],
  ['deepseek/deepseek-v4.1-flash', '1M', 1, 1, 0.14, 0.28],
  ['deepseek/deepseek-v4-flash', '1M', 0, 0, 0.14, 0.28],
  ['muse/muse-spark-1.1', '1M', 1, 1, 1.25, 4.25],
  ['minimax/minimax-m3', '1M', 1, 1, 0.30, 1.20],
  ['minimax/minimax-m2.7', '205K', 0, 1, 0.30, 1.20],
  ['kimi/kimi-k3', '1M', 1, 1, 3.00, 15.00],
  ['kimi/kimi-k2.7-code', '262K', 1, 1, 0.95, 4.00],
  ['openai/gpt-5.6-sol', '1.05M', 1, 1, 5.00, 30.00],
  ['openai/gpt-5.6-terra', '1.05M', 1, 1, 2.50, 15.00],
  ['openai/gpt-5.6-luna', '1.05M', 1, 1, 1.00, 6.00],
  ['openai/gpt-5.5', '1.05M', 1, 1, 5.00, 30.00],
  ['openai/gpt-5.4', '1.05M', 1, 1, 2.50, 15.00],
  ['xiaomi/mimo-v2.5-pro', '1M', 0, 0, 0.435, 0.87],
  ['xiaomi/mimo-v2.5', '1M', 1, 0, 0.14, 0.28],
  ['z-ai/glm-5.2', '1M', 0, 1, 1.40, 4.40],
  ['z-ai/glm-5.1', '203K', 0, 1, 1.40, 4.40],
  ['z-ai/glm-5', '203K', 0, 1, 1.00, 3.20],
  ['z-ai/glm-4.7', '203K', 0, 1, 0.60, 2.20],
].map(([id, ctx, vision, reasoning, pin, pout]) => ({
  id, family: id.split('/')[0], ctx, vision: !!vision, reasoning: !!reasoning,
  priceIn: pin, priceOut: pout, free: FREE_MODELS.includes(id),
}));

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const fmtInt = (n) => new Intl.NumberFormat('fr-FR').format(Math.round(n || 0));
const fmtCost = (n) => (n || 0).toFixed(4).replace('.', ',') + ' $';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

let models = FALLBACK_MODELS.slice();
let modelsLive = false;
let conversations = loadConversations();
let activeId = localStorage.getItem(LS_ACTIVE) || (conversations[0] && conversations[0].id) || null;
let attachedImage = null; // data URL
let abortCtrl = null;
let streaming = false;
let sessionTokens = 0, sessionCost = 0;
let modelFilter = 'all';

function loadConversations() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_CONVS) || '[]');
    return Array.isArray(raw) ? raw : [];
  } catch { return []; }
}
function saveConversations() {
  try { localStorage.setItem(LS_CONVS, JSON.stringify(conversations)); }
  catch (e) { showError('Stockage local plein : supprime d’anciennes conversations ou des images jointes.'); }
  if (activeId) localStorage.setItem(LS_ACTIVE, activeId);
}
function getKey() { return localStorage.getItem(LS_KEY) || ''; }
function activeConv() { return conversations.find((c) => c.id === activeId) || null; }
function modelMeta(id) { return models.find((m) => m.id === id) || { id, family: id.split('/')[0], free: FREE_MODELS.includes(id) }; }
function isFree(id) { return FREE_MODELS.includes(id); }

function newConversation() {
  const conv = {
    id: uid(), title: 'Nouvelle conversation', model: DEFAULT_MODEL,
    system: '', temperature: 0.7, maxTokens: '', reasoningEffort: '',
    messages: [], createdAt: Date.now(), updatedAt: Date.now(),
  };
  conversations.unshift(conv);
  activeId = conv.id;
  saveConversations(); renderAll();
  $('#input').focus();
  return conv;
}
function ensureConv() { return activeConv() || newConversation(); }

/* ---------------- Markdown (rendu sûr, maison) ---------------- */
function highlight(code) {
  let h = esc(code);
  h = h.replace(/(\/\/[^\n]*|#[^\n]*)/g, '<span class="tok-c">$1</span>');
  h = h.replace(/(&quot;[^&]*?&quot;|&#39;[^&]*?&#39;|`[^`]*?`)/g, '<span class="tok-s">$1</span>');
  h = h.replace(/\b(const|let|var|function|return|if|else|for|while|class|import|from|export|new|await|async|def|print|True|False|None|true|false|null|void|int|public|private|static)\b/g, '<span class="tok-k">$1</span>');
  h = h.replace(/\b(\d+(?:\.\d+)?)\b/g, '<span class="tok-n">$1</span>');
  return h;
}
function inlineMd(s) {
  let h = esc(s);
  h = h.replace(/`([^`]+)`/g, '<code>$1</code>');
  h = h.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
  h = h.replace(/(^|[^*])\*([^*\n]+)\*/g, '$1<em>$2</em>');
  h = h.replace(/\[([^\]]+)\]\((https?:[^)\s]+)\)/g, '<a href="$2" target="_blank" rel="noopener noreferrer">$1</a>');
  return h;
}
function renderMarkdown(text) {
  const lines = String(text || '').split('\n');
  let html = '', i = 0, list = null;
  const closeList = () => { if (list) { html += list === 'ul' ? '</ul>' : '</ol>'; list = null; } };
  while (i < lines.length) {
    const line = lines[i];
    if (/^```/.test(line)) {
      closeList();
      const lang = line.slice(3).trim();
      const buf = []; i++;
      while (i < lines.length && !/^```/.test(lines[i])) buf.push(lines[i++]);
      i++;
      html += '<pre><button class="copy-code" type="button">Copier</button><code data-lang="' + esc(lang) + '">' +
        highlight(buf.join('\n')) + '</code></pre>';
      continue;
    }
    if (/^\s*\|.*\|\s*$/.test(line) && i + 1 < lines.length && /^\s*\|[\s:|-]+\|\s*$/.test(lines[i + 1])) {
      closeList();
      const cells = (r) => r.trim().replace(/^\||\|$/g, '').split('|').map((c) => c.trim());
      html += '<table><thead><tr>' + cells(line).map((c) => '<th>' + inlineMd(c) + '</th>').join('') + '</tr></thead><tbody>';
      i += 2;
      while (i < lines.length && /^\s*\|.*\|\s*$/.test(lines[i])) {
        html += '<tr>' + cells(lines[i]).map((c) => '<td>' + inlineMd(c) + '</td>').join('') + '</tr>'; i++;
      }
      html += '</tbody></table>'; continue;
    }
    const h = line.match(/^(#{1,4})\s+(.*)/);
    if (h) { closeList(); const n = h[1].length; html += '<h' + n + '>' + inlineMd(h[2]) + '</h' + n + '>'; i++; continue; }
    if (/^\s*[-*]\s+/.test(line)) {
      if (list !== 'ul') { closeList(); html += '<ul>'; list = 'ul'; }
      html += '<li>' + inlineMd(line.replace(/^\s*[-*]\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^\s*\d+[.)]\s+/.test(line)) {
      if (list !== 'ol') { closeList(); html += '<ol>'; list = 'ol'; }
      html += '<li>' + inlineMd(line.replace(/^\s*\d+[.)]\s+/, '')) + '</li>'; i++; continue;
    }
    if (/^\s*>\s?/.test(line)) { closeList(); html += '<blockquote>' + inlineMd(line.replace(/^\s*>\s?/, '')) + '</blockquote>'; i++; continue; }
    if (/^\s*(-{3,}|\*{3,})\s*$/.test(line)) { closeList(); html += '<hr>'; i++; continue; }
    if (!line.trim()) { closeList(); i++; continue; }
    closeList(); html += '<p>' + inlineMd(line) + '</p>'; i++;
  }
  closeList();
  return html;
}

/* ---------------- Rendu interface ---------------- */
function renderConvList() {
  const q = ($('#conv-search').value || '').toLowerCase();
  const list = $('#conv-list');
  const items = conversations.filter((c) => !q || c.title.toLowerCase().includes(q) ||
    c.messages.some((m) => (m.content || '').toLowerCase().includes(q)));
  list.innerHTML = items.length ? '' : '<p class="muted" style="padding:6px">Aucune conversation.</p>';
  for (const c of items) {
    const row = document.createElement('div');
    row.className = 'conv-item' + (c.id === activeId ? ' active' : '');
    row.innerHTML = '<button class="t" style="background:none;border:0;text-align:left;padding:0" title="' + esc(c.title) + '">' +
      esc(c.title) + '</button><span class="acts">' +
      '<button data-act="rename" title="Renommer" aria-label="Renommer">✎</button>' +
      '<button data-act="delete" title="Supprimer" aria-label="Supprimer">🗑</button></span>';
    row.querySelector('.t').addEventListener('click', () => {
      activeId = c.id; saveConversations(); renderAll(); closeSidebarMobile();
    });
    row.querySelector('[data-act="rename"]').addEventListener('click', () => {
      const t = prompt('Nouveau titre de la conversation :', c.title);
      if (t && t.trim()) { c.title = t.trim().slice(0, 90); saveConversations(); renderConvList(); }
    });
    row.querySelector('[data-act="delete"]').addEventListener('click', () => {
      if (!confirm('Supprimer définitivement « ' + c.title + ' » ?')) return;
      conversations = conversations.filter((x) => x.id !== c.id);
      if (activeId === c.id) activeId = conversations[0] ? conversations[0].id : null;
      saveConversations(); renderAll();
    });
    list.appendChild(row);
  }
}

function renderWelcome() {
  const conv = activeConv();
  const hasKey = !!getKey();
  const empty = !conv || conv.messages.length === 0;
  $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="orb" aria-hidden="true"></div>
      <h1>Tous les modèles IA, un seul chat</h1>
      <p>Choisis parmi les 28 modèles Inferway — Qwen, Claude, DeepSeek, GPT, Kimi, GLM…
      Change de modèle en cours de conversation, compare les réponses, garde ton historique.</p>
      <div class="cards">
        <div class="card"><b>1 · Ajoute ta clé API</b><span>${hasKey
          ? 'Clé enregistrée dans ce navigateur. Tu peux discuter dès maintenant.'
          : 'Ouvre « Clé API & réglages », colle ta clé depuis inferway.ai/console/keys, teste-la. Elle ne quitte jamais ce navigateur, sauf vers api.inferway.ai.'}</span></div>
        <div class="card"><b>2 · Choisis ton modèle</b><span>Par défaut, le modèle gratuit à quota quotidien. Les modèles payants affichent leur prix et demandent un solde Inferway.</span></div>
        <div class="card"><b>3 · Discute</b><span>Streaming mot à mot, raisonnement repliable, code copiable, images pour les modèles vision, export Markdown.</span></div>
      </div>
    </div>` : '';
}

function msgHtml(m, idx) {
  const meta = [];
  if (m.role === 'assistant' && m.model) meta.push('<span class="model-tag">' + esc(m.model) + '</span>');
  if (m.usage) meta.push('<span>' + fmtInt(m.usage.total) + ' tokens</span>');
  if (typeof m.cost === 'number') meta.push('<span>≈ ' + fmtCost(m.cost) + '</span>');
  const actions = m.role === 'assistant'
    ? '<span class="msg-actions"><button data-mact="copy" data-idx="' + idx + '">Copier</button>' +
      '<button data-mact="regen" data-idx="' + idx + '">Régénérer</button></span>'
    : '<span class="msg-actions"><button data-mact="edit" data-idx="' + idx + '">Modifier</button></span>';
  const reasoning = m.reasoning
    ? '<details class="reasoning"><summary>Raisonnement du modèle</summary><div>' + esc(m.reasoning) + '</div></details>' : '';
  const img = m.image ? '<img class="attached" src="' + m.image + '" alt="Image jointe">' : '';
  const body = m.role === 'assistant'
    ? reasoning + '<div class="md">' + renderMarkdown(m.content || '') + '</div>'
    : img + '<div>' + esc(m.content || '').replace(/\n/g, '<br>') + '</div>';
  return '<article class="msg ' + m.role + '"><div class="avatar" aria-hidden="true">' +
    (m.role === 'user' ? 'Toi' : '') + '</div><div class="bubble">' + body +
    '<div class="msg-meta">' + meta.join('') + actions + '</div></div></article>';
}

function renderMessages() {
  const conv = activeConv();
  $('#messages').innerHTML = conv ? conv.messages.map(msgHtml).join('') : '';
  bindMessageActions();
  scrollBottom();
}
function bindMessageActions() {
  document.querySelectorAll('[data-mact]').forEach((btn) => {
    btn.addEventListener('click', () => {
      const conv = activeConv(); if (!conv || streaming) return;
      const idx = Number(btn.dataset.idx); const m = conv.messages[idx]; if (!m) return;
      if (btn.dataset.mact === 'copy') {
        navigator.clipboard.writeText(m.content || '').then(() => { btn.textContent = 'Copié ✓'; setTimeout(() => btn.textContent = 'Copier', 1400); });
      } else if (btn.dataset.mact === 'regen') {
        conv.messages = conv.messages.slice(0, idx); saveConversations(); renderMessages(); generate();
      } else if (btn.dataset.mact === 'edit') {
        const t = prompt('Modifier ton message puis renvoyer :', m.content || '');
        if (t == null || !t.trim()) return;
        conv.messages = conv.messages.slice(0, idx);
        conv.messages.push({ role: 'user', content: t.trim(), image: m.image || null });
        saveConversations(); renderMessages(); generate();
      }
    });
  });
  document.querySelectorAll('.copy-code').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.parentElement.querySelector('code');
      navigator.clipboard.writeText(code ? code.textContent : '').then(() => {
        btn.textContent = 'Copié ✓'; setTimeout(() => btn.textContent = 'Copier', 1400);
      });
    });
  });
}
function scrollBottom() {
  const sc = $('#chat-scroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}
function renderModelButton() {
  const conv = activeConv();
  const id = conv ? conv.model : DEFAULT_MODEL;
  $('#model-btn-name').textContent = id;
  const badge = $('#model-btn-badge');
  if (isFree(id)) { badge.textContent = 'gratuit · quota'; badge.className = 'badge free'; }
  else { badge.textContent = 'payant · solde requis'; badge.className = 'badge paid'; }
}
function renderSession() {
  $('#session-usage').textContent = 'Session : ' + fmtInt(sessionTokens) + ' tokens · ' + fmtCost(sessionCost);
}
function renderAll() { renderConvList(); renderWelcome(); renderMessages(); renderModelButton(); renderSession(); }

function showError(text, retryFn) {
  const b = $('#error-banner');
  b.innerHTML = '<span style="flex:1">' + esc(text) + '</span>' +
    (retryFn ? '<button class="btn-ghost small" id="err-retry">Réessayer</button>' : '') +
    '<button class="btn-ghost small" id="err-close">Fermer</button>';
  b.hidden = false;
  $('#err-close').addEventListener('click', () => { b.hidden = true; });
  if (retryFn) $('#err-retry').addEventListener('click', () => { b.hidden = true; retryFn(); });
  scrollBottom();
}
function hideError() { $('#error-banner').hidden = true; }

/* ---------------- Modèles ---------------- */
async function fetchModels() {
  const key = getKey();
  if (!key) { models = FALLBACK_MODELS.slice(); modelsLive = false; return false; }
  const res = await fetch(API_BASE + '/models', { headers: { Authorization: 'Bearer ' + key } });
  if (!res.ok) throw new Error('models ' + res.status);
  const data = await res.json();
  const list = Array.isArray(data.data) ? data.data : [];
  if (!list.length) throw new Error('models vide');
  models = list.map((m) => {
    const known = FALLBACK_MODELS.find((f) => f.id === m.id);
    return Object.assign({}, known || {
      id: m.id, family: String(m.id).split('/')[0], ctx: '', vision: false,
      reasoning: false, priceIn: null, priceOut: null, free: FREE_MODELS.includes(m.id),
    }, { id: m.id });
  });
  modelsLive = true;
  return true;
}

function renderModelList() {
  const q = ($('#model-search').value || '').toLowerCase();
  const fam = $('#family-filter').value;
  const conv = activeConv();
  const current = conv ? conv.model : DEFAULT_MODEL;
  $('#model-source').textContent = modelsLive
    ? models.length + ' modèles chargés en direct depuis GET /v1/models avec ta clé.'
    : 'Liste vérifiée du catalogue Inferway (28 modèles). Ajoute ta clé puis « Actualiser » pour charger la liste en direct.';
  const families = [...new Set(models.map((m) => m.family))].sort();
  const sel = $('#family-filter');
  const keep = sel.value;
  sel.innerHTML = '<option value="">Toutes les familles</option>' +
    families.map((f) => '<option' + (f === keep ? ' selected' : '') + '>' + esc(f) + '</option>').join('');

  const items = models.filter((m) => {
    if (q && !m.id.toLowerCase().includes(q)) return false;
    if (fam && m.family !== fam) return false;
    if (modelFilter === 'free' && !m.free) return false;
    if (modelFilter === 'vision' && !m.vision) return false;
    if (modelFilter === 'reasoning' && !m.reasoning) return false;
    return true;
  });
  $('#model-list').innerHTML = items.length ? '' : '<p class="muted">Aucun modèle ne correspond aux filtres.</p>';
  for (const m of items) {
    const btn = document.createElement('button');
    btn.className = 'model-item' + (m.id === current ? ' selected' : '');
    const tags = [m.family, m.ctx ? 'contexte ' + m.ctx : '', m.vision ? 'vision' : 'texte',
      m.reasoning ? 'raisonnement' : ''].filter(Boolean).join(' · ');
    const price = m.free
      ? '<span class="badge free">gratuit · quota 1,5 M/jour</span>'
      : (m.priceIn != null
        ? '<span class="badge paid">payant</span><br>' + m.priceIn + ' $ / ' + m.priceOut + ' $<br>par 1 M tokens'
        : '<span class="badge paid">payant</span>');
    btn.innerHTML = '<span class="info"><span class="id">' + esc(m.id) + '</span>' +
      '<span class="sub" style="display:block">' + esc(tags) +
      (m.free ? '' : ' · solde Inferway requis') + '</span></span>' +
      '<span class="price">' + price + '</span>';
    btn.addEventListener('click', () => {
      const c = ensureConv();
      c.model = m.id; c.updatedAt = Date.now();
      saveConversations(); renderModelButton(); renderModelList();
      if (!m.free) showError('Modèle payant sélectionné : ' + m.id + '. Il demande un solde sur ton portefeuille Inferway (quota gratuit uniquement sur les deux modèles Qwen marqués gratuits).');
      closeModal('#model-modal');
    });
    $('#model-list').appendChild(btn);
  }
}

/* ---------------- Clé API ---------------- */
function renderKeyStatus() {
  const has = !!getKey();
  $('#key-status').textContent = has
    ? 'Une clé est enregistrée dans ce navigateur (masquée). Colle-en une nouvelle pour la remplacer.'
    : 'Aucune clé enregistrée dans ce navigateur pour le moment.';
  $('#key-input').value = '';
  $('#key-input').placeholder = has ? '•••••••••••• (clé déjà enregistrée)' : 'sk-… (colle ta clé ici)';
}
async function testKey(key) {
  const res = await fetch(API_BASE + '/models', { headers: { Authorization: 'Bearer ' + key } });
  if (res.status === 401) throw new Error('Clé invalide (401). Vérifie la clé copiée depuis la console Inferway.');
  if (!res.ok) throw new Error('Inferway a répondu ' + res.status + '. Réessaie dans un moment.');
  const data = await res.json();
  return Array.isArray(data.data) ? data.data.length : 0;
}

/* ---------------- Génération (streaming SSE) ---------------- */
function errorMessage(status, bodyText) {
  if (status === 401) return 'Clé API invalide ou expirée (401). Ouvre « Clé API & réglages », vérifie ta clé Inferway puis réessaie.';
  if (status === 402) return 'Solde Inferway insuffisant (402) pour ce modèle payant. Recharge ton portefeuille Inferway ou choisis un modèle gratuit à quota.';
  if (status === 429) return 'Limite de débit ou quota atteint (429). Attends un peu puis réessaie, ou change de modèle.';
  if (status >= 500) return 'Erreur côté Inferway ou modèle indisponible (' + status + '). Réessaie dans un moment ou change de modèle.';
  return 'Erreur Inferway (' + status + ')' + (bodyText ? ' : ' + bodyText.slice(0, 220) : '') + '.';
}

function buildPayload(conv) {
  const messages = [];
  if (conv.system && conv.system.trim()) messages.push({ role: 'system', content: conv.system.trim() });
  for (const m of conv.messages) {
    if (m.role === 'user' && m.image) {
      messages.push({ role: 'user', content: [
        { type: 'text', text: m.content || 'Décris cette image.' },
        { type: 'image_url', image_url: { url: m.image } },
      ] });
    } else if (m.content) {
      messages.push({ role: m.role, content: m.content });
    }
  }
  const payload = { model: conv.model, messages, stream: true };
  if (typeof conv.temperature === 'number') payload.temperature = conv.temperature;
  if (conv.maxTokens) payload.max_tokens = Number(conv.maxTokens);
  if (conv.reasoningEffort) payload.reasoning_effort = conv.reasoningEffort;
  return payload;
}

async function generate() {
  const conv = activeConv();
  if (!conv || streaming) return;
  const key = getKey();
  if (!key) {
    showError('Ajoute d’abord ta clé API Inferway : bouton « Clé API & réglages » en bas à gauche, clé à copier depuis inferway.ai/console/keys.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  hideError();
  streaming = true;
  abortCtrl = new AbortController();
  $('#btn-send').hidden = true; $('#btn-stop').hidden = false;

  const assistant = { role: 'assistant', content: '', reasoning: '', model: conv.model };
  conv.messages.push(assistant);
  renderMessages();
  const bubbleEl = () => {
    const els = document.querySelectorAll('#messages .msg.assistant .bubble');
    return els[els.length - 1];
  };
  const paint = () => {
    const el = bubbleEl(); if (!el) return;
    el.innerHTML = (assistant.reasoning
      ? '<details class="reasoning" open><summary>Raisonnement du modèle</summary><div>' + esc(assistant.reasoning) + '</div></details>' : '') +
      (assistant.content
        ? '<div class="md">' + renderMarkdown(assistant.content) + '</div>'
        : '<span class="typing" aria-label="Le modèle réfléchit"><i></i><i></i><i></i></span>') +
      '<div class="msg-meta"><span class="model-tag">' + esc(assistant.model) + '</span><span>génération…</span></div>';
    scrollBottom();
  };
  paint();

  let attempt = 0;
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await fetch(API_BASE + '/chat/completions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body: JSON.stringify(buildPayload({ ...conv, messages: conv.messages.slice(0, -1) })),
          signal: abortCtrl.signal,
        });
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (attempt < 3) { await sleep(700 * attempt); continue; }
        throw new Error('Connexion à api.inferway.ai impossible. Vérifie ta connexion internet puis réessaie.');
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        if ((res.status === 429 || res.status >= 500) && attempt < 3 && !assistant.content) {
          await sleep(900 * attempt); continue;
        }
        throw new Error(errorMessage(res.status, txt));
      }
      if (!res.body) { // repli non-streaming
        const data = await res.json();
        const msg = data.choices && data.choices[0] && data.choices[0].message;
        assistant.content = (msg && msg.content) || '';
        assistant.reasoning = (msg && msg.reasoning_content) || '';
        if (data.usage) assistant.usage = normUsage(data.usage);
        break;
      }
      const reader = res.body.getReader();
      const decoder = new TextDecoder();
      let buffer = '';
      for (;;) {
        const { done, value } = await reader.read();
        if (done) break;
        buffer += decoder.decode(value, { stream: true });
        const parts = buffer.split('\n');
        buffer = parts.pop();
        for (const line of parts) {
          const t = line.trim();
          if (!t.startsWith('data:')) continue;
          const data = t.slice(5).trim();
          if (data === '[DONE]') continue;
          let json; try { json = JSON.parse(data); } catch { continue; }
          if (json.usage) assistant.usage = normUsage(json.usage);
          const delta = json.choices && json.choices[0] && json.choices[0].delta;
          if (!delta) continue;
          if (delta.reasoning_content) assistant.reasoning += delta.reasoning_content;
          if (delta.content) assistant.content += delta.content;
          paint();
        }
      }
      break;
    }
  } catch (e) {
    if (e.name === 'AbortError') {
      assistant.content = assistant.content || '_(génération arrêtée)_';
    } else {
      conv.messages = conv.messages.filter((m) => m !== assistant);
      saveConversations(); renderMessages();
      showError(e.message || 'Erreur inconnue pendant la génération.', () => generate());
      finishStreaming();
      return;
    }
  }

  // Coût estimé
  const meta = modelMeta(assistant.model);
  if (assistant.usage && meta.priceIn != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  conv.updatedAt = Date.now();
  saveConversations(); renderMessages(); renderSession(); renderWelcome();
  finishStreaming();
}
function normUsage(u) {
  return {
    prompt: u.prompt_tokens || 0,
    completion: u.completion_tokens || 0,
    total: u.total_tokens || ((u.prompt_tokens || 0) + (u.completion_tokens || 0)),
  };
}
function finishStreaming() {
  streaming = false; abortCtrl = null;
  $('#btn-send').hidden = false; $('#btn-stop').hidden = true;
}

function sendMessage() {
  if (streaming) return;
  const input = $('#input');
  const text = input.value.trim();
  if (!text && !attachedImage) return;
  const conv = ensureConv();
  const meta = modelMeta(conv.model);
  if (attachedImage && !meta.vision) {
    showError('Le modèle ' + conv.model + ' ne semble pas accepter les images. Choisis un modèle « vision » dans le sélecteur.');
    return;
  }
  conv.messages.push({ role: 'user', content: text, image: attachedImage });
  if (conv.title === 'Nouvelle conversation' && text) conv.title = text.slice(0, 60);
  conv.updatedAt = Date.now();
  input.value = ''; autoGrow(input);
  clearAttachment();
  saveConversations(); renderAll();
  generate();
}

/* ---------------- Pièce jointe image ---------------- */
function clearAttachment() {
  attachedImage = null;
  $('#attach-preview').hidden = true;
  $('#attach-preview').innerHTML = '';
  $('#file-input').value = '';
}

/* ---------------- Export ---------------- */
function exportConversation() {
  const conv = activeConv();
  if (!conv || !conv.messages.length) { showError('Rien à exporter : cette conversation est vide.'); return; }
  let md = '# ' + conv.title + '\n\nExporté le ' + new Date().toLocaleString('fr-FR') + '\n';
  for (const m of conv.messages) {
    md += '\n## ' + (m.role === 'user' ? 'Toi' : 'Assistant' + (m.model ? ' · ' + m.model : '')) + '\n\n';
    if (m.image) md += '_(image jointe)_\n\n';
    if (m.reasoning) md += '<details><summary>Raisonnement</summary>\n\n' + m.reasoning + '\n\n</details>\n\n';
    md += (m.content || '') + '\n';
    if (m.usage) md += '\n_' + fmtInt(m.usage.total) + ' tokens' +
      (typeof m.cost === 'number' ? ' · ≈ ' + fmtCost(m.cost) : '') + '_\n';
  }
  const blob = new Blob([md], { type: 'text/markdown;charset=utf-8' });
  const a = document.createElement('a');
  a.href = URL.createObjectURL(blob);
  a.download = conv.title.replace(/[^\w\- ]+/g, '').trim().replace(/\s+/g, '-').toLowerCase() + '.md';
  a.click();
  setTimeout(() => URL.revokeObjectURL(a.href), 2000);
}

/* ---------------- Modals / sidebar ---------------- */
function openModal(sel) { $(sel).hidden = false; }
function closeModal(sel) { $(sel).hidden = true; }
function closeSidebarMobile() {
  $('#sidebar').classList.remove('open'); $('#scrim').hidden = true;
}
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 170) + 'px';
}

/* ---------------- Événements ---------------- */
function init() {
  if (!conversations.length) {
    const conv = { id: uid(), title: 'Nouvelle conversation', model: DEFAULT_MODEL, system: '',
      temperature: 0.7, maxTokens: '', reasoningEffort: '', messages: [],
      createdAt: Date.now(), updatedAt: Date.now() };
    conversations = [conv]; activeId = conv.id; saveConversations();
  }
  renderAll();

  $('#btn-new').addEventListener('click', () => { newConversation(); closeSidebarMobile(); });
  $('#conv-search').addEventListener('input', renderConvList);
  $('#btn-open-sidebar').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#scrim').hidden = false; });
  $('#btn-close-sidebar').addEventListener('click', closeSidebarMobile);
  $('#scrim').addEventListener('click', closeSidebarMobile);

  $('#model-btn').addEventListener('click', async () => {
    openModal('#model-modal'); renderModelList();
    if (getKey() && !modelsLive) {
      try { await fetchModels(); renderModelList(); } catch { /* repli déjà affiché */ }
    }
  });
  $('#model-search').addEventListener('input', renderModelList);
  $('#family-filter').addEventListener('change', renderModelList);
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active'); modelFilter = chip.dataset.filter; renderModelList();
    });
  });
  $('#btn-refresh-models').addEventListener('click', async () => {
    if (!getKey()) { showError('Ajoute ta clé API pour charger les modèles en direct depuis GET /v1/models.'); return; }
    try { await fetchModels(); renderModelList(); }
    catch (e) { showError('Impossible de charger les modèles en direct (' + e.message + '). Liste vérifiée affichée à la place.'); }
  });

  $('#btn-settings').addEventListener('click', () => { openModal('#settings-modal'); renderKeyStatus(); });
  $('#btn-save-key').addEventListener('click', async () => {
    const v = $('#key-input').value.trim();
    if (!v) { $('#key-status').textContent = 'Colle d’abord ta clé dans le champ.'; return; }
    localStorage.setItem(LS_KEY, v);
    $('#key-status').textContent = 'Clé enregistrée dans ce navigateur. Test en cours…';
    try {
      const n = await testKey(v);
      $('#key-status').textContent = 'Clé valide ✓ — ' + n + ' modèles accessibles avec ta clé.';
      await fetchModels().catch(() => {});
      renderWelcome();
    } catch (e) { $('#key-status').textContent = e.message; }
    renderKeyStatusKeep();
  });
  $('#btn-test-key').addEventListener('click', async () => {
    const v = $('#key-input').value.trim() || getKey();
    if (!v) { $('#key-status').textContent = 'Aucune clé à tester : colle ta clé d’abord.'; return; }
    $('#key-status').textContent = 'Test en cours…';
    try {
      const n = await testKey(v);
      $('#key-status').textContent = 'Clé valide ✓ — ' + n + ' modèles accessibles avec ta clé.';
    } catch (e) { $('#key-status').textContent = e.message; }
  });
  $('#btn-delete-key').addEventListener('click', () => {
    localStorage.removeItem(LS_KEY); modelsLive = false; models = FALLBACK_MODELS.slice();
    renderKeyStatus(); renderWelcome();
    $('#key-status').textContent = 'Clé supprimée de ce navigateur.';
  });

  $('#btn-conv-settings').addEventListener('click', () => {
    const conv = ensureConv();
    $('#sys-prompt').value = conv.system || '';
    $('#temp').value = conv.temperature;
    $('#temp-out').textContent = String(conv.temperature).replace('.', ',');
    $('#max-tokens').value = conv.maxTokens || '';
    $('#reasoning-effort').value = conv.reasoningEffort || '';
    openModal('#conv-modal');
  });
  $('#temp').addEventListener('input', (e) => { $('#temp-out').textContent = e.target.value.replace('.', ','); });
  $('#btn-save-conv').addEventListener('click', () => {
    const conv = ensureConv();
    conv.system = $('#sys-prompt').value;
    conv.temperature = Number($('#temp').value);
    conv.maxTokens = $('#max-tokens').value;
    conv.reasoningEffort = $('#reasoning-effort').value;
    saveConversations(); closeModal('#conv-modal');
  });

  $('#btn-export').addEventListener('click', exportConversation);
  $('#btn-send').addEventListener('click', sendMessage);
  $('#btn-stop').addEventListener('click', () => { if (abortCtrl) abortCtrl.abort(); });
  const input = $('#input');
  input.addEventListener('input', () => autoGrow(input));
  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendMessage(); }
  });

  $('#btn-attach').addEventListener('click', () => $('#file-input').click());
  $('#file-input').addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 8 * 1024 * 1024) { showError('Image trop lourde (8 Mo maximum).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      attachedImage = reader.result;
      const p = $('#attach-preview');
      p.innerHTML = '<img src="' + attachedImage + '" alt="Aperçu de l’image jointe">' +
        '<span class="muted">' + esc(file.name) + '</span>' +
        '<button class="btn-ghost small" id="attach-remove">Retirer</button>';
      p.hidden = false;
      $('#attach-remove').addEventListener('click', clearAttachment);
    };
    reader.readAsDataURL(file);
  });

  document.querySelectorAll('.modal').forEach((modal) => {
    modal.addEventListener('click', (e) => { if (e.target === modal) modal.hidden = true; });
    modal.querySelectorAll('[data-close]').forEach((b) => b.addEventListener('click', () => { modal.hidden = true; }));
  });
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') {
      document.querySelectorAll('.modal').forEach((m) => { m.hidden = true; });
      closeSidebarMobile();
    }
  });

  if (getKey()) fetchModels().then(() => renderModelButton()).catch(() => {});
}
function renderKeyStatusKeep() {
  // Après enregistrement, vide le champ sans écraser le message de statut.
  $('#key-input').value = '';
  $('#key-input').placeholder = '•••••••••••• (clé déjà enregistrée)';
}
document.addEventListener('DOMContentLoaded', init);
