'use strict';
const https = require('https');
const http = require('http');
const { URL } = require('url');
const runtime = require('./runtime');
const { ENV } = require('./config');
const { securityHeaders, send, sendJsonError } = require('./http');
const { publicModelId } = require('./catalog');

function scrubPublicText(text, key) {
  let out = String(text == null ? '' : text);
  if (key) out = out.split(key).join('[clé masquée]');
  out = out.replace(/https?:\/\/[^\s"')]*(?:inferway\.ai|rev9\.top|sybil\.com|9key\.cc)[^\s"')]*/gi, 'Cartel AI');
  out = out.replace(/\b(?:inferway|rev9|sybil|9key)\b/gi, 'Cartel AI');
  out = out.replace(/\bBearer\s+[A-Za-z0-9._-]{8,}/gi, 'Bearer [clé masquée]');
  out = out.replace(/\b(?:sk-[A-Za-z0-9_-]{4,}|mgw_[A-Za-z0-9_-]{4,})/g, '[clé masquée]');
  return out;
}

function neutralUpstreamError(status, access) {
  if (status === 400) return [400, 'Demande refusée. Choisis un autre modèle.', 'upstream_bad_request'];
  if (status === 401) return [401, 'Accès refusé. Vérifie les réglages.', 'upstream_unauthorized'];
  if (status === 402) return [402, 'Crédit insuffisant. Choisis un autre modèle.', 'upstream_payment_required'];
  if (status === 403) return [403, 'Modèle indisponible. Choisis un autre modèle.', 'upstream_forbidden'];
  if (status === 404) return [404, 'Modèle introuvable. Choisis un autre modèle.', 'upstream_not_found'];
  if (status === 408) return [504, 'Délai dépassé côté service. Réessaie, ou choisis un modèle plus rapide.', 'upstream_timeout'];
  if (status === 413) return [413, 'Requête trop volumineuse. Raccourcis la conversation ou l’image puis réessaie.', 'upstream_too_large'];
  if (status === 429) return [429, access === 'max'
    ? 'Limite gratuite ou surcharge temporaire atteinte sur Cartel Max. Attends un peu puis réessaie, ou change de modèle.'
    : 'Limite atteinte pour le moment. Attends un peu puis réessaie, ou change de modèle.', 'upstream_rate_limited'];
  if (status === 500) return [502, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 503) return [503, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 502) return [502, 'Service temporairement indisponible. Réessaie dans un moment ou change de modèle.', 'upstream_unavailable'];
  if (status === 504) return [504, 'Délai dépassé côté service. Réessaie, ou choisis un modèle plus rapide.', 'upstream_timeout'];
  return [502, 'Service indisponible pour le moment. Réessaie dans un moment ou change de modèle.', 'upstream_error'];
}
// Dernier échec Cartel Pro, diagnostic admin uniquement : statut et code
// neutre, jamais la clé, le contenu du message ni la réponse amont brute.
runtime.lastProFailure = null;

function noteProFailure(status, scope) {
  const code = Number(status) || 502;
  runtime.lastProFailure = {
    status: code,
    code: neutralUpstreamError(code, 'pro')[2],
    scope: scope === 'guest' ? 'guest' : (scope === 'models' ? 'models' : 'owner'),
    at: Date.now(),
  };
}

function clearProFailure() { runtime.lastProFailure = null; }

function retryAfterHeader(value) {
  const seconds = Math.floor(Number(value));
  if (!Number.isFinite(seconds) || seconds <= 0) return null;
  return String(Math.min(seconds, 3600));
}

function sendNeutralUpstreamError(res, status, retryAfter, access) {
  const [code, message, errCode] = neutralUpstreamError(status, access);
  const retry = retryAfterHeader(retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, code, message, errCode,
    retry ? { 'Retry-After': retry } : {});
}
// Nettoie les métadonnées d'une réponse amont avant relais : identifiant
// public, aucun champ fournisseur, aucune erreur amont brute. Le contenu
// de la réponse du modèle (delta/message) n'est pas modifié.
function sanitizeUpstreamPayload(payload, publicId, key) {
  if (!payload || typeof payload !== 'object') return payload;
  const clean = Array.isArray(payload) ? [] : {};
  for (const [field, value] of Object.entries(payload)) {
    if (['provider', 'owned_by', 'system_fingerprint', 'upstream'].includes(field)) continue;
    if (field === 'model' && typeof value === 'string') {
      clean.model = publicId || publicModelId(value);
    } else if (field === 'error' && value && typeof value === 'object') {
      clean.error = {
        message: scrubPublicText(value.message || 'Service indisponible.', key).slice(0, 300),
        code: 'upstream_error',
      };
    } else if (Array.isArray(value)) {
      clean[field] = value.map((item) =>
        item && typeof item === 'object' ? sanitizeUpstreamPayload(item, publicId, key) : item);
    } else if (value && typeof value === 'object' &&
        !['delta', 'message', 'usage'].includes(field)) {
      clean[field] = sanitizeUpstreamPayload(value, publicId, key);
    } else {
      clean[field] = value;
    }
  }
  return clean;
}
// Relais nettoyé d'une réponse amont 2xx (streaming SSE ou JSON), avec
// lecture des payloads pour l'appelant (usage invité) avant envoi.
function relayUpstreamResponse(req, res, upstreamRes, options) {
  const opts = options || {};
  const upType = String(upstreamRes.headers['content-type'] || '').toLowerCase();
  if (upType.includes('text/event-stream')) {
    res.writeHead(200, Object.assign({}, securityHeaders(), {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'X-Accel-Buffering': 'no',
    }));
    let pending = '';
    const decoder = new TextDecoder();
    const emitLine = (line) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        if (trimmed) res.write(scrubPublicText(line, opts.key) + '\n');
        return;
      }
      const data = trimmed.slice(5).trim();
      if (!data || data === '[DONE]') { res.write('data: [DONE]\n\n'); return; }
      try {
        const parsed = JSON.parse(data);
        if (opts.onPayload) opts.onPayload(parsed);
        const clean = sanitizeUpstreamPayload(parsed, opts.publicId, opts.key);
        res.write('data: ' + JSON.stringify(clean) + '\n\n');
      } catch {
        res.write('data: ' + scrubPublicText(data, opts.key) + '\n\n');
      }
    };
    upstreamRes.on('data', (chunk) => {
      pending += decoder.decode(chunk, { stream: true });
      const lines = pending.split(/\r?\n/);
      pending = lines.pop() || '';
      for (const line of lines) emitLine(line);
    });
    upstreamRes.on('end', () => {
      pending += decoder.decode();
      if (pending.trim()) emitLine(pending);
      if (opts.onEnd) opts.onEnd();
      if (!res.destroyed && !res.writableEnded) res.end();
    });
    upstreamRes.on('error', () => {
      if (opts.onError) opts.onError();
      res.destroy();
    });
    return;
  }
  const chunks = [];
  let size = 0;
  upstreamRes.on('data', (chunk) => {
    size += chunk.length;
    if (size <= 4 * 1024 * 1024) chunks.push(chunk);
  });
  upstreamRes.on('end', () => {
    const rawText = Buffer.concat(chunks).toString('utf8');
    let text = rawText;
    try {
      const parsed = JSON.parse(rawText);
      if (opts.onPayload) opts.onPayload(parsed);
      text = JSON.stringify(sanitizeUpstreamPayload(parsed, opts.publicId, opts.key));
    } catch {
      text = scrubPublicText(rawText, opts.key);
    }
    if (opts.onEnd) opts.onEnd();
    send(res, 200, text,
      upType.includes('application/json')
        ? 'application/json; charset=utf-8' : 'text/plain; charset=utf-8');
  });
  upstreamRes.on('error', () => {
    if (opts.onError) opts.onError();
    if (!res.headersSent) sendNeutralUpstreamError(res, 502);
  });
}

