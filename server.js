'use strict';
/* Cartel AI — serveur Node natif, zéro dépendance.
   Écoute 0.0.0.0:$PORT (Altare App Hosting / local).

   Blindage v13, étendu en v14 : le navigateur ne parle qu'à cette origine.
   Les trois accès propriétaire (Cartel Standard, Cartel Pro et Cartel Max)
   passent par le proxy même
   origine strictement limité POST /api/proxy/models et POST /api/proxy/chat,
   relais uniquement vers des endpoints amont fixes connus du seul serveur.
   La clé du propriétaire transite en mémoire le temps de la requête :
   jamais stockée, jamais journalisée, jamais renvoyée dans une erreur,
   jamais écrite sur disque. Le catalogue, les identifiants publics de
   modèles et les erreurs servis au navigateur sont neutres ; le mapping
   vers les identifiants amont réels reste côté serveur.

   Mode invité (/invite) et dashboard admin (/admin) : secrets uniquement
   via variables d'environnement CARTEL_*, sessions hashées, limites et
   statistiques persistées dans un fichier JSON atomique. Sans configuration
   complète, ces surfaces restent fermées et le mode propriétaire inchangé. */
const http = require('http');
const https = require('https');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const zlib = require('zlib');
const { URL } = require('url');

const ROOT = __dirname;
const PUBLIC_DIR = path.join(ROOT, 'public');
const PORT = Number(process.env.PORT || 3000);
const APP_VERSION = '2.4.0';
const NO_CACHE_HEADERS = {
  'Cache-Control': 'no-store, no-cache, must-revalidate, max-age=0, proxy-revalidate',
  Pragma: 'no-cache',
  Expires: '0',
  'CDN-Cache-Control': 'no-store',
  'Cloudflare-CDN-Cache-Control': 'no-store',
  'Surrogate-Control': 'no-store',
};

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8',
  '.txt': 'text/plain; charset=utf-8',
};

// CSP : le navigateur ne peut appeler que cette origine, sans exception.
const CSP = [
  "default-src 'self'",
  "script-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "media-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "worker-src 'none'",
  "frame-src 'none'",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'none'",
].join('; ');

function securityHeaders() {
  return Object.assign({}, NO_CACHE_HEADERS, {
    'Content-Security-Policy': CSP,
    'X-Content-Type-Options': 'nosniff',
    'X-Frame-Options': 'DENY',
    'Referrer-Policy': 'no-referrer',
    'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=()',
    'Cross-Origin-Opener-Policy': 'same-origin',
    'Cross-Origin-Resource-Policy': 'same-origin',
  });
}

function send(res, code, body, type, extra) {
  if (res.headersSent || res.writableEnded) return;
  res.writeHead(code, Object.assign({}, securityHeaders(), {
    'Content-Type': type,
    'Content-Length': Buffer.byteLength(body),
  }, extra || {}));
  res.end(body);
}

function sendJsonError(res, code, message, errCode, extra) {
  send(res, code, JSON.stringify({ error: { message, code: errCode } }),
    'application/json; charset=utf-8',
    extra || {});
}

/* ---------------- Catalogue neutre et mapping serveur ----------------
   Les identifiants amont réels, les domaines et les marques ne vivent que
   dans ce fichier serveur, jamais servi au navigateur. Le navigateur ne
   reçoit que des identifiants publics « cartel/… » et des libellés neutres.
   Liste Standard vérifiée le 2026-12-24 (repli si l'amont est indisponible
   après authentification) ; prix USD par million de tokens [entrée, sortie]. */
const BRAND_WORDS = ['inferway', 'rev9', 'sybil', '9key'];
const STANDARD_CATALOG = [
  ['inferway/qwen3.8-max', 'qwen', '1M', 1, 1, 2.00, 6.00],
  ['qwen/qwen4-35b-a3b', 'qwen', '262K', 1, 1, 0.15, 0.60],
  ['qwen/qwen4-35b-a3b-uncensored', 'qwen', '262K', 1, 0, 0.15, 0.60],
  ['claude/claude-fable-5', 'claude', '1M', 1, 1, 10.00, 50.00],
  ['claude/claude-opus-4.8', 'claude', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-sonnet-5', 'claude', '1M', 1, 1, 3.00, 15.00],
  ['claude/claude-opus-4.7', 'claude', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-opus-4.6', 'claude', '1M', 1, 1, 5.00, 25.00],
  ['claude/claude-sonnet-4.6', 'claude', '1M', 1, 1, 3.00, 15.00],
  ['deepseek/deepseek-v4-pro', 'deepseek', '1M', 0, 1, 0.435, 0.87],
  ['deepseek/deepseek-v4.1-flash', 'deepseek', '1M', 1, 1, 0.14, 0.28],
  ['deepseek/deepseek-v4-flash', 'deepseek', '1M', 0, 0, 0.14, 0.28],
  ['muse/muse-spark-1.1', 'muse', '1M', 1, 1, 1.25, 4.25],
  ['minimax/minimax-m3', 'minimax', '1M', 1, 1, 0.30, 1.20],
  ['minimax/minimax-m2.7', 'minimax', '205K', 0, 1, 0.30, 1.20],
  ['kimi/kimi-k3', 'kimi', '1M', 1, 1, 3.00, 15.00],
  ['kimi/kimi-k2.7-code', 'kimi', '262K', 1, 1, 0.95, 4.00],
  ['openai/gpt-5.6-sol', 'openai', '1.05M', 1, 1, 5.00, 30.00],
  ['openai/gpt-5.6-terra', 'openai', '1.05M', 1, 1, 2.50, 15.00],
  ['openai/gpt-5.6-luna', 'openai', '1.05M', 1, 1, 1.00, 6.00],
  ['openai/gpt-5.5', 'openai', '1.05M', 1, 1, 5.00, 30.00],
  ['openai/gpt-5.4', 'openai', '1.05M', 1, 1, 2.50, 15.00],
  ['xiaomi/mimo-v2.5-pro', 'xiaomi', '1M', 0, 0, 0.435, 0.87],
  ['xiaomi/mimo-v2.5', 'xiaomi', '1M', 1, 0, 0.14, 0.28],
  ['z-ai/glm-5.2', 'z-ai', '1M', 0, 1, 1.40, 4.40],
  ['z-ai/glm-5.1', 'z-ai', '203K', 0, 1, 1.40, 4.40],
  ['z-ai/glm-5', 'z-ai', '203K', 0, 1, 1.00, 3.20],
  ['z-ai/glm-4.7', 'z-ai', '203K', 0, 1, 0.60, 2.20],
].map(([id, family, ctx, vision, reasoning, priceIn, priceOut]) => ({
  id, family, ctx, vision: !!vision, reasoning: !!reasoning, priceIn, priceOut,
  free: id === 'qwen/qwen4-35b-a3b' || id === 'qwen/qwen4-35b-a3b-uncensored',
}));
/* Génération d'image, documentation officielle relue le 2027-01-02.
   Standard : endpoint images documenté, modèles et tailles ci-dessous.
   Pro : endpoint images documenté, seuls les modèles annoncés Image
   dans le catalogue de la clé sont activés, aucun modèle codé en dur.
   Max : modèles image annoncés « coming soon », pas
   ouverts aux requêtes et aucun endpoint image documenté ; aucune capacité
   Max n'est donc activée tant que le catalogue live et la documentation
   ne l'annoncent pas. La détection live ci-dessous reste générique. */
const STANDARD_IMAGE_SIZES = ['1024x1024', '1024x768', '768x1024', '1280x720', '720x1280'];
const STANDARD_IMAGE_RATIOS = ['1:1', '3:2', '2:3', '3:4', '4:3', '4:5', '5:4', '9:16', '16:9', '21:9'];
const STANDARD_IMAGE_CATALOG = [
  { id: 'inferway/image-2.1-uncensored', family: 'cartel standard', ctx: '',
    vision: false, reasoning: false, priceIn: null, priceOut: null, free: false,
    imageGeneration: true, imageSizes: STANDARD_IMAGE_SIZES },
  ...['1k', '2k', '4k', '8k'].map((tier) => ({
    id: 'google/nano-banana-3-' + tier, family: 'google', ctx: '',
    vision: false, reasoning: false, priceIn: null, priceOut: null, free: false,
    imageGeneration: true, imageSizes: STANDARD_IMAGE_RATIOS,
  })),
];
const KNOWN_IMAGE_MODELS = {
  standard: new Map(STANDARD_IMAGE_CATALOG.map((m) => [m.id, m])),
  pro: new Map(),
  max: new Map(),
};
const STANDARD_BY_UPSTREAM_ID = new Map(
  [...STANDARD_CATALOG, ...STANDARD_IMAGE_CATALOG].map((m) => [m.id, m]));
// Mapping dynamique des modèles lus en direct (surtout Cartel Pro) :
// clé = accès + empreinte de la clé (jamais la clé) + identifiant public.
const modelMappingCache = new Map();
const MODEL_MAPPING_TTL_MS = 30 * 60 * 1000;

function containsBrand(value) {
  const text = String(value || '').toLowerCase();
  return BRAND_WORDS.some((word) => text.includes(word));
}
function modelSlug(upstreamId) {
  const tail = String(upstreamId || '').split('/').filter(Boolean).pop() || 'modele';
  const slug = tail.toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 80);
  return slug || 'modele';
}
function publicModelIds(upstreamIds) {
  const bases = new Map();
  for (const id of upstreamIds) {
    const base = 'cartel/' + modelSlug(id);
    if (!bases.has(base)) bases.set(base, new Set());
    bases.get(base).add(id);
  }
  const result = new Map();
  for (const id of upstreamIds) {
    const base = 'cartel/' + modelSlug(id);
    if (bases.get(base).size <= 1) {
      result.set(id, base);
    } else {
      const suffix = crypto.createHash('sha256').update(id).digest('hex').slice(0, 6);
      result.set(id, base + '-' + suffix);
    }
  }
  return result;
}
function publicModelId(upstreamId) {
  return publicModelIds([upstreamId]).get(upstreamId);
}
const STANDARD_BY_PUBLIC_ID = new Map(
  [...publicModelIds([...STANDARD_CATALOG, ...STANDARD_IMAGE_CATALOG]
    .map((m) => m.id)).entries()]
    .map(([upstreamId, publicId]) => [publicId, upstreamId]));
/* Catalogue Cartel Max vérifié le 2026-12-26 sur la documentation publique
   du service : 105 modèles texte gratuits pendant la période de lancement
   (facturation à partir du 1er janvier 2027, limites gratuites numériques
   non publiées). Identifiants amont exacts et contextes, côté serveur
   uniquement ; repli si l'amont est indisponible après authentification.
   Les 3 modèles image/vidéo « coming soon » ne sont pas inclus. */
const MAX_CATALOG_RAW = [
  ['Qwen/Qwen3-8B', '40K'],
  ['zai-org/GLM-5.3-Flash', '256K'],
  ['deepseek-ai/DeepSeek-V4.1-Flash-1214', '256K'],
  ['MiniMaxAI/MiniMax-M3.1-Flash', '512K'],
  ['nvidia/NVIDIA-Nemotron-3.5-Super-VL-120B-A12B-BF16', '1M'],
  ['deepseek-ai/DeepSeek-V4-Flash', '256K'],
  ['XiaomiMiMo/MiMo-V2.6-Flash-RL', '512K'],
  ['nvidia/NVIDIA-Nemotron-3.5-Lightning-30B-A3B-BF16', '256K'],
  ['Qwen/Qwen3.8-27B-FP8', '256K'],
  ['google/gemma-4-26B-A4B-it', '256K'],
  ['Qwen/Qwen3.6-35B-A3B-FP8', '256K'],
  ['google/gemma-4-31B-it', '256K'],
  ['mistralai/Mistral-Nemo-Instruct-2407', '128K'],
  ['openai/gpt-oss-120b', '128K'],
  ['openai/gpt-oss-20b', '128K'],
  ['RecursiveSI/flint', '128K'],
  ['nvidia/Nemotron-3-Nano-Omni-30B-A3B-Reasoning-FP8', '256K'],
  ['CohereLabs/North-Mini-Code-1.0-fp8', '488K'],
  ['Qwen/Qwen3.5-9B', '256K'],
  ['mrfakename/GLM-5.3-Flash-abliterated', '256K'],
  ['mrfakename/DeepSeek-V4.1-Flash-1017-abliterated', '256K'],
  ['Qwen/Qwen3-30B-A3B-Instruct-2507-FP8', '256K'],
  ['Qwen/Qwen3.6-27B-FP8', '256K'],
  ['Qwen/Qwen3-32B-FP8', '40K'],
  ['Qwen/Qwen3-Coder-Next-FP8', '256K'],
  ['meta-models/Muse-Glimmer-30B', '128K'],
  ['grafanalabs/o11y-1-flash-fp8', '256K'],
  ['sybil/north-alpha-1', '256K'],
  ['RecursiveSI/flint-v1.1', '128K'],
  ['zai-org/GLM-4.7-Flash', '198K'],
  ['Qwen/Qwen3-Coder-30B-A3B-Instruct', '256K'],
  ['openai/gpt-oss-safeguard-20b', '128K'],
  ['nvidia/NVIDIA-Nemotron-3-Nano-30B-A3B-BF16', '256K'],
  ['Qwen/Qwen3-Next-80B-A3B-Instruct-FP8', '256K'],
  ['Qwen/Qwen3-14B', '40K'],
  ['ibm-granite/granite-4.2-8b', '128K'],
  ['Sao10K/L3-8B-Lunaris-v1', '8K'],
  ['microsoft/phi-4', '16K'],
  ['nvidia/Nemotron-Labs-Cascade-3-30B-A3B', '256K'],
  ['Qwen/Qwen2.5-Coder-32B-Instruct', '32K'],
  ['HuggingFaceSwarms/SmolSwarm-9B', '256K'],
  ['Nanbeige/Nanbeige4.3-3B', '256K'],
  ['Qwen/Qwen3-Next-80B-A3B-Thinking-FP8', '256K'],
  ['meta-models/Muse-Glimmer-1.5-30B', '128K'],
  ['Qwen/Qwen3-VL-30B-A3B-Instruct-FP8', '256K'],
  ['Qwen/Qwen3-VL-8B-Instruct', '256K'],
  ['RadixArk/DaisyRose-27B', '256K'],
  ['ByteDance-Seed/UI-TARS-1.5-7B', '125K'],
  ['Qwen/Qwen3.5-4B', '256K'],
  ['google/gemma-4-E4B-it', '128K'],
  ['google/gemma-4-E2B-it', '128K'],
  ['Qwen/Qwen3.5-2B', '256K'],
  ['PaddlePaddle/PaddleOCR-VL-1.8', '128K'],
  ['Qwen/Qwen3-VL-32B-Instruct-FP8', '128K'],
  ['zai-org/GLM-4.6V-Flash', '128K'],
  ['ServiceNow-AI/Apriel-Agent-26B-A4B-Preview', '256K'],
  ['nvidia/NVIDIA-Nemotron-3.5-Bolt-E4B-BF16', '64K'],
  ['Qwen/Qwen2.5-Coder-7B-Instruct', '32K'],
  ['Qwen/Qwen3-VL-2B-Instruct', '128K'],
  ['ibm-granite/granite-4.2-3b', '128K'],
  ['dphn/Dolphin-Mistral-24B-Venice-Edition', '128K'],
  ['dots-studio/dots.ocr', '128K'],
  ['microsoft/Phi-4-mini-instruct', '128K'],
  ['DavidAU/Qwen3.6-27B-Fable-Fusion-711-Uncensored-Heretic-NM-DAU-MTP', '256K'],
  ['ornith-ai/Ornith-1.5-9B', '256K'],
  ['Qwen/Qwen2.5-7B-Instruct', '32K'],
  ['ornith-ai/Ornith-1.5-35B-A3B', '256K'],
  ['openbmb/MiniCPM5-2B', '128K'],
  ['Qwen/Qwen3-30B-A3B', '40K'],
  ['deepseek-ai/DeepSeek-R1-Distill-Qwen-7B', '128K'],
  ['PaddlePaddle/PaddleOCR-VL-1.6', '128K'],
  ['Qwen/Qwen3-4B', '40K'],
  ['Qwen/Qwen3-4B-Instruct-2507', '128K'],
  ['Qwen/Qwen2.5-0.5B-Instruct', '32K'],
  ['Qwen/Qwen2.5-Coder-14B-Instruct', '32K'],
  ['huihui-ai/Huihui-Ornith-1.5-35B-A3B-abliterated', '256K'],
  ['PaddlePaddle/PaddleOCR-VL', '128K'],
  ['Qwen/QwQ-32B', '40K'],
  ['XHToken/Spark-X2.6-4B', '256K'],
  ['Qwen/Qwen3-0.6B', '40K'],
  ['XiaomiMiMo/MiMo-V2.6-Distill-Qwen-9B', '256K'],
  ['DavidAU/Qwen3.5-9B-The-Defiant-Fable-Uncensored-Heretic-NEO-IMATRIX-MAX-MTP', '256K'],
  ['empero-ai/Qwen3.8-4B-Distill', '256K'],
  ['allenai/DR-Tulu2-4B', '256K'],
  ['openbmb/MiniCPM5-1B', '128K'],
  ['zai-org/GLM-4.5-Air-FP8', '64K'],
  ['google/gemma-4-12B-it', '256K'],
  ['nvidia/NVIDIA-Nemotron-3.5-Bolt-E2B-BF16', '128K'],
  ['internlm/Sage-Evolve-35B', '256K'],
  ['empero-ai/Qwen3.8-9B-Distill', '256K'],
  ['Qwen/Qwen2.5-72B-Instruct', '32K'],
  ['Qwen/Qwen2.5-VL-7B-Instruct', '125K'],
  ['IFM/K2-Horizon-7B', '128K'],
  ['Qwen/Qwen2.5-32B-Instruct', '32K'],
  ['deepseek-ai/DeepSeek-R1-Distill-Qwen-1.5B', '128K'],
  ['Qwen/Qwen2.5-3B-Instruct', '32K'],
  ['ornith-ai/Ornith-1.0-9B', '256K'],
  ['deepseek-ai/DeepSeek-R1-Distill-Llama-8B', '128K'],
  ['meta-llama/Llama-3.2-3B-Instruct', '128K'],
  ['ibm-granite/granite-4.0-1b', '128K'],
  ['google/gemma-3-12b-it', '128K'],
  ['empero-ai/Qwythos-9B-Claude-Mythos-5-1M', '256K'],
  ['mistralai/Mistral-7B-Instruct-v0.2', '32K'],
  ['meta-llama/Llama-3.1-8B-Instruct', '128K'],
  ['third-intelligence/edama-petit-0.1-31b-a3b', '256K'],
];
const MAX_CATALOG = MAX_CATALOG_RAW.map(([id, ctx]) => ({
  id,
  family: containsBrand(id.split('/')[0]) ? 'cartel max' : id.split('/')[0].toLowerCase(),
  ctx,
  vision: /(?:-VL-|-VL$|OCR|Omni|UI-TARS|Super-VL)/i.test(id) ? true : null,
  reasoning: /(?:Thinking|R1-Distill|QwQ|Reasoning)/i.test(id) ? true : null,
  priceIn: 0,
  priceOut: 0,
  free: true,
}));
const MAX_BY_UPSTREAM_ID = new Map(MAX_CATALOG.map((m) => [m.id, m]));
const REMOVED_MAX_MODEL_IDS = new Set([
  'deepseek-ai/DeepSeek-V4-Flash-0731',
  'Qwen/Qwen3.5-35B-A3B-FP8',
  'Qwen/Qwen3.5-27B-FP8',
]);
const MAX_BY_PUBLIC_ID = new Map(
  [...publicModelIds(MAX_CATALOG.map((m) => m.id)).entries()]
    .map(([upstreamId, publicId]) => [publicId, upstreamId]));
// Modèle Max par défaut : raisonnement + code, contexte 256K, servi en
// direct au moment de la vérification.
const DEFAULT_MAX_MODEL = 'zai-org/GLM-5.3-Flash';

function cleanFamily(value, upstreamId, access) {
  const raw = String(value || '').trim().toLowerCase();
  if (raw && !containsBrand(raw) && /^[a-z0-9][a-z0-9._-]{0,40}$/.test(raw)) return raw;
  const head = String(upstreamId || '').split('/')[0].toLowerCase();
  if (head && head !== String(upstreamId).toLowerCase() && !containsBrand(head) &&
      /^[a-z0-9][a-z0-9._-]{0,40}$/.test(head)) return head;
  return accessLabel(access);
}
function accessLabel(access) {
  if (access === 'pro') return 'Cartel Pro';
  if (access === 'max') return 'Cartel Max';
  return 'Cartel Standard';
}
function numOrNull(value) {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '' && Number.isFinite(Number(value))) {
    return Number(value);
  }
  return null;
}
function pickNum(obj, keys) {
  if (!obj || typeof obj !== 'object') return null;
  for (const key of keys) {
    const value = numOrNull(obj[key]);
    if (value != null) return value;
  }
  return null;
}
function fmtCtx(value) {
  const n = numOrNull(value);
  if (n == null) return typeof value === 'string' && value.length <= 12 ? value : '';
  if (n >= 1e6) return (Math.round(n / 1e5) / 10).toString().replace('.', ',') + 'M';
  if (n >= 1e3) return Math.round(n / 1e3) + 'K';
  return String(n);
}
function cleanImageSizes(value) {
  if (!Array.isArray(value)) return [];
  return [...new Set(value.map((x) => String(x || '').trim())
    .filter((x) => /^(?:\d{2,5}x\d{2,5}|\d{1,2}:\d{1,2})$/.test(x)))].slice(0, 24);
}
function imageCapability(raw, access, upstreamId) {
  const known = KNOWN_IMAGE_MODELS[access] &&
    KNOWN_IMAGE_MODELS[access].get(upstreamId);
  if (known) return { imageGeneration: true, imageSizes: known.imageSizes.slice() };
  const source = raw && typeof raw === 'object' ? raw : {};
  const lists = [];
  const pushList = (value) => { if (Array.isArray(value)) lists.push(value.map(String)); };
  pushList(source.capabilities);
  pushList(source.features);
  pushList(source.tags);
  pushList(source.output_modalities);
  pushList(source.modalities);
  if (source.architecture && typeof source.architecture === 'object') {
    pushList(source.architecture.output_modalities);
    pushList(source.architecture.modalities);
  }
  const words = lists.flat().map((x) => x.toLowerCase());
  const typeText = [source.type, source.category, source.kind, source.task,
    source.modality, source.output_modality]
    .filter((x) => typeof x === 'string').join(' ').toLowerCase();
  let detected = null;
  if (source.image_generation === true || source.supports_image_generation === true ||
      source.imageGeneration === true || source.generates_images === true ||
      words.some((x) => x === 'image' ||
        /image[_ -]?(generation|output)|text[_ -]?to[_ -]?image|generate[_ -]?image/.test(x)) ||
      typeText.split(/\s+/).includes('image') ||
      /(?:image[_ -]?(generation|output)|text[_ -]?to[_ -]?image)/.test(typeText)) {
    detected = true;
  } else if (source.image_generation === false ||
      source.supports_image_generation === false ||
      source.imageGeneration === false) {
    detected = false;
  } else if (Array.isArray(source.output_modalities) ||
      (source.architecture && Array.isArray(source.architecture.output_modalities))) {
    detected = words.some((x) => x === 'image');
  }
  const sizes = cleanImageSizes(source.image_sizes || source.supported_sizes ||
    source.sizes || source.aspect_ratios || source.image_aspect_ratios ||
    (source.image && typeof source.image === 'object'
      ? (source.image.sizes || source.image.aspect_ratios) : null));
  return { imageGeneration: detected, imageSizes: sizes };
}
function publicModelSummary(raw, access, publicId) {
  const upstreamId = typeof raw === 'string' ? raw : String((raw && raw.id) || '');
  const known = access === 'standard' ? STANDARD_BY_UPSTREAM_ID.get(upstreamId)
    : (access === 'max' ? MAX_BY_UPSTREAM_ID.get(upstreamId) : null);
  const source = raw && typeof raw === 'object' ? raw : {};
  const pricing = source.pricing && typeof source.pricing === 'object' ? source.pricing : {};
  const priceIn = pickNum(source, ['price_in_per_million', 'input_price_per_million',
      'prompt_price_per_million', 'priceInPerMillion', 'inputPricePerMillion'])
    ?? pickNum(pricing, ['input_per_million', 'prompt_per_million', 'in_per_million'])
    ?? (known ? known.priceIn : null);
  const priceOut = pickNum(source, ['price_out_per_million', 'output_price_per_million',
      'completion_price_per_million', 'priceOutPerMillion', 'outputPricePerMillion'])
    ?? pickNum(pricing, ['output_per_million', 'completion_per_million', 'out_per_million'])
    ?? (known ? known.priceOut : null);
  const modalities = Array.isArray(source.input_modalities) ? source.input_modalities
    : (source.architecture && Array.isArray(source.architecture.input_modalities)
      ? source.architecture.input_modalities
      : (Array.isArray(source.modalities) ? source.modalities : null));
  let vision = known ? known.vision : null;
  if (source.vision === true || source.supports_vision === true) vision = true;
  else if (modalities) vision = modalities.some((x) => /image|vision/i.test(String(x)));
  const caps = Array.isArray(source.capabilities) ? source.capabilities.map(String) : null;
  let reasoning = known ? known.reasoning : null;
  if (source.reasoning === true || source.supports_reasoning === true) reasoning = true;
  else if (caps) reasoning = caps.some((x) => /reason/i.test(x));
  const ctxRaw = source.context_length ?? source.context_window ??
    source.max_context_tokens ?? source.max_context ?? source.ctx ?? source.context;
  const imageCap = imageCapability(raw, access, upstreamId);
  const id = publicId || publicModelId(upstreamId);
  return {
    id,
    label: id.slice('cartel/'.length),
    family: known ? known.family : cleanFamily(source.owned_by, upstreamId, access),
    ctx: fmtCtx(ctxRaw) || (known ? known.ctx : ''),
    vision,
    reasoning,
    imageGeneration: imageCap.imageGeneration,
    imageSizes: imageCap.imageSizes,
    files: imageCap.imageGeneration !== true,
    priceIn,
    priceOut,
    free: source.free === true || (known ? known.free : false) ||
      (priceIn === 0 && priceOut === 0),
    logo: modelLogoKey(raw, upstreamId,
      known ? known.family : cleanFamily(source.owned_by, upstreamId, access)),
  };
}
/* Logo par famille auteur du modèle (v17.1) : seule une clé de logo
   neutre part vers le navigateur, jamais l'identifiant amont. Le client
   contient les tracés intégrés localement, aucun appel externe. */
