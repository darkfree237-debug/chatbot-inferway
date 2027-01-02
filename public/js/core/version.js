/* Après un déploiement, un onglet resté ouvert se recharge une fois, jamais
   pendant une réponse ni avec un message en cours d'écriture. */
const META = (name) => document.querySelector(`meta[name="${name}"]`).content;
export function watchVersion(busy) {
  const check = async () => {
    if (document.visibilityState !== 'visible' || busy()) return;
    try {
      const html = await (await fetch(location.pathname, { cache: 'no-store', credentials: 'same-origin' })).text();
      const served = (/name="cartel-build" content="([a-f0-9]+)"/.exec(html) || [])[1];
      if (!served || served === META('cartel-build') || sessionStorage.getItem('cartel_recharge') === served || busy()) return;
      sessionStorage.setItem('cartel_recharge', served);
      location.reload();
    } catch { /* hors ligne : on garde la page actuelle */ }
  };
  document.addEventListener('visibilitychange', check);
  addEventListener('pageshow', (event) => { if (event.persisted) check(); });
  // Les versions d'avant la v20 pouvaient laisser un service worker.
  if (navigator.serviceWorker) navigator.serviceWorker.getRegistrations().then((list) => list.forEach((r) => r.unregister())).catch(() => {});
}
