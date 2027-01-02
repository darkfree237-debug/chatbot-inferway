/* Lecture des pièces jointes dans le navigateur : images, textes, PDF,
   Word, Excel, PowerPoint et ZIP. Rien n'est envoyé avant l'envoi du
   message, et seul le texte extrait part avec lui. */
import { fmtBytes } from './format.js';

export const MAX_TEXT = 90000; // caractères de texte joint par message
const MB = 1024 * 1024;

const TEXT_EXTENSIONS = new Set(('txt md markdown json jsonc html htm css scss sass less js mjs cjs jsx ts tsx py rb php ' +
  'java kt kts swift go rs c h cpp hpp cs sh bash zsh ps1 yml yaml toml ini cfg conf xml svg sql csv tsv log tex vue ' +
  'svelte dart lua r pl scala graphql prisma gitignore dockerignore editorconfig npmrc nvmrc prettierrc eslintrc srt vtt').split(' '));
const PLAIN_NAMES = new Set(['dockerfile', 'makefile', 'license', 'readme', 'procfile', 'gemfile', 'rakefile', 'vagrantfile']);
// Types acceptés par le serveur pour un projet ZIP.
const PROJECT_EXTENSIONS = new Set(('txt md markdown json jsonc html htm css scss sass less js mjs cjs jsx ts tsx py rb php ' +
  'java kt kts swift go rs c h cpp hpp cs sh bash zsh ps1 yml yaml toml ini cfg conf xml svg sql csv tsv gitignore ' +
  'dockerignore editorconfig npmrc nvmrc prettierrc eslintrc').split(' '));

export const ACCEPT = 'image/*,.pdf,.docx,.xlsx,.pptx,.zip,' + [...TEXT_EXTENSIONS].map((e) => '.' + e).join(',');
const baseName = (path) => path.split('/').pop();
const extension = (path) => {
  const name = baseName(path).toLowerCase();
  if (name.endsWith('.env.example')) return 'txt';
  return PLAIN_NAMES.has(name) ? 'txt' : (name.includes('.') ? name.split('.').pop() : '');
};
const isText = (path) => TEXT_EXTENSIONS.has(extension(path)) || baseName(path) === '.env.example';

/* ---------------- ZIP ---------------- */
async function inflate(bytes) {
  const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
  return new Uint8Array(await new Response(stream).arrayBuffer());
}
/* Liste les entrées ; `read` décompresse une entrée à la demande. Les tailles
   annoncées sont bornées avant toute décompression. */
