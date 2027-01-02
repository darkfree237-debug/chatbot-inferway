# Cartel AI 3.0

Chat multi-modèles en français, avec trois surfaces dans la même application :

| Adresse | Pour qui | Accès |
|---|---|---|
| `/` | Toi | Tes clés dans le navigateur, ou celles du serveur si tu es connecté au dashboard |
| `/invite` | Tes invités | Un code personnel à usage unique, ou le code commun |
| `/admin` | Toi | Mot de passe administrateur |

Node.js 20 ou plus, **aucune dépendance à installer**. Aucun nom de fournisseur n'apparaît dans ce qui est envoyé au navigateur.

## Démarrer

```bash
npm start     # http://localhost:3000
npm test      # 28 tests, avec un faux service local
```

## Variables à saisir dans Altare

Saisis-les toi-même dans Altare, jamais dans le code, GitHub ou un chat. **Elles n'ont pas changé depuis la v19.**

| Variable | Obligatoire | Rôle |
|---|:---:|---|
| `CARTEL_ADMIN_PASSWORD` | oui | Mot de passe de `/admin` |
| `CARTEL_SESSION_SECRET` | oui | Signature des sessions, 32 caractères aléatoires au minimum |
| `CARTEL_GUEST_CODE` | oui | Code commun de départ. Ensuite, il se change dans le dashboard |
| `CARTEL_STANDARD_API_KEY` | oui | Clé Cartel Standard |
| `CARTEL_PRO_API_KEY` | non | Clé Cartel Pro |
| `CARTEL_MAX_API_KEY` | non | Clé Cartel Max |
| `CARTEL_DATA_DIR` | non | Dossier des données, `./data` par défaut. À placer sur un disque permanent |
| `CARTEL_MAX_FREE_UNTIL` | non | Nouvelle. Fin de la période gratuite de Cartel Max, `2027-01-01` par défaut |
| `CARTEL_PREVIEW_CDN` | non | Nouvelle. `1` autorise les pages générées à charger Tailwind, Chart.js, etc. depuis deux CDN publics |

Sans les quatre variables obligatoires, le mode invité et le dashboard restent fermés ; `/` fonctionne.

## Passer de la v19 à la v20

1. Dans le dashboard v19, note tes réglages ; le fichier de données est repris tel quel.
2. Remplace tout le contenu du dépôt par ce dossier, puis pousse sur `main`.
3. Au premier démarrage, le serveur copie l'ancien fichier sous `cartel-admin.avant-v20.json`, puis le met à jour. Invités, codes, quotas et sessions sont conservés.
4. Dans chaque navigateur, les conversations existantes sont reprises automatiquement. L'ancienne copie reste en place.

Retour arrière possible : remets l'ancien code. Les données v20 restent lisibles par la v19, sans les nouveautés (notes, historique, recharges…).

Le fichier de données doit survivre aux redéploiements. Si le disque d'Altare n'est pas permanent, télécharge une sauvegarde avant chaque déploiement (Sécurité, puis Sauvegarde).

## Chat

- **Fichiers créés par le modèle** : page interactive, dessin, document et tableau s'ouvrent dans un volet avec aperçu, code et versions. Export Word, Excel, PDF, PNG, HTML, Markdown, CSV.
- **Pièces jointes** : images, PDF, Word, Excel, PowerPoint, code, ZIP. Le texte est extrait dans le navigateur. Limites : 3 images et 90 000 caractères de texte par message. Un PDF scanné n'a pas de texte : joins une image de la page.
- **Versions** : modifier un message ou refaire une réponse garde l'ancienne version, avec des flèches pour passer de l'une à l'autre.
- **Espaces** : conversations réunies avec des consignes et des documents communs.
- **Mémoire, préférences, styles, raccourcis `/`**, recherche dans tout l'historique (`Ctrl+K`), chat parallèle, conversation temporaire, dictée, lecture à voix haute, thème sombre ou clair.
- **Images** : 1 image par demande, 4 000 caractères. Cartel Max n'en propose pas encore.
- **Projets ZIP** : création, ou modification d'un ZIP joint. 80 fichiers, 512 Ko par fichier, 4 Mo au total. Chemins et types contrôlés par le serveur, aucun code exécuté.

