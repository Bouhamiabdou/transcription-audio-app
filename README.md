# Transcription Audio

Application web qui transcrit la voix en texte, de deux façons :

- **Fichier Audio** : transcription d'un enregistrement via **Gemini** (Google) ou **Whisper**
  (Groq), puis réécoute et correction passage par passage ;
- **Microphone** : dictée en direct via la reconnaissance vocale du navigateur.

Interface en français, installable comme application (PWA).

## Confidentialité : où va votre voix

Ce projet n'a **aucun backend** : pas de route API, pas de serveur qui reçoit vos
fichiers. L'audio est en revanche traité par des services extérieurs, différents
selon l'onglet utilisé.

- **Fichier Audio** : l'audio part directement du navigateur vers `api.groq.com` ou vers
  `generativelanguage.googleapis.com`, selon le moteur choisi. Avec l'offre gratuite de
  Gemini, Google peut utiliser les contenus pour améliorer ses produits.
- **Microphone** : l'application utilise l'API Web Speech du navigateur. Selon le
  navigateur, la voix **peut être envoyée aux serveurs de son éditeur** (Google
  pour Chrome, Microsoft pour Edge). Cet onglet n'utilise ni Groq, ni Gemini, ni clé API.

Les clés API sont **celles de l'utilisateur**, saisies dans l'interface et gardées en
`sessionStorage` : elles disparaissent à la fermeture de l'onglet, ne sont jamais
committées et ne sont envoyées qu'au service concerné. Chaque utilisateur crée les siennes
sur <https://aistudio.google.com/api-keys> (Gemini) et <https://console.groq.com/keys> (Groq).

## Identification des voix

Avec « Gemini mot à mot », l'application peut indiquer qui parle, par parties de 10 minutes.
Gemini numérote les voix au hasard à chaque requête : chaque partie est donc précédée d'un
court extrait de chaque voix déjà connue, retiré ensuite du texte (`lib/speakers.ts`). Les
noms et l'attribution de chaque passage sont modifiables.

## Relecture

Une barre en bas de l'écran pilote l'écoute, et ces raccourcis marchent pendant la saisie :

| Touches | Action |
|---|---|
| Échap | Écouter ou mettre en pause |
| Alt + ← / → | Reculer / avancer de 5 secondes |
| Alt + ↑ / ↓ | Accélérer / ralentir |
| Ctrl + Entrée | Marquer comme relu et passer au suivant |
| Ctrl + ↑ / ↓ | Passage précédent / suivant |

Avec « Gemini mot à mot », les passages sont coupés aux pauses, après 25 à 50 secondes.

## Sous-titres SRT

Deux formats : vertical (2 lignes de 20 caractères, 3 secondes au plus) et horizontal (2 lignes
de 40 caractères, 6 secondes au plus). Les coupures suivent la ponctuation et les pauses. Avec
« Gemini mot à mot », le calage utilise l'instant de chaque mot, et les mots corrigés sont
replacés entre leurs voisins. Avec les autres moteurs, il est estimé (`lib/subtitles.ts`).

## Compte rendu de réunion

Gemini rédige un projet en français ou en arabe : résumé, points abordés, décisions, actions et
questions en suspens (`lib/minutes.ts`). Seul le texte est envoyé. Chaque point renvoie aux
passages sources et en cite quelques mots. Si la citation est introuvable dans ces passages, le
point est marqué « à vérifier », y compris dans l'export Word. Ce contrôle détecte une source
inventée, pas une mauvaise interprétation : la relecture reste nécessaire.

## Sauvegarde automatique

Les transcriptions, avec leurs corrections, et la dictée au micro sont gardées en
`localStorage` à chaque changement. Une transcription rouverte peut être reprise à la partie
manquante, après avoir choisi à nouveau le même fichier : le son n'est pas enregistré.
Effacer les données du navigateur les supprime, et elles ne suivent pas sur un autre appareil.

## Darija

Whisper traite la darija comme de l'arabe et remplace souvent des mots par de l'arabe
classique. Deux moteurs Gemini visent une transcription littérale : un modèle de
transcription en mode mot à mot, et un modèle général qui reçoit la consigne de ne jamais
traduire ni corriger (`lib/services.ts`). L'arabe marocain ne figure pas dans la liste des
langues annoncées par Google : comparez les deux sur un essai de 2 minutes, et relisez.

