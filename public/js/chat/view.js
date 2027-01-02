/* Affichage d'une conversation. La même classe sert au chat principal et au
   chat parallèle. Pendant la génération, seul le message en cours est mis à
   jour, au rythme de l'affichage. */
import { confirmBox, copyButton, copyText, download, fill, h, icon, iconButton, mark, menu, toast } from '../core/dom.js';
import { renderMarkdown } from '../core/markdown.js';
import { fmtBytes, fmtCost, fmtInt, plural } from '../core/format.js';
import { modelLogo } from '../core/logos.js';
import { GUEST } from '../core/api.js';
import { app, emit, findModel, modelOf, on, path, removeNode, saveConv, showBranch, siblings } from './state.js';
import { editMessage, isRunning, projectBlob, regenerate, resume } from './engine.js';
import { artifactCard } from './artifacts.js';

const modelName = (node) => {
  const model = findModel(node.access, node.model);
  return model ? model.label : String(node.model || '').replace(/^cartel\//, '');
};

export class ChatView {
  constructor(root, { compact = false } = {}) {
    this.list = h('div', { class: 'fil', role: 'log', 'aria-live': 'off' });
    this.root = root;
    this.compact = compact;
    this.rows = new Map();
    this.pending = new Set();
    this.stick = true;
    root.append(this.list);
    root.addEventListener('scroll', () => {
      this.stick = root.scrollHeight - root.scrollTop - root.clientHeight < 90;
      this.onscroll && this.onscroll(this.stick);
    }, { passive: true });
    on('node', ({ conv, node }) => { if (conv === this.conv) this.schedule(node); });
    on('running', (conv) => { if (conv === this.conv) this.render(); });
    on('sent', (conv) => { if (conv === this.conv) { this.render(); this.toEnd(true); } });
    on('models', () => this.render());
    document.addEventListener('cartel:module', () => this.render(true));
  }

  show(conv) {
    this.conv = conv;
    this.rows.clear();
    this.list.replaceChildren();
    this.render();
    this.toEnd();
  }
  toEnd(smooth) {
    this.stick = true;
    const go = () => this.root.scrollTo({ top: this.root.scrollHeight, behavior: smooth ? 'smooth' : 'auto' });
    requestAnimationFrame(go);
  }
  render(force) {
    const nodes = this.conv ? path(this.conv) : [];
    const keep = new Set(nodes.map((n) => n.id));
    for (const [id, row] of this.rows) if (!keep.has(id)) { row.remove(); this.rows.delete(id); }
    nodes.forEach((node, index) => {
      let row = this.rows.get(node.id);
      if (!row) {
        row = h('div', { class: 'msg ' + (node.role === 'user' ? 'moi' : 'ia'), dataset: { id: node.id } });
        this.rows.set(node.id, row);
      }
      if (this.list.children[index] !== row) this.list.insertBefore(row, this.list.children[index] || null);
      this.paint(row, node, index === nodes.length - 1, force);
    });
  }
  schedule(node) {
    this.pending.add(node.id);
    if (this.frame) return;
    this.frame = requestAnimationFrame(() => {
      this.frame = null;
      for (const id of this.pending) {
        const row = this.rows.get(id);
        const current = this.conv && this.conv.nodes[id];
        if (row && current) this.paint(row, current, this.conv.leaf === id);
      }
      this.pending.clear();
      if (this.stick) this.root.scrollTop = this.root.scrollHeight;
    });
  }
  paint(row, node, last, force) {
    row.classList.toggle('dernier', last);
    if (node.role === 'user') this.paintUser(row, node, force);
    else this.paintAnswer(row, node, last, force);
  }

  /* ---------------- Message de la personne ---------------- */
  paintUser(row, node, force) {
    const signature = [siblings(this.conv, node).map((n) => n.id), isRunning(this.conv)].join('|');
    if (!force && row.signature === signature && !row.editing) return;
    if (row.editing) return;
    row.signature = signature;
    const files = (node.attachments || []).filter((a) => a.kind !== 'image');
    const images = (node.attachments || []).filter((a) => a.kind === 'image');
    fill(row,
      images.length > 0 && h('div', { class: 'msg-images' }, images.map((a) =>
        h('button', { type: 'button', 'aria-label': 'Agrandir ' + a.name, onclick: () => zoom(a.data, a.name) }, h('img', { src: a.data, alt: a.name })))),
      files.length > 0 && h('div', { class: 'msg-fichiers' }, files.map(fileChip)),
      node.content && h('div', { class: 'bulle' }, node.mode && node.mode !== 'chat' && h('span', { class: 'bulle-mode' },
        icon(node.mode === 'image' ? 'image' : 'zip', 15), node.mode === 'image' ? 'Image' : 'Projet ZIP'), node.content),
      h('div', { class: 'msg-outils' },
        this.branches(node),
        copyButton(() => node.content),
        !isRunning(this.conv) && iconButton('edit', 'Modifier', () => this.edit(row, node))));
  }
  edit(row, node) {
    row.editing = true;
    const input = h('textarea', { value: node.content, rows: 3, 'aria-label': 'Modifier le message' });
    const close = () => { row.editing = false; row.signature = ''; this.paintUser(row, node, true); };
    const submit = () => {
      const text = input.value.trim();
      if (!text || isRunning(this.conv)) return;
      row.editing = false;
      if (text === node.content) { close(); return; }
      editMessage(this.conv, node, text);
    };
    fill(row, h('form', { class: 'edition', onsubmit: (event) => { event.preventDefault(); submit(); } }, input,
      h('div', { class: 'rangee' }, h('small', { class: 'doux' }, 'L’ancienne version reste accessible.'),
        h('button', { type: 'button', class: 'btn compact pousse', onclick: close }, 'Annuler'),
        h('button', { type: 'submit', class: 'btn compact primaire' }, 'Renvoyer'))));
    input.addEventListener('keydown', (event) => {
      if (event.key === 'Escape') close();
      if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) { event.preventDefault(); submit(); }
    });
    input.style.height = Math.min(360, input.scrollHeight + 4) + 'px';
    input.focus();
  }
  branches(node) {
    const all = siblings(this.conv, node);
    if (all.length < 2) return null;
    const at = all.indexOf(node);
    const go = (to) => { showBranch(this.conv, all[to]); saveConv(this.conv); this.render(); };
    return h('span', { class: 'branches' },
      h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Version précédente', disabled: at === 0 || isRunning(this.conv), onclick: () => go(at - 1) }, icon('left', 16)),
      h('span', null, (at + 1) + ' / ' + all.length),
      h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Version suivante', disabled: at === all.length - 1 || isRunning(this.conv), onclick: () => go(at + 1) }, icon('right', 16)));
  }

  /* ---------------- Réponse ---------------- */
  paintAnswer(row, node, last, force) {
    if (!row.parts) {
      const parts = { think: h('div'), body: h('div', { class: 'md' }), extra: h('div'), foot: h('div', { class: 'msg-pied' }) };
      row.parts = parts;
      row.append(parts.think, parts.body, parts.extra, parts.foot);
    }
    const { think, body, extra, foot } = row.parts;
    this.paintThinking(think, node);
    if (node.content) renderMarkdown(body, node.content, { custom: artifactCard(this.conv, node), force });
    else if (body.childElementCount) body.replaceChildren();

    const waiting = node.streaming && !node.content && !node.reasoning;
    const extraSignature = [node.task, node.streaming, Boolean(node.image), node.project && node.project.id,
      node.error && node.error.message, node.stopped, node.finish, node.trimmed, waiting, last, isRunning(this.conv)].join('|');
    if (force || extra.signature !== extraSignature) {
      extra.signature = extraSignature;
      fill(extra, this.extras(node, waiting, last));
    }
    const footSignature = [node.streaming, last, siblings(this.conv, node).map((n) => n.id), isRunning(this.conv), node.rating,
      node.usage && node.usage.total, app.settings.showCost, node.model, Boolean(findModel(node.access, node.model))].join('|');
    if (force || foot.signature !== footSignature) {
      foot.signature = footSignature;
      fill(foot, this.footer(node));
    }
  }
  paintThinking(box, node) {
    if (!node.reasoning) { if (box.childElementCount) box.replaceChildren(); return; }
    const active = node.streaming && !node.content;
    let details = box.firstElementChild;
    if (!details) {
      details = h('details', { class: 'reflexion' }, h('summary'), h('div', { class: 'reflexion-texte' }));
      box.append(details);
    }
    const label = active ? 'Réflexion en cours' : node.thinkingMs
      ? 'Réflexion, ' + (node.thinkingMs < 60000 ? Math.max(1, Math.round(node.thinkingMs / 1000)) + ' s'
        : Math.round(node.thinkingMs / 60000) + ' min') : 'Réflexion';
    if (details.dataset.label !== label) {
      details.dataset.label = label;
      fill(details.firstElementChild, mark(20, active ? 'pense' : ''), h('span', null, label), icon('chev', 16));
    }
    const text = details.lastElementChild;
    const clean = node.reasoning.trim();
    if (text.textContent !== clean) {
      text.textContent = clean;
      if (active) text.scrollTop = text.scrollHeight;
    }
  }
  extras(node, waiting, last) {
    const out = [];
    const idle = !isRunning(this.conv);
    if (node.streaming && node.task === 'image') {
      out.push(h('div', { class: 'chantier image' }, mark(44, 'pense'), h('p', null, 'Création de l’image…'), h('small', null, 'En général entre 10 secondes et 1 minute.')));
    } else if (node.streaming && node.task === 'project') {
      out.push(h('div', { class: 'chantier' }, mark(44, 'pense'), h('p', null, 'Création du projet…'), h('small', null, 'Écriture et contrôle des fichiers, jusqu’à quelques minutes.')));
    } else if (waiting) out.push(h('div', { class: 'attente', role: 'status' }, mark(30, 'pense'), h('span', { class: 'masque' }, 'Cartel AI prépare la réponse')));
    if (node.image) {
      const name = 'cartel-ai-image.' + (/image\/(\w+)/.exec(node.image.data)[1].replace('jpeg', 'jpg'));
      out.push(h('figure', { class: 'image-creee' },
        h('button', { type: 'button', 'aria-label': 'Agrandir l’image', onclick: () => zoom(node.image.data, node.image.prompt) },
          h('img', { src: node.image.data, alt: node.image.prompt })),
        h('figcaption', null, h('button', { type: 'button', class: 'btn compact', onclick: async () =>
          download(await (await fetch(node.image.data)).blob(), name) }, icon('download', 16), 'Télécharger'))));
    }
    if (node.project) out.push(projectCard(node.project, () => idle && regenerate(this.conv, node)));
    if (node.trimmed && !node.streaming) out.push(h('p', { class: 'note' }, 'Conversation très longue : les premiers messages n’ont pas été relus pour cette réponse.'));
    if (node.stopped) out.push(h('p', { class: 'note' }, 'Réponse arrêtée.'));
    if (node.finish === 'length' && !node.streaming && last && idle) {
      out.push(h('div', { class: 'suite' }, h('span', null, 'La réponse a atteint la longueur maximale.'),
        h('button', { type: 'button', class: 'btn compact', onclick: () => resume(this.conv, node) }, GUEST ? 'Continuer (1 message)' : 'Continuer')));
    }
    if (node.error) out.push(this.errorBox(node, idle));
    return out;
  }
  errorBox(node, idle) {
    const { code, message } = node.error;
    const actions = [];
    if (code === 'no_key' || code === 'missing_key' || (code === 'upstream_unauthorized' && !GUEST)) {
      actions.push(['Ouvrir les réglages', () => emit('open-settings', 'acces')]);
    } else if (code === 'guest_message_quota_exhausted' || code === 'guest_daily_limit') {
      if (app.policy && app.policy.quotaRequests) actions.push(['Demander des messages', () => emit('request-quota')]);
    } else if (code === 'no_model' || /model|forbidden|payment|not_found|bad_request/.test(code || '')) {
      actions.push(['Changer de modèle', () => emit('open-models', this.conv)]);
    }
    if (idle && code !== 'no_key') actions.push(['Réessayer', () => regenerate(this.conv, node)]);
    return h('div', { class: 'erreur', role: 'alert' }, h('p', null, message),
      actions.length > 0 && h('div', { class: 'rangee' }, actions.map(([label, run]) => h('button', { type: 'button', class: 'btn compact', onclick: run }, label))));
  }
  footer(node) {
    if (node.streaming) return null;
    const idle = !isRunning(this.conv);
    const more = iconButton('dots', 'Plus', () => menu(more, [
      node.content && { icon: 'volume', label: speaking === node.id ? 'Arrêter la lecture' : 'Lire à voix haute', run: () => speak(node) },
      node.content && { icon: 'file', label: 'Copier en Markdown', run: async () => { if (await copyText(node.content)) toast('Copié.'); } },
      !this.compact && { icon: 'branch', label: 'Nouvelle conversation d’ici', run: () => emit('fork', { conv: this.conv, node }) },
      idle && { icon: 'sliders', label: 'Refaire avec un autre modèle', run: () => emit('open-models', { ...this.conv,
        need: node.task === 'image' ? 'makeImages' : node.task === 'project' ? 'makeFiles' : undefined,
        pick: (choice) => {
          if (!node.task) { Object.assign(this.conv, choice); emit('conv-changed', this.conv); }
          regenerate(this.conv, node, { choice });
        } }) },
      '-',
      idle && { icon: 'trash', label: 'Supprimer l’échange', danger: true, run: async () => {
        if (!await confirmBox({ title: 'Supprimer cet échange ?', text: 'Le message, sa réponse et tout ce qui suit seront effacés de cette conversation.', ok: 'Supprimer' })) return;
        removeNode(this.conv, node.parent || node.id);
        saveConv(this.conv);
        emit('conv-changed', this.conv);
      } },
    ]));
    const rate = (value, name, label) => iconButton(name, label, () => {
      node.rating = node.rating === value ? 0 : value;
      saveConv(this.conv);
      this.schedule(node);
    }, node.rating === value ? 'actif' : '');
    const details = [modelName(node)];
    if (app.settings.showCost && node.usage) {
      details.push(plural(node.usage.total, 'token'));
      if (typeof node.cost === 'number') details.push(node.cost ? fmtCost(node.cost) : 'gratuit');
    }
    return [this.branches(node),
      node.content && copyButton(() => node.content, 'Copier la réponse'),
      node.content && !this.compact && rate(1, 'up2', 'Bonne réponse'), node.content && !this.compact && rate(-1, 'down2', 'Mauvaise réponse'),
      idle && iconButton('redo', 'Refaire la réponse', () => regenerate(this.conv, node)), more,
      h('span', { class: 'msg-modele', title: node.usage ? fmtInt(node.usage.prompt) + ' lus, ' + fmtInt(node.usage.completion) + ' écrits' : '' },
        modelLogo(findModel(node.access, node.model) || { label: modelName(node) }, 13), details.join(', '))];
  }
}

/* ---------------- Éléments partagés ---------------- */
export function fileChip(a, onRemove) {
  const detail = a.kind === 'zip' ? plural(a.files.length, 'fichier') + (a.skipped ? ', ' + plural(a.skipped, 'ignoré') : '')
    : a.pages ? plural(a.pages, 'page') : fmtBytes(a.size);
  return h('span', { class: 'jeton' }, icon(a.kind === 'zip' ? 'zip' : a.kind === 'image' ? 'image' : 'file', 17),
    h('span', { class: 'jeton-nom', title: a.name }, a.name), h('small', null, detail),
    typeof onRemove === 'function' && h('button', { type: 'button', 'aria-label': 'Retirer ' + a.name, onclick: onRemove }, icon('close', 14)));
}
function projectCard(project, again) {
  const changes = project.changes || {};
  const summary = [['added', 'ajouté'], ['modified', 'modifié'], ['removed', 'supprimé']]
    .filter(([key]) => Array.isArray(changes[key]) && changes[key].length).map(([key, label]) => plural(changes[key].length, label)).join(', ');
  const hasInput = Array.isArray(changes.unchanged) && (changes.unchanged.length || changes.modified.length);
  return h('section', { class: 'projet' },
    h('header', null, h('span', { class: 'carte-ico' }, icon('zip', 24)),
      h('div', null, h('strong', null, project.fileName),
        h('small', null, plural(project.files.length, 'fichier') + ', ' + fmtBytes(project.zipSize) + (hasInput && summary ? '. ' + summary : ''))),
      h('button', { type: 'button', class: 'btn primaire compact', onclick: async () => {
        const blob = await projectBlob(project);
        if (blob) download(blob, project.fileName);
        else toast('Ce ZIP n’est plus disponible dans ce navigateur.', 'error', { label: 'Refaire', run: again });
      } }, icon('download', 16), 'Télécharger le ZIP')),
    project.warnings.length > 0 && h('ul', { class: 'alertes' }, project.warnings.map((w) => h('li', null, w))),
    h('div', { class: 'projet-fichiers' }, project.files.map((file) => h('details', null,
      h('summary', null, icon('file', 15), h('span', null, file.path), h('small', null, fmtBytes(file.size))),
      h('pre', null, file.preview + (file.size > (file.preview || '').length ? '\n…' : ''))))));
}
export function zoom(src, alt) {
  const box = h('dialog', { class: 'zoom', onclick: () => box.close() }, h('img', { src, alt }),
    h('button', { type: 'button', class: 'btn-ico', 'aria-label': 'Fermer' }, icon('close')));
  box.addEventListener('close', () => box.remove());
  document.body.append(box);
  box.showModal();
}

let speaking = null;
function speak(node) {
  if (!window.speechSynthesis) { toast('Lecture vocale indisponible dans ce navigateur.', 'error'); return; }
  speechSynthesis.cancel();
  if (speaking === node.id) { speaking = null; return; }
  const text = node.content.replace(/```[\s\S]*?```/g, ' (code) ').replace(/[#*_`>|]/g, ' ').replace(/\[([^\]]+)\]\([^)]+\)/g, '$1');
  // Découpé par phrases : certains navigateurs coupent les longs textes.
  const parts = text.match(/[^.!?\n]{1,220}(?:[.!?\n]+|\s|$)/g) || [text];
  speaking = node.id;
  parts.forEach((part, i) => {
    const say = new SpeechSynthesisUtterance(part);
    say.lang = /\b(the|and|is|you|of)\b/i.test(text.slice(0, 400)) && !/\b(le|la|les|est|une?)\b/i.test(text.slice(0, 400)) ? 'en-US' : 'fr-FR';
    if (i === parts.length - 1) say.onend = () => { if (speaking === node.id) speaking = null; };
    speechSynthesis.speak(say);
  });
}
export { modelOf };
