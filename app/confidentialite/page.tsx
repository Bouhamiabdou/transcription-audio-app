import type { Metadata } from "next";
import Link from "next/link";

export const metadata: Metadata = { title: "Confidentialité – Transcription Audio" };

const sections: { title: string; items: string[] }[] = [
  {
    title: "En bref",
    items: [
      "Aucun compte, aucune publicité, aucune mesure d'audience.",
      "L'éditeur de l'application ne reçoit ni vos enregistrements, ni vos textes, ni vos clés : l'application n'a pas de serveur qui les collecte.",
      "Pour transcrire, l'application envoie le son au service que vous choisissez, avec votre propre clé.",
    ],
  },
  {
    title: "Ce qui est envoyé, et à qui",
    items: [
      "Dictée au microphone : le son est traité par le service de dictée de votre téléphone ou de votre navigateur, le plus souvent celui de Google. L'application n'enregistre pas ce son et n'en garde que le texte.",
      "Transcription d'un fichier avec Gemini : le son, la langue et votre liste de noms et termes sont envoyés à Google. L'application demande à Google de ne pas conserver l'échange. Avec l'offre gratuite de Gemini, Google peut toutefois utiliser ces données pour améliorer ses produits.",
      "Transcription d'un fichier avec Groq : le son et la langue sont envoyés à Groq.",
      "Compte rendu de réunion : le texte de la transcription et les informations que vous saisissez sont envoyés à Google (Gemini), sans le son.",
      "Découpage et réparation d'un fichier : tout se fait sur votre appareil, rien n'est envoyé.",
      "Ces envois sont chiffrés (HTTPS) et n'ont lieu qu'à votre demande.",
    ],
  },
  {
    title: "Ce qui reste sur votre appareil",
    items: [
      "Vos transcriptions, comptes rendus, dictées et votre liste de noms et termes.",
      "Votre clé Gemini ou Groq est oubliée à la fermeture de l'application.",
      "Dans l'application Android, les fichiers que vous partagez sont copiés dans un dossier temporaire, vidé à l'export suivant après un redémarrage de l'application.",
    ],
  },
  {
    title: "Microphone",
    items: [
      "Il n'est utilisé que pendant une dictée que vous lancez vous-même. Dans l'application Android, l'écoute s'arrête dès que vous quittez l'application.",
    ],
  },
  {
    title: "Supprimer vos données",
    items: [
      "Supprimez une transcription depuis la liste, ou la dictée avec « Effacer ».",
      "Désinstaller l'application, ou effacer ses données dans les réglages du téléphone, supprime tout ce qu'elle contient.",
      "Pour les données traitées par Google ou Groq, adressez-vous à ces services.",
    ],
  },
  {
    title: "Vos responsabilités",
    items: [
      "Prévenez les personnes enregistrées et obtenez leur accord quand la loi l'exige.",
      "Une transcription ou un compte rendu automatique peut contenir des erreurs : relisez-les avant de les utiliser.",
    ],
  },
];

const links = [
  { label: "Règles de confidentialité de Google", href: "https://policies.google.com/privacy?hl=fr" },
  { label: "Conditions de l'API Gemini", href: "https://ai.google.dev/gemini-api/terms?hl=fr" },
  { label: "Politique de confidentialité de Groq (en anglais)", href: "https://groq.com/privacy-policy" },
];

export default function Confidentialite() {
  return (
    <main className="max-w-2xl mx-auto px-4 py-6 space-y-6 safe-top safe-bottom">
      <Link href="/" className="inline-flex min-h-11 items-center text-sm text-blue-400 underline">← Retour</Link>
      <h1 className="text-2xl font-bold">Politique de confidentialité</h1>
      <p className="text-sm text-slate-400">Application Transcription Audio. Mise à jour le 2 janvier 2027.</p>
      {sections.map(({ title, items }) => (
        <section key={title} className="space-y-2">
          <h2 className="text-lg font-semibold">{title}</h2>
          <ul className="list-disc pl-5 space-y-2 text-sm text-slate-300 leading-relaxed">
            {items.map((item) => <li key={item}>{item}</li>)}
          </ul>
        </section>
      ))}
      <ul className="space-y-2 text-sm">
        {links.map(({ label, href }) => (
          <li key={href}><a href={href} target="_blank" rel="noreferrer" className="text-blue-400 underline">{label}</a></li>
        ))}
      </ul>
    </main>
  );
}
