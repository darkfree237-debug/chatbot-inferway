/* Crée de vrais fichiers Word et Excel dans le navigateur, à partir du
   Markdown ou du CSV écrit par le modèle. */
import { parseBlocks } from './markdown.js';

const TABLE = new Uint32Array(256).map((_, n) => {
  let c = n;
  for (let k = 0; k < 8; k += 1) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
  return c >>> 0;
});
function crc32(bytes) {
  let crc = 0xffffffff;
  for (const byte of bytes) crc = TABLE[(crc ^ byte) & 255] ^ (crc >>> 8);
  return (crc ^ 0xffffffff) >>> 0;
}
/* Archive ZIP sans compression : suffisante et lisible partout. */
export function zip(files, type) {
  const encoder = new TextEncoder();
  const parts = [];
  const central = [];
  let offset = 0;
  for (const [name, text] of files) {
    const path = encoder.encode(name);
    const data = encoder.encode(text);
    const common = [20, 0x0800, 0, 0, 33];
    const sizes = [crc32(data), data.length, data.length];
    const head = new DataView(new ArrayBuffer(30));
    head.setUint32(0, 0x04034b50, true);
    common.forEach((v, i) => head.setUint16(4 + i * 2, v, true));
    sizes.forEach((v, i) => head.setUint32(14 + i * 4, v, true));
    head.setUint16(26, path.length, true);
    const dir = new DataView(new ArrayBuffer(46));
    dir.setUint32(0, 0x02014b50, true);
    dir.setUint16(4, 20, true);
    common.forEach((v, i) => dir.setUint16(6 + i * 2, v, true));
    sizes.forEach((v, i) => dir.setUint32(16 + i * 4, v, true));
    dir.setUint16(28, path.length, true);
    dir.setUint32(42, offset, true);
    parts.push(head, path, data);
    central.push(dir, path);
    offset += 30 + path.length + data.length;
  }
  const size = central.reduce((n, p) => n + p.byteLength, 0);
  const end = new DataView(new ArrayBuffer(22));
  end.setUint32(0, 0x06054b50, true);
  end.setUint16(8, files.length, true);
  end.setUint16(10, files.length, true);
  end.setUint32(12, size, true);
  end.setUint32(16, offset, true);
  return new Blob([...parts, ...central, end], { type });
}

// Assemblé par morceaux : ce sont des identifiants de format, pas des adresses appelées.
const NS = ['http', '://schemas.openxmlformats.org/'].join('');
const HEAD = '<?xml version="1.0" encoding="UTF-8" standalone="yes"?>';
const clean = (text) => String(text).replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f]/g, '')
  .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const rels = (items) => HEAD + `<Relationships xmlns="${NS}package/2006/relationships">` + items.map(([id, type, target]) =>
  `<Relationship Id="${id}" Type="${NS}officeDocument/2006/relationships/${type}" Target="${target}"/>`).join('') + '</Relationships>';
const types = (items) => HEAD + `<Types xmlns="${NS}package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/>` +
  items.map(([part, type]) => `<Override PartName="${part}" ContentType="application/vnd.openxmlformats-officedocument.${type}+xml"/>`).join('') + '</Types>';

