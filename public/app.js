'use strict';
/* Cartel AI — logique navigateur, zéro dépendance.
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
let sideAttachedImage = null; // data URL chat latéral
let abortCtrl = null;
let streaming = false;
let sessionTokens = 0, sessionCost = 0;
let modelFilter = 'all';
let modelTarget = 'main'; // 'main' | 'side' : quel sélecteur le modal alimente
let sideStreaming = false;
let sideAbortCtrl = null;

const ROBOT_SVG = '<svg width="38" height="38" viewBox="0 0 64 64" aria-hidden="true"><path d="M32 6v7" stroke="#e5484d" stroke-width="4" stroke-linecap="round"/><circle cx="32" cy="6" r="4" fill="#e5484d"/><rect x="10" y="15" width="44" height="36" rx="14" fill="#e5484d"/><rect x="4" y="27" width="7" height="14" rx="3.5" fill="#c93a3f"/><rect x="53" y="27" width="7" height="14" rx="3.5" fill="#c93a3f"/><circle cx="23" cy="31" r="4.2" fill="#2b0d0e"/><circle cx="41" cy="31" r="4.2" fill="#2b0d0e"/><path d="M24 42q8 6 16 0" stroke="#2b0d0e" stroke-width="3.4" fill="none" stroke-linecap="round"/></svg>';
const CHAT_ICO = '<svg width="19" height="19" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" aria-hidden="true"><path d="M21 12a8 8 0 0 1-8 8H4l2.3-2.9A8 8 0 1 1 21 12Z"/></svg>';
/* Icônes inline : width/height en attributs, jamais géantes même sans CSS. */
function ico(w, paths) {
  return '<svg width="' + w + '" height="' + w + '" viewBox="0 0 24 24" fill="none" ' +
    'stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" ' +
    'aria-hidden="true">' + paths + '</svg>';
}
const ICO_COPY = ico(19, '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>');
const ICO_COPY_SM = ico(15, '<rect x="9" y="9" width="11" height="11" rx="2.5"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/>');
const ICO_LIKE = ico(19, '<path d="M7 11v9H4v-9ZM7 11l4.2-7.2c1.6 0 2.6 1.1 2.4 2.7L13 10h6.2c1.2 0 2 1.1 1.7 2.3l-1.2 5.4c-.2 1.1-1.2 1.9-2.3 1.9H7"/>');
const ICO_DISLIKE = ico(19, '<path d="M17 13V4h3v9ZM17 13l-4.2 7.2c-1.6 0-2.6-1.1-2.4-2.7L11 14H4.8c-1.2 0-2-1.1-1.7-2.3l1.2-5.4C4.5 5.2 5.5 4.4 6.6 4.4H17"/>');
const ICO_REGEN = ico(19, '<path d="M20 12a8 8 0 1 1-2.3-5.6M20 3v4.5h-4.5"/>');
const ICO_SHARE = ico(19, '<path d="M12 15V4M8 7.5 12 3.5l4 4M5 13v6a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 19v-6"/>');
const ICO_EDIT = ico(19, '<path d="M16.5 4.5a2.1 2.1 0 0 1 3 3L8 19l-4 1 1-4Z"/>');
const ICO_SPARK = ico(18, '<path d="M12 3l1.9 5.6L19.5 10l-5.6 1.9L12 17.5l-1.9-5.6L4.5 10l5.6-1.4Z"/><path d="M19 15.5l.8 2.2 2.2.8-2.2.8L19 21.5l-.8-2.2-2.2-.8 2.2-.8Z"/>');
const ICO_CHEV = ico(16, '<path d="m6 9 6 6 6-6"/>');
const ICO_SWAP = ico(16, '<path d="M4 8h13M14 4.5 17.5 8 14 11.5M20 16H7M10 12.5 6.5 16l3.5 3.5"/>');
const ICO_FILE = ico(16, '<path d="M7 3h7l4 4v13a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 6 20V4.5A1.5 1.5 0 0 1 7 3Z"/><path d="M14 3v4h4"/>');
const ICO_TOKENS = ico(15, '<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="3.2"/>');
const ICO_COST = ico(15, '<rect x="4" y="6" width="16" height="13" rx="2.5"/><path d="M4 10.5h16M8 15.5h4"/>');
function shortModel(id){ return String(id||'').split('/').pop(); }
function relTime(ts){
  const d = Date.now() - (ts||0);
  if (d < 60e3) return "à l'instant";
  if (d < 3600e3) return 'il y a ' + Math.floor(d/60e3) + ' min';
  if (d < 86400e3) return 'il y a ' + Math.floor(d/3600e3) + ' h';
  const date = new Date(ts);
  const yest = new Date(); yest.setDate(yest.getDate()-1);
  if (date.toDateString() === yest.toDateString()) return 'hier';
  return date.toLocaleDateString('fr-FR', { day:'numeric', month:'short' });
}
function ensureSide(conv){
  if (!conv.side || typeof conv.side !== 'object')
    conv.side = { model: conv.model || DEFAULT_MODEL, effort: 'ultra', messages: [] };
  if (!Array.isArray(conv.side.messages)) conv.side.messages = [];
  if (!conv.side.model) conv.side.model = conv.model || DEFAULT_MODEL;
  if (!conv.side.effort) conv.side.effort = 'ultra';
  return conv.side;
}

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
    system: '', temperature: 0.7, maxTokens: '', reasoningEffort: 'high',
    messages: [], side: { model: DEFAULT_MODEL, effort: 'ultra', messages: [] },
    createdAt: Date.now(), updatedAt: Date.now(),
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
  const re = /(\/\/[^\n]*|#[^\n]*)|("(?:[^"\\\n]|\\.)*"|'(?:[^'\\\n]|\\.)*'|`[^`]*`)|\b(const|let|var|function|return|if|else|for|while|class|import|from|export|new|await|async|def|print|True|False|None|true|false|null|void|int|public|private|static)\b|\b(\d+(?:\.\d+)?)\b/g;
  let out = '', last = 0, m;
  while ((m = re.exec(code)) !== null) {
    out += esc(code.slice(last, m.index));
    const cls = m[1] ? 'tok-c' : m[2] ? 'tok-s' : m[3] ? 'tok-k' : 'tok-n';
    out += '<span class="' + cls + '">' + esc(m[0]) + '</span>';
    last = m.index + m[0].length;
  }
  return out + esc(code.slice(last));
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
      const ext = { js:'js', javascript:'js', ts:'ts', typescript:'ts', py:'py', python:'py',
        html:'html', css:'css', json:'json', bash:'sh', sh:'sh', php:'php', java:'java',
        c:'c', cpp:'cpp', go:'go', rs:'rs', sql:'sql', yaml:'yml', yml:'yml' }[lang.toLowerCase()];
      const fname = ext ? 'code.' + ext : (lang || 'code');
      const codeLines = buf.map((l, n) => '<span class="code-line"><span class="ln">' + (n + 1) +
        '</span><span class="lc">' + highlight(l || ' ') + '</span></span>').join('');
      html += '<div class="code-block"><div class="code-head"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="file-ico" aria-hidden="true">' + ICO_FILE + '</span>' +
        '<span class="fname">' + esc(fname) + '</span>' +
        '<button class="copy-code" type="button">' + ICO_COPY_SM + 'Copier</button></div>' +
        '<pre><code data-lang="' + esc(lang) + '">' + codeLines + '</code></pre></div>';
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
  list.innerHTML = items.length ? '' : '<p class="muted" style="padding:6px 8px">Aucune conversation.</p>';
  const startToday = new Date(); startToday.setHours(0, 0, 0, 0);
  const startWeek = startToday.getTime() - 6 * 86400e3;
  const groups = [
    ["Aujourd'hui", items.filter((c) => (c.updatedAt || 0) >= startToday.getTime())],
    ['Cette semaine', items.filter((c) => (c.updatedAt || 0) >= startWeek && (c.updatedAt || 0) < startToday.getTime())],
    ['Plus anciennes', items.filter((c) => (c.updatedAt || 0) < startWeek)],
  ];
  for (const [label, group] of groups) {
    if (!group.length) continue;
    const h = document.createElement('div');
    h.className = 'conv-group'; h.textContent = label;
    list.appendChild(h);
    for (const c of group) {
      const row = document.createElement('div');
      row.className = 'conv-item' + (c.id === activeId ? ' active' : '');
      row.setAttribute('role', 'button'); row.tabIndex = 0;
      row.innerHTML = '<span class="conv-ico">' + CHAT_ICO + '</span>' +
        '<span class="conv-txt"><span class="t" title="' + esc(c.title) + '">' + esc(c.title) + '</span>' +
        '<span class="sub">' + esc(shortModel(c.model)) + ' · ' + relTime(c.updatedAt) + '</span></span>' +
        '<button class="dots" aria-label="Options de la conversation" aria-haspopup="menu">···</button>';
      const open = () => { activeId = c.id; saveConversations(); renderAll(); closeSidebarMobile(); };
      row.addEventListener('click', (e) => { if (!e.target.closest('.dots,.conv-menu')) open(); });
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter' && e.target === row) open(); });
      row.querySelector('.dots').addEventListener('click', (e) => {
        e.stopPropagation();
        document.querySelectorAll('.conv-menu').forEach((m) => m.remove());
        const menu = document.createElement('div');
        menu.className = 'conv-menu'; menu.setAttribute('role', 'menu');
        menu.innerHTML = '<button data-m="rename">Renommer</button>' +
          '<button data-m="export">Exporter en Markdown</button>' +
          '<button data-m="delete" class="danger">Supprimer</button>';
        row.appendChild(menu);
        menu.addEventListener('click', (ev) => {
          const act = ev.target.dataset && ev.target.dataset.m;
          menu.remove();
          if (act === 'rename') {
            const t = prompt('Nouveau titre de la conversation :', c.title);
            if (t && t.trim()) { c.title = t.trim().slice(0, 90); saveConversations(); renderConvList(); renderTopTitle(); }
          } else if (act === 'export') {
            exportConversation(c);
          } else if (act === 'delete') {
            if (!confirm('Supprimer définitivement « ' + c.title + ' » ?')) return;
            conversations = conversations.filter((x) => x.id !== c.id);
            if (activeId === c.id) activeId = conversations[0] ? conversations[0].id : null;
            saveConversations(); renderAll();
          }
        });
        setTimeout(() => document.addEventListener('click', function h2(ev) {
          if (!menu.contains(ev.target)) { menu.remove(); document.removeEventListener('click', h2); }
        }), 0);
      });
      list.appendChild(row);
    }
  }
}
function renderTopTitle() {
  const conv = activeConv();
  $('#conv-title-top').textContent = ''; // absent de la référence : jamais affiché
}

