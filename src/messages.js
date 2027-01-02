'use strict';

function validateGuestMessages(messages) {
  if (!Array.isArray(messages) || messages.length < 1) return null;
  // Limite documentée Pro : 256 messages. Historique tronqué proprement
  // (message système conservé + derniers échanges), jamais rejeté en bloc.
  if (messages.length > 256) {
    const first = messages[0];
    messages = first && first.role === 'system'
      ? [first, ...messages.slice(-255)] : messages.slice(-256);
  }
  let totalChars = 0;
  const clean = [];
  for (const message of messages) {
    if (!message || typeof message !== 'object' || Array.isArray(message) ||
        !['system', 'user', 'assistant'].includes(message.role)) return null;
    if (typeof message.content === 'string') {
      if (!message.content.trim() && message.role !== 'assistant') return null;
      if (message.content.length > 100000) return null;
      totalChars += message.content.length;
      clean.push({ role: message.role, content: message.content });
    } else if (Array.isArray(message.content)) {
      if (message.role !== 'user' || message.content.length < 1 || message.content.length > 4) return null;
      const parts = [];
      for (const part of message.content) {
        if (!part || typeof part !== 'object') return null;
        if (part.type === 'text' && typeof part.text === 'string' && part.text.length <= 100000) {
          totalChars += part.text.length;
          parts.push({ type: 'text', text: part.text });
        } else if (part.type === 'image_url' && part.image_url &&
            typeof part.image_url.url === 'string' &&
            /^data:image\/(?:png|jpe?g|gif|webp);base64,/i.test(part.image_url.url) &&
            part.image_url.url.length <= 1500000) {
          parts.push({ type: 'image_url', image_url: { url: part.image_url.url } });
        } else return null;
      }
      clean.push({ role: message.role, content: parts });
    } else return null;
    if (totalChars > 300000) return null;
  }
  return clean;
}

function sanitizeOwnerPayload(payload, upstreamModel, access) {
  const messages = validateGuestMessages(payload.messages);
  if (!messages) return null;
  const clean = {
    model: upstreamModel,
    messages,
    stream: payload.stream !== false,
  };
  // Cartel Pro v19 : documentation relue le 2027-01-02. model, messages,
  // stream, temperature, max_tokens et stream_options.include_usage sont
  // documentés. top_p et reasoning_effort ne le sont pas : jamais envoyés.
  if (clean.stream) {
    clean.stream_options = { include_usage: true };
  }
  if (typeof payload.temperature === 'number' && Number.isFinite(payload.temperature)) {
    clean.temperature = Math.min(2, Math.max(0, payload.temperature));
  }
  if (Number.isInteger(payload.max_tokens) && payload.max_tokens > 0) {
    clean.max_tokens = Math.min(payload.max_tokens, 200000);
  }
  if (access !== 'pro' &&
      ['low', 'medium', 'high'].includes(payload.reasoning_effort)) {
    clean.reasoning_effort = payload.reasoning_effort;
  }
  return clean;
}

module.exports = {
  validateGuestMessages, sanitizeOwnerPayload,
};
