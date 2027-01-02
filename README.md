# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français avec trois surfaces, dans
la même app et le même slot Altare :

- **Mode propriétaire** (`/`) : interface sombre approuvée, trois accès
  **Cartel Standard**, **Cartel Pro** et **Cartel Max** (105 modèles),
  clés saisies dans le navigateur,
  conversations locales, chat latéral indépendant, streaming et export
  Markdown. Ce mode est inchangé.
- **Mode invité** (`/invite`) : chaque ami peut recevoir une invitation
  personnelle nommée, avec un nombre de messages et un code aléatoire utilisable une
  seule fois, sans inscription, sans e-mail et sans mot de passe. Ils ne voient ni les
  clés API, ni les réglages propriétaire, ni ta session, ni tes
  conversations. Leurs conversations restent dans leur navigateur, dans un
  espace local séparé.
- **Dashboard admin** (`/admin`) : connexion par mot de passe, statistiques
  temps réel, gestion des invités et des limites.

Aucun nom de fournisseur n’apparaît nulle part dans ce qui est servi au
navigateur : ni dans l’interface, ni dans le code public, ni dans les
réponses du serveur. Le navigateur ne parle qu’à cette origine (v17).

## Variables d’environnement Altare à saisir

Saisis ces variables **toi-même dans Altare**. Ne les mets jamais dans GitHub,
dans le code ou dans un chat.

| Variable | Obligatoire | Rôle |
|---|---:|---|
| `CARTEL_ADMIN_PASSWORD` | Oui | Mot de passe du dashboard `/admin`. Choisis un mot de passe fort et unique. |
| `CARTEL_SESSION_SECRET` | Oui | Secret de signature des cookies admin et invité. Au moins 32 caractères aléatoires ; plus long est préférable. |
| `CARTEL_GUEST_CODE` | Oui | Code invité initial, utilisé seulement à la première initialisation. Choisis un code long, par exemple 12 caractères ou plus. |
| `CARTEL_STANDARD_API_KEY` | Oui | Clé Cartel Standard utilisée côté serveur pour les invités. |
| `CARTEL_PRO_API_KEY` | Non | Clé Cartel Pro côté serveur, requise pour Pro invité. À saisir toi-même dans Altare, jamais en chat. |
| `CARTEL_MAX_API_KEY` | Non | Clé Cartel Max côté serveur, seulement si tu autorises aussi l’accès Max aux invités. À saisir toi-même dans Altare, jamais en chat. |
| `CARTEL_DATA_DIR` | Non | Dossier des données admin. Par défaut `./data`. À pointer vers un disque persistant si Altare en fournit un. |

Si le mot de passe admin, le secret de session, le code invité initial ou la
clé Standard manque, **le mode invité et le dashboard restent fermés** et le
mode propriétaire continue de fonctionner comme avant.

Après la première initialisation, le code commun hérité est stocké sous forme
hashée (scrypt) dans le fichier de données. Changer ensuite
`CARTEL_GUEST_CODE` dans Altare ne remplace donc pas le code actif : utilise
le dashboard pour le changer ou le désactiver. De même, changer `CARTEL_SESSION_SECRET` invalide les cookies admin
et invité existants.

## Liens à utiliser

- Propriétaire : `/`
- Amis invités : **`/invite`** + code d’accès, à transmettre séparément si
  possible.
- Administration : **`/admin`** — ne partage jamais ce lien avec le mot de
  passe admin.

## Invités et messages

Dans `/admin`, crée un invité avec son **nom** et son **nombre de messages**
(100 par défaut). Le serveur génère un code à usage unique, affiché une
seule fois. Seul son hash est conservé.

