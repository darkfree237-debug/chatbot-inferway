'use strict';
const zlib = require('zlib');
const { sendJsonError } = require('./http');
const {
  neutralUpstreamError, retryAfterHeader, requestUpstreamWithKey,
} = require('./upstream');

/* ---------------- Projets ZIP v18 ----------------
   Le modèle produit un objet JSON strict. Le serveur valide chaque chemin
   et chaque contenu, assemble un ZIP déterministe sans dépendance, puis
   renvoie le fichier en base64 dans la réponse même origine. Aucun code
   généré n'est exécuté. Les fichiers joints restent en mémoire le temps
   de la demande et ne sont jamais écrits sur disque. */
const PROJECT_LIMITS = {
  promptChars: 12000,
  inputFiles: 80,
  inputFileBytes: 512 * 1024,
  inputTotalBytes: 2 * 1024 * 1024,
  outputFiles: 80,
  outputFileBytes: 512 * 1024,
  outputTotalBytes: 4 * 1024 * 1024,
  pathChars: 220,
  depth: 10,
  zipBytes: 8 * 1024 * 1024,
  zipEntries: 120,
  zipEntryBytes: 2 * 1024 * 1024,
  zipTotalBytes: 8 * 1024 * 1024,
  zipRatio: 100,
};
const PROJECT_TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.json', '.jsonc', '.html', '.htm', '.css',
  '.scss', '.sass', '.less', '.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx',
  '.py', '.rb', '.php', '.java', '.kt', '.kts', '.swift', '.go', '.rs',
  '.c', '.h', '.cpp', '.hpp', '.cs', '.sh', '.bash', '.zsh', '.ps1',
  '.yml', '.yaml', '.toml', '.ini', '.cfg', '.conf', '.env.example',
  '.xml', '.svg', '.sql', '.csv', '.tsv', '.gitignore', '.dockerignore',
  '.editorconfig', '.npmrc', '.nvmrc', '.prettierrc', '.eslintrc',
]);
const PROJECT_BLOCKED_EXTENSIONS = new Set([
  '.exe', '.dll', '.so', '.dylib', '.bin', '.com', '.msi', '.dmg', '.pkg',
  '.deb', '.rpm', '.apk', '.ipa', '.jar', '.war', '.class', '.pyc', '.o',
  '.a', '.lib', '.obj', '.scr', '.cpl', '.sys', '.drv', '.ocx', '.vxd',
]);

function projectError(status, message, code, retryAfter) {
  const err = new Error(message);
  err.status = status;
  err.code = code;
  err.retryAfter = retryAfter || null;
  return err;
}

function projectExtension(name) {
  const lower = String(name || '').toLowerCase();
  if (lower.endsWith('.env.example')) return '.env.example';
  const base = lower.split('/').pop();
  if (['dockerfile', 'makefile', 'license', 'readme', 'procfile', 'gemfile',
    'rakefile', 'vagrantfile'].includes(base)) return '.txt';
  const dot = base.lastIndexOf('.');
  return dot > 0 ? base.slice(dot) : '';
}

