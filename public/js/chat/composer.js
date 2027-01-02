/* Zone de saisie : texte, pièces jointes, modes Image et Projet ZIP,
   commandes « / », dictée. Une instance pour le chat principal, une pour le
   chat parallèle. */
import { fill, h, icon, iconButton, menu, pickFiles, toast } from '../core/dom.js';
import { ACCEPT, MAX_TEXT, projectFiles, readFile, textLength } from '../core/files.js';
import { modelLogo } from '../core/logos.js';
import { fold } from '../core/format.js';
import { GUEST } from '../core/api.js';
import { app, emit, findModel, modelOf, on, saveConv, saveSettings } from './state.js';
import { STYLES, isRunning, send, stop } from './engine.js';
import { ensureCapable, openPicker } from './models.js';
import { fileChip, zoom } from './view.js';

const MODES = {
  image: { icon: 'image', label: 'Image', cap: 'makeImages', placeholder: 'Décris l’image à créer' },
  project: { icon: 'zip', label: 'Projet ZIP', cap: 'makeFiles', placeholder: 'Décris le projet, ou joins un ZIP à modifier' },
};
const COMMANDS = [
  { name: 'image', hint: 'Créer une image', mode: 'image' },
  { name: 'projet', hint: 'Créer ou modifier un projet ZIP', mode: 'project' },
  { name: 'page', hint: 'Créer une page ou un outil interactif', text: 'Crée une page web interactive, dans un seul fichier, qui ' },
  { name: 'document', hint: 'Écrire un document à télécharger', text: 'Écris un document complet et bien présenté sur ' },
  { name: 'tableau', hint: 'Créer un tableau Excel', text: 'Crée un tableau CSV prêt à ouvrir dans Excel pour ' },
  { name: 'résumé', hint: 'Résumer un texte ou un fichier', text: 'Résume ce qui suit en 5 points essentiels, puis donne la conclusion :\n\n' },
  { name: 'traduire', hint: 'Traduire un texte', text: 'Traduis ce texte en anglais, avec un style naturel :\n\n' },
  { name: 'corriger', hint: 'Corriger et améliorer un texte', text: 'Corrige ce texte (orthographe, grammaire, style), puis liste les changements importants :\n\n' },
  { name: 'expliquer', hint: 'Expliquer simplement', text: 'Explique simplement, avec un exemple concret : ' },
];

export class Composer {
  constructor(root, { getConv, compact = false }) {
    this.getConv = getConv;
    this.compact = compact;
    this.mode = 'chat';
    this.attachments = [];
    this.drafts = new Map();
    this.loading = 0;
    this.size = '';
    this.input = h('textarea', { rows: 1, 'aria-label': 'Message', enterkeyhint: 'send', placeholder: 'Écris ton message' });
    this.chips = h('div', { class: 'saisie-jetons' });
    this.bar = h('div', { class: 'saisie-barre' });
    this.commands = h('div', { class: 'menu commandes', hidden: true, role: 'listbox' });
    this.hint = h('p', { class: 'saisie-avis', hidden: true });
    this.form = h('form', { class: 'saisie' + (compact ? ' etroite' : ''), onsubmit: (event) => { event.preventDefault(); this.submit(); } },
      this.commands, this.chips, this.hint, this.input, this.bar);
    root.append(this.form);
    this.bind();
    for (const event of ['conv-changed', 'models', 'running', 'settings', 'guest']) on(event, () => this.draw());
    this.draw();
  }

  bind() {
    const { input, form } = this;
    input.addEventListener('input', () => { this.grow(); this.suggest(); this.drawSend(); });
    input.addEventListener('keydown', (event) => {
      if (!this.commands.hidden && this.commandKeys(event)) return;
      const enter = event.key === 'Enter' && !event.shiftKey && !event.isComposing;
      // Sur téléphone, Entrée va à la ligne : l'envoi se fait au bouton.
      const wants = app.settings.enterSends && matchMedia('(hover: hover)').matches;
      if (enter && (wants || event.ctrlKey || event.metaKey)) { event.preventDefault(); this.submit(); }
      if (event.key === 'Escape' && this.mode !== 'chat') this.setMode('chat');
    });
    input.addEventListener('blur', () => setTimeout(() => { this.commands.hidden = true; }, 150));
    input.addEventListener('paste', (event) => {
      const files = [...event.clipboardData.files];
      const text = event.clipboardData.getData('text/plain');
      if (files.length) { event.preventDefault(); this.addFiles(files); } else if (text.length > 6000) {
        event.preventDefault();
        this.addFiles([new File([text], 'texte-collé.txt', { type: 'text/plain' })]);
      }
    });
    const drop = (event, on_) => {
      if (![...event.dataTransfer.types].includes('Files')) return false;
      event.preventDefault();
      form.classList.toggle('depot', on_);
      return true;
    };
    const zone = form.parentElement;
    zone.addEventListener('dragover', (event) => drop(event, true));
    zone.addEventListener('dragleave', (event) => { if (!zone.contains(event.relatedTarget)) form.classList.remove('depot'); });
    zone.addEventListener('drop', (event) => { if (drop(event, false)) this.addFiles([...event.dataTransfer.files]); });
  }