- **Pseudo unique (v19)** : à sa première connexion, chaque invité, nommé
  ou code commun, choisit un pseudo unique de 3 à 24 caractères (lettres,
  chiffres, point, tiret ou underscore). L’unicité ignore la casse et les
  accents ; si le pseudo est pris, des idées libres sont proposées. Le
  pseudo s’affiche dans son espace, avec ses initiales, et dans le
  dashboard pour le reconnaître facilement. Premier choix libre, puis
  changement volontaire une fois tous les 30 jours ; l’administrateur peut
  renommer ou réinitialiser à tout moment, l’historique reste visible.
  Anciens invités : le nom devient pseudo s’il est unique, sinon le choix
  est demandé à la prochaine connexion, sans perte de session, de messages
  ni de conversations. Aucun message, image ou projet ZIP n’est possible
  avant le choix du pseudo, et aucun message n’est consommé par ce refus.

- L’invité voit ses messages restants dans la barre latérale et en haut de
  l’écran. La jauge montre la part restante et se met à jour tout de suite
  après chaque message et après chaque changement dans le dashboard.
- Chaque réponse acceptée compte pour 1 message, dans le chat principal
  comme dans le chat latéral. Si le service refuse la demande, le message
  n’est pas compté. Une génération d’image réussie compte aussi pour
  1 message ; un échec est remboursé. Un projet ZIP créé ou modifié
  compte aussi pour 1 message, réparation de format comprise ; un échec
  est remboursé.
- Quand il ne reste plus de messages, l’envoi est refusé avec un message
  simple. Ajoute des messages dans le dashboard pour débloquer l’invité.
- Tu peux modifier le nombre de messages, ajouter +10, +50 ou +100,
  réinitialiser les messages utilisés, déconnecter, révoquer, rétablir ou
  supprimer chaque invité.
- Les modèles invités sont séparés en **Cartel Standard**, **Cartel Pro** et
  **Cartel Max**, comme dans l’interface principale. Un accès sans modèle
  autorisé ou non autorisé n’est pas affiché. Standard et Max autorisés
  restent affichés avec leurs modèles. **Pro v16 est différent : accès par personne.**
  Coche « Autoriser Cartel Pro » à la création ou dans l’édition d’un
  invité nommé ; seules ces personnes voient l’onglet Pro et peuvent
  envoyer un message Pro, le serveur l’impose. Le code commun n’a jamais
  Pro. Tous les modèles Pro sont automatiques, sans liste manuelle.
  Correction v17.1 : une personne autorisée Pro voit **toujours** son
  onglet Pro, prêt avec ses modèles ou avec le message simple
  « Cartel Pro est temporairement indisponible » si Cartel Pro est
  incomplet ou indisponible — jamais une
  disparition silencieuse, et aucun modèle inventé. Les modèles sont
  relus pour les sessions existantes, sans reconnexion. Création et édition de l’autorisation sont
  relues depuis le fichier de données après écriture. Le dashboard
  signale la cause précise et le code d’erreur. La bascule
  d’autorisation est reflétée dans la session invité sans reconnexion,
  retrait compris. Migration : tous les invités existants démarrent
  sans Pro.
- Migration v15 : un ancien quota en tokens est converti à raison de
  1 message pour 1 000 tokens, arrondi au supérieur. Exemple :
  100 000 tokens deviennent 100 messages. L’usage reprend le plus grand
  entre les messages déjà envoyés et l’ancien usage converti. Sans ancien
  quota valide, l’invité reçoit 100 messages. Les invités entrés avec le
  code commun reçoivent aussi 100 messages par défaut, modifiables dans le
  dashboard.
- Les limites de messages par jour et de réponses en même temps continuent
  de s’appliquer.

Le code commun peut être désactivé dans le dashboard. Les nouvelles
connexions avec ce code sont alors bloquées, sans couper les sessions déjà
ouvertes.

La barre latérale gauche se replie et se rouvre sur desktop comme sur
mobile, avec état desktop mémorisé et raccourci `Ctrl+B` / `Cmd+B`. Le
bouton Copier des blocs de code copie la source exacte, retours à la ligne
et indentation compris, prête à coller dans VS Code.