function modelLogoKey(raw, upstreamId, family) {
  const text = (String(family || '') + ' ' + String(upstreamId || '')).toLowerCase();
  const rules = [
    [/claude/, 'claude'], [/anthropic/, 'anthropic'],
    [/nano-banana|gemini/, 'gemini'], [/gemma|google/, 'google'],
    [/gpt|chatgpt|openai|\bo[134]\b/, 'openai'],
    [/llama|meta|muse/, 'meta'], [/qwen|qwq/, 'qwen'],
    [/deepseek/, 'deepseek'],
    [/mistral|mixtral|codestral|devstral|magistral|ministral/, 'mistral'],
    [/grok|xai|x-ai/, 'xai'], [/kimi|moonshot/, 'kimi'],
    [/glm|z-ai|zai-org|zdotai/, 'glm'],
    [/cohere|command|north-mini|coherelabs/, 'cohere'],
    [/nvidia|nemotron/, 'nvidia'], [/microsoft|phi-/, 'microsoft'],
    [/flux|black-forest/, 'flux'], [/perplexity|sonar/, 'perplexity'],
    [/minimax/, 'minimax'], [/xiaomi|mimo/, 'xiaomi'],
    [/ibm|granite/, 'ibm'], [/bytedance|seed|ui-tars/, 'bytedance'],
    [/paddle|ocr-vl/, 'paddle'], [/stability|stable-diffusion|sdxl/, 'stability'],
    [/allenai|olmo|tulu/, 'allen'], [/internlm/, 'internlm'],
    [/openbmb|minicpm/, 'openbmb'], [/nanbeige/, 'nanbeige'],
    [/ornith/, 'ornith'], [/venice|dolphin/, 'venice'],
    [/recursive|flint/, 'recursive'], [/radix/, 'radix'],
    [/dots/, 'dots'], [/sao10k|lunaris/, 'sao'],
    [/huihui/, 'huihui'], [/davidau/, 'davidau'],
    [/empero/, 'empero'], [/edama|third-intelligence/, 'edama'],
    [/servicenow|apriel/, 'servicenow'], [/huggingface/, 'huggingface'],
    [/\bifm\b|k2-horizon/, 'ifm'],
  ];
  for (const [pattern, key] of rules) if (pattern.test(text)) return key;
  return null;
}
function guestModelSummary(raw, access, publicId) {
  const summary = publicModelSummary(raw, access, publicId);
  delete summary.family;
  delete summary.priceIn;
  delete summary.priceOut;
  return summary;
}
function keyFingerprint(key) {
  return crypto.createHash('sha256').update(String(key || '')).digest('hex').slice(0, 16);
}
function rememberModelMappings(access, key, upstreamIds) {
  const ids = publicModelIds(upstreamIds);
  const now = Date.now();
  for (const [upstreamId, publicId] of ids) {
    modelMappingCache.set(access + ':' + keyFingerprint(key) + ':' + publicId,
      { upstreamId, expiresAt: now + MODEL_MAPPING_TTL_MS });
  }
  if (modelMappingCache.size > 5000) {
    for (const [cacheKey, entry] of modelMappingCache) {
      if (entry.expiresAt <= now) modelMappingCache.delete(cacheKey);
    }
  }
  return ids;
}
function resolvePublicModel(access, key, publicId) {
  const id = String(publicId || '');
  if (access === 'standard' && STANDARD_BY_PUBLIC_ID.has(id)) {
    return STANDARD_BY_PUBLIC_ID.get(id);
  }
  if (access === 'max' && MAX_BY_PUBLIC_ID.has(id)) {
    return MAX_BY_PUBLIC_ID.get(id);
  }
  const entry = modelMappingCache.get(access + ':' + keyFingerprint(key) + ':' + id);
  if (entry && entry.expiresAt > Date.now()) return entry.upstreamId;
  return null;
}
function scrubPublicText(text, key) {
  let out = String(text == null ? '' : text);
  if (key) out = out.split(key).join('[clé masquée]');
  out = out.replace(/https?:\/\/[^\s"')]*(?:inferway\.ai|rev9\.top|sybil\.com|9key\.cc)[^\s"')]*/gi, 'Cartel AI');
  out = out.replace(/\b(?:inferway|rev9|sybil|9key)\b/gi, 'Cartel AI');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [clé masquée]');
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{4,}|mgw_[A-Za-z0-9_-]{4,})/g, '[clé masquée]');
  return out;
}
function neutralUpstreamError(status, access) {
  if (status === 400) return [400, 'Demande refusée. Choisis un autre modèle.', 'upstream_bad_request'];
  if (status === 401) return [401, 'Accès refusé. Vérifie les réglages.', 'upstream_unauthorized'];
  if (status === 402) return [402, 'Crédit insuffisant. Choisis un autre modèle.', 'upstream_payment_required'];
  if (status === 403) return [403, 'Modèle indisponible. Choisis un autre modèle.', 'upstream_forbidden'];
  if (status === 404) return [404, 'Modèle introuvable. Choisis un autre modèle.', 'upstream_not_found'];
  if (status === 408) return [504, 'Délai dépassé côté service. Réessaie, ou choisis un modèle plus rapide.', 'upstream_timeout'];
  if (status === 413) return [413, 'Requête trop volumineuse. Raccourcis la conversation ou l’image puis réessaie.', 'upstream_too_large'];
  if (status === 429) return [429, access === 'max'
    ? 'Limite gratuite ou surcharge temporaire atteinte sur Cartel Max. Attends un peu puis réessaie, ou change de modèle.'
    : 'Limite atteinte pour le moment. Attends un peu puis réessaie, ou change de modèle.', 'upstream_rate_limited'];
  if (status === 500) return [502, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 503) return [503, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 502) return [502, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 504) return [504, 'Délai dépassé côté service. Réessaie, ou choisis un modèle plus rapide.', 'upstream_timeout'];
  return [502, 'Service indisponible pour le moment. Réessaie dans un moment ou change de modèle.', 'upstream_error'];
}
// Dernier échec Cartel Pro, diagnostic admin uniquement : statut et code
// neutre, jamais la clé, le contenu du message ni la réponse amont brute.
let lastProFailure = null;
function noteProFailure(status, scope) {
  const code = Number(status) || 502;
  lastProFailure = {
    status: code,
    code: neutralUpstreamError(code, 'pro')[2],
    scope: scope === 'guest' ? 'guest' : (scope === 'models' ? 'models' : 'owner'),
    at: Date.now(),
  };
}
function clearProFailure() { lastProFailure = null; }
function messagesHaveImage(messages) {
  return Array.isArray(messages) && messages.some((message) =>
    message && Array.isArray(message.content) &&
    message.content.some((part) => part && part.type === 'image_url'));
}
function retryAfterHeader(value) {
  const seconds = Math.floor(Number(value));
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return String(Math.min(seconds, 3600));
}
function sendNeutralUpstreamError(res, status, retryAfter, access) {
  const [code, message, errCode] = neutralUpstreamError(status, access);
  const retry = retryAfterHeader(retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, code, message, errCode,
    retry ? { 'Retry-After': retry } : {});
}
// Nettoie les métadonnées d'une réponse amont avant relais : identifiant
// public, aucun champ fournisseur, aucune erreur amont brute. Le contenu
// de la réponse du modèle (delta/message) n'est pas modifié.
function sanitizeUpstreamPayload(payload, publicId, key) {
  if (!payload || typeof payload !== 'object') return payload;
  const clean = Array.isArray(payload) ? [] : {};
  for (const [field, value] of Object.entries(payload)) {
    if (['provider', 'owned_by', 'system_fingerprint', 'upstream'].includes(field)) continue;
    if (field === 'model' && typeof value === 'string') {
      clean.model = publicId || publicModelId(value);
    } else if (field === 'error' && value && typeof value === 'object') {
      clean.error = {
        message: scrubPublicText(value.message || 'Service indisponible.', key).slice(0, 300),
        code: 'upstream_error',
      };
    } else if (Array.isArray(value)) {
      clean[field] = value.map((item) =>
        item && typeof item === 'object' ? sanitizeUpstreamPayload(item, publicId, key) : item);
    } else if (value && typeof value === 'object' &&
        !['delta', 'message', 'usage'].includes(field)) {
      clean[field] = sanitizeUpstreamPayload(value, publicId, key);
    } else {
      clean[field] = value;
    }
  }
  return clean;
}
// Relais nettoyé d'une réponse amont 2xx (streaming SSE ou JSON), avec
// lecture des payloads pour l'appelant (usage invité) avant envoi.
function relayUpstreamResponse(req, res, upstreamRes, options) {
  const opts = options || {};
  const upType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
  if (upType.includes('text/event-stream')) {
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    }));
    let pending = '';
    const decoder = new TextDecoder();
    const emitLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        if (trimmed) res.write(scrubPublicText(line, opts.key) + '\n');
        return;
      }
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') { res.write('data: [DONE]\n\n'); return; }
      try {
        const parsed = JSON.parse(data);
        if (opts.onPayload) opts.onPayload(parsed);
        const clean = sanitizeUpstreamPayload(parsed, opts.publicId, opts.key);
        res.write('data: ' + JSON.stringify(clean) + '\n\n');
      } catch {
        res.write('data: ' + scrubPublicText(data, opts.key) + '\n\n');
      }
    };
    upstreamRes.on('data', (chunk) => {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) emitLine(line);
    });
    upstreamRes.on('end', () => {
      pending += decoder.decode();
      if (pending.trim()) emitLine(pending);
      if (opts.onEnd) opts.onEnd();
      if (!res.destroyed && !res.writableEnded) res.end();
    });
    upstreamRes.on('error', () => {
      if (opts.onError) opts.onError();
      res.destroy();
    });
    return;
  }
  const chunks = [];
  let size = 0;
  upstreamRes.on('data', (chunk) => {
    size += chunk.length;
    if (size <= 4 * 1024 * 1024) chunks.push(chunk);
  });
  upstreamRes.on('end', () => {
    const rawText = Buffer.concat(chunks).toString('utf8');
    let text = rawText;
    try {
      const parsed = JSON.parse(rawText);
      if (opts.onPayload) opts.onPayload(parsed);
      text = JSON.stringify(sanitizeUpstreamPayload(parsed, opts.publicId, opts.key));
    } catch {
      text = scrubPublicText(rawText, opts.key);
    }
    if (opts.onEnd) opts.onEnd();
    send(res, 200, text,
      upType.includes('application/json')
        ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
  });
  upstreamRes.on('error', () => {
    if (opts.onError) opts.onError();
    if (!res.headersSent) sendNeutralUpstreamError(res, 502);
  });
}

/* ---------------- Proxy propriétaire (strictement limité) ---------------- */
// Endpoints amont fixes, jamais construits depuis l'entrée utilisateur :
// voir upstreamUrl() plus bas, seul endroit qui connaît les domaines.
const PROXY_MAX_BODY = 2 * 1024 * 1024; // aligné sur la limite documentée : 2 Mo
const PROXY_MAX_MESSAGES = 256;         // limite documentée
const PROXY_RATE_LIMIT = 120;           // aligné sur la limite documentée : 120 req/min
const PROXY_RATE_WINDOW_MS = 60 * 1000;
const rateBuckets = new Map(); // ip -> { windowStart, count }

function clientIp(req) {
  const xff = req.headers['x-forwarded-for'];
  if (typeof xff === 'string' && xff.trim()) {
    const first = xff.split(',')[0].trim();
    if (/^[0-9a-fA-F:.]{3,45}$/.test(first)) return first;
  }
  return (req.socket && req.socket.remoteAddress) || 'inconnu';
}

function rateLimited(req) {
  const now = Date.now();
  const ip = clientIp(req);
  let bucket = rateBuckets.get(ip);
  if (!bucket || now - bucket.windowStart >= PROXY_RATE_WINDOW_MS) {
    bucket = { windowStart: now, count: 0 };
    rateBuckets.set(ip, bucket);
  }
  bucket.count += 1;
  if (rateBuckets.size > 10000) { // borne mémoire, purge des fenêtres expirées
    for (const [k, v] of rateBuckets) {
      if (now - v.windowStart >= PROXY_RATE_WINDOW_MS) rateBuckets.delete(k);
    }
  }
  return bucket.count > PROXY_RATE_LIMIT;
}

// Même origine uniquement : Origin (envoyé par le navigateur en POST) ou,
// à défaut, Referer, doit désigner exactement un hôte légitime de la requête.
//
// Derrière le proxy Altare/Cloudflare, req.headers.host vu par Node peut
// être un hôte interne (nom de conteneur, port interne) différent de
// l'hôte public affiché dans le navigateur : comparer Origin au seul
// en-tête Host rejetait alors des requêtes légitimes même origine
// (« Origine refusée » en production, alors que les tests locaux, où
// Host correspond, passaient). On accepte donc aussi le premier
// X-Forwarded-Host comme candidat supplémentaire.
//
// Pourquoi ce n'est pas une faille : X-Forwarded-Host n'est accepté que
// comme candidat comparé à l'Origin du navigateur. Un navigateur ne peut
// pas forger son Origin : un site tiers qui envoie une requête cross-site
// présente son propre Origin, qui ne correspondra jamais à notre hôte
// public, même s'il forge X-Forwarded-Host. Et Sec-Fetch-Site cross-site
// ou same-site reste refusé dans tous les cas.
function firstForwardedValue(value) {
  if (typeof value !== 'string') return '';
  return value.split(',')[0].trim().toLowerCase();
}

function sameOrigin(req) {
  const site = req.headers['sec-fetch-site'];
  if (site && site !== 'same-origin' && site !== 'none') return false;
  const candidate = req.headers.origin || req.headers.referer;
  if (!candidate) return false;
  let parsed;
  try { parsed = new URL(candidate); } catch { return false; }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
  // Le protocole public annoncé par le proxy sert à normaliser les ports
  // par défaut (un X-Forwarded-Host « …:443 » doit correspondre à un
  // Origin https sans port). Il ne sert pas de veto : un proxy qui
  // annoncerait le protocole interne ne doit pas recasser les requêtes
  // légitimes, c'est l'hôte de l'Origin qui décide.
  const forwardedProto = firstForwardedValue(req.headers['x-forwarded-proto']);
  const scheme = (forwardedProto === 'http' || forwardedProto === 'https')
    ? forwardedProto : parsed.protocol.slice(0, -1);
  const normalizeHost = (value) => {
    let host = String(value || '').trim().toLowerCase();
    if (scheme === 'https' && host.endsWith(':443')) host = host.slice(0, -4);
    if (scheme === 'http' && host.endsWith(':80')) host = host.slice(0, -3);
    return host;
  };
  const legitimateHosts = new Set();
  const directHost = normalizeHost(req.headers.host);
  if (directHost) legitimateHosts.add(directHost);
  const forwardedHost = firstForwardedValue(req.headers['x-forwarded-host']);
  // Hôte simple uniquement : nom ou IP, port optionnel, aucun caractère
  // permettant d'injecter un chemin, un userinfo ou un second hôte.
  if (/^[a-z0-9._-]+(:\d{1,5})?$/.test(forwardedHost) ||
      /^\[[0-9a-f:]+\](:\d{1,5})?$/.test(forwardedHost)) {
    legitimateHosts.add(normalizeHost(forwardedHost));
  }
  if (!legitimateHosts.size) return false;
  return legitimateHosts.has(normalizeHost(parsed.host));
}

function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    let tooBig = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) { tooBig = true; chunks.length = 0; return; }
      if (!tooBig) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooBig) {
        const err = new Error('too-big');
        err.code = 'too-big';
        reject(err);
      } else resolve(Buffer.concat(chunks));
    });
    req.on('error', reject);
    req.on('aborted', () => reject(new Error('aborted')));
  });
}

function sanitizeOwnerPayload(payload, upstreamModel, access) {
  const messages = validateGuestMessages(payload.messages);
  if (!messages) return null;
  const clean = {
    model: upstreamModel,
    messages,
    stream: payload.stream !== false,
  };
  // Cartel Pro v19 : documentation relue le 2027-01-02. model, messages,
  // stream, temperature, max_tokens et stream_options.include_usage sont
  // documentés. top_p et reasoning_effort ne le sont pas : jamais envoyés.
  if (clean.stream) {
    clean.stream_options = { include_usage: true };
  }
  if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) {
    clean.temperature = Math.min(2, Math.max(0, payload.temperature));
  }
  if (Number.isInteger(payload.max_tokens) && payload.max_tokens > 0) {
    clean.max_tokens = Math.min(payload.max_tokens, 200000);
  }
  if (access !== 'pro' &&
      ['low', 'medium', 'high'].includes(payload.reasoning_effort)) {
    clean.reasoning_effort = payload.reasoning_effort;
  }
  return clean;
}

async function handleProxy(req, res, kind) {
  if (req.method !== 'POST') {
    req.resume();
    return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
  }
  if (!sameOrigin(req)) {
    req.resume();
    return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
  }
  if (rateLimited(req)) {
    req.resume();
    return sendJsonError(res, 429, 'Trop de requêtes, réessaie dans un moment.', 'rate_limited',
      { 'Retry-After': '60' });
  }
  const auth = req.headers.authorization || '';
  const match = /^Bearer[ \t]+([^\s]{8,512})$/.exec(auth);
  if (!match) {
    req.resume();
    return sendJsonError(res, 401, 'Clé API manquante ou mal formée.', 'missing_key');
  }
  const key = match[1];
  const ctype = String(req.headers['content-type'] || '').toLowerCase();
  if (!ctype.startsWith('application/json')) {
    req.resume();
    return sendJsonError(res, 400, 'Corps JSON requis.', 'bad_request');
  }
  let body;
  try {
    body = await readBody(req, PROXY_MAX_BODY);
  } catch (err) {
    if (err && err.code === 'too-big') {
      return sendJsonError(res, 413, 'Requête trop volumineuse (limite 2 Mo).', 'too_large');
    }
    return sendJsonError(res, 400, 'Requête illisible.', 'bad_request');
  }
  let payload;
  try { payload = JSON.parse(body.toString('utf8') || '{}'); } catch {
    return sendJsonError(res, 400, 'JSON invalide.', 'bad_request');
  }
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    return sendJsonError(res, 400, 'Requête invalide.', 'bad_request');
  }
  // Accès neutre uniquement ; absent = compatibilité ancien client (Pro).
  const access = payload.access == null ? 'pro' : payload.access;
  if (access !== 'standard' && access !== 'pro' && access !== 'max') {
    return sendJsonError(res, 400, 'Accès invalide.', 'bad_request');
  }

  if (kind === 'models') {
    let rawModels;
    try {
      rawModels = await fetchUpstreamModelsRaw(access, key);
    } catch (err) {
      const status = err && err.status ? err.status : 502;
      // Repli catalogue serveur (Standard ou Max) uniquement sur
      // indisponibilité amont, jamais sur clé refusée : un visiteur sans
      // clé valide ne reçoit pas le catalogue.
      const fallbackCatalog = access === 'standard' ? STANDARD_CATALOG
        : (access === 'max' ? MAX_CATALOG : null);
      if (fallbackCatalog && ![400, 401, 402, 403, 404, 429].includes(status)) {
        const ids = rememberModelMappings(access, key,
          fallbackCatalog.map((m) => m.id));
        return sendJson(res, 200, {
          data: fallbackCatalog.map((m) => publicModelSummary(m, access, ids.get(m.id))),
          source: 'fallback',
        });
      }
      return sendNeutralUpstreamError(res, status, err && err.retryAfter, access);
    }
    const upstreamIds = rawModels
      .map((m) => m && typeof m.id === 'string' ? m.id : '')
      .filter(Boolean);
    const ids = rememberModelMappings(access, key, upstreamIds);
    const seen = new Set();
    const data = [];
    for (const raw of rawModels) {
      if (!raw || typeof raw.id !== 'string' || seen.has(raw.id)) continue;
      seen.add(raw.id);
      data.push(publicModelSummary(raw, access, ids.get(raw.id)));
    }
    return sendJson(res, 200, { data, source: 'live' });
  }

  if (kind === 'image') {
    try {
      const resolved = await resolveOwnerImageModel(access, key, payload.model);
      const request = validateImageRequest(access, payload, resolved.summary);
      if (activeOwnerImages >= 5) {
        return sendJsonError(res, 429,
          'Trop de générations d’image en cours. Réessaie dans un moment.',
          'image_concurrency_limit', { 'Retry-After': '15' });
      }
      activeOwnerImages += 1;
      try {
        const result = await callImageUpstream(access, key,
          resolved.upstreamId, request.prompt, request.size, resolved.publicId);
        return sendJson(res, 200, result);
      } finally {
        activeOwnerImages = Math.max(0, activeOwnerImages - 1);
      }
    } catch (err) {
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'owner');
      return sendImageError(res, err, access, false);
    }
  }

  if (kind === 'project') {
    try {
      const request = validateProjectRequest(payload);
      const publicId = request.model;
      let upstreamModel = resolvePublicModel(access, key, publicId);
      let summary = null;
      if (!upstreamModel) {
        const rawModels = await fetchUpstreamModelsRaw(access, key);
        const ids = rememberModelMappings(access, key,
          rawModels.map((m) => m && typeof m.id === 'string' ? m.id : '').filter(Boolean));
        upstreamModel = resolvePublicModel(access, key, publicId);
        const raw = rawModels.find((m) => ids.get(m.id) === publicId);
        if (raw) summary = publicModelSummary(raw, access, publicId);
      } else {
        summary = publicModelSummary(upstreamModel, access, publicId);
      }
      if (!upstreamModel) {
        throw projectError(400,
          'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
          'unknown_model');
      }
      if (summary && summary.imageGeneration === true) {
        throw projectError(400,
          'Ce modèle génère des images. Choisis un modèle de discussion pour créer un projet.',
          'project_model_unsupported');
      }
      if (activeOwnerProjects >= 3) {
        throw projectError(429,
          'Trop de projets en cours. Réessaie dans un moment.',
          'project_concurrency_limit', '15');
      }
      activeOwnerProjects += 1;
      try {
        const result = await generateProject(access, key, upstreamModel, publicId, request);
        return sendJson(res, 200, result);
      } finally {
        activeOwnerProjects = Math.max(0, activeOwnerProjects - 1);
      }
    } catch (err) {
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'owner');
      return sendProjectError(res, err, access, false);
    }
  }

  // Chat : identifiant public résolu côté serveur, jamais relayé tel quel.
  if (typeof payload.model !== 'string' || !payload.model.trim() ||
      payload.model.length > 200 ||
      !Array.isArray(payload.messages) ||
      payload.messages.length < 1) {
    return sendJsonError(res, 400, 'Requête invalide : modèle et messages requis.', 'bad_request');
  }
  const publicId = payload.model.trim();
  let upstreamModel = resolvePublicModel(access, key, publicId);
  if (!upstreamModel) {
    // Conversation existante ou serveur redémarré : on reconstruit le
    // mapping depuis la liste du compte, avec la clé du propriétaire.
    try {
      const rawModels = await fetchUpstreamModelsRaw(access, key);
      rememberModelMappings(access, key,
        rawModels.map((m) => m && typeof m.id === 'string' ? m.id : '').filter(Boolean));
      upstreamModel = resolvePublicModel(access, key, publicId);
    } catch (err) {
      return sendNeutralUpstreamError(res, err && err.status ? err.status : 502,
        err && err.retryAfter, access);
    }
  }
  if (!upstreamModel) {
    return sendJsonError(res, 400,
      'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
      'unknown_model');
  }
  const cleanPayload = sanitizeOwnerPayload(payload, upstreamModel, access);
  if (!cleanPayload) {
    return sendJsonError(res, 400, 'Messages invalides ou trop volumineux.', 'bad_request');
  }
  let upstreamReq = null;
  const sendOwnerAttempt = (attemptPayload, strippedRetryDone, transientRetryDone) => {
    upstreamReq = requestUpstreamWithKey(access, 'chat', key, attemptPayload,
      (upstreamRes) => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          const retryAfter = upstreamRes.headers['retry-after'];
          upstreamRes.resume();
          upstreamRes.on('end', () => {
            // Retry unique avant génération : si un modèle Pro refuse
            // max_tokens en 400, on réessaie sans ce seul paramètre
            // optionnel. Aucun contenu n'a été reçu ni affiché.
            if (access === 'pro' && status === 400 && !strippedRetryDone &&
                Object.prototype.hasOwnProperty.call(attemptPayload, 'max_tokens') &&
                !res.destroyed) {
              const stripped = Object.assign({}, attemptPayload);
              delete stripped.max_tokens;
              sendOwnerAttempt(stripped, true, transientRetryDone);
              return;
            }
            // Retry unique documenté avant génération : erreurs
            // temporaires seulement, Retry-After court honoré.
            const retrySeconds = Number(retryAfterHeader(retryAfter) || 0);
            if (access === 'pro' && !transientRetryDone &&
                [429, 500, 502, 503, 504].includes(status) &&
                retrySeconds <= 2 && !res.destroyed) {
              setTimeout(() => sendOwnerAttempt(attemptPayload,
                strippedRetryDone, true), retrySeconds ? retrySeconds * 1000 : 300);
              return;
            }
            if (access === 'pro') noteProFailure(status, 'owner');
            sendNeutralUpstreamError(res, status, retryAfter, access);
          });
          upstreamRes.on('error', () => {
            if (access === 'pro') noteProFailure(502, 'owner');
            sendNeutralUpstreamError(res, 502, null, access);
          });
          return;
        }
        if (access === 'pro') clearProFailure();
        relayUpstreamResponse(req, res, upstreamRes, { key, publicId });
      });
    upstreamReq.on('error', (err) => {
      if (res.headersSent) { res.destroy(); return; }
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      if (access === 'pro') noteProFailure(status, 'owner');
      sendNeutralUpstreamError(res, status, null, access);
    });
  };
  sendOwnerAttempt(cleanPayload, false, false);
  req.on('aborted', () => { if (upstreamReq) upstreamReq.destroy(); });
  res.on('close', () => {
    if (!res.writableEnded && upstreamReq) upstreamReq.destroy();
  });
}


