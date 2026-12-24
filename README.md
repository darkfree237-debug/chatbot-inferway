# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français utilisant l'API **Inferway** comme fournisseur (`https://api.inferway.ai/v1`, compatible OpenAI),
avec sélection entre tous les modèles IA disponibles avec **ta propre clé API**.
Interface sombre fidèle à la maquette approuvée (fond noir charbon, accent rouge corail) :
colonne conversations groupées par date, chat central, **chat latéral** fonctionnel qui répond
avec le contexte de la conversation principale sans polluer son historique, streaming mot à mot,
historique local, export Markdown.

## Sécurité de la clé API

- La clé est saisie dans l'app (champ masqué, bouton tester, bouton supprimer).
- Elle est stockée **uniquement dans le navigateur** (`localStorage`) et envoyée
  **uniquement à `api.inferway.ai`**, directement par le navigateur.
- Le serveur Node ne sert que les fichiers statiques : aucun proxy, la clé ne transite
  jamais par ce serveur, n'y est jamais journalisée, et n'est jamais codée en dur.
- Pense à ressaisir ta clé sur chaque appareil/navigateur.

## Fonctionnalités

- Sélecteur de modèles rempli en direct depuis `GET /v1/models` avec ta clé,
  repli sur la liste vérifiée des 28 modèles du catalogue Inferway.
  Recherche, filtres famille / vision / raisonnement / gratuit, prix et contexte affichés,
  avertissement sur les modèles payants (solde requis).
- Modèle par défaut : `qwen/qwen4-35b-a3b-uncensored` (quota gratuit 1,5 M tokens/jour,
  comme `qwen/qwen4-35b-a3b`). Les autres modèles demandent un solde Inferway.
- Conversations multiples sauvegardées localement, groupées Aujourd'hui / Cette semaine :
  renommer, supprimer, exporter (menu trois points), recherche, raccourci Ctrl+N,
  changement de modèle en cours de conversation avec indicateur discret et badges
  modèle / tokens / coût sous chaque réponse.
- Chat latéral indépendant : modèle et effort propres (Ultra par défaut), réponses basées
  sur le contexte de la conversation principale, historique latéral séparé par conversation.
- Barre de saisie façon maquette : badge Accès complet, sélecteur de modèle avec mention
  gratuit ou prix, sélecteur d'effort (Élevé par défaut), dictée vocale si le navigateur la supporte.
- Streaming SSE mot à mot avec bouton arrêter, raisonnement repliable (`reasoning_content`),
  Markdown avec code coloré et boutons copier, régénérer, modifier et renvoyer.
- Prompt système et réglages par conversation : température, max tokens, effort de raisonnement.
- Envoi d'images pour les modèles vision, tokens et coût estimé par réponse et par session.
- Erreurs claires en français (401 clé invalide, 402 solde insuffisant, 429 limite,
  5xx modèle indisponible) avec réessayer et backoff automatique sur 429/5xx.
- Responsive mobile et desktop, accessibilité clavier, mouvement réduit respecté.
- En-têtes de sécurité côté serveur, CSP limitée aux appels vers `api.inferway.ai`.

## Lancer en local

Prérequis : Node.js ≥ 20. Zéro dépendance npm.

```bash
npm start
# puis ouvrir http://localhost:3000
```

Le serveur écoute `0.0.0.0:$PORT` (`PORT` vaut 3000 par défaut en local).

## Déployer sur Altare

Altare App Hosting déploie depuis GitHub. Cartel AI est en ligne sur
`chatbot-inferway.go.altare.global` depuis le dépôt `darkfree237-debug/chatbot-inferway`
(auto-déploiement à chaque push sur `main`) ; procédure de création d'une app :

1. Pousse ce dossier dans un dépôt GitHub (fichiers à la racine du dépôt).
2. Sur [console.altare.gg](https://console.altare.gg) → **Apps** → **Create app** →
   source **GitHub** → choisis le dépôt et la branche `main`.
3. Runtime **Node.js**, commande de démarrage **`npm start`**
   (aucune commande d'installation nécessaire : zéro dépendance).
4. Choisis une région et des ressources modestes (l'app ne sert que du statique :
   256 MiB / 25 % CPU / 512 MiB suffisent largement si la région a de la capacité).
5. Crée l'app : Altare fournit une URL HTTPS `*.go.altare.global` et redéploie
   automatiquement à chaque push sur `main`.
6. Aucune variable d'environnement n'est requise : pas de secret côté serveur.

### Limite Always Free : une seule app slot

Le compte Altare **Always Free** ne donne qu'**une seule app slot**. Le 2026-12-24,
Dark a choisi de remplacer CARIMO EMPIRE Pro par ce chatbot : l'app Altare CARIMO a été
supprimée (son dépôt GitHub reste intact) et Cartel AI occupe le slot. Héberger une
deuxième app demanderait un plan avec plus de slots ou un autre hébergeur.

## Structure

```
server.js          Serveur statique Node natif (0.0.0.0:$PORT, en-têtes de sécurité, CSP)
public/index.html  Interface
public/styles.css  Interface sombre Cartel AI (maquette), motion, responsive
public/app.js      Logique : modèles, clé locale, streaming SSE, Markdown, historique
package.json       npm start → node server.js
```

## Limites connues

- L'historique et la clé vivent dans le navigateur : changer d'appareil = repartir à vide
  (exporte tes conversations en Markdown pour les conserver).
- Les prix affichés sont ceux du catalogue Inferway vérifié le 2026-12-24 ; le coût par
  réponse est une estimation à partir des tokens renvoyés par l'API.
- Le quota gratuit et les prix peuvent évoluer côté Inferway.