## Limites invité par défaut

| Réglage | Défaut |
|---|---:|
| Accès invité | Activé |
| Appareils invités enregistrés maximum | 10 |
| Messages par invité et par jour | 30 |
| Messages invités globaux par jour | 200 |
| Longueur maximale des réponses | 2 048 |
| Générations simultanées | 1 par invité, 3 au total |
| Durée de session invité | 30 jours |
| Accès autorisé | Cartel Standard seulement |
| Modèle autorisé | modèle gratuit par défaut (identifiant public `cartel/qwen4-35b-a3b-uncensored`) |

Le chat principal et le chat latéral invités comptent chacun comme une
génération, et un même invité ne peut en lancer qu'une à la fois. La longueur maximale des réponses est forcée côté serveur, même si le
navigateur demande davantage. Un refus de l’amont rembourse le compteur.

Le maximum d’invités compte les invitations personnelles non révoquées
(en attente ou utilisées) et les appareils connectés par code commun.
Révoquer un invité libère une place ; la déconnexion ou l’expiration d’un
invité nommé ne libère pas sa place, car son invitation et ses messages restent
réservés.

## Dashboard admin

Le dashboard affiche en temps réel, via SSE avec repli en
interrogation toutes les 5 secondes et reconnexion automatique, sans
reconstruire la liste à chaque événement : les cartes sont mises à jour en
place, donc recherche, filtres, édition en cours et défilement ne sautent
plus. L’heure de dernière mise à jour est affichée.

- personnes en ligne maintenant (heartbeat invité toutes les ~15 secondes,
  en ligne si activité il y a moins de 45 secondes) ;
- générations invitées en cours ;
- places utilisées / maximum, révoqués conservés dans l'historique ;
- messages du jour et messages restants au total ;
- recherche pseudo ou nom sans accents et filtres : tous, actifs, en attente, en ligne, révoqués, Pro, pseudo à choisir ; tri par récent, pseudo, messages restants ou activité ;
- cartes invités animées : pseudo en premier, nom de repérage, historique des pseudos, état du code (en attente, utilisé, révoqué),
  messages utilisés/restants avec jauge animée, messages du jour et au total, première et dernière activité,
  état en ligne et génération en cours ;
- gestion complète par invité : modifier nom, pseudo, messages et autorisation Pro, réinitialiser le pseudo, ajouts rapides,
  réinitialiser les messages utilisés, régénérer le code, déconnecter, révoquer,
  rétablir, supprimer définitivement avec confirmation.

Tu peux y modifier immédiatement : activation/coupure de l’accès invité,
activation du code commun, nombre maximum de personnes/appareils, limites quotidiennes par invité et
globale, longueur des réponses, réponses en même temps, durée de session, accès
Standard/Pro/Max autorisés et modèles Standard/Max autorisés (un par
ligne, identifiants publics `cartel/…`, ou `*` pour les 105 modèles Max).
Pro est automatique, sans liste manuelle, pour les personnes autorisées.
Le bouton « Tester Cartel Pro » compte les modèles. Tu peux aussi changer le code
invité, révoquer tous les invités et réinitialiser l’usage du jour.

L’état de configuration n’affiche que des booléens : clés Standard, Pro et
Max présentes ou absentes. Aucune valeur secrète n’est renvoyée au
navigateur.

## Révocation et rotation

- **Un invité** : bouton « Révoquer » sur sa carte. Pour un invité nommé,
  session et code sont coupés, messages et historique restent visibles, puis
  « Rétablir » ou « Supprimer » depuis le filtre Révoqués.
- **Tout le monde** : « Révoquer tous les invités ». Sessions coupées et
  invitations personnelles marquées révoquées ; chaque invité peut ensuite
  être rétabli individuellement.
- **Code fuité** : change le code dans le dashboard, puis révoque tous les
  invités. Changer le code seul bloque les nouvelles connexions avec l’ancien
  code, mais ne coupe pas les sessions déjà ouvertes.
