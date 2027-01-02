'use strict';
const {
  STANDARD_BY_UPSTREAM_ID, containsBrand, STANDARD_BY_PUBLIC_ID, MAX_CATALOG,
  MAX_BY_UPSTREAM_ID, REMOVED_MAX_MODEL_IDS, MAX_BY_PUBLIC_ID,
  DEFAULT_MAX_MODEL,
} = require('./catalog');
const { clone } = require('./util');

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

module.exports = {
  DEFAULT_SETTINGS, intInRange, sanitizeSettings,
};
