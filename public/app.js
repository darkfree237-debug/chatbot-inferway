'use strict';
/* Cartel AI — logique navigateur, zéro dépendance, trois accès neutres.
   Chaque clé reste dans localStorage, séparée par accès. Le navigateur ne
   parle qu'à cette origine : modèles et chat passent par le serveur de
   l'app, qui transmet la clé sans la stocker ni la journaliser. Les
   identifiants de modèles affichés sont les identifiants publics neutres
   servis par le serveur. */
const GUEST_MODE = window.location.pathname === '/invite' || window.location.pathname === '/invite/';
const APP_VERSION = '2.1.1';
/* Anti-cache v15.1 : aucun service worker, aucun Cache Storage, toutes les
   requêtes en no-store. Si un onglet restauré (bfcache) ou revenu au premier
   plan exécute une ancienne version, il se recharge une fois vers la version
   servie, sauf brouillon ou génération en cours. Conversations, clés et
   session invité (localStorage/cookies) ne sont jamais effacées. */
async function purgeBrowserCaches() {
  try {
    if ('serviceWorker' in navigator && navigator.serviceWorker.getRegistrations) {
      const registrations = await navigator.serviceWorker.getRegistrations();
      await Promise.all(registrations.map((r) => r.unregister().catch(() => false)));
    }
  } catch { /* aucun service worker : cas normal */ }
  try {
    if ('caches' in window && window.caches.keys) {
      const keys = await window.caches.keys();
      await Promise.all(keys.map((k) => window.caches.delete(k).catch(() => false)));
    }
  } catch { /* Cache Storage indisponible */ }
}
let versionCheckRunning = false;
async function checkServedVersion() {
  if (versionCheckRunning) return;
  versionCheckRunning = true;
  try {
    const res = await fetch('/api/health?check=' + Date.now(), {
      credentials: 'same-origin', cache: 'no-store',
    });
    if (!res.ok) return;
    const data = await res.json().catch(() => null);
    const served = data && typeof data.version === 'string' ? data.version : '';
    if (!served || served === APP_VERSION) return;
    const guard = 'cartel_ai_reloaded_for_' + served;
    try {
      if (sessionStorage.getItem(guard)) return;
    } catch { /* sessionStorage indisponible */ }
    const draft = ['#input', '#side-input'].some((sel) => {
      const el = document.querySelector(sel);
      return el && el.value && el.value.trim();
    });
    const generating = ['#stop-btn', '#side-stop'].some((sel) => {
      const el = document.querySelector(sel);
      return el && !el.hidden;
    });
    if (draft || generating) return;
    try { sessionStorage.setItem(guard, '1'); } catch { /* ignore */ }
    window.location.reload();
  } catch { /* hors ligne : on garde l'interface actuelle */ }
  finally { versionCheckRunning = false; }
}
purgeBrowserCaches();
window.addEventListener('pageshow', (event) => {
  if (event.persisted) checkServedVersion();
});
document.addEventListener('visibilitychange', () => {
  if (document.visibilityState === 'visible') checkServedVersion();
});
const LS_CONVS = GUEST_MODE ? 'cartel_ai_guest_conversations_v1' : 'cartel_ai_conversations_v1';
const LS_ACTIVE = GUEST_MODE ? 'cartel_ai_guest_active_conversation' : 'cartel_ai_active_conversation';
const LS_PROVIDER = GUEST_MODE ? 'cartel_ai_guest_provider' : 'cartel_ai_provider';
const PROVIDERS = {
  standard: { id: 'standard', label: 'Cartel Standard',
    lsKey: 'cartel_standard_api_key', defaultModel: 'cartel/qwen4-35b-a3b-uncensored' },
  pro: { id: 'pro', label: 'Cartel Pro',
    lsKey: 'cartel_pro_api_key', defaultModel: '' },
  max: { id: 'max', label: 'Cartel Max',
    lsKey: 'cartel_max_api_key', defaultModel: 'cartel/glm-5.3-flash' },
};
function normalizeProviderId(id) {
  return PROVIDERS[id] ? id : 'standard';
}
/* Migration des conversations existantes vers les identifiants publics
   neutres : transformation générique du dernier segment, sans aucun
   catalogue ni nom de service dans ce fichier. Les clés locales actuelles
   (déjà neutres) et les conversations sont conservées telles quelles. */
function publicModelId(id) {
  const raw = String(id || '').trim();
  if (!raw) return '';
  if (raw.startsWith('cartel/')) return raw;
  const tail = raw.split('/').filter(Boolean).pop() || 'modele';
  const slug = tail.toLowerCase().replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '').slice(0, 80);
  return 'cartel/' + (slug || 'modele');
}
function migrateNotice(content) {
  const text = String(content || '');
  if (!text.includes('Changement de modèle') && !text.includes('Changement d’accès')) {
    return text.replace(/https?:\/\/[^\s)]+/gi, 'Cartel AI');
  }
  const modelIn = (segment) => {
    const tokens = String(segment || '').split(/\s+/).filter(Boolean);
    const token = [...tokens].reverse().find((t) =>
      /^[A-Za-z0-9][A-Za-z0-9._/-]*$/.test(t) && /[/.-]/.test(t) &&
      !/^(changement|de|modèle|d’accès)$/i.test(t));
    return token ? publicModelId(token) : '';
  };
  const parts = text.split('→');
  if (parts.length >= 2) {
    const before = modelIn(parts[0]);
    const after = modelIn(parts[1]);
    if (before && after) return 'Changement de modèle  ' + before + '  →  ' + after;
    if (after) return 'Changement de modèle  →  ' + after;
  }
  const only = modelIn(text);
  return only ? 'Changement de modèle  →  ' + only : 'Changement d’accès';
}
function displayModelId(id) { return publicModelId(id || ''); }
function providerInfo(id) { return PROVIDERS[normalizeProviderId(id)]; }
/* Tous les appels passent par le serveur, même origine, pour les trois accès. */
function modelsRequest(info, key) {
  if (GUEST_MODE) return fetch('/api/guest/models', { credentials: 'same-origin', cache: 'no-store' });
  return fetch('/api/proxy/models', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify({ access: info.id }),
  });
}
function chatRequest(info, key, payload, signal) {
  if (GUEST_MODE) return fetch('/api/guest/chat', {
    method: 'POST', cache: 'no-store',
    credentials: 'same-origin',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
  return fetch('/api/proxy/chat', {
    method: 'POST', cache: 'no-store',
    headers: { Authorization: 'Bearer ' + key, 'Content-Type': 'application/json' },
    body: JSON.stringify(Object.assign({}, payload, { access: info.id })), signal,
  });
}
function providerOf(conv) { return normalizeProviderId(conv && conv.provider); }
function sideProviderOf(conv) {
  const side = conv && conv.side;
  return side && side.provider ? normalizeProviderId(side.provider) : providerOf(conv);
}
function numOrNull(v) {
  if (typeof v === 'number' && isFinite(v)) return v;
  if (typeof v === 'string' && v.trim() !== '' && isFinite(Number(v))) return Number(v);
  return null;
}
function pickNum(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const k of keys) { const n = numOrNull(obj[k]); if (n != null) return n; }
  return null;
}
function fmtCtx(v) {
  const n = numOrNull(v);
  if (n == null) return typeof v === 'string' ? v : '';
  if (n >= 1e6) return (Math.round(n / 1e5) / 10).toString().replace('.', ',') + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(n);
}
/* Les modèles arrivent déjà normalisés et neutres depuis le serveur :
   identifiant public, libellé, famille, contexte, capacités et prix
   seulement s'ils sont réellement connus côté serveur. */
function normalizeModel(m, provider) {
  if (!m || typeof m !== 'object' || !m.id) return null;
  const id = publicModelId(m.id);
  return {
    id,
    label: typeof m.label === 'string' && m.label ? m.label : id.slice('cartel/'.length),
    family: GUEST_MODE ? '' : (typeof m.family === 'string' && m.family ? m.family : providerInfo(provider).label),
    ctx: typeof m.ctx === 'string' ? m.ctx : '',
    vision: typeof m.vision === 'boolean' ? m.vision : null,
    reasoning: typeof m.reasoning === 'boolean' ? m.reasoning : null,
    priceIn: numOrNull(m.priceIn),
    priceOut: numOrNull(m.priceOut),
    free: m.free === true,
  };
}
function extractContent(content) {
  if (typeof content === 'string') return content;
  if (Array.isArray(content))
    return content.map((part) => (part && (part.text || part.content)) || '').join('');
  return '';
}

const $ = (s) => document.querySelector(s);
const esc = (s) => String(s == null ? '' : s)
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
  .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
const uid = () => Date.now().toString(36) + Math.random().toString(36).slice(2, 9);
const fmtInt = (n) => new Intl.NumberFormat('fr-FR').format(Math.round(n || 0));
const fmtCost = (n) => (n || 0).toFixed(4).replace('.', ',') + ' $';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
async function copyTextExact(text) {
  const exact = String(text == null ? '' : text);
  if (navigator.clipboard && window.isSecureContext) {
    await navigator.clipboard.writeText(exact);
    return;
  }
  const area = document.createElement('textarea');
  area.value = exact;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  area.setSelectionRange(0, exact.length);
  const ok = document.execCommand('copy');
  area.remove();
  if (!ok) throw new Error('Copie impossible dans ce navigateur.');
}

let activeProvider = normalizeProviderId(localStorage.getItem(LS_PROVIDER));
let modelsByProvider = { standard: [], pro: [], max: [] };
let liveByProvider = { standard: false, pro: false, max: false };
let errorByProvider = { standard: '', pro: '', max: '' };
let modalProvider = activeProvider;
function modelsFor(provider) { return modelsByProvider[provider] || []; }
function defaultModelFor(provider) {
  const list = modelsFor(provider);
  const preferred = providerInfo(provider).defaultModel;
  if (GUEST_MODE) {
    return list.some((model) => model.id === preferred)
      ? preferred : (list.length ? list[0].id : '');
  }
  return preferred || (list.length ? list[0].id : '');
}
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
let guestAuthorizedModels = [];
let lastGuestModelsSignature = '';
let guestHeartbeatTimer = null;
let guestModelsLive = false;
let guestEnabledKnown = true;
let guestProfile = null;
let guestEventSource = null;
let guestEventRetryTimer = null;
let guestEventRetryDelay = 1000;
let lastGuestQuotaSignature = '';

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
function shortModel(id){ return displayModelId(String(id||'').split('/').pop()); }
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
    conv.side = { provider: providerOf(conv), model: conv.model || defaultModelFor(providerOf(conv)),
      effort: 'ultra', messages: [] };
  if (!Array.isArray(conv.side.messages)) conv.side.messages = [];
  conv.side.provider = conv.side.provider ? normalizeProviderId(conv.side.provider) : providerOf(conv);
  if (conv.side.model) conv.side.model = publicModelId(conv.side.model);
  if (!conv.side.model) conv.side.model = defaultModelFor(conv.side.provider);
  if (!conv.side.effort) conv.side.effort = 'ultra';
  return conv.side;
}