function testUpstreamBase() {
  if (process.env.CARTEL_TEST_MODE !== '1' || process.env.NODE_ENV !== 'test') return null;
  const raw = String(process.env.CARTEL_TEST_UPSTREAM_URL || '').trim();
  if (!raw) return null;
  let parsed;
  try { parsed = new URL(raw); } catch { return null; }
  if (!['127.0.0.1', 'localhost', '::1'].includes(parsed.hostname)) return null;
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return null;
  return parsed;
}

function upstreamUrl(access, kind) {
  const testBase = testUpstreamBase();
  const suffix = kind === 'models' ? '/models'
    : (kind === 'image' ? '/images/generations' : '/chat/completions');
  if (testBase) {
    const basePath = testBase.pathname.replace(/\/+$/, '');
    return new URL(testBase.origin + basePath + suffix);
  }
  if (access === 'pro') return new URL('https://api.9key.cc/v1' + suffix);
  if (access === 'max') return new URL('https://api.hub.sybil.com/v1' + suffix);
  return new URL('https://api.inferway.ai/v1' + suffix);
}

function upstreamKey(access) {
  if (access === 'pro') return ENV.proKey;
  if (access === 'max') return ENV.maxKey;
  return ENV.standardKey;
}

function requestUpstreamWithKey(access, kind, key, payload, callback, extraHeaders) {
  const target = upstreamUrl(access, kind);
  const body = payload ? Buffer.from(JSON.stringify(payload), 'utf8') : null;
  const transport = target.protocol === 'http:' ? http : https;
  const upstreamReq = transport.request({
    protocol: target.protocol,
    hostname: target.hostname,
    port: target.port || (target.protocol === 'http:' ? 80 : 443),
    path: target.pathname + target.search,
    method: kind === 'models' ? 'GET' : 'POST',
    headers: Object.assign(
      { Authorization: 'Bearer ' + key, Accept: 'application/json, text/event-stream' },
      body ? { 'Content-Type': 'application/json', 'Content-Length': body.length } : {},
      extraHeaders || {}),
    // Aucune redirection n'est suivie : une réponse 3xx amont est traitée
    // comme une erreur neutre, sans relais vers une autre destination.
  }, callback);
  upstreamReq.setTimeout(kind === 'models' ? 30000 : (kind === 'image' || (payload && payload.stream) ? 310000 : 190000), () => {
    upstreamReq.destroy(new Error('upstream-timeout'));
  });
  if (body) upstreamReq.write(body);
  upstreamReq.end();
  return upstreamReq;
}

