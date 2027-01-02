/* Chargé avant l'affichage : évite un flash du mauvais thème. */
(function () {
  var choice = 'dark';
  try { choice = localStorage.getItem('cartel_theme') || 'dark'; } catch (e) { /* stockage indisponible */ }
  var light = choice === 'light' || (choice === 'system' && matchMedia('(prefers-color-scheme: light)').matches);
  document.documentElement.dataset.theme = light ? 'light' : 'dark';
})();