function loadConversations() {
  try {
    const raw = JSON.parse(localStorage.getItem(LS_CONVS) || '[]');
    if (!Array.isArray(raw)) return [];
    let migrated = false;
    const migrateMessage = (m) => {
      if (!m || typeof m !== 'object') return;
      if (m.provider) m.provider = normalizeProviderId(m.provider);
      if (m.model) {
        const publicId = publicModelId(m.model);
        if (publicId !== m.model) migrated = true;
        m.model = publicId;
      }
      if (m.role === 'notice') {
        const clean = migrateNotice(m.content || '');
        if (clean !== m.content) migrated = true;
        m.content = clean;
      }
    };
    for (const conv of raw) {
      if (!conv || typeof conv !== 'object') continue;
      conv.provider = normalizeProviderId(conv.provider);
      if (conv.model) {
        const publicId = publicModelId(conv.model);
        if (publicId !== conv.model) migrated = true;
        conv.model = publicId;
      }
      if (conv.side && typeof conv.side === 'object') {
        conv.side.provider = normalizeProviderId(conv.side.provider || conv.provider);
        if (conv.side.model) {
          const publicId = publicModelId(conv.side.model);
          if (publicId !== conv.side.model) migrated = true;
          conv.side.model = publicId;
        }
        if (Array.isArray(conv.side.messages)) conv.side.messages.forEach(migrateMessage);
      }
      if (Array.isArray(conv.messages)) conv.messages.forEach(migrateMessage);
    }
    if (migrated) {
      try { localStorage.setItem(LS_CONVS, JSON.stringify(raw)); } catch { /* mémoire seulement */ }
    }
    return raw;
  } catch { return []; }
}
function saveConversations() {
  try { localStorage.setItem(LS_CONVS, JSON.stringify(conversations)); }
  catch (e) { showError('Stockage local plein : supprime d’anciennes conversations ou des images jointes.'); }
  if (activeId) localStorage.setItem(LS_ACTIVE, activeId);
}
function getKey(provider) { return GUEST_MODE ? '' : (localStorage.getItem(providerInfo(provider || activeProvider).lsKey) || ''); }
function activeConv() { return conversations.find((c) => c.id === activeId) || null; }
function modelMeta(id, provider) {
  const prov = provider || activeProvider;
  const publicId = publicModelId(id || '');
  return modelsFor(prov).find((m) => m.id === publicId)
    || { id: publicId, label: publicId.slice('cartel/'.length),
      family: providerInfo(prov).label,
      ctx: '', vision: null, reasoning: null, priceIn: null, priceOut: null,
      free: false };
}
function isFree(id, provider) { return modelMeta(id, provider).free === true; }