### Classement des modèles

Chaque modèle affiche ce qu'il sait faire : lire des images, lire des fichiers, créer des fichiers et des ZIP, créer des images, coder, réfléchir, répondre vite. Activer « Image » ou « Projet ZIP » choisit un modèle capable.

Le classement vient d'abord de ce que le service annonce, puis de la taille de mémoire et du nom du modèle. Il se règle dans `classifyModel`, fichier `src/catalog.js`.

## Dashboard

- **Accueil** : demandes de messages à traiter, présence, activité sur 7, 30 ou 90 jours, invités et modèles les plus actifs, état des accès.
- **Invités** : tableau, recherche, filtres, actions groupées, export CSV, invitations à l'unité ou par lot avec lien prêt à envoyer. Par personne : messages, limite par jour, recharge automatique, date de fin, Cartel Pro, groupes, note privée.
- **Modèles** : ouverture de chaque accès, choix des modèles par interrupteur, test réel d'un modèle. Un test consomme quelques tokens.
- **Réglages** : ouverture, limites, annonce, phrase d'accueil, consigne suivie pour tous les invités.
- **Journal** : 600 derniers événements.
- **Sécurité** : sauvegarde et restauration, code commun, déconnexion des autres appareils, révocation générale.

Un message, une image ou un projet compte pour 1 message. Un échec est remboursé.

La longueur des réponses invité est de 2 048 tokens par défaut. C'est court pour une page ou un document complet : monte-la à 8 000 ou plus dans les réglages si ton budget le permet.

## Sécurité

- Les clés du serveur viennent des variables d'environnement et ne sont jamais renvoyées, journalisées ni écrites.
- Le contenu des conversations n'est jamais enregistré sur le serveur. Le journal garde l'adresse IP des connexions au dashboard.
- Le navigateur ne parle qu'à cette origine, et aucun script extérieur n'est accepté.
- Les pages générées s'affichent dans un espace isolé, sans accès aux clés, aux cookies, aux conversations ni au réseau.
- Codes et sessions sont stockés sous forme d'empreintes. Limites de tentatives par adresse, et pour toutes les adresses réunies.
- Les modifications exigent la même origine.

## Structure

```text
server.js              Point d'entrée
src/
  app.js               Aiguillage des requêtes
  config.js            Variables, en-têtes de sécurité
  http.js              Réponses, lecture du corps, contrôle d'origine
  catalog.js           Modèles, identifiants publics, classement
  upstream.js          Appels aux services, erreurs neutres
  images.js            Génération d'images
  projects.js          Projets ZIP
  settings.js          Validation des réglages
  store.js             Données, migrations, historique, journal
  guests.js            Invités, codes, pseudos
  quota.js             Limites, réservation, remboursement
  access.js            Ce que chaque invité peut voir
  events.js            Temps réel
  session.js           Connexions et cookies
  routes/              owner, guest, admin, static
public/
  index.html admin.html apercu.html
  css/                 base (identité), chat, admin
  js/core/             Outils communs
  js/chat/             Interface de chat
  js/admin/            Dashboard
  marque/              Logo et icônes
  vendor/              Bibliothèques embarquées et licences
test/                  Tests
```

Les fichiers de `public/` sont lus au démarrage : redémarre le serveur après une modification. Leur adresse change à chaque version, donc aucun ancien fichier ne reste en cache.

## Limites connues

- Les conversations vivent dans un seul navigateur. Pour changer d'appareil : Réglages, Données, Exporter puis Importer.
- Pas de recherche sur le web : aucun service de recherche n'est branché.
- Les prix affichés sont indicatifs, seule la facture du service fait foi.
- Les tests utilisent un faux service. Vérifie avec tes vraies clés après le déploiement.
- La journée de comptage suit le fuseau `Africa/Douala`.

## Licences

Voir `public/vendor/LICENCES.md`. Les logos de modèles restent la propriété de leurs détenteurs et servent uniquement à les identifier.
