# Cartel AI — version Altare

**Cartel AI** est un chat multi-modèles en français avec trois surfaces, dans
la même app et le même slot Altare :

- **Mode propriétaire** (`/`) : interface sombre approuvée, trois accès
  **Cartel Standard**, **Cartel Pro** et **Cartel Max** (108 modèles
  gratuits pendant la période de lancement, jusqu’au 1er janvier 2027),
  clés saisies dans le navigateur,
  conversations locales, chat latéral indépendant, streaming et export
  Markdown. Ce mode est inchangé.
- **Mode invité** (`/invite`) : chaque ami peut recevoir une invitation
  personnelle nommée, avec quota en tokens et code aléatoire utilisable une
  seule fois, sans inscription, sans e-mail et sans mot de passe. Ils ne voient ni les
  clés API, ni les réglages propriétaire, ni ta session, ni tes
  conversations. Leurs conversations restent dans leur navigateur, dans un
  espace local séparé.
- **Dashboard admin** (`/admin`) : connexion par mot de passe, statistiques
  temps réel, gestion des invités et des limites.

Aucun nom de fournisseur n’apparaît nulle part dans ce qui est servi au
navigateur : ni dans l’interface, ni dans le code public, ni dans les
réponses du serveur. Le navigateur ne parle qu’à cette origine (v14).

## Variables d’environnement Altare à saisir

Saisis ces variables **toi-même dans Altare**. Ne les mets jamais dans GitHub,
dans le code ou dans un chat.

| Variable | Obligatoire | Rôle |
|---|---:|---|
| `CARTEL_ADMIN_PASSWORD` | Oui | Mot de passe du dashboard `/admin`. Choisis un mot de passe fort et unique. |
| `CARTEL_SESSION_SECRET` | Oui | Secret de signature des cookies admin et invité. Au moins 32 caractères aléatoires ; plus long est préférable. |
| `CARTEL_GUEST_CODE` | Oui | Code invité initial, utilisé seulement à la première initialisation. Choisis un code long, par exemple 12 caractères ou plus. |
| `CARTEL_STANDARD_API_KEY` | Oui | Clé Cartel Standard utilisée côté serveur pour les invités. |
| `CARTEL_PRO_API_KEY` | Non | Clé Cartel Pro côté serveur, seulement si tu autorises aussi l’accès Pro aux invités. |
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

## Invités nommés, code unique et quota en tokens

Dans `/admin`, crée un invité avec son **nom** et son **quota en tokens**.
Le serveur génère un code personnel aléatoire, affiché **une seule fois**
avec bouton copier. Seul son hash scrypt est conservé : ni le code en clair,
ni aucun secret ne sont écrits dans les données ou les logs.

- Le code connecte **un seul appareil, une seule fois**. Après usage, le même
  code est refusé sur un autre appareil ; l'appareil connecté garde sa
  session cookie signée.
- Si le code est perdu **avant usage**, régénère-le depuis le dashboard :
  l'ancien code cesse immédiatement de fonctionner. Après usage, déconnecte
  ou révoque d'abord l'invité si tu dois lui générer un nouveau code.
- Le quota est décompté depuis l'usage réel retourné par le service, en
  streaming comme en non-streaming. En streaming, le serveur demande
  explicitement le chunk final d'usage (`stream_options.include_usage`) :
  sans cette demande, certains services ne renvoient aucun usage et le
  compteur restait bloqué à 0, bug corrigé en v12. L'invité voit en
  permanence tokens utilisés, quota, restant et jauge dans sa barre latérale
  et dans une pastille en haut de l'écran ; l'affichage se met à jour en
  direct après chaque réponse et dès que le quota est modifié dans le
  dashboard, sans rechargement.
- Le plafond de sortie d'une génération est borné par le restant. Les tokens
  d'entrée peuvent néanmoins faire dépasser le quota sur la génération en
  cours : elle se termine proprement, puis la génération suivante est
  bloquée avec un message clair. Si le service ne retourne toujours aucun
  usage malgré la demande explicite, une estimation prudente
  (environ 4 caractères par token, entrée et sortie) est décomptée et
  comptabilisée à part comme « estimée » dans le dashboard et chez
  l'invité, pour que le quota ne reste jamais figé à 0.
- Tu peux modifier le quota à tout moment, y compris sous l'usage déjà
  consommé : le restant devient alors zéro et les générations sont bloquées.