function newConversation() {
  const conv = {
    id: uid(), title: 'Nouvelle conversation', provider: activeProvider,
    model: defaultModelFor(activeProvider),
    system: '', temperature: 0.7, maxTokens: '', reasoningEffort: 'high',
    messages: [], side: { provider: activeProvider, model: defaultModelFor(activeProvider),
      effort: 'ultra', messages: [] },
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
      const source = buf.join('\n');
      const gutter = buf.map((_, n) => String(n + 1)).join('\n');
      const highlighted = buf.map((l) => highlight(l)).join('\n');
      html += '<div class="code-block"><div class="code-head"><span class="dots" aria-hidden="true"><i></i><i></i><i></i></span>' +
        '<span class="file-ico" aria-hidden="true">' + ICO_FILE + '</span>' +
        '<span class="fname">' + esc(fname) + '</span>' +
        '<button class="copy-code" type="button" data-copy-source="' +
        encodeURIComponent(source) + '">' + ICO_COPY_SM + 'Copier</button></div>' +
        '<div class="code-body"><pre class="code-gutter" aria-hidden="true">' + gutter + '</pre>' +
        '<pre class="code-pre"><code data-lang="' + esc(lang) + '">' + highlighted +
        '</code></pre></div></div>';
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
        '<span class="sub">' + esc(providerInfo(providerOf(c)).label + ' · ' + (shortModel(c.model) || 'modèle à choisir')) + ' · ' + relTime(c.updatedAt) + '</span></span>' +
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
  const prov = conv ? providerOf(conv) : activeProvider;
  const hasKey = !!getKey(prov);
  const empty = !conv || conv.messages.filter((m) => m.role !== 'notice').length === 0;
  if (GUEST_MODE) {
    $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="logo-big" aria-hidden="true"><svg width="52" height="52" viewBox="0 0 100 100"><path d="M82 18 L36 18 L16 50 L36 82 L82 82 L66 64 L42 64 L34 50 L42 36 L66 36 Z" fill="#e5484d"/></svg></div>
      <h1>Cartel AI</h1>
      <p>Choisis Standard, Pro ou Max, puis un modèle. Pose ta question.</p>
      <div class="cards">
        <div class="card"><b>Messages</b><span>Tes messages restants sont affichés à gauche et en haut.</span></div>
        <div class="card"><b>Modèles</b><span>Les modèles sont séparés en Standard, Pro et Max.</span></div>
        <div class="card"><b>Discussion</b><span>Code copiable, images et chat latéral sont disponibles.</span></div>
      </div>
    </div>` : '';
    return;
  }
  $('#welcome').innerHTML = empty ? `
    <div class="hero">
      <div class="logo-big" aria-hidden="true"><svg width="52" height="52" viewBox="0 0 100 100"><path d="M82 18 L36 18 L16 50 L36 82 L82 82 L66 64 L42 64 L34 50 L42 36 L66 36 Z" fill="#e5484d"/></svg></div>
      <h1>Cartel AI</h1>
      <p>Trois accès, un seul chat : <b>Cartel Standard</b>, <b>Cartel Pro</b> et
      <b>Cartel Max</b> (105 modèles gratuits pendant la période de lancement,
      jusqu’au 1er janvier 2027). Choisis l’accès
      et le modèle dans la barre de saisie, change en cours de conversation, compare les réponses,
      garde ton historique, et pose tes questions de contexte dans le chat latéral, avec son
      propre accès et modèle.</p>
      <div class="cards">
        <div class="card"><b>1 · Ajoute tes clés API</b><span>${hasKey
          ? 'Clé ' + providerInfo(prov).label + ' enregistrée dans ce navigateur. Tu peux discuter dès maintenant, et ajouter l’autre accès quand tu veux.'
          : 'Une clé par accès, stockée uniquement dans ce navigateur. Commence par ' + providerInfo(prov).label + '.'}</span>
          ${hasKey ? '' : '<br><button id="hero-key">Ajouter ma clé →</button>'}</div>
        <div class="card"><b>2 · Accès et modèle</b><span>Les modèles des trois accès sont chargés en direct depuis ton compte avec ta clé, cherchables par nom et par famille.</span></div>
        <div class="card"><b>3 · Discute</b><span>Streaming, raisonnement repliable quand le modèle le fournit, code copiable, images si le modèle les accepte, export Markdown.</span></div>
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
  if (m.model) out.push('<span class="meta-badge"><span class="robot-mini">' + ROBOT_SVG + '</span>' + esc((m.provider ? providerInfo(m.provider).label + ' · ' : '') + displayModelId(m.model)) + '</span>');
  if (!GUEST_MODE && m.usage) out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_TOKENS + '</span>' + fmtInt(m.usage.total) + ' tokens</span>');
  if (!GUEST_MODE && typeof m.cost === 'number') {
    const free = isFree(m.model, m.provider);
    out.push('<span class="meta-badge"><span class="meta-ico">' + ICO_COST + '</span>' + (free && m.cost === 0 ? '0,00 $ · gratuit' : '≈ ' + fmtCost(m.cost)) + '</span>');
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
    return '<div class="notice" role="status"><span class="swap" aria-hidden="true">' + ICO_SWAP + '</span><span>' + esc(migrateNotice(m.content)) + '</span></div>';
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
          copyTextExact(m.content || '').then(done).catch(() => showError('Copie impossible dans ce navigateur.'));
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
}
function scrollBottom() {
  const sc = $('#chat-scroll');
  requestAnimationFrame(() => { sc.scrollTop = sc.scrollHeight; });
}
function renderModelButton() {
  const conv = activeConv();
  const prov = conv ? providerOf(conv) : activeProvider;
  const id = conv ? conv.model : defaultModelFor(prov);
  const provSel = $('#provider-select');
  if (provSel) provSel.value = prov;
  $('#model-btn-name').textContent = id
    ? (window.innerWidth <= 640 ? shortModel(id) : displayModelId(id)) : 'Choisir un modèle';
  $('#model-btn').title = GUEST_MODE
    ? (id ? 'Modèle ' + providerInfo(prov).label + ' : ' + displayModelId(id) : 'Choisir un modèle ' + providerInfo(prov).label)
    : (id
      ? 'Choisir le modèle ' + providerInfo(prov).label + ' — actuel : ' + displayModelId(id)
      : 'Choisir le modèle ' + providerInfo(prov).label + ' — ajoute ta clé pour charger la liste');
  const badge = $('#model-btn-badge');
  const meta = modelMeta(id, prov);
  const dot = document.querySelector('#model-btn .dot-sep');
  if (id && isFree(id, prov)) {
    badge.textContent = 'gratuit'; badge.className = 'model-badge free';
    badge.style.display = ''; if (dot) dot.style.display = '';
  } else if (!GUEST_MODE && id && meta.priceIn != null) {
    badge.textContent = meta.priceIn + ' $/M'; badge.className = 'model-badge paid';
    badge.style.display = ''; if (dot) dot.style.display = '';
  } else {
    badge.textContent = ''; badge.className = 'model-badge';
    badge.style.display = 'none'; if (dot) dot.style.display = 'none';
  }
  const eff = $('#effort-select');
  if (eff && conv) eff.value = conv.reasoningEffort || 'high';
  if (conv) {
    const side = ensureSide(conv);
    const sideProvSel = $('#side-provider-select');
    if (sideProvSel) sideProvSel.value = side.provider;
    $('#side-model-name').textContent = side.model ? shortModel(side.model) : 'Choisir un modèle';
    $('#side-model-btn').title = GUEST_MODE
      ? (side.model ? 'Modèle ' + providerInfo(side.provider).label + ' du chat latéral : ' + displayModelId(side.model)
        : 'Modèle du chat latéral — à choisir')
      : (side.model
        ? 'Modèle du chat latéral (' + providerInfo(side.provider).label + ') — actuel : ' + displayModelId(side.model)
        : 'Modèle du chat latéral — à choisir');
    $('#side-effort').value = side.effort || 'ultra';
  }
}

function renderSession() {
  const prof = $('#profile');
  if (prof) prof.title = 'Session : ' + fmtInt(sessionTokens) + ' tokens · ' + fmtCost(sessionCost);
}
function renderAll() { renderAccessOptions(); renderConvList(); renderWelcome(); renderMessages(); renderModelButton(); renderSession(); renderTopTitle(); renderSide(); }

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


/* ---------------- Session invité ---------------- */
function applyGuestUi() {
  if (!GUEST_MODE) return;
  document.body.classList.add('guest-mode');
  const card = $('#guest-card');
  if (card) card.hidden = false;
  const settings = $('#settings-modal');
  if (settings) settings.hidden = true;
}
function applyGuestPayload(data) {
  if (!data || typeof data !== 'object') return;
  if (Array.isArray(data.models)) {
    guestAuthorizedModels = data.models;
    // Correction v15.2 : les modèles autorisés reçus en direct (login,
    // heartbeat, événement SSE après un changement de réglages admin)
    // reconstruisent les catégories sans reconnexion ni rechargement.
    // Avant, ils étaient seulement stockés et l'affichage dépendait de
    // la liste amont, qui pouvait faire disparaître Standard.
    const signature = data.models
      .map((m) => (m && m.access ? m.access : '') + ':' + (m && m.id ? m.id : ''))
      .join('|');
    if (signature !== lastGuestModelsSignature) {
      lastGuestModelsSignature = signature;
      for (const access of ['standard', 'pro', 'max']) {
        modelsByProvider[access] = data.models
          .filter((model) => model && model.access === access)
          .map((model) => normalizeModel(model, access)).filter(Boolean);
      }
      ensureGuestModelSelection();
      renderAccessOptions();
      renderModelButton();
      // Bascule Pro en direct : si l'autorisation vient d'être retirée,
      // l'onglet et les modèles Pro disparaissent aussi de la modale
      // ouverte, sans reconnexion.
      const modal = $('#model-modal');
      if (modal && !modal.hidden) renderModelList();
      renderMessages();
    }
  }
  if (data.guest) renderGuestQuota(data.guest);
  if (data.available === false && data.authenticated && guestEnabledKnown) {
    guestEnabledKnown = false;
    showError('L’accès invité est coupé pour le moment.');
  } else if (data.available !== false) {
    guestEnabledKnown = true;
  }
}
function renderGuestQuota(profile) {
  if (!GUEST_MODE) return;
  if (profile) guestProfile = profile;
  const guest = guestProfile;
  const card = $('#guest-card');
  const quota = $('#guest-quota');
  if (card) card.hidden = false;
  if (!guest) {
    if (quota) quota.hidden = true;
    const topQuota = $('#guest-quota-top');
    if (topQuota) topQuota.hidden = true;
    lastGuestQuotaSignature = '';
    return;
  }
  const total = Math.max(1, Math.floor(Number(guest.messageQuota) || 100));
  const used = Math.max(0, Math.floor(Number(guest.messagesUsed) || 0));
  const remaining = Math.max(0, Math.floor(
    Number.isFinite(Number(guest.messagesRemaining))
      ? Number(guest.messagesRemaining) : total - used));
  const remainingPercent = Math.min(100, Math.max(0,
    Number.isFinite(Number(guest.messageQuotaRemainingPercent))
      ? Number(guest.messageQuotaRemainingPercent) : (remaining / total) * 100));
  const topQuota = $('#guest-quota-top');
  const topQuotaValue = $('#guest-quota-top-value');
  if (topQuota) topQuota.hidden = false;
  if (topQuotaValue) topQuotaValue.textContent = fmtInt(remaining);
  const quotaSignature = [guest.name, total, used, remaining].join('|');
  if (quota && quotaSignature !== lastGuestQuotaSignature && lastGuestQuotaSignature) {
    quota.classList.remove('quota-pulse');
    void quota.offsetWidth;
    quota.classList.add('quota-pulse');
    setTimeout(() => quota.classList.remove('quota-pulse'), 700);
  }
  lastGuestQuotaSignature = quotaSignature;
  const name = guest.kind === 'named' && guest.name ? guest.name : 'Invité';
  const nameEl = $('#guest-name');
  const avatar = $('#guest-avatar');
  const subtitle = $('#guest-subtitle');
  if (nameEl) nameEl.textContent = name;
  if (avatar) avatar.textContent = name.trim().charAt(0).toUpperCase() || 'I';
  if (subtitle) subtitle.textContent = fmtInt(remaining) + ' messages restants';
  if (!quota) return;
  quota.hidden = false;
  const percentEl = $('#guest-quota-percent');
  const fill = $('#guest-quota-fill');
  const text = $('#guest-quota-text');
  if (percentEl) percentEl.textContent = fmtInt(remaining) + ' / ' + fmtInt(total);
  if (fill) fill.style.width = remainingPercent + '%';
  if (text) text.textContent = fmtInt(used) + ' utilisés · ' +
    fmtInt(remaining) + ' restants';
}
function guestAccessAvailable(access) {
  return !GUEST_MODE || modelsFor(access).length > 0;
}
function firstGuestAccess() {
  return ['standard', 'pro', 'max'].find((access) => modelsFor(access).length) || 'standard';
}
function renderAccessOptions() {
  for (const select of [$('#provider-select'), $('#side-provider-select')]) {
    if (!select) continue;
    for (const option of select.options) {
      const available = guestAccessAvailable(option.value);
      option.disabled = !available;
      option.hidden = GUEST_MODE && !available;
    }
  }
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    const available = guestAccessAvailable(tab.dataset.providerTab);
    tab.disabled = !available;
    tab.hidden = GUEST_MODE && !available;
    tab.setAttribute('aria-selected', tab.dataset.providerTab === modalProvider ? 'true' : 'false');
  });
}
function showGuestLogin(message) {
  if (!GUEST_MODE) return;
  const overlay = $('#guest-login');
  if (overlay) overlay.hidden = false;
  const error = $('#guest-login-error');
  if (error) error.textContent = message || '';
  const input = $('#guest-code');
  if (input) setTimeout(() => input.focus(), 50);
}
function hideGuestLogin() {
  const overlay = $('#guest-login');
  if (overlay) overlay.hidden = true;
  const error = $('#guest-login-error');
  if (error) error.textContent = '';
}
async function guestJson(path, options) {
  const res = await fetch(path, Object.assign({
    credentials: 'same-origin', cache: 'no-store',
    headers: { 'Content-Type': 'application/json' },
  }, options || {}));
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    const err = new Error(data && data.error && data.error.message
      ? data.error.message : 'Erreur du serveur (' + res.status + ').');
    err.status = res.status;
    throw err;
  }
  return data;
}
function ensureGuestModelSelection() {
  if (!GUEST_MODE) return;
  const available = [];
  for (const access of ['standard', 'pro', 'max']) {
    for (const model of modelsFor(access)) available.push({ access, id: model.id });
  }
  if (!available.length) return;
  for (const conv of conversations) {
    if (!available.some((item) => item.access === providerOf(conv) && item.id === conv.model)) {
      conv.provider = available[0].access;
      conv.model = available[0].id;
    }
    const side = ensureSide(conv);
    if (!available.some((item) => item.access === side.provider && item.id === side.model)) {
      side.provider = available[0].access;
      side.model = available[0].id;
    }
  }
  const conv = activeConv();
  if (conv) {
    activeProvider = providerOf(conv);
    localStorage.setItem(LS_PROVIDER, activeProvider);
  }
  saveConversations();
}
async function fetchGuestModels() {
  let data;
  try {
    data = await guestJson('/api/guest/models');
  } catch (error) {
    guestModelsLive = false;
    if (guestAuthorizedModels.length) {
      for (const access of ['standard', 'pro', 'max']) {
        modelsByProvider[access] = guestAuthorizedModels
          .filter((model) => model && model.access === access)
          .map((model) => normalizeModel(model, access)).filter(Boolean);
      }
      ensureGuestModelSelection();
      renderAccessOptions();
      renderModelButton();
    }
    throw error;
  }
  const accesses = data.accesses || {};
  for (const access of ['standard', 'pro', 'max']) {
    const models = Array.isArray(accesses[access]) ? accesses[access] : [];
    modelsByProvider[access] = models
      .map((model) => normalizeModel(model, access)).filter(Boolean);
    liveByProvider[access] = true;
    errorByProvider[access] = '';
  }
  if (Array.isArray(data.data)) {
    guestAuthorizedModels = data.data;
    lastGuestModelsSignature = data.data
      .map((m) => (m && m.access ? m.access : '') + ':' + (m && m.id ? m.id : ''))
      .join('|');
  }
  guestModelsLive = true;
  ensureGuestModelSelection();
  renderAccessOptions();
  return true;
}
function stopGuestEvents() {
  if (guestEventRetryTimer) clearTimeout(guestEventRetryTimer);
  guestEventRetryTimer = null;
  if (guestEventSource) guestEventSource.close();
  guestEventSource = null;
}
function startGuestEvents() {
  if (!GUEST_MODE || guestEventSource || !window.EventSource) return;
  const source = new EventSource('/api/guest/events');
  guestEventSource = source;
  const apply = (event) => {
    guestEventRetryDelay = 1000;
    let data;
    try { data = JSON.parse(event.data); } catch { return; }
    applyGuestPayload(data);
  };
  source.addEventListener('guest', apply);
  const revoked = () => {
    stopGuestEvents();
    stopGuestHeartbeat();
    guestProfile = null;
    renderGuestQuota(null);
    showGuestLogin('Entre un nouveau code d’accès.');
  };
  source.addEventListener('revoked', revoked);
  source.addEventListener('deleted', revoked);
  source.onerror = () => {
    // Reconnexion manuelle avec backoff ; le heartbeat reste le repli
    // et continue d'actualiser le quota pendant la coupure SSE.
    if (guestEventSource === source) guestEventSource = null;
    source.close();
    if (guestEventRetryTimer) return;
    guestEventRetryTimer = setTimeout(() => {
      guestEventRetryTimer = null;
      if (guestProfile) startGuestEvents();
    }, guestEventRetryDelay);
    guestEventRetryDelay = Math.min(15000, guestEventRetryDelay * 2);
  };
}
async function guestHeartbeat() {
  if (!GUEST_MODE) return;
  try {
    const data = await guestJson('/api/guest/heartbeat', { method: 'POST', body: '{}' });
    applyGuestPayload(data);
  } catch (error) {
    if (error.status === 401) {
      stopGuestEvents();
      stopGuestHeartbeat();
      showGuestLogin('Entre à nouveau ton code d’accès.');
    }
  }
}
function startGuestHeartbeat() {
  if (!GUEST_MODE) return;
  startGuestEvents();
  if (guestHeartbeatTimer) return;
  guestHeartbeat();
  guestHeartbeatTimer = setInterval(guestHeartbeat, 15000);
}
function stopGuestHeartbeat() {
  if (guestHeartbeatTimer) clearInterval(guestHeartbeatTimer);
  guestHeartbeatTimer = null;
}
async function afterGuestLogin(data) {
  applyGuestPayload(data);
  hideGuestLogin();
  startGuestHeartbeat();
  try {
    await fetchGuestModels();
  } catch (error) {
    showError(error.message || 'Impossible de charger les modèles.');
  }
  renderAll();
}
async function checkGuestSession() {
  if (!GUEST_MODE) return;
  applyGuestUi();
  try {
    const data = await guestJson('/api/guest/me');
    if (!data.authenticated) {
      showGuestLogin(data.available === false
        ? 'L’accès invité est indisponible pour le moment.' : '');
      return;
    }
    await afterGuestLogin(data);
  } catch {
    showGuestLogin('Impossible de vérifier ton accès. Vérifie ta connexion puis recharge la page.');
  }
}