function validateProjectPath(rawPath) {
  if (typeof rawPath !== 'string') return null;
  let name = rawPath.trim().replace(/\\/g, '/');
  if (!name || name.length > PROJECT_LIMITS.pathChars) return null;
  if (name.startsWith('/') || name.startsWith('~') || /^[A-Za-z]:/.test(name)) return null;
  if (/[\0-\x1f\x7f]/.test(name)) return null;
  const parts = name.split('/');
  if (parts.length > PROJECT_LIMITS.depth) return null;
  for (const part of parts) {
    if (!part || part === '.' || part === '..') return null;
    if (part.length > 100 || /[<>:"|?*]/.test(part)) return null;
    if (/^(con|prn|aux|nul|com[1-9]|lpt[1-9])(\..*)?$/i.test(part)) return null;
  }
  name = parts.join('/');
  const ext = projectExtension(name);
  if (PROJECT_BLOCKED_EXTENSIONS.has(ext)) return null;
  if (!PROJECT_TEXT_EXTENSIONS.has(ext)) return null;
  return name;
}

function projectWarningsFor(files) {
  const warnings = [];
  const secretPattern = /(?:sk-[A-Za-z0-9_-]{12,}|mgw_[A-Za-z0-9_-]{12,}|gh[pousr]_[A-Za-z0-9]{20,}|AKIA[0-9A-Z]{16}|-----BEGIN [A-Z ]*PRIVATE KEY-----)/;
  const scriptPattern = /(?:curl|wget)[^\n|]*\|\s*(?:sh|bash)|rm\s+-rf\s+\/(?:\s|$)|Invoke-Expression|iex\s*\(/i;
  for (const file of files) {
    if (secretPattern.test(file.content)) {
      warnings.push('Un secret possible a été repéré dans ' + file.path + '. Vérifie avant de partager.');
    }
    if (scriptPattern.test(file.content)) {
      warnings.push('Une commande sensible a été repérée dans ' + file.path + '. Vérifie avant de lancer.');
    }
  }
  return [...new Set(warnings)].slice(0, 8);
}

function validateProjectFiles(rawFiles, limits, label) {
  if (!Array.isArray(rawFiles)) {
    throw projectError(400, label + ' invalides.', 'project_files_invalid');
  }
  if (rawFiles.length > limits.files) {
    throw projectError(400,
      'Trop de fichiers : ' + limits.files + ' maximum.', 'project_too_many_files');
  }
  const seen = new Set();
  const files = [];
  let total = 0;
  for (const raw of rawFiles) {
    if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
      throw projectError(400, label + ' invalides.', 'project_files_invalid');
    }
    const name = validateProjectPath(raw.path);
    if (!name) {
      throw projectError(400,
        'Chemin ou type de fichier refusé : ' + String(raw.path || '').slice(0, 80),
        'project_path_refused');
    }
    const key = name.toLowerCase();
    if (seen.has(key)) {
      throw projectError(400, 'Fichier en double : ' + name, 'project_duplicate_file');
    }
    seen.add(key);
    if (typeof raw.content !== 'string') {
      throw projectError(400, 'Contenu invalide pour ' + name + '.', 'project_files_invalid');
    }
    if (raw.content.includes('\0')) {
      throw projectError(400, 'Fichier binaire refusé : ' + name, 'project_binary_refused');
    }
    const bytes = Buffer.byteLength(raw.content, 'utf8');
    if (bytes > limits.fileBytes) {
      throw projectError(400,
        'Fichier trop volumineux : ' + name + ' (512 Ko maximum).',
        'project_file_too_large');
    }
    total += bytes;
    if (total > limits.totalBytes) {
      throw projectError(400,
        'Projet trop volumineux (' + Math.round(limits.totalBytes / 1024 / 1024) + ' Mo maximum).',
        'project_too_large');
    }
    files.push({ path: name, content: raw.content, size: bytes });
  }
  return files;
}

function validateProjectRequest(body) {
  const model = typeof body.model === 'string' ? body.model.trim() : '';
  const prompt = typeof body.prompt === 'string' ? body.prompt.trim() : '';
  if (!model || model.length > 200) {
    throw projectError(400, 'Choisis d’abord un modèle.', 'bad_request');
  }
  if (!prompt || prompt.length > PROJECT_LIMITS.promptChars) {
    throw projectError(400,
      'Décris le projet ou la modification, en 12 000 caractères maximum.',
      'bad_request');
  }
  const inputFiles = validateProjectFiles(
    body.files === undefined ? [] : body.files,
    { files: PROJECT_LIMITS.inputFiles,
      fileBytes: PROJECT_LIMITS.inputFileBytes,
      totalBytes: PROJECT_LIMITS.inputTotalBytes },
    'Fichiers joints');
  const projectName = typeof body.projectName === 'string'
    ? body.projectName.trim().slice(0, 80) : '';
  return { model, prompt, inputFiles, projectName };
}

function projectSystemPrompt(hasInput) {
  return [
    'Tu es un générateur de projet logiciel complet.',
    'Réponds uniquement avec un objet JSON valide, sans markdown, sans commentaire et sans texte avant ou après.',
    'Format exact : {"projectName":"nom-court","summary":"résumé simple en français","files":[{"path":"README.md","content":"contenu complet"}],"deleted":[]}',
    'Chaque content contient le fichier entier, avec son indentation exacte et ses sauts de ligne.',
    'Chemins relatifs sûrs uniquement, sans ../, sans chemin absolu, sans fichier binaire ou exécutable.',
    'Maximum 80 fichiers, 512 Ko par fichier et 4 Mo au total.',
    hasInput
      ? 'Modifie le projet joint selon la demande. Renvoie tous les fichiers du projet final, y compris ceux inchangés. Mets dans deleted les chemins supprimés.'
      : 'Crée un projet complet et cohérent, avec README et les fichiers de configuration utiles.',
    'Ne mets aucun secret réel. Utilise des exemples clairement fictifs quand une valeur est nécessaire.',
  ].join('\n');
}

function projectUserPrompt(request) {
  const parts = ['Demande :\n' + request.prompt];
  if (request.projectName) parts.push('Nom souhaité : ' + request.projectName);
  if (request.inputFiles.length) {
    parts.push('Projet joint, fichiers complets :');
    for (const file of request.inputFiles) {
      parts.push('\n--- FICHIER ' + file.path + ' ---\n' + file.content);
    }
  }
  return parts.join('\n\n');
}

function extractProjectJson(text) {
  const raw = String(text || '').trim();
  const candidates = [raw];
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(raw);
  if (fenced) candidates.push(fenced[1].trim());
  const first = raw.indexOf('{');
  const last = raw.lastIndexOf('}');
  if (first >= 0 && last > first) candidates.push(raw.slice(first, last + 1));
  for (const candidate of candidates) {
    try {
      const parsed = JSON.parse(candidate);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) return parsed;
    } catch { /* candidat suivant */ }
  }
  return null;
}

function parseProjectResponse(text, request) {
  const parsed = extractProjectJson(text);
  if (!parsed) {
    throw projectError(502,
      'Le modèle n’a pas renvoyé un projet lisible. Réessaie ou choisis un autre modèle.',
      'project_format_invalid');
  }
  const files = validateProjectFiles(parsed.files,
    { files: PROJECT_LIMITS.outputFiles,
      fileBytes: PROJECT_LIMITS.outputFileBytes,
      totalBytes: PROJECT_LIMITS.outputTotalBytes },
    'Fichiers du projet');
  if (!files.length) {
    throw projectError(502,
      'Le modèle n’a renvoyé aucun fichier. Réessaie ou précise ta demande.',
      'project_empty');
  }
  let projectName = typeof parsed.projectName === 'string'
    ? parsed.projectName.trim() : '';
  projectName = projectName.toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9._-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 60);
  if (!projectName) projectName = 'cartel-ai-projet';
  const summary = typeof parsed.summary === 'string'
    ? parsed.summary.trim().slice(0, 600) : 'Projet prêt.';
  const deletedRaw = Array.isArray(parsed.deleted) ? parsed.deleted : [];
  const deleted = [];
  for (const item of deletedRaw.slice(0, PROJECT_LIMITS.outputFiles)) {
    const name = validateProjectPath(item);
    if (name && !deleted.includes(name)) deleted.push(name);
  }
  const before = new Map(request.inputFiles.map((file) => [file.path, file.content]));
  const after = new Map(files.map((file) => [file.path, file.content]));
  const added = files.filter((file) => !before.has(file.path)).map((file) => file.path);
  const modified = files.filter((file) =>
    before.has(file.path) && before.get(file.path) !== file.content).map((file) => file.path);
  const unchanged = files.filter((file) =>
    before.has(file.path) && before.get(file.path) === file.content).map((file) => file.path);
  const removed = [...new Set([
    ...deleted.filter((name) => before.has(name) && !after.has(name)),
    ...request.inputFiles.map((file) => file.path).filter((name) => !after.has(name)),
  ])];
  return {
    projectName,
    summary,
    files,
    changes: { added, modified, removed, unchanged },
    warnings: projectWarningsFor(files),
  };
}
const CRC_TABLE = (() => {
  const table = new Int32Array(256);
  for (let n = 0; n < 256; n++) {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    table[n] = c;
  }
  return table;
})();

