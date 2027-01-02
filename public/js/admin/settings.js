/* Réglages, journal, sécurité et sauvegarde. */
import { confirmBox, download, fill, h, icon, pickFiles, toast } from '../core/dom.js';
import { json } from '../core/api.js';
import { fmtBytes, fmtDateTime, fold, plural } from '../core/format.js';
import { act, data, loadInsights } from './store.js';

const toggle = (label, hint, checked, change) => h('label', { class: 'interrupteur' }, h('span', null, label, hint && h('small', null, hint)), h('input', { type: 'checkbox', checked, onchange: (e) => change(e.target.checked, e.target) }));
const number = (label, name, value, min, max, hint) => h('label', { class: 'champ' }, h('span', null, label), h('input', { type: 'number', name, value: String(value), min, max, required: true }), hint && h('small', null, hint));

export function settings(page) {
  const { settings: s, policy: p } = data.stats;
  const put = (body, done) => act('/api/admin/settings', body, done, 'PUT');
  const policy = (body, done) => act('/api/admin/policy', body, done, 'PUT');
  const LIMITS = ['maxGuests', 'sessionDays', 'dailyPerGuest', 'dailyGlobal', 'maxOutputTokens', 'maxConcurrent'];
  const flip = (send) => async (value, input) => { if (!await send(value)) input.checked = !value; };
  const ann = p.announcement;
  const level = h('select', { 'aria-label': 'Importance' }, [['info', 'Information'], ['success', 'Bonne nouvelle'], ['warning', 'Important']].map(([id, label]) => h('option', { value: id, selected: ann && ann.level === id }, label)));
  const text = h('textarea', { rows: 2, maxlength: 500, value: ann ? ann.text : '', 'aria-label': 'Annonce', placeholder: 'Ex. Maintenance ce soir de 22 h à 23 h' });
  const welcome = h('input', { maxlength: 300, value: p.welcome, placeholder: 'Que veux-tu faire aujourd’hui ?' });
  const prompt = h('textarea', { rows: 5, maxlength: 8000, value: p.systemPrompt, placeholder: 'Ex. Tu aides les élèves du cours de gestion. Ne fais pas leurs devoirs à leur place : guide-les.' });
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Réglages')),
    h('section', { class: 'bloc vertical large' }, h('h2', null, 'Ouverture'),
      toggle('Accès invité ouvert', 'Coupé : personne ne peut envoyer de message ni se connecter. Rien n’est supprimé.', s.guestEnabled, flip((v) => put({ guestEnabled: v }, v ? 'Accès invité ouvert.' : 'Accès invité coupé.'))),
      toggle('Connexion par code commun', 'Coupé : seules les invitations personnelles fonctionnent. Les personnes déjà connectées le restent.', s.sharedCodeEnabled, flip((v) => put({ sharedCodeEnabled: v }, 'Enregistré.'))),
      toggle('Création d’images', null, p.features.images, flip((v) => policy({ features: { images: v } }, 'Enregistré.'))),
      toggle('Projets ZIP', null, p.features.projects, flip((v) => policy({ features: { projects: v } }, 'Enregistré.'))),
      toggle('Demandes de messages', 'Un invité à court peut t’en demander en un clic.', p.quotaRequests, flip((v) => policy({ quotaRequests: v }, 'Enregistré.')))),
    h('form', { class: 'bloc vertical', onsubmit: (event) => { event.preventDefault(); put(Object.fromEntries(LIMITS.map((k) => [k, Number(event.target[k].value)])), 'Limites enregistrées.'); } }, h('h2', null, 'Limites'),
      h('div', { class: 'grille-champs' }, number('Nombre d’invités', 'maxGuests', s.maxGuests, 1, 1000), number('Durée de session, en jours', 'sessionDays', s.sessionDays, 1, 365),
        number('Messages par invité et par jour', 'dailyPerGuest', s.dailyPerGuest, 1, 10000, 'Modifiable dans la fiche d’un invité'), number('Messages par jour, tous invités', 'dailyGlobal', s.dailyGlobal, 1, 100000),
        number('Longueur des réponses, en tokens', 'maxOutputTokens', s.maxOutputTokens, 16, 65536, 'Une page ou un document complet demande au moins 8 000'), number('Réponses en même temps', 'maxConcurrent', s.maxConcurrent, 1, 50)),
      h('div', null, h('button', { type: 'submit', class: 'btn primaire' }, 'Enregistrer les limites'))),
    h('section', { class: 'bloc vertical' }, h('h2', null, 'Annonce'), h('p', { class: 'doux' }, 'Affichée en haut de l’écran de tous les invités, tout de suite.'), text,
      h('div', { class: 'rangee' }, h('span', { class: 'court' }, level), h('button', { type: 'button', class: 'btn primaire', onclick: () => (text.value.trim() ? policy({ announcement: { text: text.value, level: level.value } }, 'Annonce publiée.') : toast('Écris le texte de l’annonce.', 'error')) }, 'Publier'),
        h('button', { type: 'button', class: 'btn', onclick: async () => { if (await policy({ announcement: null }, 'Annonce retirée.')) text.value = ''; } }, 'Retirer'))),
    h('section', { class: 'bloc vertical' }, h('h2', null, 'Personnalisation'),
      h('label', { class: 'champ' }, h('span', null, 'Phrase d’accueil'), welcome),
      h('label', { class: 'champ' }, h('span', null, 'Consigne suivie pour tous les invités'), prompt, h('small', null, 'Ajoutée en tête de chaque conversation. Les invités ne la voient pas dans l’interface, mais un modèle peut la répéter : n’y mets rien de secret.')),
      h('div', null, h('button', { type: 'button', class: 'btn primaire', onclick: () => policy({ welcome: welcome.value, systemPrompt: prompt.value }, 'Personnalisation enregistrée.') }, 'Enregistrer'))));
  return null;
}