/* ---------------- Mode invité + dashboard admin ----------------
   Secrets uniquement via l'environnement du serveur. Ils ne sont jamais
   renvoyés, journalisés ni écrits dans le fichier de données. Le fichier
   JSON ne contient que réglages, hash du code invité, hash des sessions
   invité et compteurs d'usage. */
const ENV = {
  adminPassword: String(process.env.CARTEL_ADMIN_PASSWORD || '').trim(),
  sessionSecret: String(process.env.CARTEL_SESSION_SECRET || '').trim(),
  guestCode: String(process.env.CARTEL_GUEST_CODE || '').trim(),
  standardKey: String(process.env.CARTEL_STANDARD_API_KEY || '').trim(),
  proKey: String(process.env.CARTEL_PRO_API_KEY || '').trim(),
  maxKey: String(process.env.CARTEL_MAX_API_KEY || '').trim(),
};
const GUEST_CONFIGURED = Boolean(
  ENV.adminPassword && ENV.sessionSecret.length >= 32 &&
  ENV.guestCode && ENV.standardKey);
const ADMIN_CONFIGURED = GUEST_CONFIGURED;
const DATA_DIR = path.resolve(ROOT, process.env.CARTEL_DATA_DIR || 'data');
const DATA_FILE = path.join(DATA_DIR, 'cartel-admin.json');
const GUEST_COOKIE = 'cartel_guest';
const ADMIN_COOKIE = 'cartel_admin';
const DEFAULT_SETTINGS = {
  guestEnabled: true,
  sharedCodeEnabled: true,
  maxGuests: 10,
  dailyPerGuest: 30,
  dailyGlobal: 200,
  maxOutputTokens: 2048,
  maxConcurrent: 3,
  sessionDays: 30,
  allowedAccess: { standard: true, pro: false, max: false },
  // Listes séparées par accès (v15.2). allowedModels est l'ancien champ
  // commun Standard/Pro, conservé en miroir de la liste Standard pour la
  // compatibilité des données et des anciens clients.
  allowedModels: ['qwen/qwen4-35b-a3b-uncensored'],
  allowedModelsStandard: ['qwen/qwen4-35b-a3b-uncensored'],
  allowedModelsPro: [],
  allowedModelsMax: [DEFAULT_MAX_MODEL],
};
const DEFAULT_MESSAGE_QUOTA = 100;
const LEGACY_TOKENS_PER_MESSAGE = 1000;
let activeGenerations = 0;
const activeGuestGenerations = new Set(); // une génération à la fois par invité
// Limites numériques Pro non publiées et clé gratuite plafonnée par jour :
// plafonds prudents côté serveur, 20/min par personne et 100/min pour
// l'ensemble des invités Pro, pour protéger le quota partagé.
const proGuestRate = new Map(); // guestId -> timestamps
let proGlobalRate = [];
function proRateRetryAfter(guestId) {
  const now = Date.now();
  const windowStart = now - 60 * 1000;
  proGlobalRate = proGlobalRate.filter((t) => t > windowStart);
  const mine = (proGuestRate.get(guestId) || []).filter((t) => t > windowStart);
  proGuestRate.set(guestId, mine);
  if (mine.length >= 20) {
    return Math.max(1, Math.ceil((mine[0] + 60000 - now) / 1000));
  }
  if (proGlobalRate.length >= 100) {
    return Math.max(1, Math.ceil((proGlobalRate[0] + 60000 - now) / 1000));
  }
  mine.push(now);
  proGlobalRate.push(now);
  return 0;
}
const adminEventClients = new Set();
const guestEventClients = new Map(); // guestId -> Set<res>
let lastAdminStatsSignature = '';
let adminNotifyTimer = null;
const loginBuckets = new Map();

function clone(value) { return JSON.parse(JSON.stringify(value)); }
function todayKey() {
  return new Intl.DateTimeFormat('en-CA', {
    timeZone: 'Africa/Douala', year: 'numeric', month: '2-digit', day: '2-digit',
  }).format(new Date());
}
function intInRange(value, min, max, label) {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new Error(label + ' doit être un entier entre ' + min + ' et ' + max + '.');
  }
  return value;
}
function sanitizeSettings(input) {
  if (!input || typeof input !== 'object' || Array.isArray(input)) {
    throw new Error('Réglages invalides.');
  }
  const allowedKeys = new Set(Object.keys(DEFAULT_SETTINGS));
  for (const key of Object.keys(input)) {
    if (!allowedKeys.has(key)) throw new Error('Réglage inconnu : ' + key + '.');
  }
  const merged = Object.assign(clone(DEFAULT_SETTINGS), clone(input));
  if (typeof merged.guestEnabled !== 'boolean') {
    throw new Error('L’activation invité doit être un booléen.');
  }
  if (typeof merged.sharedCodeEnabled !== 'boolean') {
    throw new Error('L’activation du code commun doit être un booléen.');
  }
  merged.maxGuests = intInRange(merged.maxGuests, 1, 1000, 'Le nombre maximum d’invités');
  merged.dailyPerGuest = intInRange(merged.dailyPerGuest, 1, 10000, 'La limite quotidienne par invité');
  merged.dailyGlobal = intInRange(merged.dailyGlobal, 1, 100000, 'La limite quotidienne globale');
  merged.maxOutputTokens = intInRange(merged.maxOutputTokens, 16, 65536, 'Le plafond de tokens');
  merged.maxConcurrent = intInRange(merged.maxConcurrent, 1, 50, 'La concurrence maximale');
  merged.sessionDays = intInRange(merged.sessionDays, 1, 365, 'La durée de session');
  if (!merged.allowedAccess || typeof merged.allowedAccess !== 'object' ||
      Array.isArray(merged.allowedAccess) ||
      Object.keys(merged.allowedAccess).some(
        (k) => !['standard', 'pro', 'max'].includes(k)) ||
      Object.values(merged.allowedAccess).some((v) => typeof v !== 'boolean')) {
    throw new Error('Les accès autorisés sont invalides.');
  }
  // Migration v14 : les réglages existants n'ont pas encore la clé max.
  merged.allowedAccess = {
    standard: merged.allowedAccess.standard === true,
    pro: merged.allowedAccess.pro === true,
    max: merged.allowedAccess.max === true,
  };
  if (!merged.allowedAccess.standard && !merged.allowedAccess.pro &&
      !merged.allowedAccess.max) {
    throw new Error('Autorise au moins un accès pour les invités.');
  }
  // Listes séparées Standard / Pro (v15.2). Migration : l'ancien champ
  // commun allowedModels alimente les deux listes quand les nouveaux
  // champs sont absents, sans perdre les valeurs déjà enregistrées.
  const cleanModelList = (value, label) => {
    let list = value;
    if (typeof list === 'string') list = list.split(/\r?\n/);
    if (!Array.isArray(list)) {
      throw new Error('La liste des modèles ' + label + ' autorisés est invalide.');
    }
    return [...new Set(list.map((m) => String(m || '').trim()).filter(Boolean))];
  };
  const legacyModels = merged.allowedModels;
  let modelsStandard = cleanModelList(
    merged.allowedModelsStandard !== undefined
      ? merged.allowedModelsStandard : legacyModels, 'Standard')
    // Le dashboard affiche les identifiants publics neutres des modèles
    // Standard connus : ils sont reconvertis ici, côté serveur.
    .map((m) => STANDARD_BY_PUBLIC_ID.get(m) || m);
  modelsStandard = [...new Set(modelsStandard)];
  if (!modelsStandard.length || modelsStandard.length > 100) {
    throw new Error('Indique entre 1 et 100 modèles Standard autorisés, un par ligne.');
  }
  for (const model of modelsStandard) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model) ||
        (containsBrand(model) && !STANDARD_BY_UPSTREAM_ID.has(model))) {
      throw new Error('Modèle Standard autorisé invalide : ' + model + '.');
    }
  }
  // La liste Pro peut rester vide tant que l'accès n'est pas configuré :
  // l'onglet est alors masqué proprement, sans bloquer Standard ni Max.
  let modelsPro = cleanModelList(
    merged.allowedModelsPro !== undefined
      ? merged.allowedModelsPro : legacyModels, 'Pro');
  if (modelsPro.length > 100) {
    throw new Error('Indique au plus 100 modèles Pro autorisés, un par ligne.');
  }
  for (const model of modelsPro) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model) ||
        containsBrand(model)) {
      throw new Error('Modèle Pro autorisé invalide : ' + model + '.');
    }
  }
  merged.allowedModelsStandard = modelsStandard;
  merged.allowedModelsPro = modelsPro;
  // Miroir de compatibilité : l'ancien champ suit la liste Standard.
  merged.allowedModels = modelsStandard.slice();
  // Modèles Cartel Max autorisés aux invités : le dashboard les affiche en
  // identifiants publics neutres, reconvertis ici côté serveur. La liste
  // peut couvrir tout le catalogue Max (105 modèles).
  let modelsMax = merged.allowedModelsMax;
  if (typeof modelsMax === 'string') modelsMax = modelsMax.split(/\r?\n/);
  if (!Array.isArray(modelsMax)) {
    throw new Error('La liste des modèles Cartel Max autorisés est invalide.');
  }
  modelsMax = modelsMax.map((m) => String(m || '').trim()).filter(Boolean);
  // « * » autorise tout le catalogue Max (105 modèles) sans saisie manuelle.
  if (modelsMax.includes('*')) modelsMax = MAX_CATALOG.map((m) => m.id);
  modelsMax = [...new Set(modelsMax.map((m) => MAX_BY_PUBLIC_ID.get(m) || m))]
    .filter((m) => !REMOVED_MAX_MODEL_IDS.has(m));
  if (!modelsMax.length || modelsMax.length > 150) {
    throw new Error('Indique entre 1 et 150 modèles Cartel Max autorisés, un par ligne.');
  }
  for (const model of modelsMax) {
    if (!/^[A-Za-z0-9][A-Za-z0-9._:/-]{0,199}$/.test(model) ||
        (containsBrand(model) && !MAX_BY_UPSTREAM_ID.has(model))) {
      throw new Error('Modèle Cartel Max autorisé invalide : ' + model + '.');
    }
  }
  merged.allowedModelsMax = modelsMax;
  return merged;
}
function hashGuestCode(code) {
  const salt = crypto.randomBytes(16);
  const hash = crypto.scryptSync(String(code), salt, 64,
    { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
  return { algo: 'scrypt', salt: salt.toString('base64'), hash: hash.toString('base64') };
}
function verifyGuestCode(code, stored) {
  if (!stored || stored.algo !== 'scrypt' || !stored.salt || !stored.hash) return false;
  try {
    const expected = Buffer.from(stored.hash, 'base64');
    const actual = crypto.scryptSync(String(code), Buffer.from(stored.salt, 'base64'),
      expected.length, { N: 16384, r: 8, p: 1, maxmem: 64 * 1024 * 1024 });
    return expected.length === actual.length && crypto.timingSafeEqual(expected, actual);
  } catch { return false; }
}
function timingSafeTextEqual(a, b) {
  const ha = crypto.createHash('sha256').update(String(a)).digest();
  const hb = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(ha, hb);
}
const RESERVED_PSEUDOS = new Set([
  'admin', 'administrateur', 'cartel', 'cartelai', 'dark', 'invite',
  'invité', 'system', 'systeme', 'système', 'moderateur', 'modérateur',
]);
function loadState() {
  const fresh = () => ({
    version: 7,
    settings: clone(DEFAULT_SETTINGS),
    guestCodeHash: null,
    guests: [],
    usage: { date: todayKey(), count: 0, tokens: 0 },
  });
  let state;
  try {
    if (fs.existsSync(DATA_FILE)) {
      const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
      if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad-state');
      state = fresh();
      const parsedSettings = parsed.settings &&
        typeof parsed.settings === 'object' ? parsed.settings : {};
      const settingsBase = clone(DEFAULT_SETTINGS);
      // Migration v15.2 : anciennes données avec la seule liste commune.
      // Elle alimente Standard et Pro avant l'application des défauts,
      // pour ne pas écraser les modèles déjà autorisés par l'admin.
      if (parsedSettings.allowedModels !== undefined) {
        if (parsedSettings.allowedModelsStandard === undefined) {
          settingsBase.allowedModelsStandard = clone(parsedSettings.allowedModels);
        }
        if (parsedSettings.allowedModelsPro === undefined) {
          settingsBase.allowedModelsPro = clone(parsedSettings.allowedModels);
        }
      }
      state.settings = sanitizeSettings(
        Object.assign(settingsBase, parsedSettings));
      if (parsed.guestCodeHash && typeof parsed.guestCodeHash === 'object') {
        state.guestCodeHash = parsed.guestCodeHash;
      }
      if (Array.isArray(parsed.guests)) {
        state.guests = parsed.guests.filter((g) => g && typeof g === 'object' &&
          typeof g.id === 'string' && /^[A-Za-z0-9_-]{1,64}$/.test(g.id) &&
          Number.isFinite(g.createdAt)).map((g) => {
          const named = g.kind === 'named';
          const legacyTokenQuota = Number(g.tokenQuota);
          const legacyTokensUsed = named
            ? Math.max(0, Math.floor(Number(g.tokensUsed) || 0)) : 0;
          const totalMessages = Math.max(0, Math.floor(Number(g.totalMessages) || 0));
          // Migration v15 : le quota invité est en messages. Un ancien
          // quota tokens est converti à 1 message pour 1 000 tokens,
          // arrondi au supérieur (100 000 -> 100 messages). Sans ancien
          // quota valide, chaque invité reçoit 100 messages : jamais de
          // barre vide ni de quota à zéro. L'usage reprend le plus grand
          // entre messages déjà envoyés et usage tokens converti.
          const storedMessageQuota = Number(g.messageQuota);
          const hasMessageQuota = Number.isInteger(storedMessageQuota) &&
            storedMessageQuota > 0 && storedMessageQuota <= 1000000;
          const messageQuota = hasMessageQuota ? storedMessageQuota
            : (named && Number.isInteger(legacyTokenQuota) && legacyTokenQuota > 0
              ? Math.min(1000000, Math.max(1,
                  Math.ceil(legacyTokenQuota / LEGACY_TOKENS_PER_MESSAGE)))
              : DEFAULT_MESSAGE_QUOTA);
          const storedMessagesUsed = Number(g.messagesUsed);
          const messagesUsed = Number.isInteger(storedMessagesUsed) &&
              storedMessagesUsed >= 0
            ? storedMessagesUsed
            : Math.max(totalMessages,
                named ? Math.ceil(legacyTokensUsed / LEGACY_TOKENS_PER_MESSAGE) : 0);
          const codeStatus = ['pending', 'used', 'revoked'].includes(g.codeStatus)
            ? g.codeStatus : (named ? 'revoked' : null);
          return {
            id: g.id,
            kind: named ? 'named' : 'shared',
            name: named ? String(g.name || 'Invité').slice(0, 60) : null,
            pseudo: typeof g.pseudo === 'string' && g.pseudo.trim()
              ? g.pseudo.trim().slice(0, 24) : null,
            pseudoHistory: Array.isArray(g.pseudoHistory)
              ? g.pseudoHistory.filter((h) => h && typeof h === 'object' &&
                  typeof h.pseudo === 'string').slice(-20).map((h) => ({
                  pseudo: h.pseudo.slice(0, 24),
                  at: Number.isFinite(h.at) ? h.at : null,
                  by: ['guest', 'admin', 'migration'].includes(h.by) ? h.by : 'guest',
                })) : [],
            pseudoChangedAt: Number.isFinite(g.pseudoChangedAt)
              ? g.pseudoChangedAt : null,
            // v16 : Pro par personne, défaut non autorisé. Le code commun
            // n'a jamais Pro, même si d'anciennes données disent le contraire.
            proAllowed: named && g.proAllowed === true,
            messageQuota,
            messagesUsed,
            quotaMigratedAt: hasMessageQuota
              ? (Number.isFinite(g.quotaMigratedAt) ? g.quotaMigratedAt : null)
              : Date.now(),
            // Anciens champs conservés dans les données pour retour arrière,
            // mais plus utilisés ni affichés.
            tokenQuota: named && Number.isInteger(legacyTokenQuota) && legacyTokenQuota > 0
              ? legacyTokenQuota : null,
            quotaRepairedAt: Number.isFinite(g.quotaRepairedAt) ? g.quotaRepairedAt : null,
            estimatedTokensUsed: named ? Math.max(0, Math.floor(Number(g.estimatedTokensUsed) || 0)) : 0,
            tokensUsed: legacyTokensUsed,
            codeHash: named && g.codeHash && typeof g.codeHash === 'object'
              ? g.codeHash : null,
            codeStatus,
            statusBeforeRevoke: ['pending', 'used'].includes(g.statusBeforeRevoke)
              ? g.statusBeforeRevoke : null,
            restoredAt: Number.isFinite(g.restoredAt) ? g.restoredAt : null,
            codeCreatedAt: Number.isFinite(g.codeCreatedAt) ? g.codeCreatedAt : null,
            codeUsedAt: Number.isFinite(g.codeUsedAt) ? g.codeUsedAt : null,
            revokedAt: Number.isFinite(g.revokedAt) ? g.revokedAt : null,
            activatedAt: Number.isFinite(g.activatedAt) ? g.activatedAt : null,
            sessionHash: typeof g.sessionHash === 'string' ? g.sessionHash : null,
            createdAt: g.createdAt,
            lastSeenAt: Number.isFinite(g.lastSeenAt) ? g.lastSeenAt : g.createdAt,
            expiresAt: Number.isFinite(g.expiresAt) ? g.expiresAt : null,
            usage: g.usage && typeof g.usage === 'object'
              ? { date: String(g.usage.date || todayKey()),
                  count: Math.max(0, Number(g.usage.count) || 0),
                  tokens: Math.max(0, Number(g.usage.tokens) || 0) }
              : { date: todayKey(), count: 0, tokens: 0 },
            totalMessages,
          };
        });
      }
      migrateGuestPseudos(state.guests);
      if (parsed.usage && typeof parsed.usage === 'object') {
        state.usage = { date: String(parsed.usage.date || todayKey()),
          count: Math.max(0, Number(parsed.usage.count) || 0),
          tokens: Math.max(0, Number(parsed.usage.tokens) || 0) };
      }
    } else {
      state = fresh();
    }
  } catch {
    // Fichier illisible/corrompu : mode propriétaire inchangé, invité/admin
    // restent fermés jusqu'à réparation du fichier de données.
    state = fresh();
    state.dataError = true;
  }
  return state;
}
const state = loadState();
function saveState() {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = DATA_FILE + '.tmp-' + process.pid + '-' + crypto.randomBytes(4).toString('hex');
  const body = JSON.stringify({
    version: 7,
    settings: state.settings,
    guestCodeHash: state.guestCodeHash,
    guests: state.guests,
    usage: state.usage,
  }, null, 2) + '\n';
  fs.writeFileSync(tmp, body, { encoding: 'utf8', mode: 0o600 });
  fs.renameSync(tmp, DATA_FILE);
  try { fs.chmodSync(DATA_FILE, 0o600); } catch { /* système de fichiers sans chmod */ }
}
if (GUEST_CONFIGURED && !state.dataError && !state.guestCodeHash) {
  try {
    state.guestCodeHash = hashGuestCode(ENV.guestCode);
    saveState();
  } catch {
    state.dataError = true;
  }
}
function verifyPersistedGuest(guestId, expected) {
  try {
    const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
    const stored = Array.isArray(parsed.guests)
      ? parsed.guests.find((g) => g && g.id === guestId) : null;
    if (!stored) return false;
    return Object.entries(expected || {}).every(([key, value]) =>
      stored[key] === value);
  } catch { return false; }
}
function guestReady() {
  return GUEST_CONFIGURED && !state.dataError && Boolean(state.guestCodeHash);
}
function ensureUsageDate() {
  const today = todayKey();
  let changed = false;
  if (state.usage.date !== today) {
    state.usage = { date: today, count: 0, tokens: 0 };
    changed = true;
  }
  for (const guest of state.guests) {
    if (guest.usage.date !== today) {
      guest.usage = { date: today, count: 0, tokens: 0 };
      changed = true;
    }
  }
  return changed;
}
function pruneGuests() {
  const now = Date.now();
  let changed = false;
  state.guests = state.guests.filter((guest) => {
    if (!guest.expiresAt || guest.expiresAt > now) return true;
    changed = true;
    if (guest.kind === 'named') {
      // L'invitation nommée, son quota et son historique survivent à
      // l'expiration de session ; seul l'appareil connecté est déconnecté.
      guest.sessionHash = null;
      guest.expiresAt = null;
      return true;
    }
    return false;
  });
  return changed;
}
function guestOccupiesPlace(guest) {
  return guest.kind === 'named'
    ? guest.codeStatus !== 'revoked'
    : Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > Date.now());
}
function occupiedGuestCount() {
  return state.guests.filter(guestOccupiesPlace).length;
}
function guestMessageQuota(guest) {
  const quota = Number(guest && guest.messageQuota);
  return Number.isInteger(quota) && quota > 0 ? quota : DEFAULT_MESSAGE_QUOTA;
}
function guestMessagesUsed(guest) {
  const used = Number(guest && guest.messagesUsed);
  return Number.isInteger(used) && used >= 0 ? used : 0;
}
function guestMessagesRemaining(guest) {
  if (!guest) return 0;
  return Math.max(0, guestMessageQuota(guest) - guestMessagesUsed(guest));
}
function guestMessageQuotaRemainingPercent(guest) {
  const quota = guestMessageQuota(guest);
  return Math.min(100, Math.round((guestMessagesRemaining(guest) / quota) * 1000) / 10);
}
function validateGuestName(value) {
  const name = typeof value === 'string' ? value.trim().replace(/\s+/g, ' ') : '';
  if (!name || name.length > 60 || containsBrand(name)) {
    throw new Error('Le nom de l’invité doit contenir entre 1 et 60 caractères.');
  }
  return name;
}
function normalizePseudoKey(value) {
  return String(value || '').trim().normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '').toLowerCase();
}
function validatePseudo(value) {
  const pseudo = typeof value === 'string'
    ? value.trim().replace(/\s+/g, '-') : '';
  if (pseudo.length < 3 || pseudo.length > 24 ||
      !/^[\p{L}\p{N}][\p{L}\p{N}._-]{2,23}$/u.test(pseudo) ||
      containsBrand(pseudo) || RESERVED_PSEUDOS.has(normalizePseudoKey(pseudo))) {
    throw new Error('Choisis un pseudo de 3 à 24 caractères : lettres, chiffres, point, tiret ou underscore.');
  }
  return pseudo;
}
function pseudoTaken(pseudo, exceptGuestId) {
  const key = normalizePseudoKey(pseudo);
  return state.guests.some((guest) => guest.id !== exceptGuestId &&
    guest.pseudo && normalizePseudoKey(guest.pseudo) === key);
}
function pseudoSuggestions(pseudo) {
  const base = String(pseudo || 'invite').replace(/[._-]+$/g, '').slice(0, 20) || 'invite';
  const out = [];
  for (let n = 2; out.length < 3 && n < 100; n += 1) {
    const candidate = base + n;
    try {
      const valid = validatePseudo(candidate);
      if (!pseudoTaken(valid, null)) out.push(valid);
    } catch { /* suggestion suivante */ }
  }
  return out;
}
function setGuestPseudo(guest, pseudo, by) {
  const previous = guest.pseudo || null;
  guest.pseudo = pseudo;
  guest.pseudoChangedAt = by === 'migration' ? null : Date.now();
  if (!Array.isArray(guest.pseudoHistory)) guest.pseudoHistory = [];
  if (previous !== pseudo) {
    guest.pseudoHistory.push({ pseudo, at: Date.now(), by });
    guest.pseudoHistory = guest.pseudoHistory.slice(-20);
  }
}
function migrateGuestPseudos(guests) {
  const taken = new Set();
  const ordered = [...guests].sort((a, b) => a.createdAt - b.createdAt);
  // D'abord les pseudos déjà choisis, uniques casse/accents ignorés.
  for (const guest of ordered) {
    if (!guest.pseudo) continue;
    try {
      const pseudo = validatePseudo(guest.pseudo);
      const key = normalizePseudoKey(pseudo);
      if (taken.has(key)) { guest.pseudo = null; continue; }
      guest.pseudo = pseudo;
      taken.add(key);
    } catch { guest.pseudo = null; }
  }
  // Anciens invités nommés : le nom devient pseudo s'il est unique.
  // Doublon ou nom inutilisable : choix demandé à la prochaine connexion,
  // session, quota et conversations inchangés.
  for (const guest of ordered) {
    if (guest.pseudo || guest.kind !== 'named' || !guest.name) continue;
    try {
      const pseudo = validatePseudo(guest.name);
      const key = normalizePseudoKey(pseudo);
      if (taken.has(key)) continue;
      guest.pseudo = pseudo;
      guest.pseudoChangedAt = null;
      if (!Array.isArray(guest.pseudoHistory)) guest.pseudoHistory = [];
      if (!guest.pseudoHistory.length) {
        guest.pseudoHistory.push({ pseudo, at: Date.now(), by: 'migration' });
      }
      taken.add(key);
    } catch { /* choix à la prochaine connexion */ }
  }
}
function guestNeedsPseudo(guest) {
  return Boolean(guest && !guest.pseudo);
}
function validateMessageQuota(value, legacyTokenQuota) {
  if (value == null && legacyTokenQuota != null) {
    const legacy = Number(legacyTokenQuota);
    if (Number.isInteger(legacy) && legacy > 0) {
      return Math.min(1000000, Math.max(1,
        Math.ceil(legacy / LEGACY_TOKENS_PER_MESSAGE)));
    }
  }
  const quota = Number(value);
  if (!Number.isInteger(quota) || quota < 1 || quota > 1000000) {
    throw new Error('Le nombre de messages doit être un entier entre 1 et 1 000 000.');
  }
  return quota;
}
function generateInvitationCode(guest) {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = crypto.randomBytes(16);
  const raw = [...bytes].map((byte) => alphabet[byte % alphabet.length]).join('');
  const groups = raw.match(/.{1,4}/g).join('-');
  return 'CARTEL-' + guest.id.slice(0, 8).toUpperCase() + '-' + groups;
}
function namedGuestFromCode(code) {
  const match = /^CARTEL-([A-Za-z0-9]{8})-([A-Za-z0-9]{4}(?:-[A-Za-z0-9]{4}){3})$/i.exec(code);
  if (!match) return null;
  const prefix = match[1].toLowerCase();
  return state.guests.find((guest) => guest.kind === 'named' &&
    guest.id.slice(0, 8).toLowerCase() === prefix) || null;
}
function refreshState() {
  const changed = ensureUsageDate() || pruneGuests();
  if (changed && guestReady()) {
    try { saveState(); } catch { state.dataError = true; }
  }
}
function sendJson(res, code, value, extra) {
  send(res, code, JSON.stringify(value), 'application/json; charset=utf-8',
    extra || {});
}
async function readJson(req, res, limit) {
  let body;
  try {
    body = await readBody(req, limit || 64 * 1024);
  } catch (err) {
    if (err && err.code === 'too-big') {
      sendJsonError(res, 413, 'Requête trop volumineuse.', 'too_large');
    } else {
      sendJsonError(res, 400, 'Requête illisible.', 'bad_request');
    }
    return null;
  }
  if (!body.length) return {};
  try {
    const parsed = JSON.parse(body.toString('utf8'));
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) throw new Error('bad');
    return parsed;
  } catch {
    sendJsonError(res, 400, 'JSON invalide.', 'bad_request');
    return null;
  }
}
function parseCookies(req) {
  const out = {};
  const raw = String(req.headers.cookie || '');
  for (const part of raw.split(';')) {
    const idx = part.indexOf('=');
    if (idx < 1) continue;
    const name = part.slice(0, idx).trim();
    const value = part.slice(idx + 1).trim();
    try { out[name] = decodeURIComponent(value); } catch { out[name] = value; }
  }
  return out;
}
function signValue(value) {
  return crypto.createHmac('sha256', ENV.sessionSecret).update(value).digest('base64url');
}
function cookieHeader(name, value, maxAgeSeconds) {
  return name + '=' + encodeURIComponent(value) +
    '; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=' + Math.max(0, Math.floor(maxAgeSeconds));
}
function clearCookieHeader(name) {
  return name + '=; Path=/; HttpOnly; Secure; SameSite=Lax; Max-Age=0';
}
function sessionHash(token) {
  return crypto.createHash('sha256').update(String(token)).digest('hex');
}
function guestFromRequest(req) {
  if (!guestReady()) return null;
  refreshState();
  const raw = parseCookies(req)[GUEST_COOKIE] || '';
  const parts = raw.split('.');
  if (parts.length !== 3) return null;
  const [id, token, signature] = parts;
  if (!timingSafeTextEqual(signature, signValue(id + '.' + token))) return null;
  const guest = state.guests.find((g) => g.id === id);
  if (!guest || !guest.sessionHash || !guest.expiresAt || guest.expiresAt <= Date.now()) return null;
  if (guest.kind === 'named' && guest.codeStatus === 'revoked') return null;
  if (!timingSafeTextEqual(guest.sessionHash, sessionHash(token))) return null;
  return guest;
}
function adminFromRequest(req) {
  if (!ADMIN_CONFIGURED || state.dataError) return false;
  const raw = parseCookies(req)[ADMIN_COOKIE] || '';
  const parts = raw.split('.');
  if (parts.length !== 2) return false;
  const expires = Number(parts[0]);
  if (!Number.isFinite(expires) || expires <= Date.now()) return false;
  return timingSafeTextEqual(parts[1], signValue('admin.' + parts[0]));
}
function loginRateLimited(req, kind) {
  const key = kind + ':' + clientIp(req);
  const now = Date.now();
  const bucket = loginBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= 15 * 60 * 1000) return false;
  return bucket.failures >= (kind === 'admin' ? 10 : 20);
}
function recordLoginFailure(req, kind) {
  const key = kind + ':' + clientIp(req);
  const now = Date.now();
  let bucket = loginBuckets.get(key);
  if (!bucket || now - bucket.windowStart >= 15 * 60 * 1000) {
    bucket = { windowStart: now, failures: 0 };
    loginBuckets.set(key, bucket);
  }
  bucket.failures += 1;
  if (loginBuckets.size > 10000) {
    for (const [k, v] of loginBuckets) {
      if (now - v.windowStart >= 15 * 60 * 1000) loginBuckets.delete(k);
    }
  }
}
function clearLoginFailures(req, kind) {
  loginBuckets.delete(kind + ':' + clientIp(req));
}
function configBooleans() {
  return {
    guestConfigured: guestReady(),
    adminConfigured: ADMIN_CONFIGURED && !state.dataError,
    standardKeyPresent: Boolean(ENV.standardKey),
    proKeyPresent: Boolean(ENV.proKey),
    proKeyFormat: !ENV.proKey ? 'absent'
      : (/^sk-[A-Za-z0-9_-]{8,}$/.test(ENV.proKey) ? 'expected' : 'unexpected'),
    maxKeyPresent: Boolean(ENV.maxKey),
    dataReady: !state.dataError,
  };
}
// Vue invité minimisée : uniquement ce qui concerne cet invité. Aucune
// limite globale, aucune configuration serveur, aucun réglage des autres.
function guestSelfSummary(guest) {
  if (!guest) return null;
  const named = guest.kind === 'named';
  return {
    kind: named ? 'named' : 'shared',
    name: named ? guest.name : null,
    pseudo: guest.pseudo || null,
    needsPseudo: guestNeedsPseudo(guest),
    pseudoCanChangeAt: guest.pseudo && guest.pseudoChangedAt
      ? guest.pseudoChangedAt + 30 * 24 * 60 * 60 * 1000 : null,
    proAllowed: named && guest.proAllowed === true,
    messageQuota: guestMessageQuota(guest),
    messagesUsed: guestMessagesUsed(guest),
    messagesRemaining: guestMessagesRemaining(guest),
    messageQuotaRemainingPercent: guestMessageQuotaRemainingPercent(guest),
    messagesToday: guest.usage.date === todayKey() ? guest.usage.count : 0,
  };
}
function allowedModelsForAccess(access) {
  if (access === 'max') return state.settings.allowedModelsMax;
  if (access === 'pro') return state.settings.allowedModelsPro;
  return state.settings.allowedModelsStandard;
}
// Dernier contrôle de la liste amont par accès, pour le diagnostic admin
// uniquement. Jamais renvoyé aux invités, aucun nom de fournisseur.
const lastAccessChecks = {};
/* Catalogue Pro v16 : aucun catalogue inventé ni liste manuelle. Tous les
   modèles activés pour la clé serveur sont lus en direct côté serveur,
   mis en cache brièvement pour les payloads de session, et ne sont servis
   qu'aux invités nommés autorisés individuellement. */