- **Couper les invités** : décoche « Accès invité activé » dans le dashboard ; les
  générations invitées sont coupées immédiatement.
- **Clé API compromise** : révoque/rotates la clé chez le service concerné,
  puis remplace la variable correspondante dans Altare et redéploie.
- **Mot de passe admin ou secret de session** : remplace la variable dans
  Altare. Changer le secret de session invalide aussi les sessions invitées.

## Sécurité

### Mode propriétaire

- Réglages : Cartel Standard, Cartel Pro et Cartel Max.
- Les trois accès passent par le proxy même origine strictement limité
  (`POST /api/proxy/models`, `POST /api/proxy/chat`,
  `POST /api/proxy/image`, `POST /api/proxy/project`, paramètre d’accès
  neutre `standard`, `pro` ou `max`) : endpoints amont fixes connus du seul
  serveur, même origine vérifiée, corps limité à 2 Mo,
  120 requêtes/minute par IP, validation des messages, timeouts, aucune
  redirection suivie, en-têtes et erreurs amont jamais relayés tels quels.
  La clé propriétaire transite en mémoire le temps de la requête, sans
  stockage ni journalisation.
- Le navigateur ne peut appeler que cette origine (CSP `connect-src 'self'`).
  Seuls quatre fichiers publics sont servis (`index.html`, `app.js`,
  `admin.html`, `admin.js`) ; aucun autre fichier, aucun listing.
- Anti-cache v15.1 : HTML, JS, santé, réponses invité/admin et flux SSE sont
  servis en `Cache-Control: no-store, no-cache, must-revalidate, max-age=0,
  proxy-revalidate`, avec `Pragma: no-cache`, `Expires: 0` et en-têtes CDN
  `no-store`. Le HTML envoie `Clear-Site-Data: "cache"` (cache HTTP seulement,
  conversations, clés et sessions conservées). Aucun service worker ; le
  client désinscrit tout ancien service worker, vide Cache Storage, appelle
  l’API en `cache: 'no-store'` et recharge une fois un onglet restauré dont
  la version diffère de celle servie, sauf brouillon ou génération en cours.
  Assets versionnés `?v=23`, meta `v19-pro-pseudo`, version 2.4.0.
- Les réponses invité sont minimisées : un invité ne voit que son nom, son
  quota, son usage et ses modèles autorisés en libellés neutres.
  `GET /api/health` ne renvoie que `ok`, `app` et `version`.

### Mode invité et admin

- Les clés serveur viennent uniquement des variables d’environnement.
- Le navigateur invité n’appelle que `/api/guest/*` sur la même origine ; le
  serveur valide session, accès, modèle, messages et taille, injecte la clé
  et conserve le streaming SSE.
- Sessions invité aléatoires stockéeshashées côté serveur ; cookies
  `HttpOnly`, `Secure`, `SameSite=Lax`, signés. Cookie admin distinct.
- Code invité hashé en scrypt, comparaisons à temps constant, limitation des
  tentatives de code et de login admin par IP.
- Mutations admin et invité protégées par contrôle même origine.
- Aucun endpoint amont arbitraire, aucun secret dans les réponses, les logs,
  le fichier de données ou les tests.
- Réglages, invités, hash du code et compteurs sont persistés dans
  `cartel-admin.json` sous `CARTEL_DATA_DIR` ou `./data`, avec écriture
  atomique. Le dossier `data/` est ignoré par Git.

## Persistance sur Altare : point à vérifier

Le fichier de données doit survivre aux redémarrages et redéploiements pour
conserver réglages, invités enregistrés, code changé depuis le dashboard et
compteurs. Si le disque de l’app Altare n’est pas persistant, ces données
peuvent repartir des valeurs par défaut et du code initial
`CARTEL_GUEST_CODE`, et les sessions invitées peuvent être invalidées.

