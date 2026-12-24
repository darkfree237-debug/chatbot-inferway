# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français, **deux fournisseurs dans la même app** :
**Inferway** (`https://api.inferway.ai/v1`) et **Rev9** (`https://api.rev9.top/v1`),
tous deux compatibles OpenAI, avec **tes propres clés API**, une par fournisseur.
Même serveur, même slot Altare, même interface sombre fidèle à la maquette approuvée :
colonne conversations groupées par date, chat central, **chat latéral** fonctionnel avec
fournisseur et modèle indépendants, streaming, historique local, export Markdown.

## Sécurité des clés API

- Une clé par fournisseur, saisie dans l'app (champ masqué, tester, supprimer).
- Chaque clé est stockée **uniquement dans le navigateur** (`localStorage`, clés séparées
  Inferway / Rev9) et envoyée **uniquement à son fournisseur**, par le navigateur.
- Le serveur Node ne sert que les fichiers statiques : aucun proxy, aucune clé ne transite
  par ce serveur, aucune variable d'environnement secrète.
- CSP : `connect-src 'self' https://api.inferway.ai https://api.rev9.top`, rien d'autre.
- Pense à ressaisir tes clés sur chaque appareil/navigateur.

## Fournisseurs et modèles

- **Choix du fournisseur** dans la barre de saisie (chat principal et chat latéral
  indépendants), et onglets Inferway / Rev9 dans le sélecteur de modèles.
  Chaque conversation indique son fournisseur et son modèle ; changer de fournisseur
  ou de modèle en cours de conversation laisse un indicateur discret dans le fil.
- **Inferway** : sélecteur rempli en direct depuis `GET /v1/models`, repli sur la liste
  vérifiée des 28 modèles. Modèle par défaut `qwen/qwen4-35b-a3b-uncensored`
  (quota gratuit 1,5 M tokens/jour, comme `qwen/qwen4-35b-a3b`) ; les autres modèles
  demandent un solde Inferway, prix affichés.
- **Rev9** : aucun catalogue inventé. Sans clé, état vide honnête ; avec ta clé, modèles
  lus en direct depuis `GET /v1/models`. Prix, contexte et capacités (vision,
  raisonnement, gratuit) affichés seulement si l'API les retourne réellement ;
  coût par réponse calculé seulement si des prix explicites par million de tokens
  sont fournis.
- Recherche, filtre par famille, filtres gratuit / vision / raisonnement seulement
  quand les données du fournisseur les contiennent.

## Fonctionnalités

- Conversations multiples locales, groupées Aujourd'hui / Cette semaine : renommer,
  supprimer, exporter Markdown, recherche, Ctrl+N, badges fournisseur · modèle /
  tokens / coût sous chaque réponse.
- Chat latéral indépendant : fournisseur, modèle et effort propres (Ultra par défaut),
  contexte de la conversation principale, historique latéral séparé par conversation.
- Streaming SSE avec bouton arrêter, repli non-streaming si la réponse est du JSON,
  raisonnement repliable si le modèle le fournit, Markdown avec code coloré et copier,
  régénérer, modifier et renvoyer.
- Prompt système et réglages par conversation, images jointes, dictée vocale si le
  navigateur la supporte.
- Erreurs françaises par fournisseur (401, 402, 403, 404, 429, 5xx, réseau/CORS)
  avec réessayer et backoff ; si un fournisseur refuse les paramètres optionnels
  (400), un retry automatique les retire.
- Responsive, clavier, mouvement réduit respecté. CSS intégral inline dans
  `public/index.html` (un seul fichier porte le rendu), JS versionné, anti-cache.

## Lancer en local

Node.js ≥ 20, zéro dépendance npm.

```bash
npm start
# puis ouvrir http://localhost:3000
```

Serveur `0.0.0.0:$PORT` (3000 par défaut), `GET /api/health` →
`{"ok":true,"app":"cartel-ai"}`.

## Déployer sur Altare

Cartel AI est en ligne sur `chatbot-inferway.go.altare.global` depuis le dépôt
`darkfree237-debug/chatbot-inferway` (auto-déploiement à chaque push sur `main`,
ressources 1 GiB / 50 % CPU / 2 GiB, Amsterdam). Aucune variable d'environnement
requise. Le compte Always Free n'a qu'**une seule app slot**, occupée par Cartel AI :
l'intégration Rev9 dans la même app évite tout second slot.

## Structure

```
server.js          Serveur statique Node natif, en-têtes de sécurité, CSP deux fournisseurs
public/index.html  Interface complète, CSS intégral inline, meta v6
public/app.js      Logique deux fournisseurs, clés locales, streaming, historique
package.json       npm start → node server.js
```

## Limites et inconnues

- Historique et clés dans le navigateur : changer d'appareil = repartir à vide
  (export Markdown pour conserver les conversations).
- Prix Inferway vérifiés le 2026-12-24 ; coût estimé depuis les tokens renvoyés.
- Rev9 : vérifié seulement la base API et le 401 sans clé au format OpenAI.
  Catalogue réel du compte, prix, contextes, capacités, streaming effectif,
  erreurs exactes, limites et CORS restent à confirmer avec la vraie clé dans l'app.