function renderWelcome() {
  const conv = activeConv();
  const hasKey = !!getKey();
  const empty = !conv || conv.messages.filter((m) => m.role !== 'notice').length === 0;
  $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="logo-big" aria-hidden="true"><svg width="52" height="52" viewBox="0 0 100 100"><path d="M82 18 L36 18 L16 50 L36 82 L82 82 L66 64 L42 64 L34 50 L42 36 L66 36 Z" fill="#e5484d"/></svg></div>
      <h1>Cartel AI</h1>
      <p>Tous les modèles IA, un seul chat. Choisis parmi les 28 modèles Inferway — Qwen, Claude,
      DeepSeek, GPT, Kimi, GLM… Change de modèle en cours de conversation, compare les réponses,
      garde ton historique, et pose tes questions de contexte dans le chat latéral.</p>
      <div class="cards">
        <div class="card"><b>1 · Ajoute ta clé API</b><span>${hasKey
          ? 'Clé enregistrée dans ce navigateur. Tu peux discuter dès maintenant.'
          : 'Colle ta clé depuis inferway.ai/console/keys, teste-la. Elle ne quitte jamais ce navigateur, sauf vers api.inferway.ai.'}</span>
          ${hasKey ? '' : '<br><button id="hero-key">Ajouter ma clé →</button>'}</div>
        <div class="card"><b>2 · Choisis ton modèle</b><span>Par défaut, le modèle gratuit à quota quotidien. Les modèles payants affichent leur prix et demandent un solde Inferway.</span></div>
        <div class="card"><b>3 · Discute</b><span>Streaming mot à mot, raisonnement repliable, code copiable, images pour les modèles vision, export Markdown.</span></div>
      </div>
    </div>` : '';
  const hk = $('#hero-key');
  if (hk) hk.addEventListener('click', () => { openModal('#settings-modal'); renderKeyStatus(); });
}

function reasoningHtml(reasoning, open) {
  if (!reasoning) return '';
  const steps = Math.max(1, reasoning.split(/\n\s*\n/).filter((x) => x.trim()).length);
  return '<details class="reasoning"' + (open ? ' open' : '') + '><summary>' +
    '<span class="spark" aria-hidden="true">' + ICO_SPARK + '</span> Raisonnement ' +
    '<span class="chev-r" aria-hidden="true">' + ICO_CHEV + '</span>' +
    '<span class="steps">' + steps + (steps > 1 ? ' étapes' : ' étape') + '</span></summary>' +
    '<div>' + esc(reasoning) + '</div></details>';
}
function metaBadges(m) {
  const out = [];
  if (m.model) out.push('<span class="meta-badge"><span class="robot-mini">' + ROBOT_SVG + '</span>' + esc(m.model) + '</span>');
  if (m.usage) out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_TOKENS + '</span>' + fmtInt(m.usage.total) + ' tokens</span>');
  if (typeof m.cost === 'number') {
    const free = isFree(m.model);
    out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_COST + '</span>' + (free ? '0,00 $ · gratuit' : '≈ ' + fmtCost(m.cost)) + '</span>');
  }
  return out.join('');
}
function contentWithReasoning(m, open) {
  const content = m.content || '';
  if (!m.reasoning) return '<div class="md">' + renderMarkdown(content) + '</div>';
  const splitAt = content.indexOf('\n\n');
  if (splitAt < 0)
    return '<div class="md">' + renderMarkdown(content) + '</div>' + reasoningHtml(m.reasoning, open);
  return '<div class="md">' + renderMarkdown(content.slice(0, splitAt)) + '</div>' +
    reasoningHtml(m.reasoning, open) +
    '<div class="md">' + renderMarkdown(content.slice(splitAt + 2)) + '</div>';
}
function msgHtml(m, idx) {
  if (m.role === 'notice') {
    return '<div class="notice" role="status"><span class="swap" aria-hidden="true">' + ICO_SWAP + '</span><span>' + esc(m.content) + '</span></div>';
  }
  if (m.role === 'user') {
    const img = m.image ? '<img class="attached" src="' + m.image + '" alt="Image jointe">' : '';
    return '<article class="msg user">' +
      '<div class="body"><div class="bubble">' + img + '<div>' +
      esc(m.content || '').replace(/\n/g, '<br>') + '</div></div>' +
      '<div class="msg-actions">' +
      '<button data-mact="copy" data-idx="' + idx + '" title="Copier" aria-label="Copier">' + ICO_COPY + '</button>' +
      '<button data-mact="edit" data-idx="' + idx + '" title="Modifier et renvoyer" aria-label="Modifier et renvoyer">' + ICO_EDIT + '</button>' +
      '</div></div></article>';
  }
  return '<article class="msg assistant"><span class="robot" aria-hidden="true">' + ROBOT_SVG + '</span>' +
    '<div class="body">' + contentWithReasoning(m) +
    '<div class="msg-meta">' + metaBadges(m) + '</div>' +
    '<div class="msg-actions">' +
    '<button data-mact="copy" data-idx="' + idx + '" title="Copier" aria-label="Copier">' + ICO_COPY + '</button>' +
    '<button data-mact="like" data-idx="' + idx + '" title="Bonne réponse" aria-label="Bonne réponse"' +
      (m.feedback === 'like' ? ' class="active"' : '') + '>' + ICO_LIKE + '</button>' +
    '<button data-mact="dislike" data-idx="' + idx + '" title="Mauvaise réponse" aria-label="Mauvaise réponse"' +
      (m.feedback === 'dislike' ? ' class="active"' : '') + '>' + ICO_DISLIKE + '</button>' +
    '<button data-mact="regen" data-idx="' + idx + '" title="Régénérer" aria-label="Régénérer">' + ICO_REGEN + '</button>' +
    '<button data-mact="share" data-idx="' + idx + '" title="Partager (copie le texte)" aria-label="Partager">' + ICO_SHARE + '</button>' +
    '</div></div></article>';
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
      if (btn.dataset.mact === 'copy' || btn.dataset.mact === 'share') {
        const done = () => { btn.classList.add('active'); setTimeout(() => btn.classList.remove('active'), 1400); };
        if (btn.dataset.mact === 'share' && navigator.share) {
          navigator.share({ title: 'Cartel AI', text: m.content || '' }).catch(() => {});
        } else {
          navigator.clipboard.writeText(m.content || '').then(done).catch(() => {});
        }
      } else if (btn.dataset.mact === 'like' || btn.dataset.mact === 'dislike') {
        m.feedback = m.feedback === btn.dataset.mact ? null : btn.dataset.mact;
        saveConversations(); renderMessages();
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
      const code = btn.closest('.code-block').querySelector('code');
      navigator.clipboard.writeText(code ? code.textContent : '').then(() => {
        const old = btn.innerHTML; btn.textContent = 'Copié ✓'; setTimeout(() => { btn.innerHTML = old; }, 1400);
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
  $('#model-btn-name').textContent = window.innerWidth <= 640 ? shortModel(id) : id;
  $('#model-btn').title = 'Choisir le modèle IA — actuel : ' + id;
  const badge = $('#model-btn-badge');
  const meta = modelMeta(id);
  if (isFree(id)) { badge.textContent = 'gratuit'; badge.className = 'model-badge free'; }
  else {
    badge.textContent = meta.priceIn != null ? meta.priceIn + ' $/M · payant' : 'payant';
    badge.className = 'model-badge paid';
  }
  const eff = $('#effort-select');
  if (eff && conv) eff.value = conv.reasoningEffort || 'high';
  if (conv) {
    const side = ensureSide(conv);
    $('#side-model-name').textContent = side.model;
    $('#side-effort').value = side.effort || 'ultra';
  }
}

function renderSession() {
  const prof = $('#profile');
  if (prof) prof.title = 'Session : ' + fmtInt(sessionTokens) + ' tokens · ' + fmtCost(sessionCost);
}
function renderAll() { renderConvList(); renderWelcome(); renderMessages(); renderModelButton(); renderSession(); renderTopTitle(); renderSide(); }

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
  const current = modelTarget === 'side' && conv ? ensureSide(conv).model
    : (conv ? conv.model : DEFAULT_MODEL);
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
        ? '<span class="badge paid">payant</span> <span>' + m.priceIn + ' $ / ' + m.priceOut + ' $</span><br><span>par 1 M tokens</span>'
        : '<span class="badge paid">payant</span>');
    btn.innerHTML = '<span class="info"><span class="id">' + esc(m.id) + '</span>' +
      '<span class="sub" style="display:block">' + esc(tags) +
      (m.free ? '' : ' · solde Inferway requis') + '</span></span>' +
      '<span class="price">' + price + '</span>';
    btn.addEventListener('click', () => {
      const c = ensureConv();
      if (modelTarget === 'side') {
        ensureSide(c).model = m.id;
      } else {
        if (c.model !== m.id && c.messages.some((x) => x.role !== 'notice')) {
          c.messages.push({ role: 'notice',
            content: 'Changement de modèle  ' + c.model + '  →  ' + m.id });
        }
        c.model = m.id;
      }
      c.updatedAt = Date.now();
      saveConversations(); renderModelButton(); renderMessages(); renderModelList();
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
    } else if (m.content && (m.role === 'user' || m.role === 'assistant')) {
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
    showError('Ajoute d’abord ta clé API Inferway : carte « Clé API » en bas à gauche, clé à copier depuis inferway.ai/console/keys.');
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
    const els = document.querySelectorAll('#messages .msg.assistant .body');
    return els[els.length - 1];
  };
  const paint = () => {
    const el = bubbleEl(); if (!el) return;
    el.innerHTML = (assistant.content
        ? contentWithReasoning(assistant, true)
        : reasoningHtml(assistant.reasoning, true) +
          '<span class="typing" aria-label="Le modèle réfléchit"><i></i><i></i><i></i></span>') +
      '<div class="msg-meta">' + metaBadges(assistant) +
      '<span class="meta-badge">génération…</span></div>';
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
function exportConversation(convArg) {
  const conv = convArg || activeConv();
  if (!conv || !conv.messages.length) { showError('Rien à exporter : cette conversation est vide.'); return; }
  let md = '# ' + conv.title + '\n\nExporté le ' + new Date().toLocaleString('fr-FR') + '\n';
  for (const m of conv.messages) {
    if (m.role === 'notice') { md += '\n_' + m.content + '_\n'; continue; }
    md += '\n## ' + (m.role === 'user' ? 'Toi' : 'Cartel AI' + (m.model ? ' · ' + m.model : '')) + '\n\n';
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


/* ---------------- Chat latéral ---------------- */
function renderSide() {
  const conv = activeConv();
  const box = $('#side-messages');
  if (!box) return;
  const side = conv ? ensureSide(conv) : { messages: [] };
  if (!side.messages.length) {
    box.innerHTML = '<div class="side-empty"><span class="bubble-ico" aria-hidden="true">' +
      '<svg width="54" height="54" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round"><path d="M21 11.5a8.5 8.5 0 0 1-12.4 7.5L3 21l2-5.6A8.5 8.5 0 1 1 21 11.5Z"/><circle cx="8" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="12.5" cy="11.5" r="1" fill="currentColor" stroke="none"/><circle cx="17" cy="11.5" r="1" fill="currentColor" stroke="none"/></svg></span>' +
      '<p>Posez une question pour explorer<br>le contexte de cette session.</p></div>';
    return;
  }
  box.innerHTML = side.messages.map((m) => m.role === 'user'
    ? '<div class="side-msg user">' +
      (m.image ? '<img class="attached" src="' + m.image + '" alt="Image jointe" style="max-width:220px;max-height:180px;border-radius:11px;display:block;margin-bottom:7px">' : '') +
      esc(m.content || '').replace(/\n/g, '<br>') + '</div>'
    : '<div class="side-msg assistant">' + contentWithReasoning(m) +
      '<div class="side-meta">' + metaBadges(m) + '</div></div>').join('');
  box.querySelectorAll('.copy-code').forEach((btn) => {
    btn.addEventListener('click', () => {
      const code = btn.closest('.code-block').querySelector('code');
      navigator.clipboard.writeText(code ? code.textContent : '').then(() => {
        const old = btn.innerHTML; btn.textContent = 'Copié ✓'; setTimeout(() => { btn.innerHTML = old; }, 1400);
      });
    });
  });
  requestAnimationFrame(() => { box.scrollTop = box.scrollHeight; });
}
function showSideError(text, retryFn) {
  const b = $('#side-error');
  b.innerHTML = '<span style="flex:1">' + esc(text) + '</span>' +
    (retryFn ? '<button class="btn-ghost small" id="side-err-retry">Réessayer</button>' : '') +
    '<button class="btn-ghost small" id="side-err-close">Fermer</button>';
  b.hidden = false;
  $('#side-err-close').addEventListener('click', () => { b.hidden = true; });
  if (retryFn) $('#side-err-retry').addEventListener('click', () => { b.hidden = true; retryFn(); });
}
function sideContextMessages(conv) {
  const main = conv.messages.filter((m) => m.role === 'user' || m.role === 'assistant')
    .slice(-24)
    .map((m) => (m.role === 'user' ? 'Utilisateur : ' : 'Assistant' +
      (m.model ? ' (' + m.model + ')' : '') + ' : ') + String(m.content || '').slice(0, 4000))
    .join('\n\n');
  const system = 'Tu es le chat latéral de Cartel AI. Réponds en français aux questions sur la ' +
    'conversation principale ci-dessous et son contexte. Sois précis et concis. Si la réponse ' +
    "n'est pas dans le contexte, dis-le clairement.\n\n--- Conversation principale : " +
    conv.title + ' ---\n' + (main || '(conversation principale encore vide)');
  const msgs = [{ role: 'system', content: system }];
  for (const m of ensureSide(conv).messages) {
    if (m.role === 'user' && m.image) {
      msgs.push({ role: 'user', content: [
        { type: 'text', text: m.content || 'Décris cette image.' },
        { type: 'image_url', image_url: { url: m.image } },
      ] });
    } else if (m.content && (m.role === 'user' || m.role === 'assistant')) {
      msgs.push({ role: m.role, content: m.content });
    }
  }
  return msgs;
}
async function generateSide() {
  const conv = activeConv();
  if (!conv || sideStreaming) return;
  const key = getKey();
  if (!key) {
    showSideError('Ajoute d’abord ta clé API Inferway : carte « Clé API » en bas à gauche.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  $('#side-error').hidden = true;
  const side = ensureSide(conv);
  sideStreaming = true;
  sideAbortCtrl = new AbortController();
  $('#side-send').hidden = true; $('#side-stop').hidden = false;
  const assistant = { role: 'assistant', content: '', reasoning: '', model: side.model };
  side.messages.push(assistant);
  renderSide();
  const paint = () => {
    const els = document.querySelectorAll('#side-messages .side-msg.assistant');
    const el = els[els.length - 1]; if (!el) return;
    el.innerHTML = (assistant.content
        ? contentWithReasoning(assistant, true)
        : reasoningHtml(assistant.reasoning, true) +
          '<span class="typing" aria-label="Le modèle réfléchit"><i></i><i></i><i></i></span>') +
      '<div class="side-meta">' + metaBadges(assistant) + '</div>';
    const box = $('#side-messages'); box.scrollTop = box.scrollHeight;
  };
  paint();
  const payload = { model: side.model, stream: true,
    messages: sideContextMessages({ ...conv, side: { ...side, messages: side.messages.slice(0, -1) } }) };
  if (typeof conv.temperature === 'number') payload.temperature = conv.temperature;
  payload.reasoning_effort = side.effort === 'ultra' ? 'high' : (side.effort || 'high');
  let attempt = 0;
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await fetch(API_BASE + '/chat/completions', {
          method: 'POST',
          headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
          body: JSON.stringify(payload), signal: sideAbortCtrl.signal,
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
      if (!res.body) {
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
      side.messages = side.messages.filter((m) => m !== assistant);
      saveConversations(); renderSide();
      showSideError(e.message || 'Erreur inconnue pendant la génération latérale.', () => generateSide());
      finishSideStreaming();
      return;
    }
  }
  const meta = modelMeta(assistant.model);
  if (assistant.usage && meta.priceIn != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  saveConversations(); renderSide(); renderSession();
  finishSideStreaming();
}
function finishSideStreaming() {
  sideStreaming = false; sideAbortCtrl = null;
  $('#side-send').hidden = false; $('#side-stop').hidden = true;
}
function sendSideMessage() {
  if (sideStreaming) return;
  const input = $('#side-input');
  const text = input.value.trim();
  if (!text && !sideAttachedImage) return;
  const conv = ensureConv();
  const meta = modelMeta(ensureSide(conv).model);
  if (sideAttachedImage && !meta.vision) {
    showSideError('Le modèle latéral ' + ensureSide(conv).model + ' ne semble pas accepter les images. Choisis un modèle « vision ».');
    return;
  }
  ensureSide(conv).messages.push({ role: 'user', content: text, image: sideAttachedImage });
  input.value = ''; autoGrow(input);
  sideAttachedImage = null;
  const sp = $('#side-attach-preview'); sp.hidden = true; sp.innerHTML = '';
  $('#side-file-input').value = '';
  saveConversations(); renderSide();
  generateSide();
}

/* ---------------- Dictée vocale ---------------- */
function dictate(inputEl, btn) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  if (!SR) { showError('Dictée vocale non disponible dans ce navigateur.'); return; }
  const rec = new SR();
  rec.lang = 'fr-FR'; rec.interimResults = false;
  btn.classList.add('listening');
  rec.onresult = (e) => {
    const txt = e.results[0][0].transcript;
    inputEl.value = (inputEl.value ? inputEl.value + ' ' : '') + txt;
    autoGrow(inputEl); inputEl.focus();
  };
  rec.onend = () => btn.classList.remove('listening');
  rec.onerror = () => btn.classList.remove('listening');
  try { rec.start(); } catch { btn.classList.remove('listening'); }
}

/* ---------------- Modals / sidebar ---------------- */
function openModal(sel) { $(sel).hidden = false; }
function closeModal(sel) { $(sel).hidden = true; }
function closeSidebarMobile() {
  $('#sidebar').classList.remove('open');
  $('#side-panel').classList.remove('open');
  $('#scrim').hidden = true;
}
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 170) + 'px';
}

/* ---------------- Événements ---------------- */
function init() {
  if (!conversations.length) {
    const conv = { id: uid(), title: 'Nouvelle conversation', model: DEFAULT_MODEL, system: '',
      temperature: 0.7, maxTokens: '', reasoningEffort: 'high', messages: [],
      side: { model: DEFAULT_MODEL, effort: 'ultra', messages: [] },
      createdAt: Date.now(), updatedAt: Date.now() };
    conversations = [conv]; activeId = conv.id; saveConversations();
  }
  renderAll();

  $('#btn-new').addEventListener('click', () => { newConversation(); closeSidebarMobile(); });
  $('#conv-search').addEventListener('input', renderConvList);
  $('#btn-open-sidebar').addEventListener('click', () => { $('#sidebar').classList.add('open'); $('#scrim').hidden = false; });
  $('#btn-close-sidebar').addEventListener('click', closeSidebarMobile);
  $('#scrim').addEventListener('click', closeSidebarMobile);

  const openModelPicker = async (target) => {
    modelTarget = target;
    openModal('#model-modal'); renderModelList();
    if (getKey() && !modelsLive) {
      try { await fetchModels(); renderModelList(); } catch { /* repli déjà affiché */ }
    }
  };
  $('#model-btn').addEventListener('click', () => openModelPicker('main'));
  $('#side-model-btn').addEventListener('click', () => openModelPicker('side'));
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
    saveConversations(); renderModelButton(); closeModal('#conv-modal');
  });

  $('#btn-export').addEventListener('click', () => exportConversation());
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

  $('#access-badge').addEventListener('click', () => { openModal('#settings-modal'); renderKeyStatus(); });
  $('#effort-select').addEventListener('change', (e) => {
    const conv = ensureConv(); conv.reasoningEffort = e.target.value; saveConversations();
  });
  $('#side-effort').addEventListener('change', (e) => {
    const conv = ensureConv(); ensureSide(conv).effort = e.target.value; saveConversations();
  });
  $('#btn-mic').addEventListener('click', (e) => dictate($('#input'), e.currentTarget));
  $('#side-mic').addEventListener('click', (e) => dictate($('#side-input'), e.currentTarget));
  $('#side-send').addEventListener('click', sendSideMessage);
  $('#side-attach').addEventListener('click', () => $('#side-file-input').click());
  $('#side-file-input').addEventListener('change', (e) => {
    const file = e.target.files[0]; if (!file) return;
    if (file.size > 8 * 1024 * 1024) { showSideError('Image trop lourde (8 Mo maximum).'); return; }
    const reader = new FileReader();
    reader.onload = () => {
      sideAttachedImage = reader.result;
      const p = $('#side-attach-preview');
      p.innerHTML = '<img src="' + sideAttachedImage + '" alt="Aperçu de l’image jointe">' +
        '<span class="muted">' + esc(file.name) + '</span>' +
        '<button class="btn-ghost small" id="side-attach-remove">Retirer</button>';
      p.hidden = false;
      $('#side-attach-remove').addEventListener('click', () => {
        sideAttachedImage = null; p.hidden = true; p.innerHTML = '';
        $('#side-file-input').value = '';
      });
    };
    reader.readAsDataURL(file);
  });
  $('#side-stop').addEventListener('click', () => { if (sideAbortCtrl) sideAbortCtrl.abort(); });
  const sideInput = $('#side-input');
  sideInput.addEventListener('input', () => autoGrow(sideInput));
  sideInput.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); sendSideMessage(); }
  });
  const sidePanel = $('#side-panel');
  $('#btn-toggle-side').addEventListener('click', () => {
    // Tiroir fermé par défaut : ne dégrade jamais le rendu principal.
    sidePanel.classList.toggle('open');
    $('#scrim').hidden = !sidePanel.classList.contains('open');
  });
  $('#btn-close-side').addEventListener('click', () => {
    sidePanel.classList.remove('open'); $('#scrim').hidden = true;
  });
  let resizeTimer = null;
  window.addEventListener('resize', () => {
    document.body.classList.add('resizing');
    clearTimeout(resizeTimer);
    resizeTimer = setTimeout(() => { document.body.classList.remove('resizing'); renderModelButton(); }, 160);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault(); newConversation(); closeSidebarMobile();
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