Avant de diffuser le lien invité, vérifie donc la persistance réelle du
disque Altare ou pointe `CARTEL_DATA_DIR` vers le volume persistant fourni
par la plateforme, si elle en propose un. Ne suppose pas qu’un chemin précis
existe sans l’avoir confirmé dans ton compte.

## Accès et modèles propriétaire

- Choix de l’accès dans la barre de saisie, chat principal et chat latéral
  indépendants, onglets Standard / Pro / Max dans le sélecteur de modèles.
- **Cartel Standard** : modèle par défaut `cartel/qwen4-35b-a3b-uncensored`.
- **Cartel Pro (v19)** : tous les modèles de la clé sont
  repris automatiquement, sans liste codée en dur. Seuls les
  paramètres documentés sont envoyés : `model`, `messages`, `stream`,
  `temperature`, `max_tokens` valide et, en streaming,
  `stream_options.include_usage`. Aucun réglage d’effort ni `top_p`
  n’est envoyé, ils ne sont pas documentés. Les images en entrée sont
  acceptées. Si `max_tokens` est refusé en 400 avant génération, un seul
  réessai sans ce paramètre optionnel est fait, quota invité compté une
  seule fois. Les réessais automatiques concernent seulement les erreurs
  temporaires documentées. Le diagnostic admin affiche le nombre de
  modèles ou le code d’échec, sans clé ni contenu. Migration v19 : une
  ancienne clé Pro d’un autre format n’est pas réutilisée ; colle la
  nouvelle clé dans Réglages. Un ancien modèle Pro absent du nouveau
  liste n’est pas réutilisé en silence : choisis un nouveau modèle,
  l’historique reste conservé. Pour les invités, remplace la valeur de
  `CARTEL_PRO_API_KEY` dans Altare par la nouvelle clé, puis redéploie.
  Une clé gratuite limitée à un modèle texte ne donne accès qu’à ce
  modèle, dans la limite quotidienne documentée du compte ; les autres
  modèles sont refusés simplement.
- **Cartel Max** : 105 modèles gratuits pendant la période de lancement,
  jusqu’au 1er janvier 2027, facturation ensuite et limites gratuites non
  publiées. Modèle par défaut
  `cartel/glm-5.3-flash`. Pour les invités, saisis `CARTEL_MAX_API_KEY`
  dans Altare puis autorise Cartel Max et ses modèles dans le dashboard.
- Les identifiants de modèles affichés sont des identifiants publics neutres
  (`cartel/…`) ; la correspondance avec les identifiants réels reste côté
  serveur. Les conversations existantes sont migrées automatiquement dans
  le navigateur, clés et historique conservés.
- Propriétaire : recherche, filtres par famille, gratuit, vision,
  raisonnement, Image et Fichiers. Invité : recherche, gratuit, vision, raisonnement,
  Image et Fichiers, sans nom ni filtre de famille ; le serveur ne renvoie pas la
  famille aux invités, seulement une clé de logo.
- **Logos de modèles (v17.1)** : chaque modèle affiche le logo officiel de
  sa famille dans le sélecteur, les barres de saisie principale et
  latérale, les badges de réponse et la génération d’image. Tracés
  intégrés localement dans le client, aucun appel externe, CSP inchangée.
  Sources : Simple Icons 16.35.0 (CC0 1.0) pour Claude, Anthropic,
  Google, Gemini, Meta, Qwen, DeepSeek, Mistral AI, Kimi, GLM, NVIDIA,
  Perplexity, MiniMax, Xiaomi, ByteDance et PaddlePaddle ; Font Awesome
  Free 7.3.1 par Fonticons, Inc. (CC BY 4.0) pour OpenAI et Microsoft.
  Les marques restent la propriété de leurs détenteurs respectifs, usage
  d’identification uniquement, sans affiliation ni approbation. Familles
  sans source sous licence compatible (xAI, Cohere, FLUX, IBM, Stability
  AI et petites familles des listes) : monogramme propre, jamais un
  faux logo officiel.

