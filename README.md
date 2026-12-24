# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français, avec **deux accès
configurables dans la même app** : **Cartel Standard** et **Cartel Pro**.
Chaque accès utilise ta propre clé API. Même serveur, même slot Altare, même
interface sombre fidèle à la maquette approuvée : colonne conversations
groupées par date, chat central, **chat latéral** fonctionnel avec accès et
modèle indépendants, streaming, historique local, export Markdown.

## Sécurité des clés API

- Une clé par accès, saisie dans l'app (champ masqué, tester, supprimer).
- Chaque clé est stockée **uniquement dans le navigateur** (`localStorage`,
  clés séparées Cartel Standard / Cartel Pro).
- **Cartel Standard** est appelé directement depuis le navigateur, qui
  autorise CORS : la clé ne transite pas par ce serveur.
- **Cartel Pro** n'autorise pas les appels navigateur (CORS absent, appels
  serveur demandés par sa documentation) : l'app passe par un **proxy même
  origine strictement limité** (`POST /api/proxy/models`,
  `POST /api/proxy/chat`), relais uniquement vers les deux endpoints fixes du
  service, même origine vérifiée, corps limité à 2 Mo, 120 requêtes/minute
  par IP, timeouts, aucune redirection suivie, en-têtes nettoyés. La clé
  transite en mémoire le temps de la requête : **jamais stockée, jamais
  journalisée, jamais renvoyée dans une erreur, jamais écrite sur disque**.
- Aucune variable d'environnement secrète. La CSP limite les appels directs
  du navigateur au premier service, en plus de l'origine de l'app.
- Pense à ressaisir tes clés sur chaque appareil/navigateur.

## Accès et modèles

- **Choix de l'accès** dans la barre de saisie (chat principal et chat latéral
  indépendants), et onglets Cartel Standard / Cartel Pro dans le sélecteur de
  modèles. Chaque conversation indique son accès et son modèle ; changer
  d'accès ou de modèle en cours de conversation laisse un indicateur discret
  dans le fil.
- **Cartel Standard** : sélecteur rempli en direct depuis le service, repli sur
  la liste vérifiée des 28 modèles. Modèle par défaut
  `qwen/qwen4-35b-a3b-uncensored` (quota gratuit 1,5 M tokens/jour, comme
  `qwen/qwen4-35b-a3b`) ; les autres modèles demandent un solde, prix affichés.
- **Cartel Pro** : aucun catalogue inventé. Sans clé, état vide honnête ; avec
  ta clé, modèles lus en direct depuis le service. Prix, contexte et capacités
  (vision, raisonnement, gratuit) affichés seulement s'ils sont réellement
  retournés ; coût par réponse calculé seulement si des prix explicites par
  million de tokens sont fournis.
- Recherche, filtre par famille, filtres gratuit / vision / raisonnement
  seulement quand les données retournées les contiennent.

## Fonctionnalités

- Conversations multiples locales, groupées Aujourd'hui / Cette semaine :
  renommer, supprimer, exporter Markdown, recherche, Ctrl+N, badges accès ·
  modèle / tokens / coût sous chaque réponse.
- Chat latéral indépendant : accès, modèle et effort propres (Ultra par
  défaut), contexte de la conversation principale, historique latéral séparé
  par conversation.
- Streaming SSE avec bouton arrêter, repli non-streaming si la réponse est du
  JSON, raisonnement repliable si le modèle le fournit, Markdown avec code
  coloré et copier, régénérer, modifier et renvoyer.
- Prompt système et réglages par conversation, images jointes, dictée vocale
  si le navigateur la supporte.
- Erreurs françaises sans nom de service (401, 402, 403, 404, 429, 5xx,
  réseau/CORS) avec réessayer et backoff ; si un service refuse les paramètres
  optionnels (400), un retry automatique les retire.
- Responsive, clavier, mouvement réduit respecté. CSS intégral inline dans
  `public/index.html` (un seul fichier porte le rendu), JS versionné,
  anti-cache.

## Lancer en local

Node.js ≥ 20, zéro dépendance npm.

```bash
npm start
# puis ouvrir http://localhost:3000
```

Serveur `0.0.0.0:$PORT` (3000 par défaut), `GET /api/health` →
`{"ok":true,"app":"cartel-ai"}`.

## Déployer sur Altare

L'app est déployée depuis son dépôt GitHub, avec auto-déploiement à chaque
push sur `main` (ressources 1 GiB / 50 % CPU / 2 GiB, Amsterdam). Aucune
variable d'environnement requise. Le compte Always Free n'a qu'**une seule app
slot**, occupée par Cartel AI : les deux accès vivent donc dans la même app.

## Structure

```
server.js          Serveur Node natif, statique + proxy Cartel Pro limité, CSP
public/index.html  Interface complète, CSS intégral inline, meta v8
public/app.js      Logique deux accès, clés locales, streaming, historique
package.json       npm start → node server.js
```

## Limites et inconnues

- Historique et clés dans le navigateur : changer d'appareil = repartir à vide
  (export Markdown pour conserver les conversations).
- Prix Cartel Standard vérifiés le 2026-12-24 ; coût estimé depuis les tokens
  renvoyés.
- Cartel Pro : documentation officielle lue (base OpenAI, clé `mgw_`,
  modèles exacts activés par clé sinon 403, 120 req/min, corps 2 Mo, 256
  messages max, aucun modèle par défaut, appels serveur demandés, CORS
  absent vérifié par test sans clé). Catalogue réel du compte, prix,
  contextes, capacités et streaming effectif restent à confirmer avec la
  vraie clé dans l'app, via le proxy.