const PRO_CATALOG_TTL_MS = 5 * 60 * 1000;
let proCatalogCache = {
  models: [], checkedAt: 0, upstreamStatus: null, state: 'unchecked',
};
let proCatalogRefreshPromise = null;
function guestProPersonAllowed(guest) {
  return Boolean(guest && guest.kind === 'named' && guest.proAllowed === true);
}
function guestProAllowed(guest) {
  return Boolean(guestProPersonAllowed(guest) &&
    state.settings.allowedAccess.pro && ENV.proKey);
}
function guestProReady(guest) {
  return guestProAllowed(guest) && proCatalogCache.models.length > 0;
}
async function refreshProCatalog(force) {
  if (!ENV.proKey) {
    proCatalogCache = { models: [], checkedAt: Date.now(),
      upstreamStatus: null, state: 'absent' };
    return proCatalogCache;
  }
  if (!force && proCatalogCache.state === 'ok' &&
      Date.now() - proCatalogCache.checkedAt < PRO_CATALOG_TTL_MS) {
    return proCatalogCache;
  }
  // Échec récent : on ne martèle pas l'amont à chaque heartbeat, mais
  // l'état d'indisponibilité reste transmis à l'invité autorisé.
  if (!force && proCatalogCache.state === 'fallback' &&
      Date.now() - proCatalogCache.checkedAt < 60 * 1000) {
    return proCatalogCache;
  }
  if (proCatalogRefreshPromise) return proCatalogRefreshPromise;
  proCatalogRefreshPromise = (async () => {
    try {
      const rawModels = await fetchUpstreamModelsRaw('pro', ENV.proKey);
      const seen = new Set();
      const unique = [];
      for (const raw of rawModels) {
        if (!raw || typeof raw.id !== 'string' || !raw.id || seen.has(raw.id)) continue;
        seen.add(raw.id);
        unique.push(raw);
      }
      const ids = rememberModelMappings('pro', ENV.proKey,
        unique.map((m) => m.id));
      const models = unique.map((raw) => Object.assign(
        guestModelSummary(raw, 'pro', ids.get(raw.id)), { access: 'pro' }));
      proCatalogCache = { models, checkedAt: Date.now(),
        upstreamStatus: 200, state: 'ok' };
      clearProFailure();
      lastAccessChecks.pro = { state: 'ok', upstreamStatus: 200,
        authorizedCount: models.length, matchedCount: models.length,
        checkedAt: proCatalogCache.checkedAt };
    } catch (err) {
      const status = err && err.status ? err.status : 502;
      // Aucun modèle inventé : on garde seulement le dernier catalogue
      // réellement lu, s'il existe, et l'échec reste visible côté admin.
      proCatalogCache = { models: proCatalogCache.models,
        checkedAt: Date.now(), upstreamStatus: status, state: 'fallback' };
      noteProFailure(status, 'models');
      lastAccessChecks.pro = { state: 'fallback', upstreamStatus: status,
        authorizedCount: proCatalogCache.models.length,
        matchedCount: 0, checkedAt: proCatalogCache.checkedAt };
    }
    return proCatalogCache;
  })();
  try { return await proCatalogRefreshPromise; }
  finally { proCatalogRefreshPromise = null; }
}
function accessDiagnostics() {
  return ['standard', 'pro', 'max'].map((access) => {
    const label = accessLabel(access);
    const authorized = Boolean(state.settings.allowedAccess[access]);
    const keyPresent = Boolean(upstreamKey(access));
    const models = access === 'pro'
      ? proCatalogCache.models : (allowedModelsForAccess(access) || []);
    const check = lastAccessChecks[access] || null;
    const proAuthorizedGuests = access === 'pro'
      ? state.guests.filter((g) => g.kind === 'named' &&
          g.proAllowed === true && g.codeStatus !== 'revoked').length
      : null;
    let visible = false;
    let message;
    if (access === 'pro' && authorized && keyPresent) {
      if (proCatalogCache.state === 'ok' && models.length) {
        visible = true;
        message = label + ' : ' + models.length + ' modèles, ' +
          proAuthorizedGuests + ' personne' +
          (proAuthorizedGuests > 1 ? 's autorisées.' : ' autorisée.');
      } else if (proCatalogCache.state === 'fallback') {
        visible = true;
        message = label + ' : indisponible (code ' +
          proCatalogCache.upstreamStatus + '), ' + proAuthorizedGuests +
          ' personne' + (proAuthorizedGuests > 1 ? 's autorisées.' : ' autorisée.');
      } else {
        visible = true;
        message = label + ' : clique « Tester Cartel Pro ».';
      }
      if (ENV.proKey && !/^sk-[A-Za-z0-9_-]{8,}$/.test(ENV.proKey)) {
        message += ' Format de clé inattendu.';
      }
      if (lastProFailure) {
        message += ' Dernier échec Pro : code ' + lastProFailure.status +
          ' (' + lastProFailure.code + ').';
      }
    } else if (!authorized) {
      message = label + ' : désactivé pour les invités.';
      visible = access === 'pro' && proAuthorizedGuests > 0;
    } else if (!keyPresent) {
      message = access === 'pro'
        ? label + ' : clé absente. Ajoute-la dans Altare puis redéploie.'
        : label + ' : clé absente.';
      visible = access === 'pro' && proAuthorizedGuests > 0;
    } else if (!models.length) {
      message = label + ' : aucun modèle.';
    } else {
      visible = true;
      message = label + ' : ' + models.length +
        (models.length > 1 ? ' modèles.' : ' modèle.');
      if (check && check.state === 'fallback') {
        message += ' Indisponible (code ' + check.upstreamStatus + ').';
      } else if (check && check.state === 'different') {
        message += ' Certains modèles sont indisponibles.';
      }
    }
    return {
      access, label, authorized, keyPresent,
      modelsCount: models.length, visible, message,
      ready: access === 'pro'
        ? Boolean(authorized && keyPresent && models.length) : visible,
      catalogState: access === 'pro' ? proCatalogCache.state : null,
      upstreamStatus: access === 'pro' ? proCatalogCache.upstreamStatus : null,
      proAuthorizedGuests,
      keyFormat: access === 'pro' ? configBooleans().proKeyFormat : null,
      lastCheck: check,
      lastFailure: access === 'pro' ? lastProFailure : null,
    };
  });
}
function authorizedGuestModels(guest) {
  const models = [];
  for (const access of ['standard', 'max']) {
    if (!state.settings.allowedAccess[access] || !upstreamKey(access)) continue;
    const allowed = [...new Set(allowedModelsForAccess(access))];
    const ids = publicModelIds(allowed);
    for (const upstreamId of allowed) {
      models.push(Object.assign(
        guestModelSummary(upstreamId, access, ids.get(upstreamId)), { access }));
    }
  }
  // Pro : tous les modèles du catalogue lu en direct, uniquement pour
  // cette personne si elle est autorisée individuellement.
  if (guestProAllowed(guest)) {
    for (const model of proCatalogCache.models) models.push(Object.assign({}, model));
  }
  return models;
}
/* État d'accès transmis à cet invité uniquement (v17.1). Une personne
   nommée autorisée Pro voit toujours l'onglet Pro : prêt avec ses
   modèles, ou indisponible temporairement en mots simples si le serveur
   est incomplet (clé absente, accès global coupé, catalogue en échec).
   Aucun détail de configuration ne part vers l'invité ; le diagnostic
   précis reste au dashboard. Non autorisé et code commun : rien. */
function guestAccessState(guest) {
  const models = authorizedGuestModels(guest);
  const count = (access) => models.filter((m) => m.access === access).length;
  const proPerson = guestProPersonAllowed(guest);
  const proModels = guestProAllowed(guest) ? count('pro') : 0;
  const proReady = proModels > 0 && proCatalogCache.state === 'ok';
  const proDegraded = proModels > 0 && proCatalogCache.state !== 'ok';
  return {
    standard: { available: count('standard') > 0, modelsCount: count('standard') },
    pro: {
      authorized: proPerson,
      available: proModels > 0,
      state: !proPerson ? 'not_authorized'
        : (proReady ? 'ready' : (proDegraded ? 'degraded' : 'unavailable')),
      modelsCount: proModels,
      message: proPerson && !proReady
        ? 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.'
        : '',
    },
    max: { available: count('max') > 0, modelsCount: count('max') },
  };
}
async function ensureGuestProCatalog(guest) {
  if (guestProAllowed(guest)) await refreshProCatalog(false);
}
function guestSessionPayload(guest) {
  if (!guest) {
    return {
      authenticated: false,
      available: Boolean(guestReady() && state.settings.guestEnabled),
    };
  }
  return {
    authenticated: true,
    available: Boolean(state.settings.guestEnabled),
    guest: guestSelfSummary(guest),
    models: authorizedGuestModels(guest),
    accesses: guestAccessState(guest),
  };
}
function guestSummary(guest) {
  const now = Date.now();
  const remaining = guestMessagesRemaining(guest);
  return {
    id: guest.id,
    shortId: guest.id.slice(0, 8),
    kind: guest.kind || 'shared',
    name: guest.kind === 'named' ? guest.name : null,
    pseudo: guest.pseudo || null,
    needsPseudo: guestNeedsPseudo(guest),
    pseudoHistory: Array.isArray(guest.pseudoHistory) ? guest.pseudoHistory : [],
    pseudoChangedAt: guest.pseudoChangedAt || null,
    proAllowed: guest.kind === 'named' && guest.proAllowed === true,
    codeStatus: guest.codeStatus || null,
    codeCreatedAt: guest.codeCreatedAt || null,
    codeUsedAt: guest.codeUsedAt || null,
    revokedAt: guest.revokedAt || null,
    restoredAt: guest.restoredAt || null,
    activatedAt: guest.activatedAt || null,
    messageQuota: guestMessageQuota(guest),
    messagesUsed: guestMessagesUsed(guest),
    messagesRemaining: remaining,
    messageQuotaRemainingPercent: guestMessageQuotaRemainingPercent(guest),
    hasSession: Boolean(guest.sessionHash && guest.expiresAt && guest.expiresAt > now),
    createdAt: guest.createdAt,
    lastSeenAt: guest.lastSeenAt,
    expiresAt: guest.expiresAt,
    online: Boolean(guest.sessionHash) && now - guest.lastSeenAt < 45000,
    messagesToday: guest.usage.date === todayKey() ? guest.usage.count : 0,
    totalMessages: guest.totalMessages,
    generating: activeGuestGenerations.has(guest.id),
  };
}
function statsPayload() {
  refreshState();
  const statusRank = (g) => g.codeStatus === 'revoked' ? 3
    : (g.kind === 'named' && g.codeStatus === 'pending' ? 1 : 0);
  const guests = state.guests.map(guestSummary).sort((a, b) =>
    statusRank(a) - statusRank(b) ||
    String(a.pseudo || a.name || a.shortId).localeCompare(String(b.pseudo || b.name || b.shortId), 'fr') ||
    a.createdAt - b.createdAt);
  return {
    now: Date.now(),
    online: guests.filter((g) => g.online).length,
    activeGenerations,
    registeredGuests: occupiedGuestCount(),
    totalGuestRecords: guests.length,
    maxGuests: state.settings.maxGuests,
    messagesToday: state.usage.date === todayKey() ? state.usage.count : 0,
    namedGuests: guests.filter((g) => g.kind === 'named').length,
    pendingGuests: guests.filter((g) => g.codeStatus === 'pending').length,
    revokedGuests: guests.filter((g) => g.codeStatus === 'revoked').length,
    proGuests: guests.filter((g) => g.proAllowed && g.codeStatus !== 'revoked').length,
    totalMessageQuota: guests.reduce((sum, g) => sum + (g.messageQuota || 0), 0),
    totalMessagesUsed: guests.reduce((sum, g) => sum + (g.messagesUsed || 0), 0),
    totalMessagesRemaining: guests.reduce((sum, g) => sum + (g.messagesRemaining || 0), 0),
    settings: Object.assign(clone(state.settings), {
      allowedModels: state.settings.allowedModelsStandard.map((id) =>
        STANDARD_BY_UPSTREAM_ID.has(id) ? publicModelId(id) : id),
      allowedModelsStandard: state.settings.allowedModelsStandard.map((id) =>
        STANDARD_BY_UPSTREAM_ID.has(id) ? publicModelId(id) : id),
      allowedModelsPro: state.settings.allowedModelsPro.slice(),
      allowedModelsMax: state.settings.allowedModelsMax.map((id) =>
        MAX_BY_UPSTREAM_ID.has(id)
          ? [...MAX_BY_PUBLIC_ID.entries()].find(([, up]) => up === id)[0]
          : id),
    }),
    guests,
    config: configBooleans(),
    accessDiagnostics: accessDiagnostics(),
  };
}
function notifyAdmin(force) {
  if (!adminEventClients.size) return;
  const stats = statsPayload();
  // Signature sans l'horloge : on ne renvoie pas tout le dashboard toutes
  // les quelques secondes si rien n'a changé. C'était une cause directe
  // des bugs d'actualisation (cartes reconstruites, focus perdu).
  const signatureSource = Object.assign({}, stats);
  delete signatureSource.now;
  const signature = JSON.stringify(signatureSource);
  if (!force && signature === lastAdminStatsSignature) return;
  lastAdminStatsSignature = signature;
  const payload = 'event: stats\ndata: ' + JSON.stringify(stats) + '\n\n';
  for (const client of adminEventClients) {
    try { client.write(payload); } catch { adminEventClients.delete(client); }
  }
}
function scheduleAdminNotify() {
  if (adminNotifyTimer) return;
  adminNotifyTimer = setTimeout(() => {
    adminNotifyTimer = null;
    notifyAdmin();
  }, 120);
  if (adminNotifyTimer.unref) adminNotifyTimer.unref();
}
function guestEventPayload(guest) {
  return guestSessionPayload(guest);
}
function notifyGuest(guest, eventName) {
  if (!guest) return;
  const clients = guestEventClients.get(guest.id);
  if (!clients || !clients.size) return;
  const payload = 'event: ' + (eventName || 'guest') + '\ndata: ' +
    JSON.stringify(guestEventPayload(guest)) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); } catch { clients.delete(client); }
  }
}
function notifyAllGuests(eventName) {
  for (const guest of state.guests) notifyGuest(guest, eventName);
}
function closeGuestEvents(guestId, eventName) {
  const clients = guestEventClients.get(guestId);
  if (!clients) return;
  const payload = 'event: ' + (eventName || 'revoked') + '\ndata: ' +
    JSON.stringify({ authenticated: false, available: false }) + '\n\n';
  for (const client of clients) {
    try { client.write(payload); client.end(); } catch { /* déjà fermé */ }
  }
  guestEventClients.delete(guestId);
}
// Ping SSE léger + contrôle d'expiration de présence, sans reconstruire
// l'interface si les statistiques n'ont pas réellement changé.
setInterval(() => {
  for (const client of adminEventClients) {
    try { client.write(': ping\n\n'); } catch { adminEventClients.delete(client); }
  }
  for (const clients of guestEventClients.values()) {
    for (const client of clients) {
      try { client.write(': ping\n\n'); } catch { clients.delete(client); }
    }
  }
  if (adminEventClients.size) notifyAdmin();
}, 10000).unref();