## Génération d’image (v17)

- Bouton **Image** dans le chat principal et le chat latéral, propriétaire
  comme invité. Décris l’image, choisis un modèle avec le badge **Image**,
  puis envoie. L’image s’affiche dans la conversation, peut être
  téléchargée et régénérée, et reste dans l’historique local avec une
  taille maîtrisée.
- La capacité est détectée automatiquement. Aucun modèle n’est inventé. Un modèle
  incompatible est refusé simplement avant tout appel de génération.
- **Cartel Standard** : génération documentée. Modèles documentés :
  `cartel/image-2.1-uncensored` (tailles 1024×1024, 1024×768, 768×1024,
  1280×720, 720×1280) et `cartel/nano-banana-3-1k`, `-2k`, `-4k`, `-8k`
  (ratios 1:1, 3:2, 2:3, 3:4, 4:3, 4:5, 5:4, 9:16, 16:9, 21:9), s’ils
  sont présents dans le compte. Pour les invités, ajoute l’identifiant
  public voulu dans la liste des modèles Standard du dashboard.
- **Cartel Pro** : génération seulement avec un modèle annoncé Image
  dans le liste de la clé ; aucun modèle image n’est codé en dur.
  Modèle, description, nombre et taille choisie sont envoyés selon le
  format documenté. Une clé gratuite limitée au texte ne peut pas générer
  d’image : le refus est simple et aucun message invité n’est consommé.
  Pour les invités, Pro reste réservé aux personnes autorisées
  individuellement ; le code commun n’y a jamais accès.
- **Cartel Max** : les modèles image sont encore annoncés « coming soon »
  et aucun endpoint image n’est documenté. L’interface le dit simplement
  et aucun faux modèle Max n’est proposé. L’architecture de détection est
  prête pour plus tard.
- Le navigateur ne parle qu’à cette origine. Les réponses en URL sont
  récupérées et converties côté serveur : aucune URL de service n’est
  exposée. Limites : 1 image à la fois, description de 4 000 caractères
  maximum, taille et durée bornées, anti-abus et concurrence limitée.
  Invité : 1 génération = 1 message, réservé avant l’appel et remboursé
  en cas d’échec.

En mode invité, les modèles sont séparés en Standard, Pro et Max. Les
sélecteurs d’accès principal et latéral sont visibles comme dans
l’interface principale ; les réglages de clés et le profil propriétaire
restent masqués. Le serveur refuse tout modèle ou accès non autorisé.

## Projets ZIP

- Bouton **Projet ZIP** dans le chat principal et le chat latéral,
  propriétaire comme invité. Décris un projet complet, choisis un modèle
  avec le badge **Fichiers**, puis envoie. Cartel AI affiche une carte
  avec le nom du ZIP, sa taille, le nombre de fichiers, la liste et un
  aperçu de chaque fichier, puis **Télécharger le ZIP** et **Régénérer**.
- Pour modifier un projet, active **Projet ZIP**, clique **+**, joins un
  fichier texte ou code, plusieurs fichiers, ou un ZIP de projet, décris
  la modification et envoie. Le ZIP rendu contient le projet final
  complet, fichiers inchangés compris. Les ajouts, modifications et
  suppressions sont résumés simplement.
- Formats joints acceptés : texte, Markdown, JSON, HTML, CSS, JavaScript,
  TypeScript, Python et autres fichiers de code texte courants, plus ZIP
  contenant ces fichiers. Limites : 80 fichiers joints, 512 Ko par
  fichier, 2 Mo joints au total, ZIP joint de 8 Mo maximum ; projet rendu
  de 80 fichiers, 512 Ko par fichier et 4 Mo au total.
- Sécurité : chemins relatifs sûrs uniquement, traversée `../`, chemins
  absolus, binaires, exécutables et archives anormalement compressées
  refusés. Aucun code généré n’est exécuté par Cartel AI. Un secret ou une
  commande sensible repéré dans le projet est signalé avant partage ou
  lancement. Vérifie toujours le code avant de l’utiliser.
