# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français avec trois surfaces, dans
la même app et le même slot Altare :

- **Mode propriétaire** (`/`) : interface sombre approuvée, trois accès
  **Cartel Standard**, **Cartel Pro** et **Cartel Max** (105 modèles
  gratuits pendant la période de lancement, jusqu’au 1er janvier 2027),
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
réponses du serveur. Le navigateur ne parle qu’à cette origine (v16).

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

- L’invité voit ses messages restants dans la barre latérale et en haut de
  l’écran. La jauge montre la part restante et se met à jour tout de suite
  après chaque message et après chaque changement dans le dashboard.
- Chaque réponse acceptée compte pour 1 message, dans le chat principal
  comme dans le chat latéral. Si le service refuse la demande, le message
  n’est pas compté.
- Quand il ne reste plus de messages, l’envoi est refusé avec un message
  simple. Ajoute des messages dans le dashboard pour débloquer l’invité.
- Tu peux modifier le nombre de messages, ajouter +10, +50 ou +100,
  réinitialiser les messages utilisés, déconnecter, révoquer, rétablir ou
  supprimer chaque invité.
- Les modèles invités sont séparés en **Cartel Standard**, **Cartel Pro** et
  **Cartel Max**, comme dans l’interface principale. Un accès sans modèle
  autorisé, non autorisé ou sans clé serveur n’est pas affiché. Correction
  v15.2 : Standard et Max autorisés, avec clé serveur et modèles
  autorisés, restent toujours affichés avec leurs modèles, même si la
  liste en direct échoue. **Pro v16 est différent : accès par personne.**
  Coche « Autoriser Cartel Pro » à la création ou dans l’édition d’un
  invité nommé ; seules ces personnes voient l’onglet Pro et peuvent
  envoyer un message Pro, le serveur l’impose. Le code commun n’a jamais
  Pro. Tous les modèles Pro activés pour la clé serveur sont lus en
  direct côté serveur, sans liste manuelle ni catalogue codé en dur ;
  si la liste échoue, aucun modèle inventé n’est affiché et le dashboard
  signale le code d’erreur. La bascule d’autorisation est reflétée dans
  la session invité sans reconnexion, retrait compris. Migration :
  tous les invités existants démarrent sans Pro.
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
- recherche et filtres : tous, actifs, en attente, en ligne, révoqués, Pro ;
- cartes invités animées : nom, état du code (en attente, utilisé, révoqué),
  messages utilisés/restants avec jauge animée, messages du jour et au total, première et dernière activité,
  état en ligne et génération en cours ;
- gestion complète par invité : modifier nom, messages et autorisation Pro, ajouts rapides,
  réinitialiser les messages utilisés, régénérer le code, déconnecter, révoquer,
  rétablir, supprimer définitivement avec confirmation.

Tu peux y modifier immédiatement : activation/coupure de l’accès invité,
activation du code commun, nombre maximum de personnes/appareils, limites quotidiennes par invité et
globale, longueur des réponses, réponses en même temps, durée de session, accès
Standard/Pro/Max autorisés et modèles Standard/Max autorisés (un par
ligne, identifiants publics `cartel/…`, ou `*` pour les 105 modèles Max).
Pro n’a pas de liste manuelle : tous les modèles activés pour la clé
serveur sont chargés automatiquement pour les personnes autorisées.
La section Clés et accès indique simplement, pour chaque accès, s’il est
visible chez les invités ou pourquoi il est masqué, et le bouton
« Tester la connexion Pro » vérifie la clé serveur et compte les modèles
activés, sans jamais afficher la clé. Tu peux aussi changer le code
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

- Une clé par accès, saisie dans l’app et stockée uniquement dans le
  navigateur (`localStorage`, clés séparées Standard / Pro / Max).
- Les trois accès passent par le proxy même origine strictement limité
  (`POST /api/proxy/models`, `POST /api/proxy/chat`, paramètre d’accès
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
  Assets versionnés `?v=19`, meta `v16.1-pro`, version 2.1.1.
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
- **Cartel Standard** : sélecteur rempli en direct depuis ton compte, via
  le serveur ; repli temporaire côté serveur si le service est
  indisponible. Modèle par défaut `cartel/qwen4-35b-a3b-uncensored`.
- **Cartel Pro** : aucun catalogue inventé ; modèles lus en direct avec la
  clé, via le serveur, prix et capacités seulement s’ils sont réellement
  retournés.
  Payload Pro strict (v16.1) : seuls `model`, `messages`, `stream` et
  `max_tokens` valide sont envoyés, propriétaire comme invité autorisé.
  `temperature`, `reasoning_effort`, `top_p` et `stream_options` sont
  retirés, aucun réglage d’effort n’étant documenté et certains modèles
  les refusant en 400. Si `max_tokens` est refusé en 400 avant génération,
  un seul réessai sans ce paramètre optionnel est fait, quota invité compté
  une seule fois. Les images sont refusées simplement avec Cartel Pro, leur
  format n’étant pas documenté. Le diagnostic admin affiche le dernier
  échec Pro par code, sans clé ni contenu.
- **Cartel Max** : 105 modèles gratuits pendant la période de lancement,
  jusqu’au 1er janvier 2027, facturation ensuite et limites gratuites non
  publiées. Modèles lus en direct avec la clé via le serveur, catalogue de
  repli côté serveur si le service est indisponible. Modèle par défaut
  `cartel/glm-5.3-flash`. Pour les invités, saisis `CARTEL_MAX_API_KEY`
  dans Altare puis autorise Cartel Max et ses modèles dans le dashboard.
- Les identifiants de modèles affichés sont des identifiants publics neutres
  (`cartel/…`) ; la correspondance avec les identifiants réels reste côté
  serveur. Les conversations existantes sont migrées automatiquement dans
  le navigateur, clés et historique conservés.
- Propriétaire : recherche, filtres par famille, gratuit, vision et
  raisonnement. Invité : recherche, gratuit, vision et raisonnement, sans
  nom ni filtre de famille ; le serveur ne renvoie pas la famille aux invités.

En mode invité, les modèles viennent du serveur et sont séparés en
Standard, Pro et Max selon les accès autorisés dans le dashboard. Les
sélecteurs d’accès principal et latéral sont visibles comme dans
l’interface principale ; les réglages de clés et le profil propriétaire
restent masqués. Le serveur refuse tout modèle ou accès non autorisé.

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
package.json              npm start / npm test, version 2.1.1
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
- Cartel Max est gratuit pendant la période de lancement, jusqu’au
  1er janvier 2027 ; la facturation commence ensuite et les limites
  gratuites numériques ne sont pas publiées. Certains modèles peuvent
  mettre du temps à démarrer à la première demande.
- La persistance du disque Altare et le comportement réel avec les vraies
  clés doivent être vérifiés sur l’environnement déployé ; les tests locaux
  utilisent uniquement un amont mocké et des secrets factices.
