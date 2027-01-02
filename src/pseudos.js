'use strict';
const { containsBrand } = require('./catalog');

const RESERVED_PSEUDOS = new Set([
  'admin', 'administrateur', 'cartel', 'cartelai', 'dark', 'invite',
  'invité', 'system', 'systeme', 'système', 'moderateur', 'modérateur',
]);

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

module.exports = {
  RESERVED_PSEUDOS, normalizePseudoKey, validatePseudo, migrateGuestPseudos,
};