function testUpstreamBase() {
  if (process.env.CARTEL_TEST_MODE !== '1' || process.env.NODE_ENV !== 'test') return null;
  const raw = String(process.env.CARTEL_TEST_UPSTREAM_URL || '').trim();
  if (!raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed;
}
function upstreamUrl(access, kind) {
  const testBase = testUpstreamBase();
  const suffix = kind === 'models' ? '/models'
    : (kind === 'image' ? '/images/generations' : '/chat/completions');
  if (testBase) {
    const basePath = testBase.pathname.replace(/\/+$/, '');
    return new URL(testBase.origin + basePath + suffix);
  }
  if (access === 'pro') return new URL('https://api.9key.cc/v1' + suffix);
  if (access === 'max') return new URL('https://api.hub.sybil.com/v1' + suffix);
  return new URL('https://api.inferway.ai/v1' + suffix);
}
function upstreamKey(access) {
  if (access === 'pro') return ENV.proKey;
  if (access === 'max') return ENV.maxKey;
  return ENV.standardKey;
}
function requestUpstreamWithKey(access, kind, key, payload, callback, extraHeaders) {
  const target = upstreamUrl(access, kind);
  const body = payload ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
  const transport = target.protocol === 'http:' ? http : https;
  const upstreamReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'http:' ? 80 : 443),
    path: target.pathname + target.search,
    method: kind === 'models' ? 'GET' : 'POST',
    headers: Object.assign(
      { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
      body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      extraHeaders || {}),
    // Aucune redirection n'est suivie : une réponse 3xx amont est traitée
    // comme une erreur neutre, sans relais vers une autre destination.
  }, callback);
  upstreamReq.setTimeout(kind === 'models' ? 30000 : (kind === 'image' || (payload && payload.stream) ? 310000 : 190000), () => {
    upstreamReq.destroy(new Error('upstream-timeout'));
  });
  if (body) upstreamReq.write(body);
  upstreamReq.end();
  return upstreamReq;
}
function requestUpstream(access, kind, payload, callback) {
  return requestUpstreamWithKey(access, kind, upstreamKey(access), payload, callback);
}
function fetchUpstreamModelsRaw(access, key) {
  return new Promise((resolve, reject) => {
    const req = requestUpstreamWithKey(access, 'models', key, null, (upstreamRes) => {
      const chunks = [];
      let size = 0;
      upstreamRes.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 4 * 1024 * 1024) chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          const err = new Error('upstream-models');
          err.status = status;
          err.retryAfter = upstreamRes.headers['retry-after'];
          reject(err);
          return;
        }
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const raw = Array.isArray(data) ? data
            : (Array.isArray(data.data) ? data.data
              : (Array.isArray(data.models) ? data.models
                : (Array.isArray(data.items) ? data.items
                  : (Array.isArray(data.results) ? data.results : []))));
          resolve(raw.filter((m) => m && typeof m.id === 'string' && m.id));
        } catch {
          const err = new Error('upstream-models-json');
          err.status = 502;
          reject(err);
        }
      });
      upstreamRes.on('error', (err) => {
        if (!err.status) err.status = 502;
        reject(err);
      });
    });
    req.on('error', (err) => {
      if (!err.status) err.status = err.message === 'upstream-timeout' ? 504 : 502;
      reject(err);
    });
  });
}
/* ---------------- Génération d'image v17 ----------------
   Même origine uniquement. Le navigateur ne reçoit jamais l'URL amont :
   l'image revient en data URL après validation du type et de la taille.
   Standard et Pro ont un endpoint image documenté. Max reste fermé tant
   que ses modèles image sont « coming soon » sans endpoint documenté. */
let activeOwnerImages = 0;
function imageError(status, message, code, retryAfter) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.retryAfter = retryAfter || null;
  return err;
}
function assertImageAccessAvailable(access, summary) {
  if (access === 'max') {
    throw imageError(503,
      'La génération d’image n’est pas encore disponible sur Cartel Max.',
      'image_access_unavailable');
  }
  if (!summary || summary.imageGeneration !== true) {
    throw imageError(400,
      'Ce modèle ne génère pas d’images. Choisis un modèle avec le badge Image.',
      'image_model_unsupported');
  }
}
function knownImageUpstreamId(access, publicId) {
  if (access === 'standard') {
    const upstreamId = STANDARD_BY_PUBLIC_ID.get(publicId);
    return upstreamId && KNOWN_IMAGE_MODELS.standard.has(upstreamId)
      ? upstreamId : null;
  }
  return null;
}
async function resolveOwnerImageModel(access, key, publicIdRaw) {
  const publicId = typeof publicIdRaw === 'string' ? publicIdRaw.trim() : '';
  if (!publicId || publicId.length > 200) {
    throw imageError(400, 'Choisis d’abord un modèle Image.', 'bad_request');
  }
  let rawModels = null;
  let fetchError = null;
  try {
    rawModels = await fetchUpstreamModelsRaw(access, key);
  } catch (err) { fetchError = err; }
  if (rawModels) {
    const ids = rememberModelMappings(access, key,
      rawModels.map((m) => m.id).filter(Boolean));
    const raw = rawModels.find((m) => ids.get(m.id) === publicId);
    if (raw) {
      const summary = publicModelSummary(raw, access, publicId);
      assertImageAccessAvailable(access, summary);
      return { upstreamId: raw.id, publicId, summary };
    }
  }
  const knownUpstreamId = knownImageUpstreamId(access, publicId);
  if (knownUpstreamId) {
    const summary = publicModelSummary(knownUpstreamId, access, publicId);
    assertImageAccessAvailable(access, summary);
    return { upstreamId: knownUpstreamId, publicId, summary };
  }
  if (fetchError && ![400, 401, 402, 403, 404, 429].includes(fetchError.status)) {
    throw imageError(502,
      'Liste des modèles indisponible pour le moment. Réessaie dans un moment.',
      'upstream_unavailable', fetchError.retryAfter);
  }
  if (fetchError) {
    const [status, message, code] = neutralUpstreamError(fetchError.status, access);
    throw imageError(status, message, code, fetchError.retryAfter);
  }
  throw imageError(400,
    'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
    'unknown_model');
}
async function resolveGuestImageModel(guest, access, publicIdRaw) {
  const publicId = typeof publicIdRaw === 'string' ? publicIdRaw.trim() : '';
  if (!publicId || publicId.length > 200) {
    throw imageError(400, 'Choisis d’abord un modèle Image.', 'bad_request');
  }
  if (access === 'pro') {
    const catalog = await refreshProCatalog(true);
    const summary = catalog.models.find((m) => m.id === publicId);
    if (!summary) {
      if (catalog.state === 'fallback' && !catalog.models.length) {
        throw imageError(502,
          'Cartel Pro est temporairement indisponible. Réessaie dans un moment.',
          'upstream_unavailable');
      }
      throw imageError(403,
        'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    const upstreamId = resolvePublicModel('pro', ENV.proKey, publicId) ||
      knownImageUpstreamId('pro', publicId);
    if (!upstreamId) {
      throw imageError(403,
        'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    assertImageAccessAvailable(access, summary);
    return { upstreamId, publicId, summary };
  }
  const allowed = allowedModelsForAccess(access);
  const publicIds = publicModelIds(allowed);
  const upstreamId = allowed.find((id) => publicIds.get(id) === publicId) ||
    (allowed.includes(publicId) ? publicId : null);
  if (!upstreamId) {
    throw imageError(403,
      'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
  }
  const resolvedPublicId = publicIds.get(upstreamId);
  let raw = upstreamId;
  try {
    const rawModels = await fetchUpstreamModelsRaw(access, upstreamKey(access));
    raw = rawModels.find((m) => m.id === upstreamId) || upstreamId;
  } catch { /* modèle autorisé conservé ; capacité documentée ou refus simple */ }
  const summary = guestModelSummary(raw, access, resolvedPublicId);
  assertImageAccessAvailable(access, summary);
  return { upstreamId, publicId: resolvedPublicId, summary };
}
function validateImageRequest(access, body, summary) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 4000) {
    throw imageError(400,
      'Décris l’image à générer, en 4 000 caractères maximum.', 'bad_request');
  }
  if (body.n !== undefined && body.n !== 1) {
    throw imageError(400, 'Une seule image à la fois.', 'bad_request');
  }
  let size = typeof body.size === 'string' && body.size.trim()
    ? body.size.trim() : null;
  if (size && summary && Array.isArray(summary.imageSizes) &&
      summary.imageSizes.length && !summary.imageSizes.includes(size)) {
    throw imageError(400,
      'Cette taille n’est pas prise en charge par ce modèle.', 'image_size_unsupported');
  }
  if (size && !/^(?:\d{2,5}x\d{2,5}|\d{1,2}:\d{1,2})$/.test(size)) {
    throw imageError(400, 'Taille d’image invalide.', 'bad_request');
  }
  return { prompt, size };
}
function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e &&
      buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}
function imageDataUrl(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length ||
      buffer.length > 12 * 1024 * 1024) {
    throw imageError(502, 'Image reçue trop volumineuse ou illisible.',
      'image_response_invalid');
  }
  const mime = detectImageMime(buffer);
  if (!mime) {
    throw imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid');
  }
  return 'data:' + mime + ';base64,' + buffer.toString('base64');
}
function isPrivateImageHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '::1') return true;
  const parts = host.split('.').map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n))) {
    return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 169 && parts[1] === 254);
  }
  return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80');
}
function fetchRemoteImageDataUrl(rawUrl, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(String(rawUrl || '')); } catch {
      reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
      return;
    }
    const testLocal = Boolean(testUpstreamBase()) &&
      ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
    if ((target.protocol !== 'https:' && !testLocal) ||
        (!testLocal && isPrivateImageHost(target.hostname)) ||
        target.username || target.password) {
      reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
      return;
    }
    const transport = target.protocol === 'http:' ? http : https;
    const req = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      path: target.pathname + target.search,
      method: 'GET',
      headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif' },
    }, (res) => {
      const status = res.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location &&
          redirectsLeft > 0) {
        res.resume();
        res.on('end', () => {
          fetchRemoteImageDataUrl(
            new URL(res.headers.location, target).toString(), redirectsLeft - 1)
            .then(resolve, reject);
        });
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) {
          req.destroy();
          reject(imageError(502, 'Image reçue trop volumineuse.', 'image_response_invalid'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve(imageDataUrl(Buffer.concat(chunks))); }
        catch (err) { reject(err); }
      });
      res.on('error', () => reject(imageError(502,
        'Image reçue illisible. Réessaie.', 'image_response_invalid')));
    });
    req.setTimeout(60000, () => req.destroy(new Error('image-download-timeout')));
    req.on('error', () => reject(imageError(502,
      'Image reçue illisible. Réessaie.', 'image_response_invalid')));
    req.end();
  });
}
async function imageFromUpstreamPayload(payload) {
  const item = payload && Array.isArray(payload.data) && payload.data[0]
    ? payload.data[0] : (payload || {});
  const b64 = item.b64_json || item.base64 || item.image_base64 ||
    payload.b64_json || payload.base64;
  if (typeof b64 === 'string' && b64) {
    const clean = b64.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
    if (clean.length > 18 * 1024 * 1024 || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) {
      throw imageError(502, 'Image reçue trop volumineuse ou illisible.',
        'image_response_invalid');
    }
    return imageDataUrl(Buffer.from(clean, 'base64'));
  }
  const url = item.url || item.image_url || payload.url || payload.image_url;
  if (typeof url === 'string' && url) {
    if (url.startsWith('data:image/')) {
      const comma = url.indexOf(',');
      if (comma < 0) throw imageError(502, 'Image reçue illisible. Réessaie.',
        'image_response_invalid');
      return imageDataUrl(Buffer.from(url.slice(comma + 1), 'base64'));
    }
    return fetchRemoteImageDataUrl(url, 3);
  }
  throw imageError(502, 'Aucune image reçue. Réessaie.', 'image_response_invalid');
}
function callImageUpstreamOnce(access, key, upstreamId, prompt, size, publicId,
    idempotencyKey) {
  return new Promise((resolve, reject) => {
    const needsUrl = access === 'standard' &&
      /nano-banana-3-(?:4k|8k)$/.test(upstreamId);
    // Pro v19 : model, prompt, size et n sont documentés.
    // Standard : n, size et response_format sont documentés.
    const payload = access === 'pro'
      ? { model: upstreamId, prompt, n: 1, ...(size ? { size } : {}) }
      : { model: upstreamId, prompt, n: 1,
          response_format: needsUrl ? 'url' : 'b64_json',
          ...(size ? { size } : {}) };
    const headers = access === 'standard'
      ? { 'Idempotency-Key': idempotencyKey } : {};
    const req = requestUpstreamWithKey(access, 'image', key, payload,
      (upstreamRes) => {
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (chunk) => {
          total += chunk.length;
          if (total > 24 * 1024 * 1024) {
            req.destroy();
            reject(imageError(502, 'Image reçue trop volumineuse.',
              'image_response_invalid'));
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', async () => {
          const status = upstreamRes.statusCode || 502;
          if (status < 200 || status >= 300) {
            const [code, message, errCode] = neutralUpstreamError(status, access);
            reject(imageError(code,
              status === 400
                ? 'Image refusée : modèle, taille ou description refusés. Vérifie puis réessaie.'
                : message,
              errCode, upstreamRes.headers['retry-after']));
            return;
          }
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const image = await imageFromUpstreamPayload(data);
            resolve({ image, model: publicId, size: size || null });
          } catch (err) {
            reject(err && err.code ? err : imageError(502,
              'Image reçue illisible. Réessaie.', 'image_response_invalid'));
          }
        });
        upstreamRes.on('error', () => reject(imageError(502,
          'Génération d’image indisponible pour le moment. Réessaie.',
          'upstream_error')));
      }, headers);
    req.on('error', (err) => {
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      const [code, message, errCode] = neutralUpstreamError(status, access);
      reject(imageError(code, message, errCode));
    });
  });
}
async function callImageUpstream(access, key, upstreamId, prompt, size, publicId) {
  const idempotencyKey = crypto.randomUUID();
  try {
    return await callImageUpstreamOnce(access, key, upstreamId, prompt, size,
      publicId, idempotencyKey);
  } catch (err) {
    const retryAfter = Number(retryAfterHeader(err && err.retryAfter));
    if (err && [429, 500, 502, 503, 504].includes(err.status) &&
        err.code !== 'image_response_invalid' &&
        (!retryAfter || retryAfter <= 2)) {
      await new Promise((resolve) => setTimeout(resolve,
        retryAfter ? retryAfter * 1000 : 300));
      return callImageUpstreamOnce(access, key, upstreamId, prompt, size,
        publicId, idempotencyKey);
    }
    throw err;
  }
}
function sendImageError(res, err, access, guest) {
  const status = err && err.status ? err.status : 502;
  let message = err && err.message
    ? err.message : 'Génération d’image indisponible pour le moment. Réessaie.';
  let code = err && err.code ? err.code : 'upstream_error';
  if (guest && status === 401) {
    message = 'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.';
    code = 'guest_access_not_configured';
    return sendJsonError(res, 503, message, code);
  }
  if (guest && status === 402) {
    message = 'Solde ou crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.';
  }
  const retry = retryAfterHeader(err && err.retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, status, message, code,
    retry ? { 'Retry-After': retry } : {});
}


/* ---------------- Projets ZIP v18 ----------------
   Le modèle produit un objet JSON strict. Le serveur valide chaque chemin
   et chaque contenu, assemble un ZIP déterministe sans dépendance, puis
   renvoie le fichier en base64 dans la réponse même origine. Aucun code
   généré n'est exécuté. Les fichiers joints restent en mémoire le temps
   de la demande et ne sont jamais écrits sur disque. */
const PROJECT_LIMITS = {
  promptChars: 12000,
  inputFiles: 80,
  inputFileBytes: 512 * 1024,
  inputTotalBytes: 2 * 1024 * 1024,
  outputFiles: 80,
  outputFileBytes: 512 * 1024,
  outputTotalBytes: 4 * 1024 * 1024,
  pathChars: 220,
  depth: 10,
  zipBytes: 8 * 1024 * 1024,
  zipEntries: 120,
  zipEntryBytes: 2 * 1024 * 1024,
  zipTotalBytes: 8 * 1024 * 1024,
  zipRatio: 100,
};
const PROJECT_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.html', '.htm', '.css',
  '.scss', '.sass', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.py', '.rb', '.php', '.java', '.kt', '.kts', '.swift', '.go', '.rs',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.sh', '.bash', '.zsh', '.ps1',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.env.example',
  '.xml', '.svg', '.sql', '.csv', '.tsv', '.gitignore', '.dockerignore',
  '.editorconfig', '.npmrc', '.nvmrc', '.prettierrc', '.eslintrc',
]);
const PROJECT_BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.bin', '.com', '.msi', '.dmg', '.pkg',
  '.deb', '.rpm', '.apk', '.ipa', '.jar', '.war', '.class', '.pyc', '.o',
  '.a', '.lib', '.obj', '.scr', '.cpl', '.sys', '.drv', '.ocx', '.vxd',
]);
let activeOwnerProjects = 0;
function projectError(status, message, code, retryAfter) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.retryAfter = retryAfter || null;
  return err;
}
function projectExtension(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.env.example')) return '.env.example';
  const base = lower.split('/').pop();
  if (['dockerfile', 'makefile', 'license', 'readme', 'procfile', 'gemfile',
    'rakefile', 'vagrantfile'].includes(base)) return '.txt';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}
function validateProjectPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  let name = rawPath.trim().replace(/\\/g, '/');
  if (!name || name.length > PROJECT_LIMITS.pathChars) return null;
  if (name.startsWith('/') || name.startsWith('~') || /^[A-Za-z]:/.test(name)) return null;
  if (/[\0-\x1f\x7f]/.test(name)) return null;
  const parts = name.split('/');
  if (parts.length > PROJECT_LIMITS.depth) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
    if (part.length > 100 || /[<>:"|?*]/.test(part)) return null;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part)) return null;
  }
  name = parts.join('/');
  const ext = projectExtension(name);
  if (PROJECT_BLOCKED_EXTENSIONS.has(ext)) return null;
  if (!PROJECT_TEXT_EXTENSIONS.has(ext)) return null;
  return name;
}
function projectWarningsFor(files) {
  const warnings = [];
  const secretPattern = /(?:sk-[A-Za-z0-9_-]{12,}|mgw_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
  const scriptPattern = /(?:curl|wget)[^\n|]*\|\s*(?:sh|bash)|rm\s+-rf\s+\/(?:\s|$)|Invoke-Expression|iex\s*\(/i;
  for (const file of files) {
    if (secretPattern.test(file.content)) {
      warnings.push('Un secret possible a été repéré dans ' + file.path + '. Vérifie avant de partager.');
    }
    if (scriptPattern.test(file.content)) {
      warnings.push('Une commande sensible a été repérée dans ' + file.path + '. Vérifie avant de lancer.');
    }
  }
  return [...new Set(warnings)].slice(0, 8);
}
function validateProjectFiles(rawFiles, limits, label) {
  if (!Array.isArray(rawFiles)) {
    throw projectError(400, label + ' invalides.', 'project_files_invalid');
  }
  if (rawFiles.length > limits.files) {
    throw projectError(400,
      'Trop de fichiers : ' + limits.files + ' maximum.', 'project_too_many_files');
  }
  const seen = new Set();
  const files = [];
  let total = 0;
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw projectError(400, label + ' invalides.', 'project_files_invalid');
    }
    const name = validateProjectPath(raw.path);
    if (!name) {
      throw projectError(400,
        'Chemin ou type de fichier refusé : ' + String(raw.path || '').slice(0, 80),
        'project_path_refused');
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw projectError(400, 'Fichier en double : ' + name, 'project_duplicate_file');
    }
    seen.add(key);
    if (typeof raw.content !== 'string') {
      throw projectError(400, 'Contenu invalide pour ' + name + '.', 'project_files_invalid');
    }
    if (raw.content.includes('\0')) {
      throw projectError(400, 'Fichier binaire refusé : ' + name, 'project_binary_refused');
    }
    const bytes = Buffer.byteLength(raw.content, 'utf8');
    if (bytes > limits.fileBytes) {
      throw projectError(400,
        'Fichier trop volumineux : ' + name + ' (512 Ko maximum).',
        'project_file_too_large');
    }
    total += bytes;
    if (total > limits.totalBytes) {
      throw projectError(400,
        'Projet trop volumineux (' + Math.round(limits.totalBytes / 1024 / 1024) + ' Mo maximum).',
        'project_too_large');
    }
    files.push({ path: name, content: raw.content, size: bytes });
  }
  return files;
}
function validateProjectRequest(body) {
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!model || model.length > 200) {
    throw projectError(400, 'Choisis d’abord un modèle.', 'bad_request');
  }
  if (!prompt || prompt.length > PROJECT_LIMITS.promptChars) {
    throw projectError(400,
      'Décris le projet ou la modification, en 12 000 caractères maximum.',
      'bad_request');
  }
  const inputFiles = validateProjectFiles(
    body.files === undefined ? [] : body.files,
    { files: PROJECT_LIMITS.inputFiles,
      fileBytes: PROJECT_LIMITS.inputFileBytes,
      totalBytes: PROJECT_LIMITS.inputTotalBytes },
    'Fichiers joints');
  const projectName = typeof body.projectName === 'string'
    ? body.projectName.trim().slice(0, 80) : '';
  return { model, prompt, inputFiles, projectName };
}
function projectSystemPrompt(hasInput) {
  return [
    'Tu es un générateur de projet logiciel complet.',
    'Réponds uniquement avec un objet JSON valide, sans markdown, sans commentaire et sans texte avant ou après.',
    'Format exact : {"projectName":"nom-court","summary":"résumé simple en français","files":[{"path":"README.md","content":"contenu complet"}],"deleted":[]}',
    'Chaque content contient le fichier entier, avec son indentation exacte et ses sauts de ligne.',
    'Chemins relatifs sûrs uniquement, sans ../, sans chemin absolu, sans fichier binaire ou exécutable.',
    'Maximum 80 fichiers, 512 Ko par fichier et 4 Mo au total.',
    hasInput
      ? 'Modifie le projet joint selon la demande. Renvoie tous les fichiers du projet final, y compris ceux inchangés. Mets dans deleted les chemins supprimés.'
      : 'Crée un projet complet et cohérent, avec README et les fichiers de configuration utiles.',
    'Ne mets aucun secret réel. Utilise des exemples clairement fictifs quand une valeur est nécessaire.',
  ].join('\n');
}
function projectUserPrompt(request) {
  const parts = ['Demande :\n' + request.prompt];
  if (request.projectName) parts.push('Nom souhaité : ' + request.projectName);
  if (request.inputFiles.length) {
    parts.push('Projet joint, fichiers complets :');
    for (const file of request.inputFiles) {
      parts.push('\n--- FICHIER ' + file.path + ' ---\n' + file.content);
    }
  }
  return parts.join('\n\n');
}
function extractProjectJson(text) {
  const raw = String(text || '').trim();
  const candidates = [raw];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) candidates.push(fenced[1].trim());
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* candidat suivant */ }
  }
  return null;
}
function parseProjectResponse(text, request) {
  const parsed = extractProjectJson(text);
  if (!parsed) {
    throw projectError(502,
      'Le modèle n’a pas renvoyé un projet lisible. Réessaie ou choisis un autre modèle.',
      'project_format_invalid');
  }
  const files = validateProjectFiles(parsed.files,
    { files: PROJECT_LIMITS.outputFiles,
      fileBytes: PROJECT_LIMITS.outputFileBytes,
      totalBytes: PROJECT_LIMITS.outputTotalBytes },
    'Fichiers du projet');
  if (!files.length) {
    throw projectError(502,
      'Le modèle n’a renvoyé aucun fichier. Réessaie ou précise ta demande.',
      'project_empty');
  }
  let projectName = typeof parsed.projectName === 'string'
    ? parsed.projectName.trim() : '';
  projectName = projectName.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!projectName) projectName = 'cartel-ai-projet';
  const summary = typeof parsed.summary === 'string'
    ? parsed.summary.trim().slice(0, 600) : 'Projet prêt.';
  const deletedRaw = Array.isArray(parsed.deleted) ? parsed.deleted : [];
  const deleted = [];
  for (const item of deletedRaw.slice(0, PROJECT_LIMITS.outputFiles)) {
    const name = validateProjectPath(item);
    if (name && !deleted.includes(name)) deleted.push(name);
  }
  const before = new Map(request.inputFiles.map((file) => [file.path, file.content]));
  const after = new Map(files.map((file) => [file.path, file.content]));
  const added = files.filter((file) => !before.has(file.path)).map((file) => file.path);
  const modified = files.filter((file) =>
    before.has(file.path) && before.get(file.path) !== file.content).map((file) => file.path);
  const unchanged = files.filter((file) =>
    before.has(file.path) && before.get(file.path) === file.content).map((file) => file.path);
  const removed = [...new Set([
    ...deleted.filter((name) => before.has(name) && !after.has(name)),
    ...request.inputFiles.map((file) => file.path).filter((name) => !after.has(name)),
  ])];
  return {
    projectName,
    summary,
    files,
    changes: { added, modified, removed, unchanged },
    warnings: projectWarningsFor(files),
  };
}
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();
function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
function buildProjectZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  // Date fixe 2026-01-01 : ZIP reproductible, aucun horodatage personnel.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const data = Buffer.from(file.content, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const stored = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // noms UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + stored.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  const zip = Buffer.concat([...localParts, ...centralParts, end]);
  if (zip.length > PROJECT_LIMITS.zipBytes) {
    throw projectError(400, 'Projet ZIP trop volumineux.', 'project_too_large');
  }
  return zip;
}
function callProjectChatOnce(access, key, upstreamModel, messages, maxTokens) {
  return new Promise((resolve, reject) => {
    const payload = {
      model: upstreamModel,
      messages,
      stream: false,
      max_tokens: maxTokens,
    };
    payload.temperature = 0.2;
    const req = requestUpstreamWithKey(access, 'chat', key, payload,
      (upstreamRes) => {
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (chunk) => {
          total += chunk.length;
          if (total > 8 * 1024 * 1024) {
            req.destroy();
            reject(projectError(502,
              'Projet reçu trop volumineux. Demande un projet plus petit.',
              'project_response_too_large'));
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', () => {
          const status = upstreamRes.statusCode || 502;
          if (status < 200 || status >= 300) {
            const [code, message, errCode] = neutralUpstreamError(status, access);
            reject(projectError(code, message, errCode,
              upstreamRes.headers['retry-after']));
            return;
          }
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
            const message = choice && (choice.message || choice.delta);
            let content = message ? message.content : '';
            if (Array.isArray(content)) {
              content = content.map((part) =>
                part && typeof part.text === 'string' ? part.text : '').join('');
            }
            if (typeof content !== 'string' || !content.trim()) {
              reject(projectError(502,
                'Le modèle n’a renvoyé aucun projet. Réessaie.',
                'project_empty'));
              return;
            }
            resolve(content);
          } catch {
            reject(projectError(502,
              'Projet reçu illisible. Réessaie.', 'project_response_invalid'));
          }
        });
        upstreamRes.on('error', () => reject(projectError(502,
          'Création du projet indisponible pour le moment. Réessaie.',
          'upstream_error')));
      });
    req.on('error', (err) => {
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      const [code, message, errCode] = neutralUpstreamError(status, access);
      reject(projectError(code, message, errCode));
    });
  });
}
async function generateProject(access, key, upstreamModel, publicId, request) {
  const messages = [
    { role: 'system', content: projectSystemPrompt(request.inputFiles.length > 0) },
    { role: 'user', content: projectUserPrompt(request) },
  ];
  const maxTokens = access === 'pro' ? 32000 : 64000;
  let text;
  try {
    text = await callProjectChatOnce(access, key, upstreamModel, messages, maxTokens);
  } catch (err) {
    // Pro : si max_tokens est refusé, un seul nouvel essai sans ce paramètre.
    if (access === 'pro' && err && err.status === 400) {
      const retryMessages = messages;
      text = await new Promise((resolve, reject) => {
        const payload = { model: upstreamModel, messages: retryMessages, stream: false, temperature: 0.2 };
        const req = requestUpstreamWithKey(access, 'chat', key, payload, (upstreamRes) => {
          const chunks = [];
          upstreamRes.on('data', (chunk) => chunks.push(chunk));
          upstreamRes.on('end', () => {
            const status = upstreamRes.statusCode || 502;
            if (status < 200 || status >= 300) {
              const [code, message, errCode] = neutralUpstreamError(status, access);
              reject(projectError(code, message, errCode));
              return;
            }
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const content = data.choices[0].message.content;
              resolve(typeof content === 'string' ? content : '');
            } catch {
              reject(projectError(502, 'Projet reçu illisible. Réessaie.',
                'project_response_invalid'));
            }
          });
        });
        req.on('error', () => reject(projectError(502,
          'Création du projet indisponible pour le moment. Réessaie.',
          'upstream_error')));
      });
    } else {
      throw err;
    }
  }
  let project;
  try {
    project = parseProjectResponse(text, request);
  } catch (firstError) {
    if (!firstError || firstError.code !== 'project_format_invalid') throw firstError;
    // Une réparation de format, dans la même demande et le même quota.
    const repairMessages = [
      ...messages,
      { role: 'assistant', content: text.slice(0, 120000) },
      { role: 'user', content: 'Ta réponse ne respectait pas le format. Renvoie uniquement l’objet JSON exact demandé, avec tous les fichiers complets.' },
    ];
    const repaired = await callProjectChatOnce(
      access, key, upstreamModel, repairMessages, maxTokens);
    project = parseProjectResponse(repaired, request);
  }
  const zip = buildProjectZip(project.files);
  return {
    projectName: project.projectName,
    fileName: project.projectName + '.zip',
    summary: project.summary,
    model: publicId,
    files: project.files.map((file) => ({
      path: file.path,
      size: file.size,
      preview: file.content.slice(0, 1200),
    })),
    changes: project.changes,
    warnings: project.warnings,
    zipSize: zip.length,
    zipBase64: zip.toString('base64'),
  };
}
function sendProjectError(res, err, access, guest) {
  const status = err && err.status ? err.status : 502;
  let message = err && err.message
    ? err.message : 'Création du projet indisponible pour le moment. Réessaie.';
  let code = err && err.code ? err.code : 'upstream_error';
  if (guest && status === 401) {
    message = 'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.';
    code = 'guest_access_not_configured';
    return sendJsonError(res, 503, message, code);
  }
  if (guest && status === 402) {
    message = 'Crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.';
  }
  const retry = retryAfterHeader(err && err.retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, status, message, code,
    retry ? { 'Retry-After': retry } : {});
}

function requireGuest(req, res) {
  if (!guestReady()) {
    sendJsonError(res, 503, 'L’accès invité n’est pas encore configuré.', 'guest_not_configured');
    return null;
  }
  const guest = guestFromRequest(req);
  if (!guest) {
    sendJsonError(res, 401, 'Session invité expirée ou révoquée. Entre à nouveau le code d’accès.', 'guest_unauthorized');
    return null;
  }
  return guest;
}
function requireGuestPseudo(guest, res) {
  if (!guestNeedsPseudo(guest)) return true;
  sendJsonError(res, 409, 'Choisis d’abord ton pseudo pour continuer.',
    'guest_pseudo_required');
  return false;
}
function requireAdmin(req, res) {
  if (!ADMIN_CONFIGURED || state.dataError) {
    sendJsonError(res, 503, 'Le dashboard admin n’est pas encore configuré.', 'admin_not_configured');
    return false;
  }
  if (!adminFromRequest(req)) {
    sendJsonError(res, 401, 'Connexion admin requise.', 'admin_unauthorized');
    return false;
  }
  return true;
}
function validateGuestMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1) return null;
  // Limite documentée Pro : 256 messages. Historique tronqué proprement
  // (message système conservé + derniers échanges), jamais rejeté en bloc.
  if (messages.length > 256) {
    const first = messages[0];
    messages = first && first.role === 'system'
      ? [first, ...messages.slice(-255)] : messages.slice(-256);
  }
  let totalChars = 0;
  const clean = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
        !['system', 'user', 'assistant'].includes(message.role)) return null;
    if (typeof message.content === 'string') {
      if (!message.content.trim() && message.role !== 'assistant') return null;
      if (message.content.length > 100000) return null;
      totalChars += message.content.length;
      clean.push({ role: message.role, content: message.content });
    } else if (Array.isArray(message.content)) {
      if (message.role !== 'user' || message.content.length < 1 || message.content.length > 4) return null;
      const parts = [];
      for (const part of message.content) {
        if (!part || typeof part !== 'object') return null;
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length <= 100000) {
          totalChars += part.text.length;
          parts.push({ type: 'text', text: part.text });
        } else if (part.type === 'image_url' && part.image_url &&
            typeof part.image_url.url === 'string' &&
            /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(part.image_url.url) &&
            part.image_url.url.length <= 1500000) {
          parts.push({ type: 'image_url', image_url: { url: part.image_url.url } });
        } else return null;
      }
      clean.push({ role: message.role, content: parts });
    } else return null;
    if (totalChars > 300000) return null;
  }
  return clean;
}

