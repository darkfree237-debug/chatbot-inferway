/* Rendu Markdown sûr. Tout le texte est échappé avant mise en forme ; seuls
   nos propres éléments sont produits. Le document est découpé en blocs, et
   pendant la génération seuls les blocs modifiés sont redessinés. */
import { esc, h, icon, copyButton, download } from './dom.js';

/* ---------------- Modules lourds, chargés à la demande ---------------- */
let hljs = null;
let katex = null;
const waiting = new Set();
function load(name, path, pick) {
  if (waiting.has(name)) return;
  waiting.add(name);
  import(path).then((module) => {
    pick(module.default || module);
    document.dispatchEvent(new CustomEvent('cartel:module', { detail: name }));
  }).catch(() => waiting.delete(name));
}
const needHljs = () => hljs || (load('code', '../../vendor/highlight.js', (m) => { hljs = m; }), null);
const needKatex = () => katex || (load('math', '../../vendor/katex.js', (m) => { katex = m; }), null);

export function highlight(code, lang) {
  const engine = code.length < 120000 && lang !== 'text' ? needHljs() : null;
  if (!engine) return esc(code);
  try {
    if (lang && engine.getLanguage(lang)) return engine.highlight(code, { language: lang, ignoreIllegals: true }).value;
    return lang ? esc(code) : engine.highlightAuto(code.slice(0, 20000)).value && engine.highlightAuto(code).value;
  } catch { return esc(code); }
}
function math(source, display) {
  const engine = needKatex();
  if (!engine) return `<code class="formule">${esc(source)}</code>`;
  try {
    return engine.renderToString(source, { displayMode: display, output: 'mathml', throwOnError: true, trust: false });
  } catch { return `<code class="formule">${esc(source)}</code>`; }
}

