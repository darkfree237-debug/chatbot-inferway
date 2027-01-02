'use strict';
const https = require('https');
const crypto = require('crypto');
const http = require('http');
const { URL } = require('url');
const { ENV } = require('./config');
const { sendJsonError } = require('./http');
const {
  KNOWN_IMAGE_MODELS, publicModelIds, STANDARD_BY_PUBLIC_ID,
  publicModelSummary, guestModelSummary, rememberModelMappings,
  resolvePublicModel,
} = require('./catalog');
const {
  neutralUpstreamError, retryAfterHeader, testUpstreamBase, upstreamKey,
  requestUpstreamWithKey, fetchUpstreamModelsRaw,
} = require('./upstream');
const { allowedModelsForAccess, refreshProCatalog } = require('./access');

function imageError(status, message, code, retryAfter) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.retryAfter = retryAfter || null;
  return err;
}

function assertImageAccessAvailable(access, summary) {
  if (access === 'max') {
    throw imageError(503,
      'La génération d’image n’est pas encore disponible sur Cartel Max.',
      'image_access_unavailable');
  }
  if (!summary || summary.imageGeneration !== true) {
    throw imageError(400,
      'Ce modèle ne génère pas d’images. Choisis un modèle avec le badge Image.',
      'image_model_unsupported');
  }
}

function knownImageUpstreamId(access, publicId) {
  if (access === 'standard') {
    const upstreamId = STANDARD_BY_PUBLIC_ID.get(publicId);
    return upstreamId && KNOWN_IMAGE_MODELS.standard.has(upstreamId)
      ? upstreamId : null;
  }
  return null;
}

async function resolveOwnerImageModel(access, key, publicIdRaw) {
  const publicId = typeof publicIdRaw === 'string' ? publicIdRaw.trim() : '';
  if (!publicId || publicId.length > 200) {
    throw imageError(400, 'Choisis d’abord un modèle Image.', 'bad_request');
  }
  let rawModels = null;
  let fetchError = null;
  try {
    rawModels = await fetchUpstreamModelsRaw(access, key);
  } catch (err) { fetchError = err; }
  if (rawModels) {
    const ids = rememberModelMappings(access, key,
      rawModels.map((m) => m.id).filter(Boolean));
    const raw = rawModels.find((m) => ids.get(m.id) === publicId);
    if (raw) {
      const summary = publicModelSummary(raw, access, publicId);
      assertImageAccessAvailable(access, summary);
      return { upstreamId: raw.id, publicId, summary };
    }
  }
  const knownUpstreamId = knownImageUpstreamId(access, publicId);
  if (knownUpstreamId) {
    const summary = publicModelSummary(knownUpstreamId, access, publicId);
    assertImageAccessAvailable(access, summary);
    return { upstreamId: knownUpstreamId, publicId, summary };
  }
  if (fetchError && ![400, 401, 402, 403, 404, 429].includes(fetchError.status)) {
    throw imageError(502,
      'Liste des modèles indisponible pour le moment. Réessaie dans un moment.',
      'upstream_unavailable', fetchError.retryAfter);
  }
  if (fetchError) {
    const [status, message, code] = neutralUpstreamError(fetchError.status, access);
    throw imageError(status, message, code, fetchError.retryAfter);
  }
  throw imageError(400,
    'Modèle inconnu pour cet accès. Recharge la liste des modèles puis réessaie.',
    'unknown_model');
}