- Révoquer un invité nommé coupe sa session immédiatement et marque son
  invitation révoquée, tout en conservant nom, quota et historique dans le
  dashboard. Il peut ensuite être **rétabli** (quota et historique conservés ;
  même code si celui-ci était encore en attente, nouveau code à usage unique
  affiché une fois si l'ancien avait déjà été utilisé) ou **supprimé
  définitivement** avec confirmation. Renommage, modification du quota avec
  ajouts rapides, réinitialisation de l'usage tokens et déconnexion forcée
  sont aussi disponibles par invité. Sa déconnexion volontaire invalide
  seulement sa session ; son code reste consommé.
- Migration v12 : un invité nommé dont le quota stocké serait absent, nul ou
  invalide (données v11) est réparé au quota par défaut du dashboard
  (100 000 tokens) au premier démarrage, sans jamais écraser un quota
  positif déjà attribué.
- Les limites de messages par jour, globale et de concurrence continuent de
  s'appliquer en plus du quota en tokens.

Compatibilité : le **code commun** existant reste activé par défaut comme
accès générique sans quota personnel, pour ne pas casser les invités déjà
connectés. Tu peux le désactiver dans le dashboard : les nouvelles
connexions génériques sont alors bloquées, sans déconnecter brutalement les
sessions déjà ouvertes. Révoque les invités concernés si tu veux aussi
couper ces sessions.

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
| Tokens maximum par réponse | 2 048 |
| Générations simultanées | 1 par invité, 3 au total |
| Durée de session invité | 30 jours |
| Accès autorisé | Cartel Standard seulement |
| Modèle autorisé | modèle gratuit par défaut (identifiant public `cartel/qwen4-35b-a3b-uncensored`) |

Le chat principal et le chat latéral invités comptent chacun comme une
génération, et un même invité ne peut en lancer qu'une à la fois. Le plafond de tokens est forcé côté serveur, même si le
navigateur demande davantage. Un refus de l’amont rembourse le compteur.

Le maximum d’invités compte les invitations personnelles non révoquées
(en attente ou utilisées) et les appareils connectés par code commun.
Révoquer un invité libère une place ; la déconnexion ou l’expiration d’un
invité nommé ne libère pas sa place, car son invitation et son quota restent
réservés.

## Dashboard admin

Le dashboard refondu (v12) affiche en temps réel, via SSE avec repli en
interrogation toutes les 5 secondes et reconnexion automatique, sans
reconstruire la liste à chaque événement : les cartes sont mises à jour en
place, donc recherche, filtres, édition en cours et défilement ne sautent
plus. Un indicateur « En direct » et l'heure de dernière actualisation sont
affichés en permanence.

- personnes en ligne maintenant (heartbeat invité toutes les ~15 secondes,
  en ligne si activité il y a moins de 45 secondes) ;
- générations invitées en cours ;
- places utilisées / maximum, révoqués conservés dans l'historique ;
- messages et tokens invités du jour, quota restant total ;
- recherche et filtres : tous, actifs, en attente, en ligne, révoqués ;
- cartes invités animées : nom, état du code (en attente, utilisé, révoqué),
  quota/utilisation/restant avec jauge animée, part estimée éventuelle,
  messages et tokens du jour et au total, première et dernière activité,
  état en ligne et génération en cours ;
- gestion complète par invité : modifier nom et quota, ajouts rapides,
  réinitialiser l'usage tokens, régénérer le code, déconnecter, révoquer,
  rétablir, supprimer définitivement avec confirmation.

Tu peux y modifier immédiatement : activation/coupure de l’accès invité,
activation du code commun, nombre maximum de personnes/appareils, limites quotidiennes par invité et
globale, tokens maximum, concurrence, durée de session, accès
Standard/Pro/Max autorisés et modèles autorisés (un par ligne, liste
séparée pour Cartel Max en identifiants publics `cartel/…`, ou `*` pour
les 108 modèles). Tu peux aussi changer le code
invité, révoquer tous les invités et réinitialiser l’usage du jour.

L’état de configuration n’affiche que des booléens : clés Standard, Pro et
Max présentes ou absentes. Aucune valeur secrète n’est renvoyée au
navigateur.

## Révocation et rotation

- **Un invité** : bouton « Révoquer » sur sa carte. Pour un invité nommé,
  session et code sont coupés, quota et historique restent visibles, puis
  « Rétablir » ou « Supprimer » depuis le filtre Révoqués.
- **Tout le monde** : « Révoquer tous les invités ». Sessions coupées et
  invitations personnelles marquées révoquées ; chaque invité peut ensuite
  être rétabli individuellement.
- **Code fuité** : change le code dans le dashboard, puis révoque tous les
  invités. Changer le code seul bloque les nouvelles connexions avec l’ancien
  code, mais ne coupe pas les sessions déjà ouvertes.
- **Quota menacé** : décoche « Accès invité activé » dans le dashboard ; les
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
  `admin.html`, `admin.js`), en `no-store` ; aucun autre fichier, aucun
  listing.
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
- **Cartel Max** : 108 modèles gratuits pendant la période de lancement,
  jusqu’au 1er janvier 2027, facturation ensuite et limites gratuites non
  publiées. Modèles lus en direct avec la clé via le serveur, catalogue de
  repli côté serveur si le service est indisponible. Modèle par défaut
  `cartel/glm-5.3-flash`. Pour les invités, saisis `CARTEL_MAX_API_KEY`
  dans Altare puis autorise Cartel Max et ses modèles dans le dashboard.
- Les identifiants de modèles affichés sont des identifiants publics neutres
  (`cartel/…`) ; la correspondance avec les identifiants réels reste côté
  serveur. Les conversations existantes sont migrées automatiquement dans
  le navigateur, clés et historique conservés.
- Recherche, filtres par famille, gratuit, vision et raisonnement quand les
  données les contiennent.

En mode invité, la liste des modèles vient du serveur et est filtrée par les
accès et modèles autorisés dans le dashboard. Les sélecteurs d’accès
principal et latéral, les réglages de clés et le profil propriétaire sont
masqués, et le serveur refuse de toute façon tout modèle ou accès non
autorisé.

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
package.json              npm start / npm test, version 1.9.0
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