function crc32(buffer) {
  let crc = 0xffffffff;
  for (const byte of buffer) crc = CRC_TABLE[(crc ^ byte) & 0xff] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}

function buildProjectZip(files) {
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  // Date fixe 2026-01-01 : ZIP reproductible, aucun horodatage personnel.
  const dosTime = 0;
  const dosDate = ((2026 - 1980) << 9) | (1 << 5) | 1;
  for (const file of files) {
    const name = Buffer.from(file.path, 'utf8');
    const data = Buffer.from(file.content, 'utf8');
    const compressed = zlib.deflateRawSync(data, { level: 9 });
    const useDeflate = compressed.length < data.length;
    const stored = useDeflate ? compressed : data;
    const method = useDeflate ? 8 : 0;
    const crc = crc32(data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(0x0800, 6); // noms UTF-8
    local.writeUInt16LE(method, 8);
    local.writeUInt16LE(dosTime, 10);
    local.writeUInt16LE(dosDate, 12);
    local.writeUInt32LE(crc, 14);
    local.writeUInt32LE(stored.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    local.writeUInt16LE(0, 28);
    localParts.push(local, name, stored);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    central.writeUInt16LE(20, 4);
    central.writeUInt16LE(20, 6);
    central.writeUInt16LE(0x0800, 8);
    central.writeUInt16LE(method, 10);
    central.writeUInt16LE(dosTime, 12);
    central.writeUInt16LE(dosDate, 14);
    central.writeUInt32LE(crc, 16);
    central.writeUInt32LE(stored.length, 20);
    central.writeUInt32LE(data.length, 24);
    central.writeUInt16LE(name.length, 28);
    central.writeUInt16LE(0, 30);
    central.writeUInt16LE(0, 32);
    central.writeUInt16LE(0, 34);
    central.writeUInt16LE(0, 36);
    central.writeUInt32LE(0, 38);
    central.writeUInt32LE(offset, 42);
    centralParts.push(central, name);
    offset += local.length + name.length + stored.length;
  }
  const centralSize = centralParts.reduce((sum, part) => sum + part.length, 0);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(files.length, 8);
  end.writeUInt16LE(files.length, 10);
  end.writeUInt32LE(centralSize, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  const zip = Buffer.concat([...localParts, ...centralParts, end]);
  if (zip.length > PROJECT_LIMITS.zipBytes) {
    throw projectError(400, 'Projet ZIP trop volumineux.', 'project_too_large');
  }
  return zip;
}

function callProjectChatOnce(access, key, upstreamModel, messages, maxTokens) {
  return new Promise((resolve, reject) => {
    const payload = {
      model: upstreamModel,
      messages,
      stream: false,
      max_tokens: maxTokens,
    };
    payload.temperature = 0.2;
    const req = requestUpstreamWithKey(access, 'chat', key, payload,
      (upstreamRes) => {
        const chunks = [];
        let total = 0;
        upstreamRes.on('data', (chunk) => {
          total += chunk.length;
          if (total > 8 * 1024 * 1024) {
            req.destroy();
            reject(projectError(502,
              'Projet reçu trop volumineux. Demande un projet plus petit.',
              'project_response_too_large'));
            return;
          }
          chunks.push(chunk);
        });
        upstreamRes.on('end', () => {
          const status = upstreamRes.statusCode || 502;
          if (status < 200 || status >= 300) {
            const [code, message, errCode] = neutralUpstreamError(status, access);
            reject(projectError(code, message, errCode,
              upstreamRes.headers['retry-after']));
            return;
          }
          try {
            const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
            const choice = data && Array.isArray(data.choices) ? data.choices[0] : null;
            const message = choice && (choice.message || choice.delta);
            let content = message ? message.content : '';
            if (Array.isArray(content)) {
              content = content.map((part) =>
                part && typeof part.text === 'string' ? part.text : '').join('');
            }
            if (typeof content !== 'string' || !content.trim()) {
              reject(projectError(502,
                'Le modèle n’a renvoyé aucun projet. Réessaie.',
                'project_empty'));
              return;
            }
            resolve(content);
          } catch {
            reject(projectError(502,
              'Projet reçu illisible. Réessaie.', 'project_response_invalid'));
          }
        });
        upstreamRes.on('error', () => reject(projectError(502,
          'Création du projet indisponible pour le moment. Réessaie.',
          'upstream_error')));
      });
    req.on('error', (err) => {
      const status = err && err.message === 'upstream-timeout' ? 504 : 502;
      const [code, message, errCode] = neutralUpstreamError(status, access);
      reject(projectError(code, message, errCode));
    });
  });
}

async function generateProject(access, key, upstreamModel, publicId, request) {
  const messages = [
    { role: 'system', content: projectSystemPrompt(request.inputFiles.length > 0) },
    { role: 'user', content: projectUserPrompt(request) },
  ];
  const maxTokens = access === 'pro' ? 32000 : 64000;
  let text;
  try {
    text = await callProjectChatOnce(access, key, upstreamModel, messages, maxTokens);
  } catch (err) {
    // Pro : si max_tokens est refusé, un seul nouvel essai sans ce paramètre.
    if (access === 'pro' && err && err.status === 400) {
      const retryMessages = messages;
      text = await new Promise((resolve, reject) => {
        const payload = { model: upstreamModel, messages: retryMessages, stream: false, temperature: 0.2 };
        const req = requestUpstreamWithKey(access, 'chat', key, payload, (upstreamRes) => {
          const chunks = [];
          upstreamRes.on('data', (chunk) => chunks.push(chunk));
          upstreamRes.on('end', () => {
            const status = upstreamRes.statusCode || 502;
            if (status < 200 || status >= 300) {
              const [code, message, errCode] = neutralUpstreamError(status, access);
              reject(projectError(code, message, errCode));
              return;
            }
            try {
              const data = JSON.parse(Buffer.concat(chunks).toString('utf8'));
              const content = data.choices[0].message.content;
              resolve(typeof content === 'string' ? content : '');
            } catch {
              reject(projectError(502, 'Projet reçu illisible. Réessaie.',
                'project_response_invalid'));
            }
          });
        });
        req.on('error', () => reject(projectError(502,
          'Création du projet indisponible pour le moment. Réessaie.',
          'upstream_error')));
      });
    } else {
      throw err;
    }
  }
  let project;
  try {
    project = parseProjectResponse(text, request);
  } catch (firstError) {
    if (!firstError || firstError.code !== 'project_format_invalid') throw firstError;
    // Une réparation de format, dans la même demande et le même quota.
    const repairMessages = [
      ...messages,
      { role: 'assistant', content: text.slice(0, 120000) },
      { role: 'user', content: 'Ta réponse ne respectait pas le format. Renvoie uniquement l’objet JSON exact demandé, avec tous les fichiers complets.' },
    ];
    const repaired = await callProjectChatOnce(
      access, key, upstreamModel, repairMessages, maxTokens);
    project = parseProjectResponse(repaired, request);
  }
  const zip = buildProjectZip(project.files);
  return {
    projectName: project.projectName,
    fileName: project.projectName + '.zip',
    summary: project.summary,
    model: publicId,
    files: project.files.map((file) => ({
      path: file.path,
      size: file.size,
      preview: file.content.slice(0, 1200),
    })),
    changes: project.changes,
    warnings: project.warnings,
    zipSize: zip.length,
    zipBase64: zip.toString('base64'),
  };
}

function sendProjectError(res, err, access, guest) {
  const status = err && err.status ? err.status : 502;
  let message = err && err.message
    ? err.message : 'Création du projet indisponible pour le moment. Réessaie.';
  let code = err && err.code ? err.code : 'upstream_error';
  if (guest && status === 401) {
    message = 'Cet accès invité n’est pas configuré correctement côté serveur. Préviens l’administrateur.';
    code = 'guest_access_not_configured';
    return sendJsonError(res, 503, message, code);
  }
  if (guest && status === 402) {
    message = 'Crédit insuffisant côté administrateur pour cet accès. Préviens l’administrateur ou change de modèle.';
  }
  const retry = retryAfterHeader(err && err.retryAfter) ||
    (status === 429 || status === 503 ? '60' : null);
  return sendJsonError(res, status, message, code,
    retry ? { 'Retry-After': retry } : {});
}

module.exports = {
  PROJECT_LIMITS, PROJECT_TEXT_EXTENSIONS, PROJECT_BLOCKED_EXTENSIONS,
  projectError, projectExtension, validateProjectPath, projectWarningsFor,
  validateProjectFiles, validateProjectRequest, projectSystemPrompt,
  projectUserPrompt, extractProjectJson, parseProjectResponse, CRC_TABLE,
  crc32, buildProjectZip, callProjectChatOnce, generateProject,
  sendProjectError,
};