/* ---------------- Journal ---------------- */
const EVENTS = {
  'admin.login': ['Connexion au dashboard', 'key'], 'admin.login_failed': ['Mot de passe refusé', 'shield'], 'admin.sessions_revoked': ['Autres appareils admin déconnectés', 'logout'],
  'guest.login': ['s’est connecté', 'users'], 'guest.created': ['a été invité', 'plus'], 'guest.details': ['Fiche modifiée', 'edit'], 'guest.pro-access': ['Accès Pro modifié', 'shield'],
  'guest.pseudo': ['Pseudo modifié', 'edit'], 'guest.reset-pseudo': ['Pseudo réinitialisé', 'edit'], 'guest.rename': ['Nom modifié', 'edit'], 'guest.quota': ['Quota modifié', 'sliders'],
  'guest.add-messages': ['Messages ajoutés', 'plus'], 'guest.reset-messages': ['Compteur remis à zéro', 'redo'], 'guest.disconnect': ['Déconnecté', 'logout'], 'guest.revoke': ['Révoqué', 'close'],
  'guest.restore': ['Rétabli', 'redo'], 'guest.regenerate-code': ['Nouveau code créé', 'key'], 'guest.delete': ['Supprimé', 'trash'], 'guests.revoked_all': ['Tous les invités révoqués', 'close'],
  'quota.requested': ['demande des messages', 'bell'], 'quota.dismissed': ['Demande refusée', 'bell'], 'quota.renewed': ['Messages rechargés automatiquement', 'redo'], 'access.ended': ['Accès terminé à la date prévue', 'close'],
  'settings.updated': ['Réglages modifiés', 'sliders'], 'policy.updated': ['Personnalisation modifiée', 'sliders'], 'shared_code.updated': ['Code commun changé', 'key'], 'usage.reset': ['Compteurs du jour remis à zéro', 'redo'], 'backup.restored': ['Sauvegarde restaurée', 'upload'],
};
const SETTING_NAMES = { guestEnabled: 'accès invité', sharedCodeEnabled: 'code commun', maxGuests: 'nombre d’invités', dailyPerGuest: 'limite par invité', dailyGlobal: 'limite globale', maxOutputTokens: 'longueur des réponses', maxConcurrent: 'réponses simultanées', sessionDays: 'durée de session', allowedAccess: 'accès ouverts', allowedModelsStandard: 'modèles Standard', allowedModelsMax: 'modèles Max', announcement: 'annonce', welcome: 'phrase d’accueil', systemPrompt: 'consigne', quotaRequests: 'demandes de messages', features: 'images et projets' };
const detail = (e) => e.ip ? 'Adresse ' + e.ip : !e.detail ? '' : /\.updated$/.test(e.type) ? [...new Set(e.detail.split(', ').filter((k) => SETTING_NAMES[k]).map((k) => SETTING_NAMES[k]))].join(', ') : e.detail;
export function journal(page) {
  let kind = 'all';
  let query = '';
  const KINDS = { all: ['Tout', () => true], guests: ['Invités', (e) => /^(guest|quota|access)/.test(e.type)], admin: ['Administration', (e) => !/^(guest\.login|quota\.(requested|renewed)|access)/.test(e.type)], security: ['Sécurité', (e) => /login|session|code/.test(e.type)] };
  const tabs = h('div', { class: 'segments' });
  const list = h('ol', { class: 'journal' });
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Journal')), h('div', { class: 'outils' }, h('label', { class: 'recherche' }, icon('search'), h('input', { inputmode: 'search', placeholder: 'Chercher une personne ou une action', 'aria-label': 'Chercher dans le journal', oninput: (e) => { query = fold(e.target.value); draw(); } }))), tabs, list,
    h('p', { class: 'doux petit' }, 'Les 600 derniers événements sont gardés. Le contenu des conversations n’est jamais enregistré sur le serveur.'));
  function draw() {
    fill(tabs, Object.entries(KINDS).map(([id, [label]]) => h('button', { type: 'button', 'aria-pressed': String(kind === id), onclick: () => { kind = id; draw(); } }, label)));
    if (!data.insights) return;
    const items = data.insights.audit.filter((e) => KINDS[kind][1](e)).map((e) => {
      const [label, ico] = EVENTS[e.type] || [e.type, 'log'];
      const sentence = e.guest ? (/^[a-zé’]/.test(label) ? e.guest + ' ' + label : e.guest + ' : ' + label.charAt(0).toLowerCase() + label.slice(1)) : label;
      return { e, ico, sentence, extra: detail(e) };
    }).filter((i) => !query || fold(i.sentence + ' ' + i.extra).includes(query));
    fill(list, items.slice(0, 300).map(({ e, ico, sentence, extra }) => h('li', { class: e.type === 'admin.login_failed' ? 'alerte' : '' }, icon(ico, 17), h('span', null, sentence, extra && h('small', null, extra)), h('time', null, fmtDateTime(e.at)))),
      !items.length && h('li', { class: 'vide' }, 'Aucun événement ici.'));
  }
  draw();
  loadInsights().catch((err) => toast(err.message, 'error'));
  return (what) => { if (what === 'insights') draw(); };
}

