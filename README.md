# Transcription Audio

Application web qui transcrit la voix en texte, de deux façons :

- **Fichier Audio** : transcription d'un enregistrement via **Whisper large v3 sur Groq** ;
- **Microphone** : dictée en direct via la reconnaissance vocale du navigateur.

Interface en français, installable comme application (PWA).

## Confidentialité : où va votre voix

Ce projet n'a **aucun backend** : pas de route API, pas de serveur qui reçoit vos
fichiers. L'audio est en revanche traité par des services extérieurs, différents
selon l'onglet utilisé.

- **Fichier Audio** : l'audio part directement du navigateur vers `api.groq.com`.
- **Microphone** : l'application utilise l'API Web Speech du navigateur. Selon le
  navigateur, la voix **peut être envoyée aux serveurs de son éditeur** (Google
  pour Chrome, Microsoft pour Edge). Cet onglet n'utilise ni Groq ni clé API.

La clé API Groq est **celle de l'utilisateur**, saisie dans l'interface et gardée
en `sessionStorage` : elle disparaît à la fermeture de l'onglet, n'est jamais
committée et n'est envoyée qu'à Groq. Chaque utilisateur crée la sienne sur
<https://console.groq.com/keys>.

## Découpage et limites de Groq

Un fichier de moins de 24 Mo et de 10 minutes au plus part tel quel. Au-delà, comme
Groq plafonne à ~25 Mo par requête, l'application traite l'audio dans le navigateur :

1. elle décode le fichier ;
2. elle le convertit en mono 16 kHz ;
3. elle le découpe en tranches WAV de **10 minutes** (~19 Mo chacune) ;
4. elle transcrit les tranches une par une, puis recolle le texte.

Le texte s'affiche partie par partie. Groq limite aussi la durée d'audio traitée par
heure (30 minutes avec l'offre gratuite, constaté en janvier 2027). Quand la limite est
atteinte, l'application attend le délai indiqué par Groq puis reprend toute seule. Après
une erreur ou un arrêt, elle reprend à la partie manquante, tant que l'onglet reste ouvert.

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

## Structure

```
app/page.tsx                    point d'entrée (5 lignes, monte le composant)
components/TranscriptionApp.tsx  toute l'application (~1000 lignes)
lib/groq.ts                     erreurs et délais d'attente de Groq
lib/exportWord.ts               export .docx, sans dépendance
public/manifest.json            configuration PWA
```

L'application tient dans **un seul composant client**. C'est volontaire et suffisant
à cette taille, mais c'est aussi le premier endroit à découper si le projet grossit :
l'appel à Groq, le découpage audio et l'interface y cohabitent.

Next.js 15 · React 18 · Tailwind CSS · TypeScript

## À savoir avant de reprendre le projet

- L'onglet Microphone demande un navigateur compatible avec l'API Web Speech, comme
  Chrome ou Edge, et l'autorisation d'accès au micro.
- `next lint` disparaît avec Next.js 16 : il faudra passer à la commande ESLint avant
  cette montée de version.

## Déploiement

Le projet est déployé sur **Vercel**, avec une preview construite automatiquement
à chaque pull request. Comme l'application n'a pas de backend, le déploiement ne
demande **aucune variable d'environnement** : chaque utilisateur apporte sa propre
clé Groq depuis l'interface.

⚠️ Rien dans ce dépôt ne décrit cette configuration — ni `vercel.json`, ni dossier
`.vercel`. Tout est réglé côté Vercel, et n'est donc visible que depuis le tableau
de bord du compte.
