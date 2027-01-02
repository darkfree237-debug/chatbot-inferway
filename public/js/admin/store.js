/* Données du dashboard : flux temps réel, repli toutes les 5 secondes, et
   actions. Chaque action renvoie les statistiques à jour. */
import { json, post } from '../core/api.js';
import { toast } from '../core/dom.js';

export const data = { stats: null, insights: null, live: false };
const listeners = new Set();
export const onData = (fn) => { listeners.add(fn); return () => listeners.delete(fn); };
const tell = (what) => { for (const fn of [...listeners]) fn(what); };
export function setStats(stats) { if (stats && stats.settings) { data.stats = stats; tell('stats'); } }

let source = null;
let poll = null;
let onExpired = () => {};
export function startLive(expired) {
  onExpired = expired;
  stopLive();
  const open = () => {
    source = new EventSource('/api/admin/events');
    source.addEventListener('stats', (event) => {
      if (!data.live) { data.live = true; tell('live'); }
      setStats(JSON.parse(event.data));
    });
    source.onerror = () => {
      source.close();
      data.live = false;
      tell('live');
      setTimeout(() => { if (poll) open(); }, 4000);
    };
  };
  poll = setInterval(async () => {
    if (data.live || document.hidden) return;
    try { setStats(await json('/api/admin/stats')); } catch (err) { if (err.status === 401) { stopLive(); onExpired(); } }
  }, 5000);
  open();
}
export function stopLive() {
  clearInterval(poll);
  poll = null;
  if (source) source.close();
  source = null;
  data.live = false;
}
export async function loadInsights() {
  data.insights = await json('/api/admin/insights');
  tell('insights');
}

/* Exécute une action, met à jour l'écran, et affiche le résultat. Renvoie la
   réponse, ou null en cas d'erreur (déjà affichée). */
export async function act(path, body, done, method = 'POST') {
  try {
    const result = await (method === 'POST' ? post(path, body) : json(path, { method, body }));
    setStats(result.stats || result);
    if (done) toast(done);
    return result;
  } catch (err) {
    if (err.status === 401) { stopLive(); onExpired(); return null; }
    const ideas = err.data && err.data.suggestions;
    toast(err.message + (ideas && ideas.length ? ' Libres : ' + ideas.join(', ') + '.' : ''), 'error');
    return null;
  }
}
export const guestAct = (id, action, body, done) => act('/api/admin/guests/' + id + '/' + action, body, done);
export const nameOf = (g) => g.pseudo || g.name || 'Invité ' + g.shortId;
export const findGuest = (id) => data.stats.guests.find((g) => g.id === id);