/* ---------------- Modèles ---------------- */
async function fetchModels(provider) {
  if (GUEST_MODE) return fetchGuestModels();
  const prov = provider || activeProvider;
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!key) {
    modelsByProvider[prov] = [];
    liveByProvider[prov] = false; errorByProvider[prov] = '';
    return false;
  }
  let res;
  try {
    res = await modelsRequest(info, key);
  } catch (e) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = 'Connexion impossible pour ' + info.label + ' (réseau).';
    throw new Error(errorByProvider[prov]);
  }
  if (!res.ok) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = errorMessage(res.status, await res.text().catch(() => ''), prov);
    throw new Error(errorByProvider[prov]);
  }
  const data = await res.json().catch(() => null);
  const raw = Array.isArray(data) ? data
    : (data && Array.isArray(data.data) ? data.data
      : (data && Array.isArray(data.models) ? data.models : []));
  const seen = new Set();
  const list = raw.map((m) => normalizeModel(m, prov))
    .filter((m) => m && !seen.has(m.id) && seen.add(m.id));
  if (!list.length) {
    liveByProvider[prov] = false;
    errorByProvider[prov] = 'Aucun modèle retourné pour cette clé ' + info.label + '.';
    throw new Error(errorByProvider[prov]);
  }
  modelsByProvider[prov] = list;
  liveByProvider[prov] = !(data && data.source === 'fallback');
  errorByProvider[prov] = '';
  const conv = activeConv();
  if (conv && providerOf(conv) === prov && !conv.model) conv.model = list[0].id;
  if (conv) {
    const side = ensureSide(conv);
    if (side.provider === prov && !side.model) side.model = list[0].id;
  }
  return true;
}

