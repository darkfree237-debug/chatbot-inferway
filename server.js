'use strict';
/* Cartel AI — point d'entrée. Node natif, aucune dépendance à installer.
   Le code vit dans src/, l'interface dans public/. */
const { PORT } = require('./src/config');
const { server } = require('./src/app');

if (require.main === module) {
  server.listen(PORT, '0.0.0.0', () => {
    console.log('Cartel AI en écoute sur 0.0.0.0:' + server.address().port);
  });
}

module.exports = { server };