/* ---------------- Texte en ligne ---------------- */
export function inline(text) {
  const kept = [];
  const keep = (html) => '\u0001' + (kept.push(html) - 1) + '\u0002';
  let s = String(text).replace(/[\u0001\u0002]/g, '')
    .replace(/(`+)([\s\S]*?[^`])\1(?!`)/g, (_, t, code) => keep(`<code>${esc(code.replace(/^ (.+) $/, '$1'))}</code>`))
    .replace(/\\\((.+?)\\\)/g, (_, tex) => keep(math(tex, false)))
    .replace(/\\\[(.+?)\\\]/g, (_, tex) => keep(math(tex, true)))
    .replace(/\$\$([^$]+)\$\$/g, (_, tex) => keep(math(tex, true)))
    // $…$ : pas d'espace collé aux bornes, pas de chiffre après, pour ne pas
    // confondre avec des montants (« 5 $ et 10 $ »).
    .replace(/(^|[^\\$\w])\$([^\s$](?:[^$\n]*[^\s$\\])?)\$(?![\d\w])/g, (_, before, tex) => before + keep(math(tex, false)))
    .replace(/\\([\\`*_{}[\]()#+\-.!|~>$])/g, (_, c) => keep(esc(c)));
  s = esc(s);
  const link = (url, label) => {
    const clean = url.replace(/&amp;/g, '&');
    if (!/^(https?:|mailto:)/i.test(clean)) return label;
    return keep(`<a href="${esc(clean)}" target="_blank" rel="noopener noreferrer nofollow">`) + label + keep('</a>');
  };
  s = s
    .replace(/!\[([^\]]*)\]\(([^\s)]+)[^)]*\)/g, (_, alt, url) => link(url, alt || 'image'))
    .replace(/\[([^\]]+)\]\(((?:[^\s()]|\([^\s()]*\))+)(?:\s+&quot;[^)]*&quot;)?\)/g, (_, label, url) => link(url, label))
    .replace(/(^|[\s(])(https?:\/\/[^\s<]+[^\s<.,;:!?)'»])/g, (_, before, url) => before + link(url, url))
    .replace(/\*\*\*(?=\S)([\s\S]*?\S)\*\*\*/g, '<strong><em>$1</em></strong>')
    .replace(/\*\*(?=\S)([\s\S]*?\S)\*\*/g, '<strong>$1</strong>')
    .replace(/(^|[^\w])__(?=\S)([\s\S]*?\S)__(?!\w)/g, '$1<strong>$2</strong>')
    .replace(/\*(?=[^\s*])([^*]*?[^\s*])\*/g, '<em>$1</em>')
    .replace(/(^|[^\w])_(?=\S)([^_]*?\S)_(?!\w)/g, '$1<em>$2</em>')
    .replace(/~~(?=\S)([\s\S]*?\S)~~/g, '<del>$1</del>')
    .replace(/&lt;br\s*\/?&gt;/gi, '<br>')
    .replace(/ {2,}\n|\n/g, '<br>');
  for (let pass = 0; pass < 3 && s.includes('\u0001'); pass += 1) {
    s = s.replace(/\u0001(\d+)\u0002/g, (_, i) => kept[i]);
  }
  return s;
}

/* ---------------- Blocs ---------------- */
const FENCE = /^( {0,3})(`{3,}|~{3,})\s*(.*)$/;
const LIST = /^(\s*)([-*+]|\d{1,9}[.)])\s+(.*)$/;
const isRule = (line) => /^ {0,3}([-*_])(?:\s*\1){2,}\s*$/.test(line);
const isTableRule = (line) => /^\s*\|?\s*:?-+:?\s*(\|\s*:?-+:?\s*)*\|?\s*$/.test(line) && line.includes('-');

function parseInfo(info) {
  const lang = (/^[\w+#.-]+/.exec(info) || [''])[0].toLowerCase();
  const title = /(?:title|titre|file|filename)\s*=\s*["“]([^"”]+)["”]/i.exec(info);
  const rest = info.slice(lang.length).trim();
  return { lang, title: title ? title[1].trim() : (/^[\w./-]+\.\w{1,8}$/.test(rest) ? rest : '') };
}

/* Renvoie une liste de blocs : { html } ou { code, lang, title, closed }. */
export function parseBlocks(source) {
  const lines = String(source || '').replace(/\r\n?/g, '\n').split('\n');
  const blocks = [];
  let i = 0;
  while (i < lines.length) {
    const line = lines[i];
    if (!line.trim()) { i += 1; continue; }

    const fence = FENCE.exec(line);
    if (fence && !(fence[2][0] === '`' && fence[3].includes('`'))) {
      const body = [];
      const end = new RegExp('^ {0,3}' + (fence[2][0] === '`' ? '`' : '~') + '{' + fence[2].length + ',}\\s*$');
      i += 1;
      while (i < lines.length && !end.test(lines[i])) {
        body.push(fence[1] && lines[i].startsWith(fence[1]) ? lines[i].slice(fence[1].length) : lines[i]);
        i += 1;
      }
      const closed = i < lines.length;
      blocks.push({ code: body.join('\n'), closed, ...parseInfo(fence[3].trim()) });
      i += 1;
      continue;
    }
    const mathOpen = /^\s*(\$\$|\\\[)(.*)$/.exec(line);
    if (mathOpen) {
      const close = mathOpen[1] === '$$' ? '$$' : '\\]';
      let tex = mathOpen[2];
      let j = i;
      while (!tex.includes(close) && j + 1 < lines.length && j - i < 60) { j += 1; tex += '\n' + lines[j]; }
      const at = tex.indexOf(close);
      if (at >= 0 && !tex.slice(at + close.length).trim()) {
        blocks.push({ html: `<div class="formule-bloc">${math(tex.slice(0, at).trim(), true)}</div>` });
        i = j + 1;
        continue;
      }
    }
    const heading = /^ {0,3}(#{1,6})\s+(.*?)\s*#*\s*$/.exec(line);
    if (heading) {
      const level = Math.min(6, heading[1].length + 1); // h1 réservé à la page
      blocks.push({ html: `<h${level}>${inline(heading[2])}</h${level}>` });
      i += 1;
      continue;
    }
    if (isRule(line)) { blocks.push({ html: '<hr>' }); i += 1; continue; }
    if (line.includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1])) {
      const cells = (row) => row.trim().replace(/^\||\|$/g, '').split(/(?<!\\)\|/).map((c) => c.trim().replace(/\\\|/g, '|'));
      const head = cells(line);
      const aligns = cells(lines[i + 1]).map((c) => (/^:-+:$/.test(c) ? 'center' : /-:$/.test(c) ? 'right' : ''));
      const row = (items, tag) => '<tr>' + head.map((_, k) =>
        `<${tag}${aligns[k] ? ` style="text-align:${aligns[k]}"` : ''}>${inline(items[k] || '')}</${tag}>`).join('') + '</tr>';
      const body = [];
      i += 2;
      while (i < lines.length && lines[i].trim() && lines[i].includes('|')) { body.push(row(cells(lines[i]), 'td')); i += 1; }
      blocks.push({ html: `<div class="tableau"><table><thead>${row(head, 'th')}</thead><tbody>${body.join('')}</tbody></table></div>` });
      continue;
    }
    if (/^ {0,3}>/.test(line)) {
      const body = [];
      while (i < lines.length && /^ {0,3}>/.test(lines[i])) { body.push(lines[i].replace(/^ {0,3}> ?/, '')); i += 1; }
      blocks.push({ html: `<blockquote>${toHtml(body.join('\n'))}</blockquote>` });
      continue;
    }
    if (LIST.test(line)) {
      const start = i;
      i = endOfList(lines, i);
      blocks.push({ html: listHtml(lines.slice(start, i)) });
      continue;
    }
    const para = [];
    while (i < lines.length && lines[i].trim() && !FENCE.test(lines[i]) && !/^ {0,3}(#{1,6}\s|>)/.test(lines[i]) &&
      !isRule(lines[i]) && !(para.length && LIST.test(lines[i])) &&
      !(para.length && lines[i].includes('|') && i + 1 < lines.length && isTableRule(lines[i + 1]))) {
      para.push(lines[i].replace(/^\s+/, ''));
      i += 1;
    }
    if (!para.length) { para.push(lines[i]); i += 1; }
    blocks.push({ html: `<p>${inline(para.join('\n'))}</p>` });
  }
  return blocks;
}

function endOfList(lines, i) {
  while (i < lines.length) {
    if (LIST.test(lines[i]) || /^\s{2,}\S/.test(lines[i])) { i += 1; continue; }
    if (!lines[i].trim()) {
      const next = lines.slice(i + 1).find((l) => l.trim());
      if (next && (LIST.test(next) || /^\s{2,}\S/.test(next))) { i += 1; continue; }
      break;
    }
    // Suite d'un élément écrite sans retrait.
    if (lines[i - 1].trim() && !FENCE.test(lines[i]) && !/^(#{1,6}\s|>)/.test(lines[i]) && !isRule(lines[i])) { i += 1; continue; }
    break;
  }
  return i;
}
function listHtml(lines) {
  const first = LIST.exec(lines[0]);
  const base = first[1].length;
  const ordered = /\d/.test(first[2]);
  const items = [];
  for (const line of lines) {
    const match = LIST.exec(line);
    if (match && match[1].length <= base + 1) items.push({ width: base + match[2].length + 1, lines: [match[3]] });
    else if (items.length) {
      const item = items[items.length - 1];
      const indent = /^\s*/.exec(line)[0].length;
      item.lines.push(line.slice(Math.min(indent, item.width)));
    }
  }
  const loose = lines.some((line, k) => !line.trim() && k < lines.length - 1);
  const html = items.map((item) => {
    let text = item.lines.join('\n');
    const task = /^\[([ xX])\]\s+/.exec(text);
    if (task) text = text.slice(task[0].length);
    let body = toHtml(text);
    if (!loose) body = body.replace(/^<p>([\s\S]*?)<\/p>/, '$1');
    return task ? `<li class="tache"><input type="checkbox" disabled${task[1] === ' ' ? '' : ' checked'}><div>${body}</div></li>` : `<li>${body}</li>`;
  }).join('');
  const number = ordered ? parseInt(first[2], 10) : 1;
  return ordered ? `<ol${number !== 1 ? ` start="${number}"` : ''}>${html}</ol>` : `<ul>${html}</ul>`;
}
const toHtml = (source) => parseBlocks(source).map((b) => (b.html !== undefined ? b.html
  : `<pre class="code-simple"><code>${highlight(b.code, b.lang)}</code></pre>`)).join('');

/* ---------------- Blocs de code ---------------- */
const EXTENSIONS = { javascript: 'js', typescript: 'ts', python: 'py', markdown: 'md', bash: 'sh', shell: 'sh',
  csharp: 'cs', ruby: 'rb', rust: 'rs', kotlin: 'kt', text: 'txt', plaintext: 'txt', '': 'txt' };
export const fileNameFor = ({ title, lang }) => (title && /\.\w+$/.test(title) ? title.split('/').pop()
  : ((title || 'extrait').normalize('NFD').replace(/[^\w. -]/g, '').trim().replace(/\s+/g, '-').toLowerCase() || 'extrait') +
    '.' + (EXTENSIONS[lang] || lang));

function codeElement(block) {
  const code = h('code', { html: highlight(block.code, block.lang) });
  return h('figure', { class: 'code' },
    h('figcaption', null, h('span', null, block.title || block.lang || 'texte'),
      h('button', { type: 'button', class: 'btn-ico', title: 'Télécharger', 'aria-label': 'Télécharger ce code',
        onclick: () => download(block.code, fileNameFor(block)) }, icon('download', 16)),
      copyButton(() => block.code, 'Copier le code')),
    h('pre', null, code));
}

/* ---------------- Mise à jour du DOM ---------------- */
const signatures = new WeakMap();
/* `custom(block, index)` peut fournir son propre élément pour un bloc de
   code (carte d'aperçu), sinon le bloc de code standard est utilisé. */
export function renderMarkdown(root, source, { custom, force } = {}) {
  const blocks = parseBlocks(source);
  const previous = force ? [] : signatures.get(root) || [];
  const next = [];
  blocks.forEach((block, index) => {
    const own = block.html === undefined && custom ? custom(block, index) : null;
    const signature = own ? 'perso:' + own.signature : (block.html !== undefined ? block.html
      : 'code:' + block.lang + ':' + block.title + ':' + Boolean(hljs) + ':' + block.code);
    next.push(signature);
    if (previous[index] === signature && root.children[index]) return;
    let el;
    if (own) el = own.element();
    else if (block.html === undefined) el = codeElement(block);
    else {
      const box = document.createElement('template');
      box.innerHTML = block.html;
      el = box.content.firstElementChild;
    }
    if (root.children[index]) root.children[index].replaceWith(el); else root.append(el);
  });
  while (root.children.length > blocks.length) root.lastElementChild.remove();
  signatures.set(root, next);
}