function renderModelList() {
  if (GUEST_MODE && !modelsFor(modalProvider).length) modalProvider = firstGuestAccess();
  const prov = modalProvider;
  const info = providerInfo(prov);
  const list0 = modelsFor(prov);
  const q = ($('#model-search').value || '').toLowerCase();
  const fam = GUEST_MODE ? '' : $('#family-filter').value;
  const conv = activeConv();
  const current = modelTarget === 'side' && conv
    ? (sideProviderOf(conv) === prov ? ensureSide(conv).model : '')
    : (conv && providerOf(conv) === prov ? conv.model : '');
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    tab.classList.toggle('active', tab.dataset.providerTab === prov);
  });
  renderAccessOptions();
  $('#model-source').textContent = GUEST_MODE
    ? (list0.length ? list0.length + ' modèle' + (list0.length > 1 ? 's' : '') + ' ' + info.label + '.'
      : 'Aucun modèle ' + info.label + ' pour le moment.')
    : (liveByProvider[prov]
    ? list0.length + ' modèles ' + info.label + ' chargés en direct avec ta clé.'
    : (errorByProvider[prov]
      ? errorByProvider[prov]
      : (getKey(prov)
          ? 'Modèles ' + info.label + ' pas encore chargés en direct. Clique « Actualiser » pour les charger avec ta clé.'
          : 'Ajoute ta clé ' + info.label + ' puis « Actualiser » : la liste vient de ton compte.')));
  const sel = $('#family-filter');
  sel.hidden = GUEST_MODE;
  sel.disabled = GUEST_MODE;
  if (GUEST_MODE) {
    sel.value = '';
    sel.innerHTML = '<option value=""></option>';
  } else {
    const families = [...new Set(list0.map((m) => m.family))].sort();
    const keep = sel.value;
    sel.innerHTML = '<option value="">Toutes les familles</option>' +
      families.map((f) => '<option' + (f === keep ? ' selected' : '') + '>' + esc(f) + '</option>').join('');
  }
  const avail = { free: list0.some((m) => m.free),
    vision: list0.some((m) => m.vision === true),
    reasoning: list0.some((m) => m.reasoning === true) };
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    const f = chip.dataset.filter;
    chip.style.display = (f === 'all' || avail[f]) ? '' : 'none';
  });
  if (modelFilter !== 'all' && !avail[modelFilter]) {
    modelFilter = 'all';
    document.querySelectorAll('[data-filter]').forEach((c) =>
      c.classList.toggle('active', c.dataset.filter === 'all'));
  }
  const items = list0.filter((m) => {
    if (q && !m.id.toLowerCase().includes(q) &&
        !displayModelId(m.id).toLowerCase().includes(q) &&
        !(m.label || '').toLowerCase().includes(q) &&
        (GUEST_MODE || !(m.family || '').toLowerCase().includes(q))) return false;
    if (fam && m.family !== fam) return false;
    if (modelFilter === 'free' && !m.free) return false;
    if (modelFilter === 'vision' && m.vision !== true) return false;
    if (modelFilter === 'reasoning' && m.reasoning !== true) return false;
    return true;
  }).sort((a, b) => {
    // Recherche : correspondance exacte d'abord, puis préfixe, puis
    // regroupement par famille et nom (lisible avec 105 modèles).
    const score = (m) => {
      if (!q) return 0;
      const label = String(m.label || '').toLowerCase();
      if (label === q || m.id.toLowerCase() === q) return 0;
      if (label.startsWith(q)) return 1;
      return 2;
    };
    return score(a) - score(b) ||
      (GUEST_MODE ? 0 : String(a.family || '').localeCompare(String(b.family || ''), 'fr')) ||
      String(a.label || a.id).localeCompare(String(b.label || b.id), 'fr');
  });
  $('#model-list').innerHTML = items.length ? ''
    : '<p class="muted">' + (list0.length
      ? 'Aucun modèle ne correspond aux filtres.'
      : (GUEST_MODE
        ? 'Aucun modèle pour le moment.'
        : 'Aucun modèle chargé. Ajoute ta clé ' + info.label + ', puis clique « Actualiser ».')) + '</p>';
  for (const m of items) {
    const btn = document.createElement('button');
    btn.className = 'model-item' + (m.id === current ? ' selected' : '');
    const tags = [
      GUEST_MODE ? '' : m.family, m.ctx ? 'contexte ' + m.ctx : '',
      m.vision === true ? 'vision' : '', m.reasoning === true ? 'raisonnement' : '']
      .filter(Boolean).join(' · ');
    const price = GUEST_MODE
      ? (m.free ? '<span class="badge free">gratuit</span>' : '')
      : (m.free
      ? '<span class="badge free">gratuit</span>'
      : (m.priceIn != null && m.priceOut != null
        ? '<span>' + m.priceIn + ' $ / ' + m.priceOut + ' $</span><br><span>par 1 M tokens</span>'
        : (m.priceIn != null ? '<span>' + m.priceIn + ' $ / 1 M entrée</span>' : '')));
    btn.innerHTML = '<span class="info"><span class="id">' + esc(displayModelId(m.id)) + '</span>' +
      '<span class="sub" style="display:block">' + esc(tags) +
      (!GUEST_MODE && !m.free && m.priceIn != null ? ' · solde requis' : '') + '</span></span>' +
      '<span class="price">' + price + '</span>';
    btn.addEventListener('click', () => {
      const c = ensureConv();
      const itemProv = prov;
      if (modelTarget === 'side') {
        const side = ensureSide(c);
        side.provider = itemProv; side.model = m.id;
      } else {
        const oldProv = providerOf(c);
        if ((oldProv !== itemProv || (c.model && c.model !== m.id)) &&
            c.messages.some((x) => x.role !== 'notice')) {
          c.messages.push({ role: 'notice', content: 'Changement de modèle  ' +
              providerInfo(oldProv).label + ' · ' + (c.model ? displayModelId(c.model) : '—') + '  →  ' +
              info.label + ' · ' + displayModelId(m.id) });
        }
        c.provider = itemProv; c.model = m.id;
        activeProvider = itemProv; localStorage.setItem(LS_PROVIDER, itemProv);
      }
      c.updatedAt = Date.now();
      saveConversations(); renderModelButton(); renderMessages(); renderModelList(); renderConvList();
      if (!GUEST_MODE && !m.free && m.priceIn != null)
        showError('Modèle payant sélectionné : ' + displayModelId(m.id) + '. Il demande un solde sur ton compte ' + info.label + '.');
      closeModal('#model-modal');
    });
    $('#model-list').appendChild(btn);
  }
}