Le champ « Noms et termes à respecter » aide Gemini à écrire les noms propres et les termes
de métier. La liste est gardée en `localStorage` et n'est envoyée qu'à Google.

## Découpage et limites d'usage

L'audio est découpé dans le navigateur en parties de 10 minutes, aux moments les plus calmes,
puis converti en mono 16 kHz partie par partie. Pour Gemini, chaque partie est compressée en
FLAC, sans perte, afin de rester sous la limite de 20 Mo par requête (`lib/flac.ts`).
WAV et MP3 sont lus par morceaux, quelle que soit leur taille ; les autres formats doivent
être décodés en entier, ce qui limite leur durée selon la mémoire disponible.
Avec Groq, un fichier de moins de 24 Mo et de 10 minutes au plus part tel quel.

Le texte s'affiche partie par partie. Quand une limite d'usage est atteinte (30 minutes
d'audio par heure avec l'offre gratuite de Groq, constaté en janvier 2027), l'application
attend le délai indiqué puis reprend toute seule. Après une erreur ou un arrêt, elle
reprend à la partie manquante.

## Onglet Découper

Découpe un long enregistrement en fichiers à écouter, télécharger ou transcrire. WAV et MP3
sont coupés sans réencodage ; les autres formats sont produits en WAV mono 16 kHz. Tout se
passe dans le navigateur : aucun fichier n'est envoyé.

Un WAV dont le début est effacé peut y être réparé. L'application devine la précision et le
nombre de canaux d'après les données, propose un extrait à écouter, puis reconstruit
l'en-tête. La fréquence ne peut pas être devinée : 48 kHz est proposé par défaut. Un fichier
entièrement vide n'est pas récupérable.

## Lancer en local

```bash
npm ci
npm run dev
```

Puis <http://localhost:3000>.

```bash
npm run build && npm start   # version de production
npm run lint                 # ESLint
```

## Application Android

Les mêmes pages, incluses dans une application Capacitor (`ma.bouhami.transcription`).

```bash
npm run android              # exporte les pages et les copie dans android/
cd android && ./gradlew assembleDebug
```

Il faut le SDK Android et un JDK 21. La vue web d'Android ne sait ni dicter, ni imprimer, ni
télécharger : `PhonePlugin.java` et `lib/phone.ts` s'en chargent (dictée du téléphone, impression
en PDF, menu de partage). La clé de signature ne doit jamais entrer dans ce dépôt, qui est public.

## Structure

```
app/page.tsx                    point d'entrée (5 lignes, monte le composant)
components/TranscriptionApp.tsx  toute l'application (~1000 lignes)
lib/speakers.ts                 suivi des voix d'une partie à l'autre
lib/services.ts                 moteurs, requêtes et erreurs de Groq et Gemini
components/SplitTab.tsx         onglet Découper
lib/audioSource.ts              lecture WAV/MP3 par morceaux et découpage aux silences
lib/subtitles.ts                sous-titres SRT
lib/exportWord.ts               export .docx, sans dépendance
lib/phone.ts                    dictée, fichiers et écran : navigateur ou application Android
app/confidentialite/page.tsx    politique de confidentialité, demandée par Google Play
public/manifest.json            configuration PWA
```

L'application tient dans **un seul composant client**. C'est volontaire et suffisant
à cette taille, mais c'est aussi le premier endroit à découper si le projet grossit :
la gestion de l'audio, le suivi de la transcription et l'interface y cohabitent.

Next.js 15 · React 18 · Tailwind CSS · TypeScript

## À savoir avant de reprendre le projet

- L'onglet Microphone demande un navigateur compatible avec l'API Web Speech, comme
  Chrome ou Edge, et l'autorisation d'accès au micro.
- `next lint` disparaît avec Next.js 16 : il faudra passer à la commande ESLint avant
  cette montée de version.

## Déploiement

Le projet est déployé sur **Vercel**, avec une preview construite automatiquement
à chaque pull request. Comme l'application n'a pas de backend, le déploiement ne
demande **aucune variable d'environnement** : chaque utilisateur apporte ses propres
clés depuis l'interface.

⚠️ Rien dans ce dépôt ne décrit cette configuration — ni `vercel.json`, ni dossier
`.vercel`. Tout est réglé côté Vercel, et n'est donc visible que depuis le tableau
de bord du compte.