async function handleGuest(req, res, pathname) {
  refreshState();
  if (pathname === '/api/guest/me') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = guestReady() ? guestFromRequest(req) : null;
    // Session existante après redémarrage ou ajout de la clé serveur :
    // le catalogue Pro est relu ici, pas seulement au login.
    if (guest) await ensureGuestProCatalog(guest);
    return sendJson(res, 200, guestSessionPayload(guest));
  }

  if (pathname === '/api/guest/login') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    if (!guestReady()) {
      req.resume();
      return sendJsonError(res, 503, 'L’accès invité n’est pas encore configuré.', 'guest_not_configured');
    }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    if (loginRateLimited(req, 'guest')) {
      req.resume();
      return sendJsonError(res, 429, 'Trop de tentatives. Réessaie dans quelques minutes.', 'rate_limited',
        { 'Retry-After': '900' });
    }
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    const currentGuest = guestFromRequest(req);
    const namedGuest = code && code.length <= 128 ? namedGuestFromCode(code) : null;

    // Invitation personnelle : le code contient l'identifiant court de
    // l'invité, ce qui permet de vérifier un seul hash scrypt. Il est
    // consommé atomiquement à la première connexion réussie.
    if (namedGuest && verifyGuestCode(code, namedGuest.codeHash)) {
      if (namedGuest.codeStatus === 'revoked') {
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 403,
          'Cette invitation a été révoquée. Demande un nouveau code à l’administrateur.',
          'guest_invitation_revoked');
      }
      if (namedGuest.codeStatus === 'used') {
        if (currentGuest && currentGuest.id === namedGuest.id) {
          clearLoginFailures(req, 'guest');
          if (guestProAllowed(namedGuest)) await refreshProCatalog(false);
          namedGuest.lastSeenAt = Date.now();
          try { saveState(); } catch { /* session déjà valide en mémoire */ }
          notifyAdmin();
          return sendJson(res, 200, guestSessionPayload(namedGuest));
        }
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 403,
          'Ce code d’invitation a déjà été utilisé. Il ne peut pas connecter un autre appareil.',
          'guest_invitation_used');
      }
      if (namedGuest.codeStatus !== 'pending') {
        recordLoginFailure(req, 'guest');
        return sendJsonError(res, 401, 'Code d’accès incorrect.', 'guest_bad_code');
      }
      clearLoginFailures(req, 'guest');
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      const previous = {
        codeStatus: namedGuest.codeStatus,
        codeUsedAt: namedGuest.codeUsedAt,
        activatedAt: namedGuest.activatedAt,
        sessionHash: namedGuest.sessionHash,
        expiresAt: namedGuest.expiresAt,
        lastSeenAt: namedGuest.lastSeenAt,
      };
      namedGuest.codeStatus = 'used';
      namedGuest.codeUsedAt = now;
      namedGuest.activatedAt = now;
      namedGuest.sessionHash = sessionHash(token);
      namedGuest.expiresAt = now + state.settings.sessionDays * 24 * 60 * 60 * 1000;
      namedGuest.lastSeenAt = now;
      if (guestProAllowed(namedGuest)) await refreshProCatalog(false);
      try { saveState(); } catch {
        Object.assign(namedGuest, previous);
        return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
      }
      const value = namedGuest.id + '.' + token;
      notifyAdmin();
      return sendJson(res, 200, guestSessionPayload(namedGuest),
        { 'Set-Cookie': cookieHeader(GUEST_COOKIE,
        value + '.' + signValue(value), state.settings.sessionDays * 24 * 60 * 60) });
    }

    // Compatibilité v9/v10 : le code commun reste un accès générique
    // distinct, activé par défaut et désactivable au dashboard. Désactiver
    // le code commun bloque les nouvelles connexions génériques, sans
    // déconnecter brutalement les sessions déjà ouvertes.
    if (!code || code.length > 128 || !verifyGuestCode(code, state.guestCodeHash)) {
      recordLoginFailure(req, 'guest');
      return sendJsonError(res, 401, 'Code d’accès incorrect.', 'guest_bad_code');
    }
    if (!state.settings.sharedCodeEnabled) {
      recordLoginFailure(req, 'guest');
      return sendJsonError(res, 403,
        'Le code commun est désactivé. Utilise ton code d’invitation personnel.',
        'guest_shared_code_disabled');
    }
    clearLoginFailures(req, 'guest');
    let guest = currentGuest;
    let setCookie = null;
    if (!guest) {
      if (occupiedGuestCount() >= state.settings.maxGuests) {
        return sendJsonError(res, 403,
          'Le nombre maximum d’invités est atteint. Demande à l’administrateur de libérer une place.',
          'guest_full');
      }
      const now = Date.now();
      const token = crypto.randomBytes(32).toString('base64url');
      guest = {
        id: crypto.randomBytes(6).toString('hex'),
        kind: 'shared',
        name: null,
        pseudo: null,
        pseudoHistory: [],
        pseudoChangedAt: null,
        proAllowed: false,
        messageQuota: DEFAULT_MESSAGE_QUOTA,
        messagesUsed: 0,
        quotaMigratedAt: null,
        tokenQuota: null,
        quotaRepairedAt: null,
        tokensUsed: 0,
        estimatedTokensUsed: 0,
        codeHash: null,
        codeStatus: null,
        codeCreatedAt: null,
        codeUsedAt: null,
        revokedAt: null,
        statusBeforeRevoke: null,
        restoredAt: null,
        activatedAt: now,
        sessionHash: sessionHash(token),
        createdAt: now,
        lastSeenAt: now,
        expiresAt: now + state.settings.sessionDays * 24 * 60 * 60 * 1000,
        usage: { date: todayKey(), count: 0, tokens: 0 },
        totalMessages: 0,
      };
      state.guests.push(guest);
      try { saveState(); } catch {
        state.guests = state.guests.filter((g) => g !== guest);
        return sendJsonError(res, 500, 'Impossible d’enregistrer la session invité.', 'server_error');
      }
      const value = guest.id + '.' + token;
      setCookie = cookieHeader(GUEST_COOKIE, value + '.' + signValue(value),
        state.settings.sessionDays * 24 * 60 * 60);
    } else {
      guest.lastSeenAt = Date.now();
      try { saveState(); } catch { /* session déjà valide en mémoire */ }
    }
    notifyAdmin();
    return sendJson(res, 200, guestSessionPayload(guest),
      setCookie ? { 'Set-Cookie': setCookie } : {});
  }


  if (pathname === '/api/guest/pseudo') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    const guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    let pseudo;
    try { pseudo = validatePseudo(body.pseudo); } catch (err) {
      return sendJsonError(res, 400, err.message, 'invalid_pseudo');
    }
    if (guest.pseudo && normalizePseudoKey(guest.pseudo) === normalizePseudoKey(pseudo)) {
      return sendJson(res, 200, guestSessionPayload(guest));
    }
    // Anti-abus : premier choix libre, changement volontaire une fois
    // tous les 30 jours. L'admin peut renommer ou réinitialiser à tout moment.
    if (guest.pseudo && guest.pseudoChangedAt &&
        Date.now() - guest.pseudoChangedAt < 30 * 24 * 60 * 60 * 1000) {
      return sendJsonError(res, 429,
        'Tu pourras changer de pseudo dans 30 jours. Demande à l’administrateur si besoin.',
        'guest_pseudo_cooldown');
    }
    if (pseudoTaken(pseudo, guest.id)) {
      return sendJson(res, 409, {
        error: { message: 'Ce pseudo est déjà pris. Choisis-en un autre.',
          code: 'guest_pseudo_taken' },
        suggestions: pseudoSuggestions(pseudo),
      });
    }
    const previous = {
      pseudo: guest.pseudo,
      pseudoChangedAt: guest.pseudoChangedAt,
      pseudoHistory: clone(guest.pseudoHistory || []),
    };
    setGuestPseudo(guest, pseudo, 'guest');
    guest.lastSeenAt = Date.now();
    try {
      saveState();
      if (!verifyPersistedGuest(guest.id, { pseudo })) throw new Error('persist-verify');
    } catch {
      Object.assign(guest, previous);
      try { saveState(); } catch { /* ancien pseudo conservé en mémoire */ }
      return sendJsonError(res, 500, 'Impossible d’enregistrer ton pseudo.', 'server_error');
    }
    notifyAdmin();
    notifyGuest(guest, 'guest');
    return sendJson(res, 200, guestSessionPayload(guest));
  }

  if (pathname === '/api/guest/logout') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    const guest = guestReady() ? guestFromRequest(req) : null;
    if (guest) {
      if (guest.kind === 'named') {
        // Déconnexion = session invalidée seulement. Le code reste consommé,
        // le quota et l'historique restent attachés à l'invité nommé.
        guest.sessionHash = null;
        guest.expiresAt = null;
      } else {
        state.guests = state.guests.filter((g) => g.id !== guest.id);
      }
      try { saveState(); } catch { /* cookie effacé dans tous les cas */ }
      notifyAdmin();
    }
    return sendJson(res, 200, { authenticated: false },
      { 'Set-Cookie': clearCookieHeader(GUEST_COOKIE) });
  }

  if (pathname === '/api/guest/events') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = requireGuest(req, res);
    if (!guest) return;
    await ensureGuestProCatalog(guest);
    if (res.destroyed || res.writableEnded) return;
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    }));
    let clients = guestEventClients.get(guest.id);
    if (!clients) { clients = new Set(); guestEventClients.set(guest.id, clients); }
    clients.add(res);
    res.write('retry: 3000\n');
    res.write('event: guest\ndata: ' + JSON.stringify(guestEventPayload(guest)) + '\n\n');
    const cleanup = () => {
      clients.delete(res);
      if (!clients.size) guestEventClients.delete(guest.id);
    };
    req.on('close', cleanup);
    res.on('close', cleanup);
    return;
  }

  if (pathname === '/api/guest/heartbeat') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    const guest = requireGuest(req, res);
    if (!guest) return;
    await ensureGuestProCatalog(guest);
    const now = Date.now();
    const shouldPersist = now - guest.lastSeenAt >= 10000;
    guest.lastSeenAt = now;
    if (shouldPersist) {
      try { saveState(); } catch { /* présence conservée en mémoire */ }
    }
    notifyAdmin();
    return sendJson(res, 200, guestSessionPayload(guest));
  }

  if (pathname === '/api/guest/models') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    const guest = requireGuest(req, res);
    if (!guest) return;
    if (!state.settings.guestEnabled) {
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    guest.lastSeenAt = Date.now();
    const accesses = { standard: [], pro: [], max: [] };
    const data = [];
    for (const access of ['standard', 'max']) {
      if (!state.settings.allowedAccess[access] || !upstreamKey(access)) continue;
      const allowed = [...new Set(allowedModelsForAccess(access))];
      if (!allowed.length) continue;
      const publicIds = publicModelIds(allowed);
      // Correction v15.2 : les modèles autorisés par l'admin sont la
      // source de vérité de l'affichage invité. La liste amont ne sert
      // qu'à enrichir les métadonnées des modèles correspondants ; elle
      // ne peut plus faire disparaître un accès autorisé et configuré,
      // que l'appel échoue (400, 401, 402, 403, 404, 429, 5xx) ou
      // renvoie des identifiants différents. L'échec reste visible dans
      // le diagnostic admin, et un message réel échoue avec une erreur
      // française claire sans consommer le quota.
      const rawById = new Map();
      try {
        const rawModels = await fetchUpstreamModelsRaw(access, upstreamKey(access));
        for (const raw of rawModels) {
          if (raw && typeof raw.id === 'string' && !rawById.has(raw.id)) {
            rawById.set(raw.id, raw);
          }
        }
        const matched = allowed.filter((id) => rawById.has(id)).length;
        lastAccessChecks[access] = {
          state: matched === allowed.length ? 'ok' : 'different',
          upstreamStatus: 200,
          authorizedCount: allowed.length,
          matchedCount: matched,
          checkedAt: Date.now(),
        };
      } catch (err) {
        lastAccessChecks[access] = {
          state: 'fallback',
          upstreamStatus: err && err.status ? err.status : 502,
          authorizedCount: allowed.length,
          matchedCount: 0,
          checkedAt: Date.now(),
        };
      }
      for (const upstreamId of allowed) {
        const summary = guestModelSummary(
          rawById.get(upstreamId) || upstreamId, access,
          publicIds.get(upstreamId));
        accesses[access].push(summary);
        data.push(Object.assign({}, summary, { access }));
      }
    }
    // Pro v16 : tous les modèles activés pour la clé serveur, lus en
    // direct, uniquement si cette personne est autorisée individuellement.
    // Non autorisé ou code commun : aucun appel amont, aucun modèle Pro.
    if (guestProAllowed(guest)) {
      const catalog = await refreshProCatalog(true);
      for (const model of catalog.models) {
        const summary = Object.assign({}, model);
        delete summary.access;
        accesses.pro.push(summary);
        data.push(Object.assign({}, model));
      }
    }
    notifyAdmin();
    return sendJson(res, 200, { data, accesses, accessState: guestAccessState(guest) });
  }


  if (pathname === '/api/guest/image') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    const guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    if (!requireGuestPseudo(guest, res)) { req.resume(); return; }
    const body = await readJson(req, res, 64 * 1024);
    if (!body) return;
    const access = ['standard', 'pro', 'max'].includes(body.access) ? body.access
      : (body.access == null ? 'standard' : '');
    if (access === 'pro' && !guestProPersonAllowed(guest)) {
      return sendJsonError(res, 403,
        'Cartel Pro est réservé aux personnes autorisées. Demande à l’administrateur.',
        'guest_pro_forbidden');
    }
    if (!access || !state.settings.allowedAccess[access] || !upstreamKey(access)) {
      return sendJsonError(res, access === 'pro' ? 503 : 403,
        access === 'pro'
          ? 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.'
          : 'Cet accès n’est pas autorisé pour les invités.',
        access === 'pro' ? 'guest_pro_unavailable' : 'guest_access_forbidden');
    }
    let resolved;
    let request;
    try {
      resolved = await resolveGuestImageModel(guest, access, body.model);
      request = validateImageRequest(access, body, resolved.summary);
    } catch (err) {
      return sendImageError(res, err, access, true);
    }
    refreshState();
    if (guestMessagesRemaining(guest) <= 0) {
      return sendJsonError(res, 429,
        'Tu n’as plus de messages. Demande à l’administrateur de t’en ajouter.',
        'guest_message_quota_exhausted');
    }
    if (guest.usage.count >= state.settings.dailyPerGuest) {
      return sendJsonError(res, 429,
        'Limite quotidienne atteinte pour cet appareil invité. Réessaie demain.',
        'guest_daily_limit');
    }
    if (state.usage.count >= state.settings.dailyGlobal) {
      return sendJsonError(res, 429,
        'Limite quotidienne globale des invités atteinte. Réessaie demain.',
        'guest_global_limit');
    }
    if (activeGuestGenerations.has(guest.id)) {
      return sendJsonError(res, 429,
        'Une génération est déjà en cours pour cet invité. Attends sa fin.',
        'guest_busy', { 'Retry-After': '15' });
    }
    if (activeGenerations >= state.settings.maxConcurrent) {
      return sendJsonError(res, 429,
        'Trop de générations invitées en cours. Réessaie dans un moment.',
        'guest_concurrency_limit', { 'Retry-After': '15' });
    }
    if (access === 'pro') {
      const retryAfter = proRateRetryAfter(guest.id);
      if (retryAfter) {
        return sendJsonError(res, 429,
          'Trop de demandes Cartel Pro en peu de temps. Attends un moment puis réessaie.',
          'guest_pro_rate_limited', { 'Retry-After': String(retryAfter) });
      }
    }
    // 1 génération d'image = 1 message, réservé avant l'appel et
    // remboursé en cas d'échec final.
    guest.usage.count += 1;
    guest.messagesUsed = guestMessagesUsed(guest) + 1;
    guest.totalMessages += 1;
    state.usage.count += 1;
    guest.lastSeenAt = Date.now();
    activeGenerations += 1;
    activeGuestGenerations.add(guest.id);
    try { saveState(); } catch { /* compteurs conservés en mémoire */ }
    notifyAdmin();
    notifyGuest(guest, 'guest');
    try {
      const result = await callImageUpstream(access, upstreamKey(access),
        resolved.upstreamId, request.prompt, request.size, resolved.publicId);
      guest.lastSeenAt = Date.now();
      try { saveState(); } catch { /* compteurs conservés en mémoire */ }
      return sendJson(res, 200, Object.assign({}, result, {
        guest: guestSelfSummary(guest),
      }));
    } catch (err) {
      guest.usage.count = Math.max(0, guest.usage.count - 1);
      guest.messagesUsed = Math.max(0, guestMessagesUsed(guest) - 1);
      guest.totalMessages = Math.max(0, guest.totalMessages - 1);
      state.usage.count = Math.max(0, state.usage.count - 1);
      try { saveState(); } catch { /* remboursement conservé en mémoire */ }
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'guest');
      return sendImageError(res, err, access, true);
    } finally {
      activeGenerations = Math.max(0, activeGenerations - 1);
      activeGuestGenerations.delete(guest.id);
      notifyAdmin();
      notifyGuest(guest, 'guest');
    }
  }


  if (pathname === '/api/guest/project') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    const guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    if (!requireGuestPseudo(guest, res)) { req.resume(); return; }
    const body = await readJson(req, res, 6 * 1024 * 1024);
    if (!body) return;
    const access = ['standard', 'pro', 'max'].includes(body.access) ? body.access
      : (body.access == null ? 'standard' : '');
    if (access === 'pro' && !guestProPersonAllowed(guest)) {
      return sendJsonError(res, 403,
        'Cartel Pro est réservé aux personnes autorisées. Demande à l’administrateur.',
        'guest_pro_forbidden');
    }
    if (!access || !state.settings.allowedAccess[access] || !upstreamKey(access)) {
      return sendJsonError(res, access === 'pro' ? 503 : 403,
        access === 'pro'
          ? 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.'
          : 'Cet accès n’est pas autorisé pour les invités.',
        access === 'pro' ? 'guest_pro_unavailable' : 'guest_access_forbidden');
    }
    let request;
    try {
      request = validateProjectRequest(body);
    } catch (err) {
      return sendProjectError(res, err, access, true);
    }
    let upstreamModel = null;
    let publicModel = null;
    if (access === 'pro') {
      upstreamModel = resolvePublicModel('pro', ENV.proKey, request.model);
      if (!upstreamModel) {
        const catalog = await refreshProCatalog(true);
        upstreamModel = resolvePublicModel('pro', ENV.proKey, request.model);
        if (!upstreamModel && catalog.state === 'fallback' && !catalog.models.length) {
          return sendJsonError(res, 502,
            'Cartel Pro est temporairement indisponible. Réessaie dans un moment.',
            'upstream_unavailable');
        }
      }
      publicModel = request.model;
      const catalog = await refreshProCatalog(false).catch(() => null);
      const summary = catalog && catalog.models.find((m) => m.id === publicModel);
      if (summary && summary.imageGeneration === true) {
        return sendJsonError(res, 400,
          'Ce modèle génère des images. Choisis un modèle de discussion pour créer un projet.',
          'project_model_unsupported');
      }
    } else {
      const allowed = allowedModelsForAccess(access);
      const publicIds = publicModelIds(allowed);
      upstreamModel = allowed.find((id) => publicIds.get(id) === request.model) ||
        (allowed.includes(request.model) ? request.model : null);
      publicModel = upstreamModel ? publicIds.get(upstreamModel) : null;
      if (upstreamModel) {
        const summary = guestModelSummary(upstreamModel, access, publicModel);
        if (summary.imageGeneration === true) {
          return sendJsonError(res, 400,
            'Ce modèle génère des images. Choisis un modèle de discussion pour créer un projet.',
            'project_model_unsupported');
        }
      }
    }
    if (!upstreamModel) {
      return sendJsonError(res, 403,
        'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    refreshState();
    if (guestMessagesRemaining(guest) <= 0) {
      return sendJsonError(res, 429,
        'Tu n’as plus de messages. Demande à l’administrateur de t’en ajouter.',
        'guest_message_quota_exhausted');
    }
    if (guest.usage.count >= state.settings.dailyPerGuest) {
      return sendJsonError(res, 429,
        'Limite quotidienne atteinte pour cet appareil invité. Réessaie demain.',
        'guest_daily_limit');
    }
    if (state.usage.count >= state.settings.dailyGlobal) {
      return sendJsonError(res, 429,
        'Limite quotidienne globale des invités atteinte. Réessaie demain.',
        'guest_global_limit');
    }
    if (activeGuestGenerations.has(guest.id)) {
      return sendJsonError(res, 429,
        'Une génération est déjà en cours pour cet invité. Attends sa fin.',
        'guest_busy', { 'Retry-After': '15' });
    }
    if (activeGenerations >= state.settings.maxConcurrent) {
      return sendJsonError(res, 429,
        'Trop de générations invitées en cours. Réessaie dans un moment.',
        'guest_concurrency_limit', { 'Retry-After': '15' });
    }
    if (access === 'pro') {
      const retryAfter = proRateRetryAfter(guest.id);
      if (retryAfter) {
        return sendJsonError(res, 429,
          'Trop de demandes Cartel Pro en peu de temps. Attends un moment puis réessaie.',
          'guest_pro_rate_limited', { 'Retry-After': String(retryAfter) });
      }
    }
    // 1 projet = 1 message, réservé avant l'appel et remboursé en échec.
    guest.usage.count += 1;
    guest.messagesUsed = guestMessagesUsed(guest) + 1;
    guest.totalMessages += 1;
    state.usage.count += 1;
    guest.lastSeenAt = Date.now();
    activeGenerations += 1;
    activeGuestGenerations.add(guest.id);
    try { saveState(); } catch { /* compteurs conservés en mémoire */ }
    notifyAdmin();
    notifyGuest(guest, 'guest');
    try {
      const result = await generateProject(
        access, upstreamKey(access), upstreamModel, publicModel, request);
      guest.lastSeenAt = Date.now();
      try { saveState(); } catch { /* compteurs conservés en mémoire */ }
      return sendJson(res, 200, Object.assign({}, result, {
        guest: guestSelfSummary(guest),
      }));
    } catch (err) {
      guest.usage.count = Math.max(0, guest.usage.count - 1);
      guest.messagesUsed = Math.max(0, guestMessagesUsed(guest) - 1);
      guest.totalMessages = Math.max(0, guest.totalMessages - 1);
      state.usage.count = Math.max(0, state.usage.count - 1);
      try { saveState(); } catch { /* remboursement conservé en mémoire */ }
      if (access === 'pro' && err && err.status) noteProFailure(err.status, 'guest');
      return sendProjectError(res, err, access, true);
    } finally {
      activeGenerations = Math.max(0, activeGenerations - 1);
      activeGuestGenerations.delete(guest.id);
      notifyAdmin();
      notifyGuest(guest, 'guest');
    }
  }

  if (pathname === '/api/guest/chat') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    const guest = requireGuest(req, res);
    if (!guest) { req.resume(); return; }
    if (!state.settings.guestEnabled) {
      req.resume();
      return sendJsonError(res, 403, 'L’accès invité est temporairement coupé.', 'guest_disabled');
    }
    if (!requireGuestPseudo(guest, res)) { req.resume(); return; }
    const body = await readJson(req, res, PROXY_MAX_BODY);
    if (!body) return;
    const access = ['standard', 'pro', 'max'].includes(body.access) ? body.access
      : (body.access == null ? 'standard' : '');
    // Pro par personne, imposé côté serveur : invité nommé autorisé
    // individuellement uniquement. Code commun et non-autorisés refusés
    // avant tout appel amont, quota intact. Personne autorisée mais
    // serveur incomplet : indisponibilité temporaire, jamais un refus
    // d'autorisation trompeur.
    if (access === 'pro' && !guestProPersonAllowed(guest)) {
      return sendJsonError(res, 403,
        'Cartel Pro est réservé aux personnes autorisées. Demande à l’administrateur.',
        'guest_pro_forbidden');
    }
    if (!access || !state.settings.allowedAccess[access] || !upstreamKey(access)) {
      return sendJsonError(res, access === 'pro' ? 503 : 403,
        access === 'pro'
          ? 'Cartel Pro est temporairement indisponible. Réessaie dans un moment.'
          : 'Cet accès n’est pas autorisé pour les invités.',
        access === 'pro' ? 'guest_pro_unavailable' : 'guest_access_forbidden');
    }
    // Le navigateur envoie l'identifiant public neutre ; l'identifiant
    // amont réel, casse exacte préservée, est résolu ici côté serveur.
    let guestUpstreamModel = null;
    let guestPublicModel = null;
    if (access === 'pro') {
      // Tous les modèles activés pour la clé serveur : résolution dans
      // le catalogue lu en direct, jamais dans une liste manuelle.
      if (typeof body.model === 'string') {
        guestUpstreamModel = resolvePublicModel('pro', ENV.proKey, body.model);
        if (!guestUpstreamModel) {
          const catalog = await refreshProCatalog(true);
          guestUpstreamModel = resolvePublicModel('pro', ENV.proKey, body.model);
          if (!guestUpstreamModel && catalog.state === 'fallback' &&
              !catalog.models.length) {
            return sendJsonError(res, 502,
              'Cartel Pro est temporairement indisponible. Réessaie dans un moment.',
              'upstream_unavailable');
          }
        }
      }
      guestPublicModel = typeof body.model === 'string' ? body.model : null;
    } else {
      const guestAllowedModels = allowedModelsForAccess(access);
      const guestPublicIds = publicModelIds(guestAllowedModels);
      guestUpstreamModel = typeof body.model === 'string'
        ? (guestAllowedModels.find(
            (id) => guestPublicIds.get(id) === body.model) ||
          (guestAllowedModels.includes(body.model) ? body.model : null))
        : null;
      guestPublicModel = guestUpstreamModel
        ? guestPublicIds.get(guestUpstreamModel) : null;
    }
    if (!guestUpstreamModel) {
      return sendJsonError(res, 403, 'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    const messages = validateGuestMessages(body.messages);
    if (!messages) {
      return sendJsonError(res, 400, 'Messages invalides ou trop volumineux.', 'bad_request');
    }
    refreshState();
    if (guestMessagesRemaining(guest) <= 0) {
      return sendJsonError(res, 429,
        'Tu n’as plus de messages. Demande à l’administrateur de t’en ajouter.',
        'guest_message_quota_exhausted');
    }
    if (guest.usage.count >= state.settings.dailyPerGuest) {
      return sendJsonError(res, 429,
        'Limite quotidienne atteinte pour cet appareil invité. Réessaie demain.',
        'guest_daily_limit');
    }
    if (state.usage.count >= state.settings.dailyGlobal) {
      return sendJsonError(res, 429,
        'Limite quotidienne globale des invités atteinte. Réessaie demain.',
        'guest_global_limit');
    }
    if (activeGuestGenerations.has(guest.id)) {
      return sendJsonError(res, 429,
        'Une génération est déjà en cours pour cet invité. Attends sa fin.',
        'guest_busy', { 'Retry-After': '15' });
    }
    if (activeGenerations >= state.settings.maxConcurrent) {
      return sendJsonError(res, 429,
        'Trop de générations invitées en cours. Réessaie dans un moment.',
        'guest_concurrency_limit', { 'Retry-After': '15' });
    }
    if (access === 'pro') {
      const retryAfter = proRateRetryAfter(guest.id);
      if (retryAfter) {
        return sendJsonError(res, 429,
          'Trop de messages Cartel Pro en peu de temps. Attends un moment puis réessaie.',
          'guest_pro_rate_limited', { 'Retry-After': String(retryAfter) });
      }
    }
    const requestedTokens = Number(body.max_tokens);
    // Pro v19 : temperature et stream_options.include_usage documentés ;
    // top_p et reasoning_effort non documentés, jamais envoyés.
    const payload = {
      model: guestUpstreamModel,
      messages,
      stream: body.stream !== false,
      ...(body.stream !== false
        ? { stream_options: { include_usage: true } } : {}),
      max_tokens: Math.max(1, Math.min(
        Number.isInteger(requestedTokens) && requestedTokens > 0
          ? requestedTokens : state.settings.maxOutputTokens,
        state.settings.maxOutputTokens)),
    };
    if (typeof body.temperature === 'number' && Number.isFinite(body.temperature)) {
      payload.temperature = Math.min(2, Math.max(0, body.temperature));
    }
    if (access !== 'pro' &&
        ['low', 'medium', 'high'].includes(body.reasoning_effort)) {
      payload.reasoning_effort = body.reasoning_effort;
    }

    // Réservation atomique (processus unique) : les limites restent strictes
    // même avec des générations simultanées. Remboursée si l'amont refuse.
    guest.usage.count += 1;
    guest.messagesUsed = guestMessagesUsed(guest) + 1;
    guest.totalMessages += 1;
    state.usage.count += 1;
    guest.lastSeenAt = Date.now();
    activeGenerations += 1;
    activeGuestGenerations.add(guest.id);
    try { saveState(); } catch { /* compteurs conservés en mémoire */ }
    notifyAdmin();
    notifyGuest(guest, 'guest');

    let finished = false;
    let upstreamAccepted = false;
    let reportedUsageTokens = 0;
    let outputTextForEstimate = '';
    const usageValue = (usage) => {
      if (!usage || typeof usage !== 'object') return 0;
      const total = Number(usage.total_tokens ?? usage.totalTokens ?? usage.total);
      const prompt = Number(usage.prompt_tokens ?? usage.promptTokens ??
        usage.input_tokens ?? usage.inputTokens);
      const completion = Number(usage.completion_tokens ?? usage.completionTokens ??
        usage.output_tokens ?? usage.outputTokens);
      const value = Number.isFinite(total) && total > 0 ? total
        : (Number.isFinite(prompt) ? prompt : 0) +
          (Number.isFinite(completion) ? completion : 0);
      return value > 0 ? Math.floor(value) : 0;
    };
    const noteUsage = (usage) => {
      const value = usageValue(usage);
      if (value > reportedUsageTokens) reportedUsageTokens = value;
    };
    const notePayloadUsage = (payload) => {
      if (!payload || typeof payload !== 'object') return;
      noteUsage(payload.usage);
      noteUsage(payload.response && payload.response.usage);
      if (Array.isArray(payload.choices)) {
        for (const choice of payload.choices) {
          if (!choice) continue;
          noteUsage(choice.usage);
          const delta = choice.delta || choice.message || {};
          if (typeof delta.content === 'string') outputTextForEstimate += delta.content;
          if (typeof delta.reasoning_content === 'string') {
            outputTextForEstimate += delta.reasoning_content;
          }
          if (typeof delta.reasoning === 'string') outputTextForEstimate += delta.reasoning;
        }
      }
    };
    const estimateTokens = () => {
      const inputChars = messages.reduce((sum, message) => {
        if (typeof message.content === 'string') return sum + message.content.length;
        if (Array.isArray(message.content)) {
          return sum + message.content.reduce((partSum, part) =>
            partSum + (part && part.type === 'text' ? String(part.text || '').length : 1000), 0);
        }
        return sum;
      }, 0);
      // Estimation de secours uniquement, clairement comptabilisée à
      // part : environ 4 caractères par token, minimum 1. Elle évite
      // qu'un amont muet sur l'usage rende le quota inopérant.
      return Math.max(1, Math.ceil((inputChars + outputTextForEstimate.length) / 4));
    };
    const finish = (refund) => {
      if (finished) return;
      finished = true;
      activeGenerations = Math.max(0, activeGenerations - 1);
      activeGuestGenerations.delete(guest.id);
      let changed = false;
      if (refund && !upstreamAccepted) {
        guest.usage.count = Math.max(0, guest.usage.count - 1);
        guest.messagesUsed = Math.max(0, guestMessagesUsed(guest) - 1);
        guest.totalMessages = Math.max(0, guest.totalMessages - 1);
        state.usage.count = Math.max(0, state.usage.count - 1);
        changed = true;
      } else if (upstreamAccepted) {
        const exactTokens = reportedUsageTokens;
        const countedTokens = exactTokens > 0 ? exactTokens : estimateTokens();
        if (guest.kind === 'named') {
          guest.tokensUsed = Math.max(0, guest.tokensUsed || 0) + countedTokens;
          if (!exactTokens) {
            guest.estimatedTokensUsed =
              Math.max(0, guest.estimatedTokensUsed || 0) + countedTokens;
          }
          guest.usage.tokens = Math.max(0, Number(guest.usage.tokens) || 0) + countedTokens;
        }
        state.usage.tokens = Math.max(0, Number(state.usage.tokens) || 0) + countedTokens;
        guest.lastSeenAt = Date.now();
        changed = true;
      }
      if (changed) {
        try { saveState(); } catch { /* compteurs conservés en mémoire */ }
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
    };

    // Retry unique documenté : 429/500/502/503/504 seulement, jamais
    // 400/401/403/404/413, avant toute réponse envoyée, quota réservé
    // une seule fois et remboursé seulement en échec final.
    let upstreamReq = null;
    let attempt = 0;
    let proStrippedRetryDone = false;
    const startAttempt = () => {
      attempt += 1;
      upstreamReq = requestUpstream(access, 'chat', payload, (upstreamRes) => {
      const status = upstreamRes.statusCode || 502;
      if (status < 200 || status >= 300) {
        const retryAfter = retryAfterHeader(upstreamRes.headers['retry-after']);
        upstreamRes.resume();
        upstreamRes.on('end', () => {
          if (access === 'pro' && status === 400 && !proStrippedRetryDone &&
              Object.prototype.hasOwnProperty.call(payload, 'max_tokens') &&
              !res.destroyed) {
            proStrippedRetryDone = true;
            delete payload.max_tokens;
            startAttempt();
            return;
          }
          if (attempt === 1 && [429, 500, 502, 503, 504].includes(status) &&
              (!retryAfter || Number(retryAfter) <= 2) && !res.destroyed) {
            setTimeout(startAttempt, retryAfter ? Number(retryAfter) * 1000 : 300);
            return;
          }
          finish(true);
          if (access === 'pro') noteProFailure(status, 'guest');
          const extra = retryAfter ? { 'Retry-After': retryAfter } : {};
          if (status === 429) {
            return sendJsonError(res, 429, access === 'max'
              ? 'Limite gratuite ou surcharge temporaire atteinte sur Cartel Max. Réessaie plus tard ou change de modèle.'
              : 'Limite du service atteinte pour le moment. Réessaie plus tard.',
              'upstream_rate_limited', extra);
          }
          if (status === 402) {
            return sendJsonError(res, 402,
              'Solde ou crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.',
              'upstream_payment_required', extra);
          }
          if (status === 401) {
            return sendJsonError(res, 503,
              'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.',
              'guest_access_not_configured', extra);
          }
          if (status === 400) {
            return sendJsonError(res, 400,
              'Demande refusée. Choisis un autre modèle.',
              'upstream_bad_request', extra);
          }
          if (status === 403) {
            return sendJsonError(res, 403,
              'Modèle indisponible. Choisis un autre modèle.',
              'upstream_forbidden', extra);
          }
          if (status === 404) {
            return sendJsonError(res, 404,
              'Modèle introuvable. Choisis un autre modèle.',
              'upstream_not_found', extra);
          }
          if (status === 413) {
            return sendJsonError(res, 413,
              'Conversation trop volumineuse. Commence une nouvelle conversation ou raccourcis l’image.',
              'upstream_too_large', extra);
          }
          if (status === 502 || status === 503 || status === 504) {
            return sendJsonError(res, status,
              'Service de discussion temporairement indisponible. Réessaie dans un moment.',
              'upstream_unavailable', extra);
          }
          return sendJsonError(res, 502,
            'Service de discussion indisponible pour le moment. Réessaie dans un moment.',
            'upstream_error', extra);
        });
        upstreamRes.on('error', () => {
          finish(true);
          sendJsonError(res, 502, 'Service de discussion indisponible pour le moment.', 'upstream_error');
        });
        return;
      }
      upstreamAccepted = true;
      if (access === 'pro') clearProFailure();
      // Relais nettoyé : usage capté pour le quota, métadonnées amont
      // remplacées par l'identifiant public, aucun en-tête amont transmis.
      relayUpstreamResponse(req, res, upstreamRes, {
        key: upstreamKey(access),
        publicId: guestPublicModel,
        onPayload: notePayloadUsage,
        onEnd: () => finish(false),
        onError: () => finish(false),
      });
    });
    upstreamReq.on('error', (err) => {
      const wasAccepted = upstreamAccepted;
      finish(true);
      if (res.headersSent) { res.destroy(); return; }
      if (err && err.message === 'upstream-timeout' && !wasAccepted) {
        return sendJsonError(res, 504, 'Délai dépassé côté service. Réessaie.', 'upstream_timeout');
      }
      return sendJsonError(res, 502,
        'Service de discussion indisponible pour le moment. Réessaie dans un moment.',
        'upstream_error');
      });
    };
    startAttempt();
    req.on('aborted', () => { if (upstreamReq) upstreamReq.destroy(); });
    res.on('close', () => {
      if (!res.writableEnded && upstreamReq) upstreamReq.destroy();
      finish(false);
    });
    return;
  }

  req.resume();
  return sendJsonError(res, 404, 'Introuvable.', 'not_found');
}

async function handleAdmin(req, res, pathname) {
  refreshState();
  if (pathname === '/api/admin/login') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    if (!ADMIN_CONFIGURED || state.dataError) {
      req.resume();
      return sendJsonError(res, 503, 'Le dashboard admin n’est pas encore configuré.', 'admin_not_configured');
    }
    if (loginRateLimited(req, 'admin')) {
      req.resume();
      return sendJsonError(res, 429, 'Trop de tentatives admin. Réessaie dans quelques minutes.',
        'rate_limited', { 'Retry-After': '900' });
    }
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const password = typeof body.password === 'string' ? body.password : '';
    if (!password || password.length > 512 || !timingSafeTextEqual(password, ENV.adminPassword)) {
      recordLoginFailure(req, 'admin');
      return sendJsonError(res, 401, 'Mot de passe admin incorrect.', 'admin_bad_password');
    }
    clearLoginFailures(req, 'admin');
    const expires = Date.now() + 12 * 60 * 60 * 1000;
    const value = String(expires);
    return sendJson(res, 200, { authenticated: true, config: configBooleans() },
      { 'Set-Cookie': cookieHeader(ADMIN_COOKIE,
        value + '.' + signValue('admin.' + value), 12 * 60 * 60) });
  }

  if (pathname === '/api/admin/logout') {
    if (req.method !== 'POST') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'POST' });
    }
    if (!sameOrigin(req)) {
      req.resume();
      return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
    }
    req.resume();
    return sendJson(res, 200, { authenticated: false },
      { 'Set-Cookie': clearCookieHeader(ADMIN_COOKIE) });
  }

  if (!requireAdmin(req, res)) { req.resume(); return; }

  if (pathname === '/api/admin/me') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    return sendJson(res, 200, { authenticated: true, config: configBooleans() });
  }
  if (pathname === '/api/admin/stats') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    return sendJson(res, 200, statsPayload());
  }
  if (pathname === '/api/admin/events') {
    if (req.method !== 'GET') {
      req.resume();
      return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed', { Allow: 'GET' });
    }
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
      Connection: 'keep-alive',
    }));
    adminEventClients.add(res);
    res.write('retry: 3000\n');
    res.write('event: stats\ndata: ' + JSON.stringify(statsPayload()) + '\n\n');
    req.on('close', () => adminEventClients.delete(res));
    res.on('close', () => adminEventClients.delete(res));
    return;
  }

  const mutationPaths = [
    '/api/admin/settings',
    '/api/admin/guest-code',
    '/api/admin/guests',
    '/api/admin/guests/revoke-all',
    '/api/admin/usage/reset',
    '/api/admin/pro-test',
  ];
  const guestActionMatch =
    /^\/api\/admin\/guests\/([A-Za-z0-9_-]{1,64})\/(revoke|restore|delete|rename|pseudo|reset-pseudo|regenerate-code|quota|reset-messages|reset-tokens|disconnect|pro-access)$/.exec(pathname);
  if (!mutationPaths.includes(pathname) && !guestActionMatch) {
    req.resume();
    return sendJsonError(res, 404, 'Introuvable.', 'not_found');
  }
  const expectedMethod = pathname === '/api/admin/settings' ? 'PUT' : 'POST';
  if (req.method !== expectedMethod) {
    req.resume();
    return sendJsonError(res, 405, 'Méthode non autorisée.', 'method_not_allowed',
      { Allow: expectedMethod });
  }
  if (!sameOrigin(req)) {
    req.resume();
    return sendJsonError(res, 403, 'Origine refusée.', 'origin_refused');
  }

  if (pathname === '/api/admin/settings') {
    const body = await readJson(req, res, 64 * 1024);
    if (!body) return;
    let next;
    try {
      const mergedSettings = Object.assign(clone(state.settings), body);
      // Ancien client : la liste commune alimente Standard et Pro.
      if (body.allowedModels !== undefined) {
        if (body.allowedModelsStandard === undefined) {
          mergedSettings.allowedModelsStandard = clone(body.allowedModels);
        }
        if (body.allowedModelsPro === undefined) {
          mergedSettings.allowedModelsPro = clone(body.allowedModels);
        }
      }
      next = sanitizeSettings(mergedSettings);
    } catch (err) {
      return sendJsonError(res, 400, err.message || 'Réglages invalides.', 'invalid_settings');
    }
    const previous = state.settings;
    state.settings = next;
    try { saveState(); } catch {
      state.settings = previous;
      return sendJsonError(res, 500, 'Impossible d’enregistrer les réglages.', 'server_error');
    }
    if (state.settings.allowedAccess.pro && ENV.proKey) {
      await refreshProCatalog(true);
    }
    notifyAdmin();
    notifyAllGuests('guest');
    return sendJson(res, 200, statsPayload());
  }

  if (pathname === '/api/admin/pro-test') {
    req.resume();
    if (!ENV.proKey) {
      return sendJson(res, 200, {
        ok: false, access: 'pro', modelsCount: 0, upstreamStatus: null,
        keyFormat: 'absent',
        message: 'Clé Cartel Pro absente. Ajoute-la dans Altare puis redéploie.',
        stats: statsPayload(),
      });
    }
    const catalog = await refreshProCatalog(true);
    const ok = catalog.state === 'ok';
    notifyAdmin();
    notifyAllGuests('guest');
    return sendJson(res, 200, {
      ok, access: 'pro', modelsCount: catalog.models.length,
      upstreamStatus: catalog.upstreamStatus,
      keyFormat: configBooleans().proKeyFormat,
      message: ok
        ? 'Cartel Pro OK : ' + catalog.models.length + ' modèles.'
        : 'Cartel Pro indisponible (code ' + catalog.upstreamStatus + ').',
      stats: statsPayload(),
    });
  }

  if (pathname === '/api/admin/guest-code') {
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    const code = typeof body.code === 'string' ? body.code.trim() : '';
    if (code.length < 8 || code.length > 128) {
      return sendJsonError(res, 400,
        'Le nouveau code commun doit contenir entre 8 et 128 caractères.', 'invalid_guest_code');
    }
    const previous = state.guestCodeHash;
    state.guestCodeHash = hashGuestCode(code);
    try { saveState(); } catch {
      state.guestCodeHash = previous;
      return sendJsonError(res, 500, 'Impossible d’enregistrer le nouveau code.', 'server_error');
    }
    notifyAdmin();
    return sendJson(res, 200, { ok: true, message: 'Code commun mis à jour.' });
  }

  if (pathname === '/api/admin/guests') {
    const body = await readJson(req, res, 16 * 1024);
    if (!body) return;
    let name;
    let messageQuota;
    let proAllowed = false;
    try {
      name = validateGuestName(body.name);
      messageQuota = validateMessageQuota(body.messageQuota, body.tokenQuota);
      if (body.proAllowed !== undefined) {
        if (typeof body.proAllowed !== 'boolean') {
          throw new Error('L’autorisation Pro doit être un booléen.');
        }
        proAllowed = body.proAllowed;
      }
    } catch (err) {
      return sendJsonError(res, 400, err.message || 'Invitation invalide.', 'invalid_guest_invitation');
    }
    refreshState();
    if (occupiedGuestCount() >= state.settings.maxGuests) {
      return sendJsonError(res, 403,
        'Le nombre maximum d’invités est atteint. Augmente la limite ou révoque un invité.',
        'guest_full');
    }
    const now = Date.now();
    let guestId = crypto.randomBytes(6).toString('hex');
    while (state.guests.some((g) => g.id.slice(0, 8) === guestId.slice(0, 8))) {
      guestId = crypto.randomBytes(6).toString('hex');
    }
    const guest = {
      id: guestId,
      kind: 'named',
      name,
      pseudo: null,
      pseudoHistory: [],
      pseudoChangedAt: null,
      proAllowed,
      messageQuota,
      messagesUsed: 0,
      quotaMigratedAt: null,
      tokenQuota: null,
      quotaRepairedAt: null,
      tokensUsed: 0,
      estimatedTokensUsed: 0,
      codeHash: null,
      codeStatus: 'pending',
      codeCreatedAt: now,
      codeUsedAt: null,
      revokedAt: null,
      statusBeforeRevoke: null,
      restoredAt: null,
      activatedAt: null,
      sessionHash: null,
      createdAt: now,
      lastSeenAt: now,
      expiresAt: null,
      usage: { date: todayKey(), count: 0, tokens: 0 },
      totalMessages: 0,
    };
    const invitationCode = generateInvitationCode(guest);
    guest.codeHash = hashGuestCode(invitationCode);
    state.guests.push(guest);
    try {
      saveState();
      if (!verifyPersistedGuest(guest.id, { proAllowed, codeStatus: 'pending' })) {
        throw new Error('persist-verify');
      }
    } catch {
      state.guests = state.guests.filter((g) => g !== guest);
      try { saveState(); } catch { /* invitation retirée en mémoire */ }
      return sendJsonError(res, 500, 'Impossible d’enregistrer l’invitation.', 'server_error');
    }
    if (proAllowed) await ensureGuestProCatalog(guest);
    notifyAdmin();
    // Le code en clair n'est renvoyé qu'ici, une seule fois. Seul son hash
    // scrypt est persisté ; il n'est jamais journalisé.
    return sendJson(res, 201, {
      guest: guestSummary(guest),
      invitationCode,
      stats: statsPayload(),
    });
  }

  if (guestActionMatch) {
    const id = guestActionMatch[1];
    const action = guestActionMatch[2];
    const guest = state.guests.find((g) => g.id === id);
    if (!guest) {
      req.resume();
      return sendJsonError(res, 404, 'Invité introuvable.', 'guest_not_found');
    }

    if (action === 'pro-access') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400,
          'Seul un invité nommé peut être autorisé pour Cartel Pro.',
          'guest_pro_not_applicable');
      }
      if (typeof body.proAllowed !== 'boolean') {
        return sendJsonError(res, 400,
          'L’autorisation Pro doit être un booléen.', 'invalid_pro_access');
      }
      const previous = guest.proAllowed === true;
      guest.proAllowed = body.proAllowed;
      try {
        saveState();
        if (!verifyPersistedGuest(guest.id, { proAllowed: body.proAllowed })) {
          throw new Error('persist-verify');
        }
      } catch {
        guest.proAllowed = previous;
        try { saveState(); } catch { /* valeur précédente conservée en mémoire */ }
        return sendJsonError(res, 500,
          'Impossible d’enregistrer l’autorisation Pro.', 'server_error');
      }
      if (guest.proAllowed && state.settings.allowedAccess.pro && ENV.proKey) {
        await refreshProCatalog(true);
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'pseudo') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      let pseudo;
      try { pseudo = validatePseudo(body.pseudo); } catch (err) {
        return sendJsonError(res, 400, err.message, 'invalid_pseudo');
      }
      if (pseudoTaken(pseudo, guest.id)) {
        return sendJson(res, 409, {
          error: { message: 'Ce pseudo est déjà pris. Choisis-en un autre.',
            code: 'guest_pseudo_taken' },
          suggestions: pseudoSuggestions(pseudo),
        });
      }
      const previous = {
        pseudo: guest.pseudo,
        pseudoChangedAt: guest.pseudoChangedAt,
        pseudoHistory: clone(guest.pseudoHistory || []),
      };
      setGuestPseudo(guest, pseudo, 'admin');
      try {
        saveState();
        if (!verifyPersistedGuest(guest.id, { pseudo })) throw new Error('persist-verify');
      } catch {
        Object.assign(guest, previous);
        try { saveState(); } catch { /* ancien pseudo conservé en mémoire */ }
        return sendJsonError(res, 500, 'Impossible d’enregistrer le pseudo.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'reset-pseudo') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      const previous = {
        pseudo: guest.pseudo,
        pseudoChangedAt: guest.pseudoChangedAt,
        pseudoHistory: clone(guest.pseudoHistory || []),
      };
      guest.pseudo = null;
      guest.pseudoChangedAt = null;
      try { saveState(); } catch {
        Object.assign(guest, previous);
        return sendJsonError(res, 500, 'Impossible de réinitialiser le pseudo.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'quota') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      let messageQuota;
      try {
        messageQuota = validateMessageQuota(body.messageQuota, body.tokenQuota);
      } catch (err) {
        return sendJsonError(res, 400, err.message, 'invalid_message_quota');
      }
      const previous = guest.messageQuota;
      guest.messageQuota = messageQuota;
      try { saveState(); } catch {
        guest.messageQuota = previous;
        return sendJsonError(res, 500, 'Impossible d’enregistrer les messages.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'rename') {
      const body = await readJson(req, res, 16 * 1024);
      if (!body) return;
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400, 'Seul un invité nommé peut être renommé.', 'guest_rename_not_applicable');
      }
      let name;
      try { name = validateGuestName(body.name); } catch (err) {
        return sendJsonError(res, 400, err.message, 'invalid_guest_name');
      }
      const previous = guest.name;
      guest.name = name;
      try { saveState(); } catch {
        guest.name = previous;
        return sendJsonError(res, 500, 'Impossible d’enregistrer le nom.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }

    req.resume();
    if (action === 'delete') {
      const guestId = guest.id;
      state.guests = state.guests.filter((g) => g.id !== guestId);
      try { saveState(); } catch {
        state.guests.push(guest);
        return sendJsonError(res, 500, 'Impossible de supprimer l’invité.', 'server_error');
      }
      closeGuestEvents(guestId, 'deleted');
      notifyAdmin();
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'reset-messages' || action === 'reset-tokens') {
      const previous = guest.messagesUsed;
      guest.messagesUsed = 0;
      try { saveState(); } catch {
        guest.messagesUsed = previous;
        return sendJsonError(res, 500, 'Impossible de réinitialiser les messages.', 'server_error');
      }
      notifyAdmin();
      notifyGuest(guest, 'guest');
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'disconnect') {
      guest.sessionHash = null;
      guest.expiresAt = null;
      try { saveState(); } catch {
        return sendJsonError(res, 500, 'Impossible de déconnecter l’invité.', 'server_error');
      }
      closeGuestEvents(guest.id, 'revoked');
      notifyAdmin();
      return sendJson(res, 200, statsPayload());
    }
    if (action === 'restore') {
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400, 'Seul un invité nommé révoqué peut être rétabli.', 'guest_restore_not_applicable');
      }
      if (guest.codeStatus !== 'revoked') {
        return sendJsonError(res, 409, 'Cet invité n’est pas révoqué.', 'guest_not_revoked');
      }
      if (occupiedGuestCount() >= state.settings.maxGuests) {
        return sendJsonError(res, 403,
          'Le nombre maximum d’invités est atteint. Augmente la limite avant de rétablir cet invité.',
          'guest_full');
      }
      const previous = {
        codeHash: guest.codeHash,
        codeStatus: guest.codeStatus,
        statusBeforeRevoke: guest.statusBeforeRevoke,
        codeCreatedAt: guest.codeCreatedAt,
        codeUsedAt: guest.codeUsedAt,
        revokedAt: guest.revokedAt,
        restoredAt: guest.restoredAt,
        sessionHash: guest.sessionHash,
        expiresAt: guest.expiresAt,
      };
      const wasUsed = guest.statusBeforeRevoke === 'used' ||
        (!guest.statusBeforeRevoke && Boolean(guest.codeUsedAt));
      let invitationCode = null;
      guest.revokedAt = null;
      guest.restoredAt = Date.now();
      guest.sessionHash = null;
      guest.expiresAt = null;
      if (wasUsed || !guest.codeHash) {
        // La session révoquée ne peut pas être ressuscitée : on génère
        // un nouveau code à usage unique, affiché une seule fois.
        invitationCode = generateInvitationCode(guest);
        guest.codeHash = hashGuestCode(invitationCode);
        guest.codeCreatedAt = Date.now();
        guest.codeUsedAt = null;
      }
      guest.codeStatus = 'pending';
      guest.statusBeforeRevoke = null;
      try { saveState(); } catch {
        Object.assign(guest, previous);
        return sendJsonError(res, 500, 'Impossible de rétablir l’invité.', 'server_error');
      }
      notifyAdmin();
      return sendJson(res, 200, {
        guest: guestSummary(guest),
        invitationCode,
        stats: statsPayload(),
      });
    }
    if (action === 'regenerate-code') {
      if (guest.kind !== 'named') {
        return sendJsonError(res, 400,
          'Seul un invité nommé possède un code personnel.', 'guest_invitation_not_applicable');
      }
      if (guest.codeStatus === 'used' && guest.sessionHash &&
          guest.expiresAt && guest.expiresAt > Date.now()) {
        return sendJsonError(res, 409,
          'Cet invité est encore connecté. Déconnecte-le ou révoque-le avant de régénérer un code.',
          'guest_invitation_already_used');
      }
      const previous = {
        codeHash: guest.codeHash,
        codeStatus: guest.codeStatus,
        codeCreatedAt: guest.codeCreatedAt,
        codeUsedAt: guest.codeUsedAt,
        revokedAt: guest.revokedAt,
        statusBeforeRevoke: guest.statusBeforeRevoke,
        restoredAt: guest.restoredAt,
        sessionHash: guest.sessionHash,
        expiresAt: guest.expiresAt,
      };
      const invitationCode = generateInvitationCode(guest);
      guest.codeHash = hashGuestCode(invitationCode);
      guest.codeStatus = 'pending';
      guest.codeCreatedAt = Date.now();
      guest.codeUsedAt = null;
      guest.revokedAt = null;
      guest.statusBeforeRevoke = null;
      guest.sessionHash = null;
      guest.expiresAt = null;
      try { saveState(); } catch {
        Object.assign(guest, previous);
        return sendJsonError(res, 500, 'Impossible d’enregistrer le nouveau code.', 'server_error');
      }
      notifyAdmin();
      return sendJson(res, 200, {
        guest: guestSummary(guest),
        invitationCode,
        stats: statsPayload(),
      });
    }

    // Révocation : session coupée immédiatement. L'enregistrement reste
    // visible, clairement marqué, rétablissable (nommé) ou supprimable.
    if (guest.kind === 'named' && guest.codeStatus !== 'revoked') {
      guest.statusBeforeRevoke = guest.codeStatus;
    }
    guest.codeStatus = 'revoked';
    guest.revokedAt = Date.now();
    guest.sessionHash = null;
    guest.expiresAt = null;
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la révocation.', 'server_error');
    }
    closeGuestEvents(guest.id, 'revoked');
    notifyAdmin();
    return sendJson(res, 200, statsPayload());
  }

  req.resume();
  if (pathname === '/api/admin/guests/revoke-all') {
    for (const guest of state.guests) {
      if (guest.kind === 'named' && guest.codeStatus !== 'revoked') {
        guest.statusBeforeRevoke = guest.codeStatus;
      }
      guest.codeStatus = 'revoked';
      guest.revokedAt = Date.now();
      guest.sessionHash = null;
      guest.expiresAt = null;
      closeGuestEvents(guest.id, 'revoked');
    }
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la révocation.', 'server_error');
    }
    notifyAdmin();
    return sendJson(res, 200, statsPayload());
  }
  if (pathname === '/api/admin/usage/reset') {
    ensureUsageDate();
    state.usage.count = 0;
    state.usage.tokens = 0;
    for (const guest of state.guests) {
      guest.usage.count = 0;
      guest.usage.tokens = 0;
    }
    try { saveState(); } catch {
      return sendJsonError(res, 500, 'Impossible d’enregistrer la réinitialisation.', 'server_error');
    }
    notifyAdmin();
    notifyAllGuests('guest');
    return sendJson(res, 200, statsPayload());
  }
  return sendJsonError(res, 404, 'Introuvable.', 'not_found');
}