/* ---------------- Clé API ---------------- */
function keyEls(provider) {
  if (provider === 'pro') return { input: $('#pro-key-input'), status: $('#pro-key-status') };
  if (provider === 'max') return { input: $('#max-key-input'), status: $('#max-key-status') };
  return { input: $('#key-input'), status: $('#key-status') };
}
function renderKeyStatus() {
  for (const prov of Object.keys(PROVIDERS)) {
    const { input, status } = keyEls(prov);
    if (!input || !status) continue;
    const has = !!getKey(prov);
    status.textContent = has
      ? 'Une clé ' + providerInfo(prov).label + ' est enregistrée dans ce navigateur (masquée). Colle-en une nouvelle pour la remplacer.'
      : 'Aucune clé ' + providerInfo(prov).label + ' enregistrée dans ce navigateur pour le moment.';
    input.value = '';
    input.placeholder = has ? '•••••••••••• (clé déjà enregistrée)'
      : 'Colle ta clé ici';
  }
}
async function testKey(key, provider) {
  const prov = provider || activeProvider;
  const info = providerInfo(prov);
  let res;
  try {
    res = await modelsRequest(info, key);
  } catch (e) {
    throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
  }
  if (!res.ok) throw new Error(errorMessage(res.status, await res.text().catch(() => ''), prov));
  const data = await res.json().catch(() => null);
  const raw = Array.isArray(data) ? data
    : (data && Array.isArray(data.data) ? data.data
      : (data && Array.isArray(data.models) ? data.models : []));
  return raw.map((m) => normalizeModel(m, prov)).filter(Boolean).length;
}

/* ---------------- Génération (streaming SSE) ---------------- */
function errorMessage(status, bodyText, provider) {
  const info = providerInfo(provider || activeProvider);
  let detail = '';
  try {
    const j = JSON.parse(bodyText);
    detail = (j.error && (j.error.message || j.error)) || j.message || '';
    if (typeof detail !== 'string') detail = '';
  } catch { detail = ''; }
  // Le serveur ne renvoie que des erreurs neutres en français : on les
  // affiche telles quelles, sans aucun détail d'origine.
  if (detail) return detail.slice(0, 320);
  if (GUEST_MODE) {
    if (status === 401) return 'Ta session invité a expiré ou a été révoquée. Entre à nouveau le code d’accès.';
    if (status === 403) return 'Cette demande n’est pas autorisée pour ton accès invité.';
    if (status === 429) return 'Limite atteinte pour ton accès invité. Réessaie plus tard.';
    if (status >= 500) return 'Service de discussion indisponible pour le moment. Réessaie dans un moment.';
    return 'La demande a été refusée (' + status + '). Vérifie le modèle choisi puis réessaie.';
  }
  if (status === 400) return 'Requête invalide pour ' + info.label + ' (400) : modèle ou paramètres refusés. Vérifie le modèle choisi puis réessaie.';
  if (status === 401) return 'Clé API ' + info.label + ' invalide ou inconnue (401). Ouvre « Clé API & réglages », vérifie ta clé puis réessaie.';
  if (status === 402) return 'Solde ou crédit insuffisant (402) pour cette demande ' + info.label + '. Vérifie ton compte ou change de modèle.';
  if (status === 403) return 'Modèle non activé pour cette clé ' + info.label + ' (403). Choisis un modèle dans la liste de ton compte, puis réessaie.';
  if (status === 404) return 'Modèle introuvable pour ' + info.label + ' (404). Recharge la liste des modèles puis réessaie.';
  if (status === 413) return 'Requête trop volumineuse pour ' + info.label + ' (413, limite 2 Mo). Raccourcis la conversation ou l’image puis réessaie.';
  if (status === 429) return 'Limite atteinte pour ' + info.label + ' (429). Attends un peu puis réessaie, ou change de modèle.';
  if (status === 504) return 'Délai dépassé côté service ' + info.label + ' (504). Réessaie, ou choisis un modèle plus rapide.';
  if (status >= 500) return 'Service ' + info.label + ' indisponible (' + status + '). Réessaie dans un moment ou change de modèle.';
  return 'Erreur du service ' + info.label + ' (' + status + ').';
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
  // Cartel Pro : aucun temperature ni reasoning_effort envoyés, aucun
  // réglage d'effort n'est documenté et certains modèles les refusent.
  if (providerOf(conv) !== 'pro' && typeof conv.temperature === 'number') {
    payload.temperature = conv.temperature;
  }
  if (conv.maxTokens) payload.max_tokens = Number(conv.maxTokens);
  if (providerOf(conv) !== 'pro' && conv.reasoningEffort) {
    payload.reasoning_effort = conv.reasoningEffort;
  }
  return payload;
}