  /* ---------------- Brouillons ---------------- */
  switchTo(previousId, id) {
    if (previousId === id) return;
    if (previousId !== undefined) this.drafts.set(previousId, { text: this.input.value, attachments: this.attachments, mode: this.mode });
    const draft = this.drafts.get(id) || { text: '', attachments: [], mode: 'chat' };
    this.attachments = draft.attachments;
    this.mode = draft.mode;
    this.setText(draft.text);
    this.draw();
  }
  get dirty() { return Boolean(this.input.value.trim() || this.attachments.length); }
  setText(text, focus) {
    this.input.value = text;
    this.grow();
    this.drawSend();
    if (focus) { this.input.focus(); this.input.setSelectionRange(text.length, text.length); }
  }
  grow() {
    this.input.style.height = 'auto';
    this.input.style.height = Math.min(this.compact ? 160 : 280, this.input.scrollHeight) + 'px';
  }

  /* ---------------- Modes ---------------- */
  setMode(mode) {
    const conv = this.getConv();
    if (mode === this.mode) mode = 'chat';
    if (mode !== 'chat') {
      if (!this.before) this.before = { access: conv.access, model: conv.model };
      if (!ensureCapable(conv, MODES[mode].cap)) {
        this.before = null;
        toast(mode === 'image' ? 'Aucun modèle disponible ne crée d’images pour le moment.'
          : 'Aucun modèle disponible ne peut créer un projet complet pour le moment.', 'error');
        return;
      }
    } else this.restoreModel(conv);
    this.mode = mode;
    this.size = '';
    this.draw();
    this.input.focus();
  }
  restoreModel(conv) {
    if (this.before && findModel(this.before.access, this.before.model)) Object.assign(conv, this.before);
    this.before = null;
  }

  /* ---------------- Pièces jointes ---------------- */
  async addFiles(files) {
    if (this.mode === 'image') this.setMode('chat');
    for (const file of files.slice(0, 20)) {
      this.loading += 1;
      this.draw();
      try {
        const attachment = await readFile(file);
        if (attachment.kind === 'image' && this.attachments.filter((a) => a.kind === 'image').length >= 3) throw new Error('3 images maximum par message.');
        this.attachments.push(attachment);
        if (attachment.skipped) toast(attachment.skipped + ' fichier(s) non textuel(s) ignoré(s) dans ' + attachment.name + '.');
      } catch (err) { toast(file.name + ' : ' + err.message, 'error'); }
      this.loading -= 1;
    }
    this.draw();
    this.input.focus();
  }

  /* ---------------- Envoi ---------------- */
  submit() {
    const conv = this.getConv();
    if (isRunning(conv)) { stop(conv); return; }
    const text = this.input.value.trim();
    if (this.loading || (!text && !(this.mode === 'chat' && this.attachments.length))) return;
    const limit = { image: 4000, project: 12000, chat: MAX_TEXT }[this.mode];
    if (text.length > limit) { toast('Texte trop long : ' + limit.toLocaleString('fr-FR') + ' caractères maximum.', 'error'); return; }
    if (this.mode === 'project') {
      const { refused } = projectFiles(this.attachments);
      if (refused.length) { toast('Un projet accepte du code, du texte et des ZIP. Retire : ' + refused.join(', '), 'error'); return; }
    }
    if (GUEST && app.guest && app.guest.messagesRemaining <= 0) { emit('request-quota'); return; }
    const payload = { text, attachments: this.attachments, mode: this.mode, size: this.size };
    this.attachments = [];
    this.setText('');
    const wasMode = this.mode;
    send(conv, payload).then(() => {
      // Le mode ponctuel se referme : le message suivant redevient une discussion.
      if (wasMode !== 'chat' && this.mode === wasMode && this.getConv() === conv) this.setMode('chat');
    });
    this.draw();
  }