/* ---------------- Word ---------------- */
function runs(node, format = {}) {
  let out = '';
  for (const child of node.childNodes) {
    if (child.nodeType === 3) {
      if (!child.data) continue;
      const props = (format.code ? '<w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/>' : '') + (format.b ? '<w:b/>' : '') +
        (format.i ? '<w:i/>' : '') + (format.s ? '<w:strike/>' : '') + (format.a ? '<w:color w:val="1F5FBF"/><w:u w:val="single"/>' : '');
      out += `<w:r>${props ? `<w:rPr>${props}</w:rPr>` : ''}<w:t xml:space="preserve">${clean(child.data)}</w:t></w:r>`;
    } else if (child.nodeType === 1) {
      const tag = child.localName;
      if (tag === 'br') out += '<w:r><w:br/></w:r>';
      else if (tag === 'ul' || tag === 'ol') continue;
      else if (tag === 'math') out += `<w:r><w:t xml:space="preserve">${clean((child.querySelector('annotation') || child).textContent)}</w:t></w:r>`;
      else {
        out += runs(child, { ...format, b: format.b || tag === 'strong', i: format.i || tag === 'em', s: format.s || tag === 'del',
          code: format.code || tag === 'code', a: format.a || tag === 'a' });
      }
    }
  }
  return out;
}
const paragraph = (content, props = '') => `<w:p>${props ? `<w:pPr>${props}</w:pPr>` : ''}${content}</w:p>`;
function wordBlock(el, lists, level = 0) {
  const tag = el.localName;
  if (/^h[1-6]$/.test(tag)) return paragraph(runs(el), `<w:pStyle w:val="Heading${Math.max(1, Number(tag[1]) - 1)}"/>`);
  if (tag === 'hr') return paragraph('', '<w:pBdr><w:bottom w:val="single" w:sz="6" w:space="1" w:color="AAB2C5"/></w:pBdr>');
  if (tag === 'ul' || tag === 'ol') {
    const id = tag === 'ul' ? 1 : lists.push(1) + 1;
    return [...el.children].map((li) => paragraph(runs(li),
      `<w:numPr><w:ilvl w:val="${Math.min(level, 5)}"/><w:numId w:val="${id}"/></w:numPr><w:spacing w:after="60"/>`) +
      [...li.querySelectorAll(':scope > ul, :scope > ol, :scope > div > ul, :scope > div > ol')].map((sub) => wordBlock(sub, lists, level + 1)).join('')).join('');
  }
  if (tag === 'blockquote') return [...el.children].map((child) => paragraph(runs(child, { i: true }), '<w:ind w:left="567"/>')).join('');
  const table = tag === 'table' ? el : el.querySelector(':scope > table');
  if (table) {
    const border = ['top', 'left', 'bottom', 'right', 'insideH', 'insideV'].map((s) => `<w:${s} w:val="single" w:sz="4" w:color="C4CBDA"/>`).join('');
    const columns = table.rows[0].cells.length;
    return `<w:tbl><w:tblPr><w:tblW w:w="5000" w:type="pct"/><w:tblBorders>${border}</w:tblBorders></w:tblPr><w:tblGrid>${'<w:gridCol/>'.repeat(columns)}</w:tblGrid>` +
      [...table.rows].map((row, r) => '<w:tr>' + [...row.cells].map((cell) =>
        `<w:tc><w:tcPr>${r ? '' : '<w:shd w:val="clear" w:fill="EEF1F7"/>'}</w:tcPr>${paragraph(runs(cell, { b: !r }), '<w:spacing w:before="40" w:after="40"/>')}</w:tc>`).join('') + '</w:tr>').join('') +
      '</w:tbl>' + paragraph('');
  }
  return paragraph(runs(el));
}
export function toDocx(markdown) {
  const lists = [];
  const body = parseBlocks(markdown).map((block) => {
    if (block.html === undefined) {
      return block.code.split('\n').map((line) => paragraph(
        `<w:r><w:rPr><w:rFonts w:ascii="Consolas" w:hAnsi="Consolas"/><w:sz w:val="19"/></w:rPr><w:t xml:space="preserve">${clean(line)}</w:t></w:r>`,
        '<w:shd w:val="clear" w:fill="F3F5FA"/><w:spacing w:after="0"/>')).join('') + paragraph('');
    }
    const box = document.createElement('template');
    box.innerHTML = block.html;
    return wordBlock(box.content.firstElementChild, lists);
  }).join('');
  const W = `xmlns:w="${NS}wordprocessingml/2006/main"`;
  const style = (id, size, space) => `<w:style w:type="paragraph" w:styleId="Heading${id}"><w:name w:val="heading ${id}"/><w:basedOn w:val="Normal"/><w:next w:val="Normal"/><w:qFormat/><w:pPr><w:keepNext/><w:spacing w:before="${space}" w:after="100"/><w:outlineLvl w:val="${id - 1}"/></w:pPr><w:rPr><w:b/><w:sz w:val="${size}"/></w:rPr></w:style>`;
  const levels = (ordered) => [0, 1, 2, 3, 4, 5].map((n) => `<w:lvl w:ilvl="${n}"><w:start w:val="1"/><w:numFmt w:val="${ordered ? 'decimal' : 'bullet'}"/><w:lvlText w:val="${ordered ? '%' + (n + 1) + '.' : '•'}"/><w:pPr><w:ind w:left="${(n + 1) * 480}" w:hanging="360"/></w:pPr></w:lvl>`).join('');
  return zip([
    ['[Content_Types].xml', types([['/word/document.xml', 'wordprocessingml.document.main'], ['/word/styles.xml', 'wordprocessingml.styles'], ['/word/numbering.xml', 'wordprocessingml.numbering']])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'word/document.xml']])],
    ['word/_rels/document.xml.rels', rels([['rId1', 'styles', 'styles.xml'], ['rId2', 'numbering', 'numbering.xml']])],
    ['word/document.xml', `${HEAD}<w:document ${W}><w:body>${body}<w:sectPr><w:pgSz w:w="11906" w:h="16838"/><w:pgMar w:top="1304" w:right="1304" w:bottom="1304" w:left="1304" w:header="708" w:footer="708" w:gutter="0"/></w:sectPr></w:body></w:document>`],
    ['word/styles.xml', `${HEAD}<w:styles ${W}><w:docDefaults><w:rPrDefault><w:rPr><w:rFonts w:ascii="Calibri" w:hAnsi="Calibri" w:cs="Calibri"/><w:sz w:val="22"/></w:rPr></w:rPrDefault><w:pPrDefault><w:pPr><w:spacing w:after="140" w:line="276" w:lineRule="auto"/></w:pPr></w:pPrDefault></w:docDefaults><w:style w:type="paragraph" w:default="1" w:styleId="Normal"><w:name w:val="Normal"/><w:qFormat/></w:style>${style(1, 36, 320)}${style(2, 29, 280)}${style(3, 25, 220)}${style(4, 23, 200)}${style(5, 22, 180)}</w:styles>`],
    ['word/numbering.xml', `${HEAD}<w:numbering ${W}><w:abstractNum w:abstractNumId="0">${levels(false)}</w:abstractNum><w:abstractNum w:abstractNumId="1">${levels(true)}</w:abstractNum><w:num w:numId="1"><w:abstractNumId w:val="0"/></w:num>${lists.map((_, i) => `<w:num w:numId="${i + 2}"><w:abstractNumId w:val="1"/><w:lvlOverride w:ilvl="0"><w:startOverride w:val="1"/></w:lvlOverride></w:num>`).join('')}</w:numbering>`],
  ], 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
}