- Le ZIP est assemblé sans dépendance externe. L’historique local garde le
  résumé, la liste et de courts aperçus, pas le gros fichier ZIP : après
  rechargement de la page, clique **Régénérer** si le téléchargement n’est
  plus en mémoire.
- Invité : 1 création ou modification = 1 message. Pro reste réservé aux
  personnes autorisées individuellement ; le code commun suit les accès
  Standard et Max autorisés dans le dashboard, jamais Pro.

## Lancer et tester en local

Node.js ≥ 20, zéro dépendance npm.

```bash
npm start
# propriétaire : http://localhost:3000/
# invité      : http://localhost:3000/invite
# admin       : http://localhost:3000/admin
npm test
```

Sans variables `CARTEL_*`, seul le mode propriétaire est actif. Pour tester
le mode invité en local, définis les variables du tableau ci-dessus avec des
valeurs de test factices dans ton shell, jamais dans un fichier commité.

Les tests Node utilisent un amont mocké local. L’override d’URL amont
n’existe que si `NODE_ENV=test` **et** `CARTEL_TEST_MODE=1`, et seulement vers
`localhost` / `127.0.0.1`. Ne définis jamais ces variables en production.

`GET /api/health` renvoie uniquement `ok`, `app` et `version`.

## URL publique neutre à configurer sur Altare

Au déploiement, configure côté Altare l'URL neutre
**`https://cartel-ai.go.altare.global`** (ou le domaine personnalisé choisi),
puis utilise `https://cartel-ai.go.altare.global/invite` pour les invités et
`https://cartel-ai.go.altare.global/admin` pour le dashboard. Vérifie la
nouvelle URL de bout en bout avant de retirer l'ancien nom d'infrastructure
de l'app et du dépôt.

## Déployer sur Altare

L’app est déployée depuis son dépôt GitHub, avec auto-déploiement à chaque
push sur `main`. Avant ou juste après le déploiement de cette version :

1. Saisis les variables `CARTEL_*` requises dans Altare.
2. Vérifie la persistance du disque ou configure `CARTEL_DATA_DIR`.
3. Ouvre `/admin`, connecte-toi et contrôle les booléens de configuration.
4. Ouvre `/invite` dans une fenêtre privée, entre le code et envoie un
   message de test.
5. Vérifie dans `/admin` que l’invité apparaît en ligne et que le compteur
   du jour augmente.
6. Partage seulement ensuite `/invite` et le code à tes amis.

## Structure

```text
server.js                 Serveur Node natif : statique, proxy propriétaire, invité, admin
public/index.html         Interface propriétaire + invité, CSS intégral inline
public/app.js             Logique propriétaire et invité, streaming, historique local
public/admin.html         Dashboard admin, CSS inline
public/admin.js           Temps réel SSE, réglages, invités, révocations
test/guest-admin.test.js  Tests Node avec amont mocké local
package.json              npm start / npm test, version 2.4.0
data/                     Données admin locales, ignorées par Git
```

## Limites et inconnues

- Historique propriétaire et invité dans chaque navigateur : changer
  d’appareil repart à vide côté conversations, même si la session invité
  serveur peut être révoquée ou expirer.
- Le compteur journalier utilise le jour calendaire `Africa/Douala`.
- Les prix et quotas des modèles dépendent du compte et du service utilisés ;
  les limites du dashboard protègent le nombre de générations, pas un coût
  monétaire exact par modèle.
- Les conditions et limites de Cartel Max dépendent du compte utilisé.
  Certains modèles peuvent
  mettre du temps à démarrer à la première demande.
- La persistance du disque Altare et le comportement réel avec les vraies
  clés doivent être vérifiés sur l’environnement déployé ; les tests locaux
  utilisent uniquement un amont mocké et des secrets factices.
