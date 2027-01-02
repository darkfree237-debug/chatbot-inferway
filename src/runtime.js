'use strict';
/* État en mémoire partagé entre modules. Rien ici n'est persisté : tout
   repart de zéro à chaque redémarrage. */
module.exports = {
  activeGenerations: 0,
  activeGuestGenerations: new Set(), // une génération à la fois par invité
  lastProFailure: null, // diagnostic admin : statut et code neutres, jamais la clé
  proCatalogCache: { models: [], checkedAt: 0, upstreamStatus: null, state: 'unchecked' },
};