export async function openZip(buffer, { maxEntries = 2000, maxTotal = 60 * MB } = {}) {
  const view = new DataView(buffer);
  const bytes = new Uint8Array(buffer);
  const bad = (text) => new Error(text || 'Archive illisible.');
  let end = -1;
  for (let i = bytes.length - 22; i >= Math.max(0, bytes.length - 65557); i -= 1) {
    if (view.getUint32(i, true) === 0x06054b50) { end = i; break; }
  }
  if (end < 0) throw bad();
  const count = view.getUint16(end + 10, true);
  let offset = view.getUint32(end + 16, true);
  if (count > maxEntries) throw bad('Archive refusée : trop de fichiers.');
  const decoder = new TextDecoder();
  const entries = [];
  let total = 0;
  for (let n = 0; n < count; n += 1) {
    if (offset + 46 > bytes.length || view.getUint32(offset, true) !== 0x02014b50) throw bad();
    const flags = view.getUint16(offset + 8, true);
    const method = view.getUint16(offset + 10, true);
    const packed = view.getUint32(offset + 20, true);
    const size = view.getUint32(offset + 24, true);
    const nameLength = view.getUint16(offset + 28, true);
    const skip = view.getUint16(offset + 30, true) + view.getUint16(offset + 32, true);
    const local = view.getUint32(offset + 42, true);
    const name = decoder.decode(bytes.subarray(offset + 46, offset + 46 + nameLength));
    offset += 46 + nameLength + skip;
    if (name.endsWith('/')) continue;
    if (flags & 1) throw bad('Archive protégée par mot de passe refusée.');
    total += size;
    if (total > maxTotal || (packed > 0 && size / packed > 1100)) throw bad('Archive refusée : contenu trop volumineux.');
    entries.push({
      name, size,
      async read() {
        if (local + 30 > bytes.length || view.getUint32(local, true) !== 0x04034b50) throw bad();
        const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
        if (start + packed > bytes.length) throw bad();
        const raw = bytes.subarray(start, start + packed);
        if (method !== 0 && method !== 8) throw bad('Compression non prise en charge.');
        return method === 0 ? raw : inflate(raw);
      },
    });
  }
  return entries;
}
function safePath(raw) {
  const path = raw.trim().replace(/\\/g, '/').replace(/^\.\//, '');
  const parts = path.split('/');
  if (!path || path.length > 220 || parts.length > 10 || path.startsWith('/') || /^[A-Za-z]:/.test(path)) return null;
  if (parts.some((p) => !p || p === '.' || p === '..' || p.length > 100 || /[<>:"|?*]/.test(p))) return null;
  return path;
}
const NOISE = /(^|\/)(node_modules|\.git|__MACOSX|dist|build|\.next|vendor|__pycache__)\/|(^|\/)(\.DS_Store|package-lock\.json|yarn\.lock|pnpm-lock\.yaml)$/;

async function readZip(file) {
  if (file.size > 8 * MB) throw new Error('ZIP trop volumineux : 8 Mo maximum.');
  const files = [];
  let skipped = 0;
  const decoder = new TextDecoder('utf-8', { fatal: true });
  for (const entry of await openZip(await file.arrayBuffer())) {
    const path = safePath(entry.name);
    if (!path || NOISE.test(path) || !isText(path) || entry.size > 512 * 1024) { skipped += 1; continue; }
    try {
      const content = decoder.decode(await entry.read());
      if (content.includes('\0')) { skipped += 1; continue; }
      files.push({ path, content, size: entry.size });
    } catch { skipped += 1; }
  }
  if (!files.length) throw new Error('Aucun fichier texte ou code trouvé dans ce ZIP.');
  return { kind: 'zip', name: file.name, size: file.size, files, skipped };
}

/* ---------------- Documents ---------------- */
const xml = (bytes) => new DOMParser().parseFromString(new TextDecoder().decode(bytes), 'application/xml');
const tags = (node, name) => [...node.getElementsByTagNameNS('*', name)];

async function readDocx(buffer) {
  const entries = await openZip(buffer);
  const main = entries.find((e) => e.name === 'word/document.xml');
  if (!main) throw new Error('Document Word illisible.');
  const doc = xml(await main.read());
  const paragraph = (p) => tags(p, '*').map((n) => (n.localName === 't' ? n.textContent
    : n.localName === 'tab' && n.parentNode.localName === 'r' ? '\t' : n.localName === 'br' ? '\n' : '')).join('');
  const body = tags(doc, 'body')[0];
  return [...body.children].map((node) => {
    if (node.localName === 'p') {
      const style = tags(node, 'pStyle')[0];
      const level = style && /(?:heading|titre)\s*(\d)/i.exec([...style.attributes].map((a) => a.value).join(' '));
      const text = paragraph(node);
      return level && text ? '#'.repeat(Number(level[1])) + ' ' + text : (tags(node, 'numPr').length ? '- ' : '') + text;
    }
    if (node.localName === 'tbl') {
      return tags(node, 'tr').map((tr) => '| ' + tags(tr, 'tc').map((tc) =>
        tags(tc, 'p').map(paragraph).join(' ').replace(/\|/g, '/')).join(' | ') + ' |').join('\n');
    }
    return '';
  }).join('\n').replace(/\n{3,}/g, '\n\n');
}
async function readXlsx(buffer) {
  const entries = await openZip(buffer);
  const open = async (name) => {
    const entry = entries.find((e) => e.name === name);
    return entry ? xml(await entry.read()) : null;
  };
  const shared = await open('xl/sharedStrings.xml');
  const strings = shared ? tags(shared, 'si').map((si) => tags(si, 't').map((t) => t.textContent).join('')) : [];
  const book = await open('xl/workbook.xml');
  const names = book ? tags(book, 'sheet').map((s) => s.getAttribute('name')) : [];
  const sheets = entries.filter((e) => /^xl\/worksheets\/sheet\d+\.xml$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const column = (ref) => [...ref.replace(/\d/g, '')].reduce((n, c) => n * 26 + c.charCodeAt(0) - 64, 0) - 1;
  const out = [];
  for (const [index, sheet] of sheets.entries()) {
    const rows = tags(xml(await sheet.read()), 'row').map((row) => {
      const cells = [];
      for (const c of tags(row, 'c')) {
        const value = tags(c, 'v')[0];
        const text = c.getAttribute('t') === 's' ? strings[Number(value && value.textContent)]
          : c.getAttribute('t') === 'inlineStr' ? tags(c, 't').map((t) => t.textContent).join('') : value && value.textContent;
        cells[Math.min(column(c.getAttribute('r') || 'A1'), 500)] = /[",\n]/.test(text || '') ? '"' + text.replace(/"/g, '""') + '"' : text || '';
      }
      return Array.from(cells, (v) => v || '').join(',');
    });
    out.push('## Feuille : ' + (names[index] || index + 1) + '\n' + rows.join('\n'));
  }
  return out.join('\n\n');
}
async function readPptx(buffer) {
  const slides = (await openZip(buffer)).filter((e) => /^ppt\/slides\/slide\d+\.xml$/.test(e.name))
    .sort((a, b) => a.name.localeCompare(b.name, 'en', { numeric: true }));
  const out = [];
  for (const [index, slide] of slides.entries()) {
    out.push('## Diapositive ' + (index + 1) + '\n' + tags(xml(await slide.read()), 'p')
      .map((p) => tags(p, 't').map((t) => t.textContent).join('')).filter(Boolean).join('\n'));
  }
  return out.join('\n\n');
}
async function readPdf(buffer) {
  const pdfjs = await import('../../vendor/pdf.mjs');
  pdfjs.GlobalWorkerOptions.workerSrc = new URL('../../vendor/pdf.worker.mjs', import.meta.url).href;
  const task = pdfjs.getDocument({ data: new Uint8Array(buffer), isEvalSupported: false, useWasm: false });
  const pdf = await task.promise;
  const pages = [];
  let length = 0;
  for (let n = 1; n <= pdf.numPages && length < MAX_TEXT * 1.2; n += 1) {
    const content = await (await pdf.getPage(n)).getTextContent();
    const text = content.items.map((item) => (item.str || '') + (item.hasEOL ? '\n' : '')).join('');
    pages.push('## Page ' + n + '\n' + text);
    length += text.length;
  }
  const count = pdf.numPages;
  await task.destroy();
  if (length < 20) throw new Error('Ce PDF ne contient pas de texte (document scanné). Joins plutôt une capture d’écran de la page.');
  return { text: pages.join('\n\n'), pages: count };
}

/* ---------------- Images ---------------- */
/* Le serveur accepte 2 Mo par message : chaque image est réduite pour
   rester lisible par le modèle tout en laissant la place à plusieurs. */
export async function shrinkImage(blob, { maxSide = 1400, maxChars = 480000 } = {}) {
  const url = URL.createObjectURL(blob);
  try {
    const img = new Image();
    img.src = url;
    await img.decode();
    let side = maxSide;
    for (const quality of [0.85, 0.75, 0.65, 0.55, 0.5]) {
      const scale = Math.min(1, side / Math.max(img.naturalWidth, img.naturalHeight));
      const canvas = document.createElement('canvas');
      canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
      canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
      const context = canvas.getContext('2d');
      context.fillStyle = '#fff'; // fond des PNG transparents
      context.fillRect(0, 0, canvas.width, canvas.height);
      context.drawImage(img, 0, 0, canvas.width, canvas.height);
      const data = canvas.toDataURL('image/jpeg', quality);
      if (data.length <= maxChars) return data;
      side = Math.round(side * 0.8);
    }
    throw new Error('Image trop volumineuse.');
  } catch (err) {
    throw err.message === 'Image trop volumineuse.' ? err : new Error('Image illisible.');
  } finally { URL.revokeObjectURL(url); }
}

/* ---------------- Entrée unique ---------------- */
export async function readFile(file) {
  const ext = extension(file.name);
  if (file.type.startsWith('image/') && ext !== 'svg') {
    return { kind: 'image', name: file.name || 'image.jpg', size: file.size, data: await shrinkImage(file) };
  }
  if (ext === 'zip') return readZip(file);
  if (file.size > 25 * MB) throw new Error('Fichier trop volumineux : ' + fmtBytes(file.size) + ', 25 Mo maximum.');
  const readers = { docx: readDocx, xlsx: readXlsx, pptx: readPptx };
  let text;
  let pages;
  if (ext === 'pdf') ({ text, pages } = await readPdf(await file.arrayBuffer()));
  else if (readers[ext]) text = await readers[ext](await file.arrayBuffer());
  else if (isText(file.name) || file.type.startsWith('text/')) text = await file.text();
  else throw new Error('Ce type de fichier n’est pas pris en charge.');
  if (text.includes('\0')) throw new Error('Ce fichier n’est pas un fichier texte.');
  text = text.trim();
  if (!text) throw new Error('Ce fichier est vide.');
  return { kind: 'text', name: file.name, size: file.size, text, pages, project: PROJECT_EXTENSIONS.has(ext) };
}

/* Fichiers transmis à la création d'un projet ZIP. */
export function projectFiles(attachments) {
  const files = [];
  const refused = [];
  for (const a of attachments) {
    if (a.kind === 'zip') files.push(...a.files.filter((f) => PROJECT_EXTENSIONS.has(extension(f.path))));
    else if (a.kind === 'text' && a.project) files.push({ path: a.name.replace(/[<>:"|?*\\/]/g, '-'), content: a.text });
    else refused.push(a.name);
  }
  return { files: files.map(({ path, content }) => ({ path, content })), refused };
}

/* Texte ajouté au message pour les pièces jointes textuelles. */
export function attachmentsText(attachments, budget = MAX_TEXT) {
  const files = (attachments || []).flatMap((a) => (a.kind === 'text' ? [{ name: a.name, text: a.text }]
    : a.kind === 'zip' ? a.files.map((f) => ({ name: a.name + '/' + f.path, text: f.content })) : []));
  let left = budget;
  return files.map(({ name, text }) => {
    if (left <= 0) return `<fichier nom="${name}">[non transmis : limite de taille atteinte]</fichier>`;
    const part = text.slice(0, left);
    left -= part.length;
    return `<fichier nom="${name}">\n${part}${part.length < text.length ? '\n[… fichier coupé ici : limite de taille atteinte]' : ''}\n</fichier>`;
  }).join('\n\n');
}
export const textLength = (attachments) => (attachments || []).reduce((n, a) => n + (a.kind === 'text' ? a.text.length
  : a.kind === 'zip' ? a.files.reduce((m, f) => m + f.content.length, 0) : 0), 0);