async function resolveGuestImageModel(guest, access, publicIdRaw) {
  const publicId = typeof publicIdRaw === 'string' ? publicIdRaw.trim() : '';
  if (!publicId || publicId.length > 200) {
    throw imageError(400, 'Choisis d’abord un modèle Image.', 'bad_request');
  }
  if (access === 'pro') {
    const catalog = await refreshProCatalog(true);
    const summary = catalog.models.find((m) => m.id === publicId);
    if (!summary) {
      if (catalog.state === 'fallback' && !catalog.models.length) {
        throw imageError(502,
          'Cartel Pro est temporairement indisponible. Réessaie dans un moment.',
          'upstream_unavailable');
      }
      throw imageError(403,
        'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    const upstreamId = resolvePublicModel('pro', ENV.proKey, publicId) ||
      knownImageUpstreamId('pro', publicId);
    if (!upstreamId) {
      throw imageError(403,
        'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
    }
    assertImageAccessAvailable(access, summary);
    return { upstreamId, publicId, summary };
  }
  const allowed = allowedModelsForAccess(access);
  const publicIds = publicModelIds(allowed);
  const upstreamId = allowed.find((id) => publicIds.get(id) === publicId) ||
    (allowed.includes(publicId) ? publicId : null);
  if (!upstreamId) {
    throw imageError(403,
      'Ce modèle n’est pas autorisé pour les invités.', 'guest_model_forbidden');
  }
  const resolvedPublicId = publicIds.get(upstreamId);
  let raw = upstreamId;
  try {
    const rawModels = await fetchUpstreamModelsRaw(access, upstreamKey(access));
    raw = rawModels.find((m) => m.id === upstreamId) || upstreamId;
  } catch { /* modèle autorisé conservé ; capacité documentée ou refus simple */ }
  const summary = guestModelSummary(raw, access, resolvedPublicId);
  assertImageAccessAvailable(access, summary);
  return { upstreamId, publicId: resolvedPublicId, summary };
}

function validateImageRequest(access, body, summary) {
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!prompt || prompt.length > 4000) {
    throw imageError(400,
      'Décris l’image à générer, en 4 000 caractères maximum.', 'bad_request');
  }
  if (body.n !== undefined && body.n !== 1) {
    throw imageError(400, 'Une seule image à la fois.', 'bad_request');
  }
  let size = typeof body.size === 'string' && body.size.trim()
    ? body.size.trim() : null;
  if (size && summary && Array.isArray(summary.imageSizes) &&
      summary.imageSizes.length && !summary.imageSizes.includes(size)) {
    throw imageError(400,
      'Cette taille n’est pas prise en charge par ce modèle.', 'image_size_unsupported');
  }
  if (size && !/^(?:\d{2,5}x\d{2,5}|\d{1,2}:\d{1,2})$/.test(size)) {
    throw imageError(400, 'Taille d’image invalide.', 'bad_request');
  }
  return { prompt, size };
}

function detectImageMime(buffer) {
  if (!Buffer.isBuffer(buffer) || buffer.length < 12) return null;
  if (buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e &&
      buffer[3] === 0x47) return 'image/png';
  if (buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff) {
    return 'image/jpeg';
  }
  if (buffer.toString('ascii', 0, 4) === 'GIF8') return 'image/gif';
  if (buffer.toString('ascii', 0, 4) === 'RIFF' &&
      buffer.toString('ascii', 8, 12) === 'WEBP') return 'image/webp';
  return null;
}

function imageDataUrl(buffer) {
  if (!Buffer.isBuffer(buffer) || !buffer.length ||
      buffer.length > 12 * 1024 * 1024) {
    throw imageError(502, 'Image reçue trop volumineuse ou illisible.',
      'image_response_invalid');
  }
  const mime = detectImageMime(buffer);
  if (!mime) {
    throw imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid');
  }
  return 'data:' + mime + ';base64,' + buffer.toString('base64');
}

function isPrivateImageHost(hostname) {
  const host = String(hostname || '').toLowerCase().replace(/^\[|\]$/g, '');
  if (host === 'localhost' || host.endsWith('.local') || host === '::1') return true;
  const parts = host.split('.').map(Number);
  if (parts.length === 4 && parts.every((n) => Number.isInteger(n))) {
    return parts[0] === 10 || parts[0] === 127 || parts[0] === 0 ||
      (parts[0] === 172 && parts[1] >= 16 && parts[1] <= 31) ||
      (parts[0] === 192 && parts[1] === 168) ||
      (parts[0] === 169 && parts[1] === 254);
  }
  return host.startsWith('fc') || host.startsWith('fd') || host.startsWith('fe80');
}

function fetchRemoteImageDataUrl(rawUrl, redirectsLeft) {
  return new Promise((resolve, reject) => {
    let target;
    try { target = new URL(String(rawUrl || '')); } catch {
      reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
      return;
    }
    const testLocal = Boolean(testUpstreamBase()) &&
      ['127.0.0.1', 'localhost', '::1'].includes(target.hostname);
    if ((target.protocol !== 'https:' && !testLocal) ||
        (!testLocal && isPrivateImageHost(target.hostname)) ||
        target.username || target.password) {
      reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
      return;
    }
    const transport = target.protocol === 'http:' ? http : https;
    const req = transport.request({
      protocol: target.protocol,
      hostname: target.hostname,
      port: target.port || (target.protocol === 'http:' ? 80 : 443),
      path: target.pathname + target.search,
      method: 'GET',
      headers: { Accept: 'image/png,image/jpeg,image/webp,image/gif' },
    }, (res) => {
      const status = res.statusCode || 502;
      if ([301, 302, 303, 307, 308].includes(status) && res.headers.location &&
          redirectsLeft > 0) {
        res.resume();
        res.on('end', () => {
          fetchRemoteImageDataUrl(
            new URL(res.headers.location, target).toString(), redirectsLeft - 1)
            .then(resolve, reject);
        });
        return;
      }
      if (status < 200 || status >= 300) {
        res.resume();
        reject(imageError(502, 'Image reçue illisible. Réessaie.', 'image_response_invalid'));
        return;
      }
      const chunks = [];
      let size = 0;
      res.on('data', (chunk) => {
        size += chunk.length;
        if (size > 12 * 1024 * 1024) {
          req.destroy();
          reject(imageError(502, 'Image reçue trop volumineuse.', 'image_response_invalid'));
          return;
        }
        chunks.push(chunk);
      });
      res.on('end', () => {
        try { resolve(imageDataUrl(Buffer.concat(chunks))); }
        catch (err) { reject(err); }
      });
      res.on('error', () => reject(imageError(502,
        'Image reçue illisible. Réessaie.', 'image_response_invalid')));
    });
    req.setTimeout(60000, () => req.destroy(new Error('image-download-timeout')));
    req.on('error', () => reject(imageError(502,
      'Image reçue illisible. Réessaie.', 'image_response_invalid')));
    req.end();
  });
}

async function imageFromUpstreamPayload(payload) {
  const item = payload && Array.isArray(payload.data) && payload.data[0]
    ? payload.data[0] : (payload || {});
  const b64 = item.b64_json || item.base64 || item.image_base64 ||
    payload.b64_json || payload.base64;
  if (typeof b64 === 'string' && b64) {
    const clean = b64.replace(/^data:image\/[a-z+.-]+;base64,/i, '');
    if (clean.length > 18 * 1024 * 1024 || !/^[A-Za-z0-9+/=_-]+$/.test(clean)) {
      throw imageError(502, 'Image reçue trop volumineuse ou illisible.',
        'image_response_invalid');
    }
    return imageDataUrl(Buffer.from(clean, 'base64'));
  }
  const url = item.url || item.image_url || payload.url || payload.image_url;
  if (typeof url === 'string' && url) {
    if (url.startsWith('data:image/')) {
      const comma = url.indexOf(',');
      if (comma < 0) throw imageError(502, 'Image reçue illisible. Réessaie.',
        'image_response_invalid');
      return imageDataUrl(Buffer.from(url.slice(comma + 1), 'base64'));
    }
    return fetchRemoteImageDataUrl(url, 3);
  }
  throw imageError(502, 'Aucune image reçue. Réessaie.', 'image_response_invalid');
}

function callImageUpstreamOnce(access, key, upstreamId, prompt, size, publicId,
    idempotencyKey) {
  return new Promise((resolve, reject) => {
    const needsUrl = access === 'standard' &&
      /nano-banana-3-(?:4k|8k)$/.test(upstreamId);
    // Pro v19 : model, prompt, size et n sont documentés.
    // Standard : n, size et response_format sont documentés.
    const payload = access === 'pro'
      ? { model: upstreamId, prompt, n: 1, ...(size ? { size } : {}) }
      : { model: upstreamId, prompt, n: 1,
          response_format: needsUrl ? 'url' : 'b64_json',
          ...(size ? { size } : {}) };
    const headers = access === 'standard'
      ? { 'Idempotency-Key': idempotencyKey } : {};
    const req = requestUpstreamWithKey(access, 'image', key, payload,
      (upstreamRes) => {
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (chunk) => {
          total += chunk.length;
          if (total > 24 * 1024 * 1024) {
            req.destroy();
            reject(imageError(502, 'Image reçue trop volumineuse.',
              'image_response_invalid'));
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', async () => {
          const status = upstreamRes.statusCode || 502;
          if (status < 200 || status >= 300) {
            const [code, message, errCode] = neutralUpstreamError(status, access);
            reject(imageError(code,
              status === 400
                ? 'Image refusée : modèle, taille ou description refusés. Vérifie puis réessaie.'
                : message,
              errCode, upstreamRes.headers['retry-after']));
            return;
          }
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const image = await imageFromUpstreamPayload(data);
            resolve({ image, model: publicId, size: size || null });
          } catch (err) {
            reject(err && err.code ? err : imageError(502,
              'Image reçue illisible. Réessaie.', 'image_response_invalid'));
          }
        });
        upstreamRes.on('error', () => reject(imageError(502,
          'Génération d’image indisponible pour le moment. Réessaie.',
          'upstream_error')));
      }, headers);
    req.on('error', (err) => {
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      const [code, message, errCode] = neutralUpstreamError(status, access);
      reject(imageError(code, message, errCode));
    });
  });
}

async function callImageUpstream(access, key, upstreamId, prompt, size, publicId) {
  const idempotencyKey = crypto.randomUUID();
  try {
    return await callImageUpstreamOnce(access, key, upstreamId, prompt, size,
      publicId, idempotencyKey);
  } catch (err) {
    const retryAfter = Number(retryAfterHeader(err && err.retryAfter));
    if (err && [429, 500, 502, 503, 504].includes(err.status) &&
        err.code !== 'image_response_invalid' &&
        (!retryAfter || retryAfter <= 2)) {
      await new Promise((resolve) => setTimeout(resolve,
        retryAfter ? retryAfter * 1000 : 300));
      return callImageUpstreamOnce(access, key, upstreamId, prompt, size,
        publicId, idempotencyKey);
    }
    throw err;
  }
}

function sendImageError(res, err, access, guest) {
  const status = err && err.status ? err.status : 502;
  let message = err && err.message
    ? err.message : 'Génération d’image indisponible pour le moment. Réessaie.';
  let code = err && err.code ? err.code : 'upstream_error';
  if (guest && status === 401) {
    message = 'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.';
    code = 'guest_access_not_configured';
    return sendJsonError(res, 503, message, code);
  }
  if (guest && status === 402) {
    message = 'Solde ou crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.';
  }
  const retry = retryAfterHeader(err && err.retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, status, message, code,
    retry ? { 'Retry-After': retry } : {});
}

module.exports = {
  imageError, assertImageAccessAvailable, knownImageUpstreamId,
  resolveOwnerImageModel, resolveGuestImageModel, validateImageRequest,
  detectImageMime, imageDataUrl, isPrivateImageHost, fetchRemoteImageDataUrl,
  imageFromUpstreamPayload, callImageUpstreamOnce, callImageUpstream,
  sendImageError,
};
