'use strict';
const crypto = require('crypto');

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
/* Période gratuite de Cartel Max : annoncée jusqu'au 1er janvier 2027.
   CARTEL_MAX_FREE_UNTIL (AAAA-MM-JJ) permet de la prolonger sans toucher
   au code si le service l'étend. */
const MAX_FREE_UNTIL = Date.parse(process.env.CARTEL_MAX_FREE_UNTIL || '2027-01-01');
function maxIsFree() { return Date.now() < MAX_FREE_UNTIL; }
const MAX_CATALOG = MAX_CATALOG_RAW.map(([id, ctx]) => ({
  id,
  family: containsBrand(id.split('/')[0]) ? 'cartel max' : id.split('/')[0].toLowerCase(),
  ctx,
  vision: /(?:-VL-|-VL$|OCR|Omni|UI-TARS|Super-VL|\dV(?:-|$))/i.test(id) ? true : null,
  reasoning: /(?:Thinking|R1-Distill|QwQ|Reasoning)/i.test(id) ? true : null,
  // Gratuité à durée limitée : passé la date, plus aucun badge « gratuit »
  // n'est affiché sans confirmation du service.
  get priceIn() { return maxIsFree() ? 0 : null; },
  get priceOut() { return maxIsFree() ? 0 : null; },
  get free() { return maxIsFree(); },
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

/* Classement par usage, pour aider à choisir. `category` est l'usage
   principal ; `abilities` liste ce que le modèle sait faire ici :
     lit-images   comprend une image jointe (annoncé par le service)
     lit-fichiers reçoit le texte des PDF, Word, Excel, code…
     long         assez de contexte pour de longs documents (≥ 200K)
     cree-images  génère des images
     cree-fichiers crée un projet ZIP : il faut assez de contexte et un
                  modèle assez grand pour écrire plusieurs fichiers complets
     code, reflexion */
function contextTokens(ctx) {
  const match = /^([\d.,]+)\s*([KM]?)$/i.exec(String(ctx || ''));
  if (!match) return null;
  return Number(match[1].replace(',', '.')) * ({ K: 1e3, M: 1e6 }[match[2].toUpperCase()] || 1);
}
function modelAbilities(id, { ctx, vision, reasoning, imageGeneration }) {
  if (imageGeneration === true) return { category: 'image', abilities: ['cree-images'] };
  const name = id.toLowerCase();
  const tokens = contextTokens(ctx);
  const billions = (name.match(/(?<![\w.])e?(\d+(?:\.\d+)?)b(?![a-z])/g) || [])
    .map((part) => parseFloat(part.replace('e', '')));
  const size = billions.length ? Math.max(...billions) : null;
  const ocr = /ocr/.test(name);
  const specialised = ocr || /ui-tars|safeguard/.test(name);
  const code = /cod(?:er|e|ing)(?![a-z])|codestral|devstral/.test(name);
  const abilities = [];
  if (vision === true) abilities.push('lit-images');
  if (!specialised) abilities.push('lit-fichiers');
  if (!specialised && tokens >= 200000) abilities.push('long');
  if (!specialised && (size === null || size >= 7) && (tokens === null || tokens >= 64000)) {
    abilities.push('cree-fichiers');
  }
  if (code) abilities.push('code');
  if (reasoning === true) abilities.push('reflexion');
  const category = specialised && vision ? 'vision' : code ? 'code'
    : size !== null && size < 7 ? 'leger' : vision === true ? 'vision' : reasoning === true ? 'reflexion' : 'discussion';
  return { category, abilities };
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
  const ctx = fmtCtx(ctxRaw) || (known ? known.ctx : '');
  return {
    ...modelAbilities(id, { ctx, vision, reasoning, imageGeneration: imageCap.imageGeneration }),
    id,
    label: id.slice('cartel/'.length),
    family: known ? known.family : cleanFamily(source.owned_by, upstreamId, access),
    ctx,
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
    ...classifyModel({ id, vision, reasoning, imageGeneration: imageCap.imageGeneration,
      ctx: numericCtx(ctxRaw) || ctxFromLabel(known ? known.ctx : '') }),
  };
}

function numericCtx(value) {
  const n = numOrNull(value);
  return n == null ? 0 : n;
}
function ctxFromLabel(label) {
  const match = /^([\d.,]+)\s*([KM])$/i.exec(String(label || ''));
  if (!match) return 0;
  return Number(match[1].replace(',', '.')) * (match[2].toUpperCase() === 'M' ? 1e6 : 1e3);
}

/* Classement par usage, affiché dans le sélecteur de modèles.
   Sources, dans l'ordre : ce que le service annonce (vision, raisonnement,
   image), la taille de contexte, puis le nom du modèle (« coder », « ocr »,
   « flash », « 8b »…). `makeFiles` demande un modèle assez grand et un
   contexte d'au moins 60K : en dessous, un projet complet échoue presque
   toujours. */
function classifyModel({ id, vision, reasoning, imageGeneration, ctx }) {
  const name = id.slice('cartel/'.length);
  const billions = [...name.matchAll(/(?:^|[-_.])e?(\d+(?:\.\d+)?)b(?=$|[-_.])/g)].map((m) => Number(m[1]));
  const size = billions.length ? Math.max(...billions) : null;
  if (imageGeneration === true) {
    return { category: 'image', can: { readImages: false, readFiles: false, makeFiles: false,
      makeImages: true, code: false, reason: false, fast: false } };
  }
  const ocr = /ocr(?:$|[-_.])/.test(name);
  const guard = /safeguard|guard(?:$|-)/.test(name);
  const code = /cod(?:e|er|ing)(?:$|[-_.\d])|devstral|codestral|(?:^|-)swe(?:$|-)/.test(name);
  const small = (size !== null && size <= 9) || (/-mini(?:$|-)/.test(name) && ctx > 0 && ctx <= 130000);
  const fast = small || /(?:^|[-_.])(?:flash|mini|nano|lightning|small|turbo|lite|luna|haiku|bolt)(?:$|[-_.])/.test(name);
  const reason = reasoning === true;
  const can = {
    readImages: vision === true,
    readFiles: !guard && (!ctx || ctx >= 30000),
    makeFiles: !ocr && !guard && !small && (!ctx || ctx >= 60000),
    makeImages: false,
    code,
    reason,
    fast,
  };
  const category = ocr ? 'document' : guard ? 'autre' : code ? 'code'
    : (fast && !reason) || small ? 'rapide' : reason ? 'reflexion'
      : vision === true ? 'vision' : 'polyvalent';
  return { category, can };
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

module.exports = {
  classifyModel,
  modelAbilities,
  maxIsFree,
  BRAND_WORDS, STANDARD_CATALOG, STANDARD_IMAGE_SIZES, STANDARD_IMAGE_RATIOS,
  STANDARD_IMAGE_CATALOG, KNOWN_IMAGE_MODELS, STANDARD_BY_UPSTREAM_ID,
  modelMappingCache, MODEL_MAPPING_TTL_MS, containsBrand, modelSlug,
  publicModelIds, publicModelId, STANDARD_BY_PUBLIC_ID, MAX_CATALOG_RAW,
  MAX_CATALOG, MAX_BY_UPSTREAM_ID, REMOVED_MAX_MODEL_IDS, MAX_BY_PUBLIC_ID,
  DEFAULT_MAX_MODEL, cleanFamily, accessLabel, numOrNull, pickNum, fmtCtx,
  cleanImageSizes, imageCapability, publicModelSummary, modelLogoKey,
  guestModelSummary, keyFingerprint, rememberModelMappings,
  resolvePublicModel,
};