async function generate() {
  const conv = activeConv();
  if (!conv || streaming) return;
  const prov = providerOf(conv);
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!GUEST_MODE && !key) {
    showError('Ajoute d’abord ta clé API ' + info.label + ' : carte « Clé API » en bas à gauche.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  if (!conv.model) {
    showError(GUEST_MODE
      ? 'Choisis d’abord un modèle autorisé dans le sélecteur.'
      : 'Choisis d’abord un modèle ' + info.label + ' : la liste se charge depuis ton compte avec ta clé.');
    modalProvider = prov; modelTarget = 'main';
    openModal('#model-modal'); renderModelList();
    return;
  }
  hideError();
  streaming = true;
  abortCtrl = new AbortController();
  $('#btn-send').hidden = true; $('#btn-stop').hidden = false;

  const assistant = { role: 'assistant', content: '', reasoning: '', provider: prov, model: conv.model };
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
  let payload = buildPayload({ ...conv, messages: conv.messages.slice(0, -1) });
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await chatRequest(info, key, payload, abortCtrl.signal);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (attempt < 3) { await sleep(700 * attempt); continue; }
        throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        // Backoff seulement sur erreurs transitoires documentées.
        if (!GUEST_MODE && [429, 502, 503, 504].includes(res.status) && attempt < 3 && !assistant.content) {
          await sleep(900 * attempt); continue;
        }
        throw new Error(errorMessage(res.status, txt, prov));
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || ctype.includes('application/json')) { // repli non-streaming
        const data = await res.json();
        const msg = data.choices && data.choices[0] && data.choices[0].message;
        assistant.content = extractContent(msg && msg.content);
        assistant.reasoning = (msg && (msg.reasoning_content || msg.reasoning)) || '';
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
          if (delta.reasoning_content || delta.reasoning) assistant.reasoning += (delta.reasoning_content || delta.reasoning);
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
  const meta = modelMeta(assistant.model, assistant.provider);
  if (assistant.usage && meta.priceIn != null && meta.priceOut != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  conv.updatedAt = Date.now();
  saveConversations(); renderMessages(); renderSession(); renderWelcome();
  if (GUEST_MODE) guestHeartbeat();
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
  const meta = modelMeta(conv.model, providerOf(conv));
  if (attachedImage && meta.vision === false) {
    showError('Le modèle ' + displayModelId(conv.model) + ' ne semble pas accepter les images. Choisis un modèle « vision » dans le sélecteur.');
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
    if (m.role === 'notice') { md += '\n_' + migrateNotice(m.content) + '_\n'; continue; }
    md += '\n## ' + (m.role === 'user' ? 'Toi' : 'Cartel AI' + (m.model ? ' · ' + (!GUEST_MODE && m.provider ? providerInfo(m.provider).label + ' · ' : '') + displayModelId(m.model) : '')) + '\n\n';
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
      (m.model ? ' (' + displayModelId(m.model) + ')' : '') + ' : ') + String(m.content || '').slice(0, 4000))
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
  const side = ensureSide(conv);
  const prov = side.provider;
  const info = providerInfo(prov);
  const key = getKey(prov);
  if (!GUEST_MODE && !key) {
    showSideError('Ajoute d’abord ta clé API ' + info.label + ' : carte « Clé API » en bas à gauche.');
    openModal('#settings-modal'); renderKeyStatus();
    return;
  }
  if (!side.model) {
    showSideError(GUEST_MODE
      ? 'Choisis d’abord un modèle autorisé pour le chat latéral.'
      : 'Choisis d’abord un modèle ' + info.label + ' pour le chat latéral.');
    modalProvider = prov; modelTarget = 'side';
    openModal('#model-modal'); renderModelList();
    return;
  }
  $('#side-error').hidden = true;
  sideStreaming = true;
  sideAbortCtrl = new AbortController();
  $('#side-send').hidden = true; $('#side-stop').hidden = false;
  const assistant = { role: 'assistant', content: '', reasoning: '', provider: prov, model: side.model };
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
  let payload = { model: side.model, stream: true,
    messages: sideContextMessages({ ...conv, side: { ...side, messages: side.messages.slice(0, -1) } }) };
  if (prov !== 'pro' && typeof conv.temperature === 'number') {
    payload.temperature = conv.temperature;
  }
  if (prov !== 'pro') {
    payload.reasoning_effort = side.effort === 'ultra' ? 'high' : (side.effort || 'high');
  }
  let attempt = 0;
  try {
    for (;;) {
      attempt++;
      let res;
      try {
        res = await chatRequest(info, key, payload, sideAbortCtrl.signal);
      } catch (e) {
        if (e.name === 'AbortError') throw e;
        if (attempt < 3) { await sleep(700 * attempt); continue; }
        throw new Error('Connexion impossible pour ' + info.label + ' (réseau). Vérifie ta connexion puis réessaie.');
      }
      if (!res.ok) {
        const txt = await res.text().catch(() => '');
        // Backoff seulement sur erreurs transitoires documentées.
        if (!GUEST_MODE && [429, 502, 503, 504].includes(res.status) && attempt < 3 && !assistant.content) {
          await sleep(900 * attempt); continue;
        }
        throw new Error(errorMessage(res.status, txt, prov));
      }
      const ctype = (res.headers.get('content-type') || '').toLowerCase();
      if (!res.body || ctype.includes('application/json')) {
        const data = await res.json();
        const msg = data.choices && data.choices[0] && data.choices[0].message;
        assistant.content = extractContent(msg && msg.content);
        assistant.reasoning = (msg && (msg.reasoning_content || msg.reasoning)) || '';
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
          if (delta.reasoning_content || delta.reasoning) assistant.reasoning += (delta.reasoning_content || delta.reasoning);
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
  const meta = modelMeta(assistant.model, assistant.provider);
  if (assistant.usage && meta.priceIn != null && meta.priceOut != null) {
    assistant.cost = (assistant.usage.prompt * meta.priceIn + assistant.usage.completion * meta.priceOut) / 1e6;
    sessionTokens += assistant.usage.total; sessionCost += assistant.cost;
  } else if (assistant.usage) {
    sessionTokens += assistant.usage.total;
  }
  saveConversations(); renderSide(); renderSession();
  if (GUEST_MODE) guestHeartbeat();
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
  const meta = modelMeta(ensureSide(conv).model, sideProviderOf(conv));
  if (sideAttachedImage && meta.vision === false) {
    showSideError('Le modèle latéral ' + displayModelId(ensureSide(conv).model) + ' ne semble pas accepter les images. Choisis un modèle « vision ».');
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
const LS_SIDEBAR_COLLAPSED = 'cartel_ai_sidebar_collapsed';
function isMobileSidebar() { return window.matchMedia('(max-width: 900px)').matches; }
function syncSidebarControls() {
  const sidebar = $('#sidebar');
  const expanded = isMobileSidebar()
    ? sidebar.classList.contains('open')
    : !document.body.classList.contains('sidebar-collapsed');
  for (const id of ['#btn-open-sidebar', '#btn-close-sidebar']) {
    const button = $(id);
    if (button) button.setAttribute('aria-expanded', expanded ? 'true' : 'false');
  }
  const openButton = $('#btn-open-sidebar');
  if (openButton) {
    openButton.setAttribute('aria-label', expanded
      ? 'Masquer la barre latérale' : 'Afficher la barre latérale');
  }
}
function setSidebarCollapsed(collapsed, persist) {
  document.body.classList.toggle('sidebar-collapsed', Boolean(collapsed));
  if (persist !== false) {
    try { localStorage.setItem(LS_SIDEBAR_COLLAPSED, collapsed ? '1' : '0'); } catch { /* mémoire seulement */ }
  }
  syncSidebarControls();
}
function openSidebar() {
  if (isMobileSidebar()) {
    $('#sidebar').classList.add('open');
    $('#scrim').hidden = false;
    syncSidebarControls();
  } else {
    setSidebarCollapsed(false);
  }
}
function closeSidebar() {
  if (isMobileSidebar()) {
    $('#sidebar').classList.remove('open');
    if (!$('#side-panel').classList.contains('open')) $('#scrim').hidden = true;
    syncSidebarControls();
  } else {
    setSidebarCollapsed(true);
  }
}
function toggleSidebar() {
  if (isMobileSidebar()) {
    if ($('#sidebar').classList.contains('open')) closeSidebar();
    else openSidebar();
  } else {
    setSidebarCollapsed(!document.body.classList.contains('sidebar-collapsed'));
  }
}
function closeSidebarMobile() {
  // Compatibilité des appels existants : ferme les tiroirs mobiles, sans
  // modifier la préférence desktop mémorisée.
  $('#sidebar').classList.remove('open');
  $('#side-panel').classList.remove('open');
  $('#scrim').hidden = true;
  syncSidebarControls();
}
function autoGrow(el) {
  el.style.height = 'auto';
  el.style.height = Math.min(el.scrollHeight, 170) + 'px';
}

/* ---------------- Événements ---------------- */
function init() {
  if (!conversations.length) {
    const conv = { id: uid(), title: 'Nouvelle conversation', provider: activeProvider,
      model: defaultModelFor(activeProvider), system: '',
      temperature: 0.7, maxTokens: '', reasoningEffort: 'high', messages: [],
      side: { provider: activeProvider, model: defaultModelFor(activeProvider),
        effort: 'ultra', messages: [] },
      createdAt: Date.now(), updatedAt: Date.now() };
    conversations = [conv]; activeId = conv.id; saveConversations();
  }
  applyGuestUi();
  try {
    setSidebarCollapsed(localStorage.getItem(LS_SIDEBAR_COLLAPSED) === '1', false);
  } catch { syncSidebarControls(); }
  renderAll();

  $('#btn-new').addEventListener('click', () => { newConversation(); closeSidebarMobile(); });
  $('#conv-search').addEventListener('input', renderConvList);
  $('#btn-open-sidebar').addEventListener('click', toggleSidebar);
  $('#btn-close-sidebar').addEventListener('click', closeSidebar);
  $('#scrim').addEventListener('click', closeSidebarMobile);
  document.addEventListener('click', async (event) => {
    const button = event.target.closest && event.target.closest('.copy-code');
    if (!button) return;
    let source = '';
    try { source = decodeURIComponent(button.dataset.copySource || ''); }
    catch { source = button.closest('.code-block')?.querySelector('code')?.textContent || ''; }
    const old = button.innerHTML;
    try {
      await copyTextExact(source);
      button.textContent = 'Copié ✓';
    } catch {
      button.textContent = 'Copie impossible';
      showError('Copie impossible dans ce navigateur. Sélectionne le code manuellement.');
    }
    setTimeout(() => { button.innerHTML = old; }, 1400);
  });

  const openModelPicker = async (target) => {
    modelTarget = target;
    const conv = activeConv();
    modalProvider = target === 'side' && conv ? sideProviderOf(conv)
      : (conv ? providerOf(conv) : activeProvider);
    openModal('#model-modal'); renderModelList();
    if (GUEST_MODE && !guestModelsLive) {
      try { await fetchGuestModels(); renderModelButton(); } catch { /* erreur dans la modale */ }
      renderModelList();
    } else if (!GUEST_MODE && getKey(modalProvider) && !liveByProvider[modalProvider]) {
      try { await fetchModels(modalProvider); renderModelButton(); } catch { /* erreur dans la modale */ }
      renderModelList();
    }
  };
  $('#model-btn').addEventListener('click', () => openModelPicker('main'));
  $('#side-model-btn').addEventListener('click', () => openModelPicker('side'));
  document.querySelectorAll('[data-provider-tab]').forEach((tab) => {
    tab.addEventListener('click', async () => {
      if (tab.disabled) return;
      modalProvider = tab.dataset.providerTab;
      $('#family-filter').value = '';
      renderModelList();
      if (!GUEST_MODE && getKey(modalProvider) && !liveByProvider[modalProvider]) {
        try { await fetchModels(modalProvider); renderModelButton(); } catch { /* erreur dans la modale */ }
        renderModelList();
      }
    });
  });
  const switchProvider = async (target, prov) => {
    if (GUEST_MODE && !modelsFor(prov).length) {
      showError('Aucun modèle ' + providerInfo(prov).label + ' pour le moment.');
      renderAll();
      return;
    }
    const conv = ensureConv();
    if (target === 'side') {
      const side = ensureSide(conv);
      if (side.provider !== prov) {
        side.provider = prov;
        side.model = defaultModelFor(prov);
      }
    } else {
      const oldProv = providerOf(conv);
      if (oldProv !== prov) {
        if (conv.messages.some((x) => x.role !== 'notice')) {
          conv.messages.push({ role: 'notice', content: 'Changement d’accès  ' +
            providerInfo(oldProv).label + '  →  ' + providerInfo(prov).label });
        }
        conv.provider = prov;
        conv.model = defaultModelFor(prov);
        activeProvider = prov; localStorage.setItem(LS_PROVIDER, prov);
      }
    }
    conv.updatedAt = Date.now();
    saveConversations(); renderAll();
    if (!GUEST_MODE && getKey(prov) && !liveByProvider[prov]) {
      try { await fetchModels(prov); } catch (e) { showError(e.message); }
      // Après chargement Cartel Pro, modèle par défaut = premier modèle réel si vide.
      if (target === 'side') {
        const side = ensureSide(conv);
        if (side.provider === prov && !side.model) side.model = defaultModelFor(prov);
      } else if (providerOf(conv) === prov && !conv.model) {
        conv.model = defaultModelFor(prov);
      }
      saveConversations(); renderAll();
    }
  };
  $('#provider-select').addEventListener('change', (e) => switchProvider('main', e.target.value));
  $('#side-provider-select').addEventListener('change', (e) => switchProvider('side', e.target.value));
  $('#model-search').addEventListener('input', renderModelList);
  $('#family-filter').addEventListener('change', renderModelList);
  document.querySelectorAll('[data-filter]').forEach((chip) => {
    chip.addEventListener('click', () => {
      document.querySelectorAll('[data-filter]').forEach((c) => c.classList.remove('active'));
      chip.classList.add('active'); modelFilter = chip.dataset.filter; renderModelList();
    });
  });
  $('#btn-refresh-models').addEventListener('click', async () => {
    if (GUEST_MODE) {
      try { await fetchGuestModels(); renderModelList(); renderModelButton(); }
      catch (e) { renderModelList(); showError(e.message); }
      return;
    }
    if (!getKey(modalProvider)) {
      showError('Ajoute ta clé ' + providerInfo(modalProvider).label +
        ' pour charger les modèles en direct.');
      return;
    }
    try { await fetchModels(modalProvider); renderModelList(); renderModelButton(); }
    catch (e) { renderModelList(); showError(e.message); }
  });

  $('#btn-settings').addEventListener('click', () => { if (GUEST_MODE) return; openModal('#settings-modal'); renderKeyStatus(); });
  for (const prov of Object.keys(PROVIDERS)) {
    const prefix = prov === 'pro' ? '#pro-' : (prov === 'max' ? '#max-' : '#');
    $(prefix + 'btn-save-key').addEventListener('click', async () => {
      const { input, status } = keyEls(prov);
      const v = input.value.trim();
      if (!v) { status.textContent = 'Colle d’abord ta clé dans le champ.'; return; }
      localStorage.setItem(providerInfo(prov).lsKey, v);
      status.textContent = 'Clé enregistrée dans ce navigateur. Test en cours…';
      try {
        const n = await testKey(v, prov);
        status.textContent = 'Clé valide ✓ — ' + n + ' modèles accessibles avec ta clé ' +
          providerInfo(prov).label + '.';
        await fetchModels(prov).catch(() => {});
        renderWelcome(); renderModelButton(); renderConvList();
      } catch (e) { status.textContent = e.message; }
      input.value = '';
      input.placeholder = '•••••••••••• (clé déjà enregistrée)';
    });
    $(prefix + 'btn-test-key').addEventListener('click', async () => {
      const { input, status } = keyEls(prov);
      const v = input.value.trim() || getKey(prov);
      if (!v) { status.textContent = 'Aucune clé à tester : colle ta clé d’abord.'; return; }
      status.textContent = 'Test en cours…';
      try {
        const n = await testKey(v, prov);
        status.textContent = 'Clé valide ✓ — ' + n + ' modèles accessibles avec ta clé ' +
          providerInfo(prov).label + '.';
      } catch (e) { status.textContent = e.message; }
    });
    $(prefix + 'btn-delete-key').addEventListener('click', () => {
      const { status } = keyEls(prov);
      localStorage.removeItem(providerInfo(prov).lsKey);
      liveByProvider[prov] = false; errorByProvider[prov] = '';
      modelsByProvider[prov] = [];
      renderKeyStatus(); renderWelcome(); renderModelButton();
      status.textContent = 'Clé ' + providerInfo(prov).label + ' supprimée de ce navigateur.';
    });
  }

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

  $('#access-badge').addEventListener('click', () => { if (GUEST_MODE) return; openModal('#settings-modal'); renderKeyStatus(); });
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
    resizeTimer = setTimeout(() => { document.body.classList.remove('resizing'); renderModelButton(); syncSidebarControls(); }, 160);
  });
  document.addEventListener('keydown', (e) => {
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'n') {
      e.preventDefault(); newConversation(); closeSidebarMobile();
    }
    if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'b') {
      e.preventDefault(); toggleSidebar();
    }
  });

  if (GUEST_MODE) {
    const loginForm = $('#guest-login-form');
    if (loginForm) loginForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorEl = $('#guest-login-error');
      if (errorEl) errorEl.textContent = '';
      try {
        const data = await guestJson('/api/guest/login', {
          method: 'POST',
          body: JSON.stringify({ code: $('#guest-code').value }),
        });
        $('#guest-code').value = '';
        await afterGuestLogin(data);
      } catch (error) {
        if (errorEl) errorEl.textContent = error.message;
      }
    });
    const logoutBtn = $('#btn-guest-logout');
    if (logoutBtn) logoutBtn.addEventListener('click', async () => {
      try { await guestJson('/api/guest/logout', { method: 'POST', body: '{}' }); } catch { /* session locale fermée */ }
      stopGuestEvents();
      stopGuestHeartbeat();
      guestProfile = null;
      renderGuestQuota(null);
      guestModelsLive = false;
      showGuestLogin('');
      closeSidebarMobile();
    });
    checkGuestSession();
  } else {
    for (const prov of Object.keys(PROVIDERS)) {
      if (getKey(prov)) fetchModels(prov)
        .then(() => { renderModelButton(); renderConvList(); })
        .catch(() => { renderModelButton(); });
    }
  }
}
document.addEventListener('DOMContentLoaded', init);