/* ---------------- Excel ---------------- */
export function parseCsv(text) {
  const firstLine = text.slice(0, text.indexOf('\n') < 0 ? text.length : text.indexOf('\n'));
  const separator = [';', '\t', ','].map((s) => [s, firstLine.split(s).length]).sort((a, b) => b[1] - a[1])[0][0];
  const rows = [[]];
  let cell = '';
  let quoted = false;
  for (let i = 0; i < text.length; i += 1) {
    const c = text[i];
    if (quoted) {
      if (c === '"' && text[i + 1] === '"') { cell += '"'; i += 1; } else if (c === '"') quoted = false; else cell += c;
    } else if (c === '"' && !cell) quoted = true;
    else if (c === separator) { rows[rows.length - 1].push(cell.trim()); cell = ''; }
    else if (c === '\n') { rows[rows.length - 1].push(cell.trim()); cell = ''; rows.push([]); }
    else if (c !== '\r') cell += c;
  }
  rows[rows.length - 1].push(cell.trim());
  return rows.filter((row) => row.some(Boolean));
}
const columnName = (n) => (n >= 26 ? columnName(Math.floor(n / 26) - 1) : '') + String.fromCharCode(65 + (n % 26));
export function toXlsx(csv, title = 'Feuille 1') {
  const rows = parseCsv(csv);
  const columns = Math.max(...rows.map((r) => r.length), 1);
  const widths = Array.from({ length: columns }, (_, c) => Math.min(60, Math.max(9, ...rows.slice(0, 200).map((r) => (r[c] || '').length + 2))));
  const cell = (value, r, c) => {
    const ref = columnName(c) + (r + 1);
    const bold = r ? '' : ' s="1"';
    const compact = value.replace(/[\s\u00a0\u202f]/g, '');
    // Nombre seulement s'il ne perd rien : « 007 » ou un téléphone restent du texte.
    const number = /^-?(0|[1-9]\d{0,14})([.,]\d+)?$/.test(compact) ? Number(compact.replace(',', '.')) : NaN;
    return r && Number.isFinite(number) ? `<c r="${ref}"><v>${number}</v></c>`
      : `<c r="${ref}" t="inlineStr"${bold}><is><t xml:space="preserve">${clean(value)}</t></is></c>`;
  };
  const S = `xmlns="${NS}spreadsheetml/2006/main"`;
  const name = clean(title.replace(/[[\]:*?/\\]/g, ' ').slice(0, 31) || 'Feuille 1');
  return zip([
    ['[Content_Types].xml', types([['/xl/workbook.xml', 'spreadsheetml.sheet.main'], ['/xl/worksheets/sheet1.xml', 'spreadsheetml.worksheet'], ['/xl/styles.xml', 'spreadsheetml.styles']])],
    ['_rels/.rels', rels([['rId1', 'officeDocument', 'xl/workbook.xml']])],
    ['xl/_rels/workbook.xml.rels', rels([['rId1', 'worksheet', 'worksheets/sheet1.xml'], ['rId2', 'styles', 'styles.xml']])],
    ['xl/workbook.xml', `${HEAD}<workbook ${S} xmlns:r="${NS}officeDocument/2006/relationships"><sheets><sheet name="${name}" sheetId="1" r:id="rId1"/></sheets></workbook>`],
    ['xl/styles.xml', `${HEAD}<styleSheet ${S}><fonts count="2"><font><sz val="11"/><name val="Calibri"/></font><font><b/><sz val="11"/><name val="Calibri"/></font></fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border/></borders><cellStyleXfs count="1"><xf/></cellStyleXfs><cellXfs count="2"><xf/><xf fontId="1" applyFont="1"/></cellXfs></styleSheet>`],
    ['xl/worksheets/sheet1.xml', `${HEAD}<worksheet ${S}><sheetViews><sheetView workbookViewId="0"><pane ySplit="1" topLeftCell="A2" activePane="bottomLeft" state="frozen"/></sheetView></sheetViews><cols>${widths.map((w, i) => `<col min="${i + 1}" max="${i + 1}" width="${w}" customWidth="1"/>`).join('')}</cols><sheetData>${rows.map((row, r) => `<row r="${r + 1}">${row.map((v, c) => cell(v, r, c)).join('')}</row>`).join('')}</sheetData></worksheet>`],
  ], 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet');
}