/* ---------------- Sécurité et sauvegarde ---------------- */
export function security(page) {
  const { config } = data.stats;
  const info = h('dl', { class: 'faits' });
  const code = h('input', { type: 'password', autocomplete: 'new-password', minlength: 8, maxlength: 128, required: true, 'aria-label': 'Nouveau code commun', placeholder: '8 caractères au minimum' });
  const danger = (label, title, text, path, done) => h('button', { type: 'button', class: 'btn danger', onclick: async () => { if (await confirmBox({ title, text, ok: label })) act(path, {}, done); } }, label);
  const fact = (name, value) => h('div', null, h('dt', null, name), h('dd', null, value));
  const drawInfo = () => {
    const i = data.insights;
    fill(info, fact('Clé Standard', config.standardKeyPresent ? 'Présente' : 'Absente'), fact('Clé Pro', config.proKeyPresent ? (config.proKeyFormat === 'unexpected' ? 'Présente, format inattendu' : 'Présente') : 'Absente'), fact('Clé Max', config.maxKeyPresent ? 'Présente' : 'Absente'),
      i && fact('Version', i.version), i && fact('En marche depuis', i.uptime < 3600 ? Math.max(1, Math.round(i.uptime / 60)) + ' min' : i.uptime < 172800 ? Math.round(i.uptime / 3600) + ' h' : plural(Math.round(i.uptime / 86400), 'jour')), i && fact('Mémoire utilisée', fmtBytes(i.memory)));
  };
  fill(page, h('header', { class: 'page-tete' }, h('h1', null, 'Sécurité et sauvegarde')),
    h('section', { class: 'bloc vertical' }, h('h2', null, 'Serveur'), info),
    h('section', { class: 'bloc vertical' }, h('h2', null, 'Sauvegarde'), h('p', { class: 'doux' }, 'Contient les invités, réglages, statistiques et le journal. Ni clé, ni mot de passe, ni conversation ; les codes y sont chiffrés à sens unique. Garde une copie avant chaque redéploiement si le disque d’Altare n’est pas permanent.'),
      h('div', { class: 'rangee' }, h('button', { type: 'button', class: 'btn primaire', onclick: async () => {
        try { const backup = await json('/api/admin/export'); download(JSON.stringify(backup, null, 2), 'cartel-ai-sauvegarde-' + backup.exportedAt.slice(0, 10) + '.json', 'application/json'); } catch (err) { toast(err.message, 'error'); }
      } }, icon('download', 16), 'Télécharger une sauvegarde'), h('button', { type: 'button', class: 'btn', onclick: async () => {
        const [file] = await pickFiles({ accept: '.json', multiple: false });
        if (!file) return;
        let backup;
        try { backup = JSON.parse(await file.text()); } catch { toast('Ce fichier est illisible.', 'error'); return; }
        if (await confirmBox({ title: 'Restaurer cette sauvegarde ?', text: 'Les invités, réglages et statistiques actuels seront remplacés par ceux du ' + (backup.exportedAt ? fmtDateTime(Date.parse(backup.exportedAt)) : 'fichier') + '. Les invités absents du fichier seront déconnectés.', ok: 'Restaurer' })) act('/api/admin/import', backup, 'Sauvegarde restaurée.');
      } }, icon('upload', 16), 'Restaurer'))),
    h('form', { class: 'bloc vertical', onsubmit: async (event) => { event.preventDefault(); if (await act('/api/admin/guest-code', { code: code.value }, 'Code commun changé.')) code.value = ''; } }, h('h2', null, 'Code commun'), h('p', { class: 'doux' }, 'L’ancien code ne permettra plus de se connecter. Les personnes déjà connectées le restent.'), h('div', { class: 'rangee' }, h('span', { class: 'grandit' }, code), h('button', { type: 'submit', class: 'btn primaire' }, 'Changer le code'))),
    h('section', { class: 'bloc vertical' }, h('h2', null, 'Actions sensibles'), h('div', { class: 'rangee' },
      danger('Déconnecter les autres appareils', 'Déconnecter les autres appareils ?', 'Toutes les sessions du dashboard sont fermées, sauf celle-ci.', '/api/admin/sessions/revoke', 'Autres appareils déconnectés.'),
      danger('Remettre le jour à zéro', 'Remettre les compteurs du jour à zéro ?', 'Chaque invité retrouve sa limite quotidienne complète. Son quota total ne change pas.', '/api/admin/usage/reset', 'Compteurs du jour remis à zéro.'),
      danger('Révoquer tous les invités', 'Révoquer tous les invités ?', 'Toutes les sessions sont coupées tout de suite. Tu pourras rétablir chaque personne.', '/api/admin/guests/revoke-all', 'Tous les invités sont révoqués.'))));
  drawInfo();
  loadInsights().catch(() => {});
  return (what) => { if (what === 'insights') drawInfo(); };
}