function requestUpstream(access, kind, payload, callback) {
  return requestUpstreamWithKey(access, kind, upstreamKey(access), payload, callback);
}

function fetchUpstreamModelsRaw(access, key) {
  return new Promise((resolve, reject) => {
    const req = requestUpstreamWithKey(access, 'models', key, null, (upstreamRes) => {
      const chunks = [];
      let size = 0;
      upstreamRes.on('data', (chunk) => {
        size += chunk.length;
        if (size <= 4 * 1024 * 1024) chunks.push(chunk);
      });
      upstreamRes.on('end', () => {
        const status = upstreamRes.statusCode || 502;
        if (status < 200 || status >= 300) {
          const err = new Error('upstream-models');
          err.status = status;
          err.retryAfter = upstreamRes.headers['retry-after'];
          reject(err);
          return;
        }
        try {
          const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
          const raw = Array.isArray(data) ? data
            : (Array.isArray(data.data) ? data.data
              : (Array.isArray(data.models) ? data.models
                : (Array.isArray(data.items) ? data.items
                  : (Array.isArray(data.results) ? data.results : []))));
          resolve(raw.filter((m) => m && typeof m.id === 'string' && m.id));
        } catch {
          const err = new Error('upstream-models-json');
          err.status = 502;
          reject(err);
        }
      });
      upstreamRes.on('error', (err) => {
        if (!err.status) err.status = 502;
        reject(err);
      });
    });
    req.on('error', (err) => {
      if (!err.status) err.status = err.message === 'upstream-timeout' ? 504 : 502;
      reject(err);
    });
  });
}

module.exports = {
  scrubPublicText, neutralUpstreamError, noteProFailure, clearProFailure,
  retryAfterHeader, sendNeutralUpstreamError, sanitizeUpstreamPayload,
  relayUpstreamResponse, testUpstreamBase, upstreamUrl, upstreamKey,
  requestUpstreamWithKey, requestUpstream, fetchUpstreamModelsRaw,
};