  /* ---------------- Commandes « / » ---------------- */
  suggest() {
    const match = /^\/([^\s]*)$/.exec(this.input.value);
    if (!match) { this.commands.hidden = true; return; }
    const query = fold(match[1]);
    const own = app.settings.prompts.map((p) => ({ name: p.name, hint: p.text.slice(0, 70), text: p.text, own: true }));
    const items = [...own, ...COMMANDS].filter((c) => fold(c.name).includes(query) && this.allowed(c.mode));
    this.commands.hidden = !items.length;
    fill(this.commands, items.map((command, i) => h('button', { type: 'button', role: 'option', 'aria-selected': String(i === 0), onmousedown: (event) => event.preventDefault(),
      onclick: () => this.runCommand(command) }, h('span', null, '/' + command.name, h('small', null, command.hint)))));
  }
  runCommand(command) {
    this.commands.hidden = true;
    if (command.mode) { this.setText(''); if (this.mode !== command.mode) this.setMode(command.mode); } else this.setText(command.text, true);
  }
  commandKeys(event) {
    const items = [...this.commands.children];
    const at = items.findIndex((el) => el.getAttribute('aria-selected') === 'true');
    if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      const next = (at + (event.key === 'ArrowDown' ? 1 : -1) + items.length) % items.length;
      items.forEach((el, i) => el.setAttribute('aria-selected', String(i === next)));
      items[next].scrollIntoView({ block: 'nearest' });
    } else if (event.key === 'Enter' || event.key === 'Tab') items[at].click();
    else if (event.key === 'Escape') this.commands.hidden = true;
    else return false;
    event.preventDefault();
    return true;
  }
  allowed(mode) {
    if (!mode || !GUEST || !app.policy) return true;
    return app.policy.features[mode === 'image' ? 'images' : 'projects'] !== false;
  }

  /* ---------------- Affichage ---------------- */
  draw() {
    const conv = this.getConv();
    const model = modelOf(conv);
    const mode = MODES[this.mode];
    this.input.placeholder = mode ? mode.placeholder : this.compact ? 'Question sur la conversation' : 'Écris ton message';
    this.form.dataset.mode = this.mode;
    fill(this.chips, mode && h('span', { class: 'jeton mode' }, icon(mode.icon, 17), h('span', { class: 'jeton-nom' }, mode.label),
      h('button', { type: 'button', 'aria-label': 'Quitter le mode ' + mode.label, onclick: () => this.setMode('chat') }, icon('close', 14))),
    this.attachments.map((a, i) => {
      const drop = () => { this.attachments.splice(i, 1); this.draw(); };
      return a.kind === 'image' ? h('span', { class: 'vignette' }, h('button', { type: 'button', 'aria-label': 'Agrandir', onclick: () => zoom(a.data, a.name) }, h('img', { src: a.data, alt: a.name })),
        h('button', { type: 'button', class: 'vignette-x', 'aria-label': 'Retirer ' + a.name, onclick: drop }, icon('close', 13))) : fileChip(a, drop);
    }), this.loading > 0 && h('span', { class: 'jeton' }, 'Lecture du fichier…'));
    this.chips.hidden = !this.chips.childElementCount;
    this.drawHint(conv, model);

    const plus = iconButton('plus', 'Ajouter', () => menu(plus, [
      { icon: 'clip', label: 'Joindre des fichiers', hint: 'Images, PDF, Word, Excel, code, ZIP', run: async () => this.addFiles(await pickFiles({ accept: ACCEPT })) },
      '-',
      this.allowed('image') && { icon: 'image', label: 'Créer une image', active: this.mode === 'image', run: () => this.setMode('image') },
      this.allowed('project') && { icon: 'zip', label: 'Créer un projet ZIP', active: this.mode === 'project', run: () => this.setMode('project') },
      '-',
      { icon: 'edit', label: 'Style : ' + STYLES[conv.style].label, run: () => setTimeout(() => menu(plus, Object.entries(STYLES).map(([id, s]) => (
        { label: s.label, hint: s.hint, active: conv.style === id, run: () => this.update({ style: id }, { style: id }) })))) },
      !this.compact && { icon: 'sliders', label: 'Réglages de la conversation', run: () => emit('open-conv-settings', conv) },
    ]));
    const sizes = this.mode === 'image' && model.imageSizes && model.imageSizes.length > 0 && h('select', { class: 'taille', 'aria-label': 'Format de l’image', value: this.size,
      onchange: (event) => { this.size = event.target.value; } }, h('option', { value: '' }, 'Format auto'), model.imageSizes.map((s) => h('option', { value: s, selected: s === this.size }, s.replace('x', ' × '))));
    const modelButton = h('button', { type: 'button', class: 'btn-modele', title: 'Changer de modèle', onclick: () => this.pickModel() },
      conv.model ? modelLogo(model, 15) : null, h('span', null, conv.model ? model.label : 'Choisir un modèle'), icon('chev', 15));
    const mic = (window.SpeechRecognition || window.webkitSpeechRecognition) && !this.compact && iconButton('mic', 'Dicter', () => this.dictate(mic), this.listening ? 'actif' : '');
    this.sendButton = h('button', { class: 'envoyer' });
    fill(this.bar, plus, sizes, h('span', { class: 'pousse' }), modelButton, mic, this.sendButton);
    this.drawSend();
  }
  drawSend() {
    if (!this.sendButton) return;
    const busy = isRunning(this.getConv());
    const ready = busy || (!this.loading && (this.input.value.trim() || (this.mode === 'chat' && this.attachments.length)));
    Object.assign(this.sendButton, { type: 'submit', disabled: !ready });
    this.sendButton.classList.toggle('arret', busy);
    this.sendButton.setAttribute('aria-label', busy ? 'Arrêter' : 'Envoyer');
    fill(this.sendButton, icon(busy ? 'stop' : 'up', 20));
  }
  drawHint(conv, model) {
    let text = '';
    let action = null;
    const images = this.attachments.some((a) => a.kind === 'image');
    const length = textLength(this.attachments);
    if (this.mode === 'chat' && model.can.makeImages) {
      text = model.label + ' crée des images, il ne discute pas.';
      action = ['Passer en mode Image', () => this.setMode('image')];
    } else if (images && this.mode === 'chat' && !model.can.readImages && !model.unknown) {
      text = model.vision === false ? model.label + ' ne lit pas les images.' : 'Lecture d’images non confirmée pour ' + model.label + '.';
      action = ['Changer de modèle', () => { if (!ensureCapable(conv, 'readImages')) toast('Aucun modèle disponible ne lit les images.', 'error'); }];
    } else if (this.mode === 'chat' && length > MAX_TEXT) {
      text = 'Fichiers trop longs : seuls les ' + MAX_TEXT.toLocaleString('fr-FR') + ' premiers caractères seront lus (sur ' + length.toLocaleString('fr-FR') + ').';
    }
    this.hint.hidden = !text;
    fill(this.hint, h('span', null, text), action && h('button', { type: 'button', onclick: action[1] }, action[0]));
  }
  update(patch, remember) {
    const conv = this.getConv();
    Object.assign(conv, patch);
    if (remember && !this.compact) saveSettings(remember);
    if (conv.leaf) saveConv(conv);
    emit('conv-changed', conv);
  }
  pickModel(need) {
    const conv = this.getConv();
    openPicker({ access: conv.access, model: conv.model, effort: conv.effort, need: need || (MODES[this.mode] && MODES[this.mode].cap),
      onEffort: (effort) => this.update({ effort }, { effort }),
      pick: (choice) => {
        const model = findModel(choice.access, choice.model);
        // Le mode suit le modèle choisi.
        if (model.can.makeImages) { this.before = this.before || { access: conv.access, model: conv.model }; this.mode = 'image'; } else {
          if (this.mode === 'image' || (this.mode === 'project' && !model.can.makeFiles)) this.mode = 'chat';
          this.before = null;
        }
        this.size = '';
        this.update(choice, model.can.makeImages ? null : choice);
        this.input.focus();
      } });
  }
  dictate(button) {
    if (this.listening) { this.listening.stop(); return; }
    const recognition = new (window.SpeechRecognition || window.webkitSpeechRecognition)();
    recognition.lang = 'fr-FR';
    recognition.continuous = true;
    recognition.interimResults = true;
    const start = this.input.value ? this.input.value.replace(/\s*$/, ' ') : '';
    recognition.onresult = (event) => this.setText(start + [...event.results].map((r) => r[0].transcript).join(''));
    recognition.onerror = (event) => { if (event.error === 'not-allowed') toast('Autorise le micro dans ton navigateur pour dicter.', 'error'); };
    recognition.onend = () => { this.listening = null; this.draw(); };
    this.listening = recognition;
    button.classList.add('actif');
    try { recognition.start(); } catch { this.listening = null; }
  }
}
