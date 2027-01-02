/* Seul point de contact avec le serveur. Le navigateur ne parle qu'à cette
   origine. */
export const GUEST = /^\/invite\/?$/.test(location.pathname);

export const ACCESS = {
  standard: { id: 'standard', label: 'Cartel Standard', short: 'Standard',
    lsKey: 'cartel_standard_api_key', defaultModel: 'cartel/qwen4-35b-a3b-uncensored' },
  pro: { id: 'pro', label: 'Cartel Pro', short: 'Pro', lsKey: 'cartel_pro_api_key', defaultModel: '' },
  max: { id: 'max', label: 'Cartel Max', short: 'Max',
    lsKey: 'cartel_max_api_key', defaultModel: 'cartel/glm-5.3-flash' },
};
export const ACCESS_IDS = Object.keys(ACCESS);

/* Clés disponibles sur le serveur quand l'administrateur est connecté. */
export const serverKeys = { standard: false, pro: false, max: false };

export function getKey(access) {
  if (GUEST) return '';
  try { return localStorage.getItem(ACCESS[access].lsKey) || ''; } catch { return ''; }
}
export function setKey(access, value) {
  if (value) localStorage.setItem(ACCESS[access].lsKey, value);
  else localStorage.removeItem(ACCESS[access].lsKey);
}
export const hasAccess = (access) => GUEST || Boolean(getKey(access)) || serverKeys[access];

export class ApiError extends Error {
  constructor(message, status, code, data) {
    super(message);
    Object.assign(this, { status, code, data });
  }
}

function fallbackMessage(status) {
  if (status === 413) return 'Message trop volumineux. Retire une pièce jointe ou commence une nouvelle conversation.';
  if (status === 429) return 'Limite atteinte. Réessaie dans un moment.';
  if (status >= 500) return 'Service indisponible pour le moment. Réessaie dans un moment.';
  return 'La demande a été refusée. Réessaie.';
}

export async function toError(res) {
  const data = await res.json().catch(() => null);
  const error = data && data.error;
  return new ApiError((error && error.message) || fallbackMessage(res.status),
    res.status, error && error.code, data);
}

export async function json(path, { method = 'GET', body, signal } = {}) {
  let res;
  try {
    res = await fetch(path, {
      method, signal, credentials: 'same-origin', cache: 'no-store',
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Connexion impossible. Vérifie ta connexion puis réessaie.', 0, 'offline');
  }
  if (!res.ok) throw await toError(res);
  return res.json();
}
export const post = (path, body = {}, options) => json(path, { method: 'POST', body, ...options });

/* Appel d'un accès (modèles, chat, image, projet) : route invité ou
   propriétaire selon la page. La clé propriétaire ne fait que transiter. */
export async function call(kind, access, body, signal) {
  const headers = { 'Content-Type': 'application/json' };
  const key = getKey(access);
  if (key) headers.Authorization = 'Bearer ' + key;
  let res;
  try {
    res = await fetch((GUEST ? '/api/guest/' : '/api/proxy/') + kind, {
      method: 'POST', credentials: 'same-origin', cache: 'no-store', headers, signal,
      body: JSON.stringify({ ...body, access }),
    });
  } catch (err) {
    if (err.name === 'AbortError') throw err;
    throw new ApiError('Connexion impossible. Vérifie ta connexion puis réessaie.', 0, 'offline');
  }
  if (!res.ok) throw await toError(res);
  return res;
}
