/* Espaces : conversations réunies autour d'un sujet, avec des consignes et
   des documents relus à chaque message. */
import { $, confirmBox, fill, h, icon, iconButton, modal, pickFiles, toast, uid } from '../core/dom.js';
import { MAX_TEXT, readFile } from '../core/files.js';
import { ago, fmtBytes, plural } from '../core/format.js';
import { app, deleteSpace, emit, on, saveSpace, setActive, titleOf } from './state.js';

const ACCEPT = '.pdf,.docx,.xlsx,.pptx,.txt,.md,.csv,.json,.html,.css,.js,.ts,.py,.xml,.yml,.yaml,.sql,text/*';
const size = (space) => space.files.reduce((n, f) => n + f.text.length, 0);

export function openSpace(id) {
  if (!id) { editSpace(null); return; }
  app.spaceId = id;
  setActive(null);
  emit('space');
}
function editSpace(space) {
  const name = h('input', { value: space ? space.name : '', maxlength: 60, required: true, placeholder: 'Ex. Cours de gestion, Site du restaurant' });
  const instructions = h('textarea', { value: space ? space.instructions : '', rows: 7, maxlength: 20000,
    placeholder: 'Ce que Cartel AI doit savoir et respecter dans cet espace : contexte, ton, format attendu…' });
  const form = h('form', { id: 'form-espace', class: 'vertical', onsubmit: async (event) => {
    event.preventDefault();
    const next = { files: [], createdAt: Date.now(), ...(space || { id: uid() }), name: name.value.trim(), instructions: instructions.value.trim() };
    if (!next.name) return;
    await saveSpace(next);
    box.close();
    openSpace(next.id);
  } }, h('label', { class: 'champ' }, h('span', null, 'Nom'), name), h('label', { class: 'champ' }, h('span', null, 'Consignes'), instructions));
  const box = modal({ title: space ? 'Modifier l’espace' : 'Nouvel espace', body: form,
    footer: h('button', { type: 'submit', form: 'form-espace', class: 'btn primaire' }, space ? 'Enregistrer' : 'Créer l’espace') });
  name.focus();
}
async function addFiles(space) {
  for (const file of await pickFiles({ accept: ACCEPT })) {
    try {
      const read = await readFile(file);
      if (read.kind !== 'text') throw new Error('seuls les documents et textes sont acceptés ici.');
      space.files.push({ name: read.name, text: read.text, size: read.size });
    } catch (err) { toast(file.name + ' : ' + err.message, 'error'); }
  }
  await saveSpace(space);
  drawSpace();
}
export function drawSpace() {
  const space = app.spaces.get(app.spaceId);
  const root = $('#espace');
  root.hidden = !space || Boolean(app.activeId);
  if (root.hidden) return;
  const convs = [...app.convs.values()].filter((c) => c.spaceId === space.id && c.leaf && !c.sideOf).sort((a, b) => b.updatedAt - a.updatedAt);
  const used = size(space);
  fill(root, h('header', { class: 'espace-tete' }, h('h1', null, space.name),
    iconButton('edit', 'Modifier l’espace', () => editSpace(space)),
    iconButton('trash', 'Supprimer l’espace', async () => {
      if (await confirmBox({ title: 'Supprimer cet espace ?', text: 'Les consignes et documents seront effacés. Les conversations restent dans ton historique.', ok: 'Supprimer' })) {
        await deleteSpace(space.id);
        emit('new');
      }
    })),
  h('div', { class: 'espace-grille' },
    h('section', null, h('h2', null, 'Conversations'),
      convs.length ? h('ul', { class: 'lignes' }, convs.map((c) => h('li', null, h('button', { type: 'button', onclick: () => setActive(c.id) },
        h('span', null, titleOf(c)), h('small', null, ago(c.updatedAt))))))
        : h('p', { class: 'doux' }, 'Écris ci-dessous pour commencer la première conversation de cet espace.')),
    h('section', null, h('h2', null, 'Consignes'),
      h('button', { type: 'button', class: 'consignes', onclick: () => editSpace(space) }, space.instructions || 'Ajouter des consignes'),
      h('h2', null, 'Documents'),
      space.files.length > 0 && h('ul', { class: 'lignes' }, space.files.map((f, i) => h('li', null, h('span', null, icon('file', 16), h('span', null, f.name), h('small', null, fmtBytes(f.size))),
        iconButton('close', 'Retirer ' + f.name, async () => { space.files.splice(i, 1); await saveSpace(space); drawSpace(); })))),
      used > MAX_TEXT && h('p', { class: 'erreur-champ' }, 'Documents trop longs : environ ' + Math.round((MAX_TEXT / used) * 100) + ' % seront lus. Retire les moins utiles.'),
      h('button', { type: 'button', class: 'btn compact', onclick: () => addFiles(space) }, icon('plus', 16), 'Ajouter des documents'),
      h('p', { class: 'doux petit' }, 'Relus à chaque message de l’espace. ' + plural(Math.round(used / 1000), 'millier') + ' de caractères utilisés sur ' + MAX_TEXT / 1000 + '.'))));
}
on('space', drawSpace);
on('active', drawSpace);
on('list', drawSpace);
