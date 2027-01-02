export const fmtInt = (n) => new Intl.NumberFormat('fr-FR').format(Math.round(n || 0));
export const plural = (n, one, many) => fmtInt(n) + ' ' + (Math.abs(n) < 2 ? one : many || one + 's');
export function fmtCompact(n) {
  return new Intl.NumberFormat('fr-FR', { notation: 'compact', maximumFractionDigits: 1 }).format(n || 0);
}
export function fmtBytes(bytes) {
  const n = Number(bytes) || 0;
  if (n < 1024) return n + ' o';
  if (n < 1024 * 1024) return Math.round(n / 1024) + ' Ko';
  return (n / 1024 / 1024).toFixed(1).replace('.', ',') + ' Mo';
}
export function fmtCost(n) {
  if (!n) return '0 $';
  return (n < 0.01 ? n.toFixed(4) : n.toFixed(2)).replace('.', ',') + ' $';
}
export function ago(ts) {
  if (!ts) return 'jamais';
  const s = Math.max(0, (Date.now() - ts) / 1000);
  if (s < 50) return 'à l’instant';
  if (s < 3600) return 'il y a ' + Math.max(1, Math.round(s / 60)) + ' min';
  if (s < 86400) return 'il y a ' + Math.round(s / 3600) + ' h';
  if (s < 86400 * 7) return 'il y a ' + plural(Math.round(s / 86400), 'jour');
  return fmtDate(ts);
}
export const fmtDate = (ts) => new Date(ts).toLocaleDateString('fr-FR', { day: 'numeric', month: 'short', year: 'numeric' });
export const fmtDateTime = (ts) => new Date(ts).toLocaleString('fr-FR', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' });
export const fold = (text) => String(text || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase();