/* ---------------- Serveur ---------------- */
const server = http.createServer((req, res) => {
  try {
    const url = new URL(req.url || '/', 'http://localhost');
    let pathname = decodeURIComponent(url.pathname);

    if (pathname === '/api/proxy/models' || pathname === '/api/proxy/chat' ||
        pathname === '/api/proxy/image' ||
        pathname === '/api/proxy/project') {
      return handleProxy(req, res, pathname.endsWith('/models') ? 'models'
        : (pathname.endsWith('/image') ? 'image'
          : (pathname.endsWith('/project') ? 'project' : 'chat')))
        .catch(() => {
          if (!res.headersSent) sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
          else if (!res.writableEnded) res.destroy();
        });
    }
    if (pathname.startsWith('/api/proxy/')) {
      req.resume();
      return sendJsonError(res, 404, 'Introuvable.', 'not_found');
    }
    if (pathname.startsWith('/api/guest/')) {
      return handleGuest(req, res, pathname).catch(() => {
        if (!res.headersSent) {
          sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
        } else if (!res.writableEnded) res.destroy();
      });
    }
    if (pathname.startsWith('/api/admin/')) {
      return handleAdmin(req, res, pathname).catch(() => {
        if (!res.headersSent) {
          sendJsonError(res, 500, 'Erreur serveur.', 'server_error');
        } else if (!res.writableEnded) res.destroy();
      });
    }

    if (req.method !== 'GET' && req.method !== 'HEAD') {
      return send(res, 405, 'Méthode non autorisée', 'text/plain; charset=utf-8', { Allow: 'GET, HEAD' });
    }

    if (pathname === '/api/health') {
      return send(res, 200, JSON.stringify({
        ok: true,
        app: 'cartel-ai',
        version: APP_VERSION,
      }), 'application/json; charset=utf-8');
    }

    if (pathname === '/' || pathname === '/invite' || pathname === '/invite/') {
      pathname = '/index.html';
    }
    if (pathname === '/admin' || pathname === '/admin/') pathname = '/admin.html';

    // Liste blanche stricte : seuls les quatre fichiers publics de
    // l'interface sont servis. Aucun autre fichier (serveur, données,
    // configuration, ancien CSS) n'est accessible, aucun listing.
    const STATIC_FILES = {
      '/index.html': 'index.html',
      '/app.js': 'app.js',
      '/admin.html': 'admin.html',
      '/admin.js': 'admin.js',
    };
    const staticName = STATIC_FILES[pathname];
    if (!staticName) {
      return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
    }
    const filePath = path.join(PUBLIC_DIR, staticName);
    fs.stat(filePath, (err, st) => {
      if (err || !st.isFile()) {
        return send(res, 404, 'Introuvable', 'text/plain; charset=utf-8');
      }
      const ext = path.extname(filePath).toLowerCase();
      // Anti-cache renforcé : HTML et JS ne sont jamais conservés, pour
      // qu'aucun ancien app.js ne survive à un déploiement chez un invité.
      res.writeHead(200, Object.assign({}, securityHeaders(), {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Content-Length': st.size,
      }, ext === '.html' ? { 'Clear-Site-Data': '"cache"' } : {}));
      if (req.method === 'HEAD') return res.end();
      fs.createReadStream(filePath).pipe(res);
    });
  } catch (e) {
    send(res, 500, 'Erreur serveur', 'text/plain; charset=utf-8');
  }
});

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    const address = server.address();
    console.log('Cartel AI en écoute sur 0.0.0.0:' +
      (address && typeof address === 'object' ? address.port : PORT));
  });
}

module.exports = { server };
