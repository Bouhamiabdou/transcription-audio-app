import type { Word } from "@/lib/speakers";

export type Provider = "groq" | "gemini";

export const ENGINES = {
  "gemini-literal": {
    provider: "gemini",
    model: "gemini-transcribe-1",
    title: "📝 Gemini mot à mot",
    detail: "Modèle de transcription de Google, en mode littéral.",
    partSec: 120,
  },
  "gemini-guided": {
    provider: "gemini",
    model: "gemini-helium",
    title: "🇲🇦 Gemini avec consigne",
    detail: "Reçoit la consigne de ne jamais traduire ni corriger la darija.",
    partSec: 120,
  },
  "groq-precise": {
    provider: "groq",
    model: "whisper-large-v3",
    title: "🎯 Groq précis",
    detail: "Bon pour le français. Remplace souvent la darija par de l'arabe classique.",
    partSec: 600,
  },
  "groq-fast": {
    provider: "groq",
    model: "whisper-large-v3-turbo",
    title: "⚡ Groq rapide",
    detail: "Plus rapide, un peu moins précis.",
    partSec: 600,
  },
} as const satisfies Record<
  string,
  { provider: Provider; model: string; title: string; detail: string; partSec: number }
>;

export type EngineId = keyof typeof ENGINES;

export const PROVIDERS = {
  groq: { name: "Groq", placeholder: "gsk_…", keyUrl: "https://console.groq.com/keys", storageKey: "groq_key" },
  gemini: { name: "Gemini", placeholder: "AIza… ou AQ.…", keyUrl: "https://aistudio.google.com/api-keys", storageKey: "gemini_key" },
} as const satisfies Record<Provider, { name: string; placeholder: string; keyUrl: string; storageKey: string }>;

export type SpokenLanguage = {
  groqLang?: string;   // langue envoyée à Whisper (absente = détection automatique)
  groqPrompt?: string; // indication donnée à Whisper
  geminiLang?: string; // code accepté par Gemini Transcribe (absent = détection automatique)
  isDarija?: boolean;
};

const MAX_VOCABULARY = 1000; // limite de Gemini Transcribe

/** Un terme par ligne ou séparé par une virgule. Dans « faute → terme », seul le terme est gardé. */
export function parseVocabulary(text: string): string[] {
  const terms = text
    .split(/[\n,،;؛]+/)
    .map((line) => (line.split(/→|[-=]>/).pop() ?? "").trim())
    .filter(Boolean);
  return [...new Set(terms)].slice(0, MAX_VOCABULARY);
}

/** Au-delà, on n'attend pas automatiquement : il s'agit sans doute d'une limite quotidienne. */
export const MAX_AUTO_WAIT_MS = 65 * 60 * 1000;

export class ServiceError extends Error {
  /** status : code HTTP, ou 0 si le service est injoignable. retryMs : délai demandé avant un nouvel essai. */
  constructor(message: string, readonly status: number, readonly retryMs: number | null = null) {
    super(message);
    this.name = "ServiceError";
  }
}

/** Lit « try again in 1h4m5.99s » (Groq) ou « retry in 34.5s » (Gemini) et renvoie des millisecondes. */
export function parseRetryDelay(message: string): number | null {
  const found = message.match(/(?:try again|retry) in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i);
  if (!found) return null;
  const unit: Record<string, number> = { h: 3_600_000, m: 60_000, s: 1000, ms: 1 };
  let total = 0;
  for (const [, value, name] of found[1].matchAll(/(\d+(?:\.\d+)?)(ms|h|m|s)/gi)) {
    total += parseFloat(value) * unit[name.toLowerCase()];
  }
  return Math.ceil(total);
}

export function formatWait(ms: number): string {
  const seconds = Math.max(0, Math.ceil(ms / 1000));
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = String(seconds % 60).padStart(2, "0");
  return h > 0 ? `${h} h ${String(m).padStart(2, "0")} min` : `${m} min ${s} s`;
}

async function toServiceError(res: Response, provider: Provider): Promise<ServiceError> {
  const { name } = PROVIDERS[provider];
  const raw = await res.text();
  let detail = raw;
  try {
    const body = JSON.parse(raw);
    detail = (Array.isArray(body) ? body[0] : body).error?.message ?? raw;
  } catch {}

  if (res.status === 429) {
    // Le quota quotidien de Gemini ne se libère pas après le court délai annoncé
    if (/per ?day/i.test(raw) && provider === "gemini") {
      return new ServiceError("Quota quotidien de Gemini atteint. Reprenez demain, ou choisissez un autre moteur.", 429);
    }
    const inDetails = raw.match(/"retryDelay":\s*"(\d+(?:\.\d+)?)s"/);
    const retryMs = parseRetryDelay(detail) ?? (inDetails ? Math.ceil(parseFloat(inDetails[1]) * 1000) : null);
    return new ServiceError(
      retryMs
        ? `Limite d'usage de ${name} atteinte. Nouvel essai possible dans ${formatWait(retryMs)}.`
        : `Limite d'usage de ${name} atteinte. Réessayez plus tard.`,
      429,
      retryMs
    );
  }
  if (res.status === 401 || /API_KEY_INVALID|API key not valid/i.test(raw)) {
    return new ServiceError(`Clé API ${name} refusée. Vérifiez qu'elle est complète et toujours active.`, 401);
  }
  if (res.status === 413) return new ServiceError(`Fichier trop volumineux pour ${name}.`, 413);
  if (res.status >= 500) return new ServiceError(`${name} est momentanément indisponible.`, res.status);
  return new ServiceError(`Erreur ${name} (${res.status}) : ${detail.slice(0, 300)}`, res.status);
}

async function post(provider: Provider, url: string, init: RequestInit): Promise<Response> {
  let res: Response;
  try {
    res = await fetch(url, { method: "POST", ...init });
  } catch {
    throw new ServiceError(`Connexion à ${PROVIDERS[provider].name} impossible. Vérifiez votre accès à Internet.`, 0);
  }
  if (!res.ok) throw await toServiceError(res, provider);
  return res;
}

// ─── Groq ─────────────────────────────────────────────────────────────────────

async function sendToGroq(model: string, key: string, audio: Blob, name: string, lang: SpokenLanguage) {
  const form = new FormData();
  form.append("file", audio, name);
  form.append("model", model);
  if (lang.groqLang) form.append("language", lang.groqLang);
  if (lang.groqPrompt) form.append("prompt", lang.groqPrompt);
  form.append("response_format", "text");
  const res = await post("groq", "https://api.groq.com/openai/v1/audio/transcriptions", {
    headers: { Authorization: `Bearer ${key}` },
    body: form,
  });
  return (await res.text()).trim();
}

// ─── Gemini ───────────────────────────────────────────────────────────────────

const VERBATIM_RULES = `Tu es un transcripteur professionnel. Écris exactement ce qui est dit dans l'enregistrement, mot à mot.

Règles :
- N'ajoute, ne supprime, ne résume et ne reformule rien.
- Ne traduis jamais et ne corrige ni la grammaire ni le style, même si la phrase semble fautive.
- Garde les répétitions, les hésitations et les phrases inachevées.
- Écris [inaudible] à la place d'un mot que tu n'entends pas. Ne devine pas.
- S'il n'y a aucune parole, réponds seulement [silence].
- Réponds uniquement avec la transcription, sans titre, sans horodatage ni commentaire.`;

const DARIJA_RULES = `
Les locuteurs parlent en darija marocaine :
- Écris la darija en lettres arabes, telle qu'elle est prononcée. Ne la convertis jamais en arabe classique.
- Par exemple, garde دابا et non الآن, بزاف et non كثيرا, شنو et non ماذا, كاين et non يوجد, ماشي et non ليس, غادي et non سوف, ديال et non الخاص ب.
- N'écris de l'arabe classique que si le locuteur le parle réellement, par exemple quand il lit ou cite un texte.
- Écris en lettres latines les mots prononcés en français ou dans une autre langue européenne.`;

const vocabularyRules = (terms: string[]) => `
Noms et termes à écrire exactement ainsi, uniquement quand ils sont réellement prononcés :
${terms.map((term) => `- ${term}`).join("\n")}`;

function toBase64(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",")[1]);
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
}

type Interaction = {
  status?: string;
  steps?: { type: string; content?: OutputContent[] }[];
};

type OutputContent = {
  type: string;
  text?: string;
  annotations?: {
    type: string;
    text?: string;
    speaker?: string;
    start_offset?: string; // « 1.250s »
    end_offset?: string;
    start_index?: number; // position dans le texte, en octets UTF-8
  }[];
};

async function requestGemini(key: string, body: object): Promise<OutputContent[]> {
  const res = await post("gemini", "https://generativelanguage.googleapis.com/v1beta/interactions", {
    headers: { "x-goog-api-key": key, "Content-Type": "application/json" },
    // store: false → demande à Google de ne pas conserver l'échange
    body: JSON.stringify({ store: false, ...body }),
  });
  const data: Interaction = await res.json();
  if (data.status && data.status !== "completed") {
    throw new ServiceError("Gemini n'a pas terminé sa réponse. Réessayez.", 422);
  }
  return (data.steps ?? []).filter((step) => step.type === "model_output").flatMap((step) => step.content ?? []);
}

/** Réponse de Gemini au format JSON décrit par `schema`. */
export async function generateJson(key: string, rules: string, input: string, schema: object): Promise<unknown> {
  const contents = await requestGemini(key, {
    model: ENGINES["gemini-guided"].model,
    system_instruction: rules,
    input,
    response_format: { type: "text", mime_type: "application/json", schema },
    generation_config: { thinking_level: "high" },
  });
  try {
    return JSON.parse(contents.map((content) => content.text ?? "").join(""));
  } catch {
    throw new ServiceError("La réponse de Gemini est illisible. Réessayez.", 422);
  }
}

/**
 * Transcription mot à mot, avec l'instant de chaque mot, et sa voix si `withSpeakers`.
 * Sans les instants, renvoie le texte seul.
 */
export async function transcribeWords(
  key: string, audio: Blob, lang: SpokenLanguage, vocabulary: string[], withSpeakers: boolean
): Promise<Word[] | string> {
  const contents = await requestGemini(key, {
    model: ENGINES["gemini-literal"].model,
    input: [{ type: "audio", data: await toBase64(audio), mime_type: "audio/wav" }],
    generation_config: {
      transcription_config: {
        mode: {
          type: "verbatim",
          timestamp_granularities: ["word"],
          ...(withSpeakers && { diarization_mode: "speaker" }),
        },
        language_codes: lang.geminiLang ? [lang.geminiLang] : [],
        ...(vocabulary.length > 0 && { custom_vocabulary: vocabulary }),
      },
    },
  });

  const words: Word[] = [];
  for (const { text = "", annotations = [] } of contents) {
    const found = annotations.filter((note) => note.type === "word_info");
    if (text.trim() && (found.length === 0 || found.some((note) => !note.start_offset || !note.end_offset))) {
      if (!withSpeakers) return contents.map((content) => content.text ?? "").join("").trim();
      throw new ServiceError("Gemini n'a pas indiqué les voix pour cette partie. Décochez l'identification des voix.", 422);
    }
    const bytes = new TextEncoder().encode(text);
    const hasPositions = found.every((note) => note.start_index !== undefined);
    found.forEach((note, i) => {
      // Jusqu'au mot suivant, pour garder la ponctuation et les espaces
      const piece = hasPositions
        ? new TextDecoder().decode(bytes.slice(i === 0 ? 0 : note.start_index, found[i + 1]?.start_index))
        : `${note.text ?? ""} `;
      const start = parseFloat(note.start_offset ?? "0");
      words.push({
        text: piece, label: withSpeakers ? note.speaker ?? "" : "", start, end: Math.max(start, parseFloat(note.end_offset ?? "0")),
      });
    });
  }
  return words;
}

async function sendToGemini(
  engine: EngineId, key: string, audio: Blob, lang: SpokenLanguage, vocabulary: string[]
) {
  const options =
    engine === "gemini-literal"
      ? {
          generation_config: {
            transcription_config: {
              mode: { type: "verbatim" },
              language_codes: lang.geminiLang ? [lang.geminiLang] : [],
              ...(vocabulary.length > 0 && { custom_vocabulary: vocabulary }),
            },
          },
        }
      : {
          system_instruction:
            VERBATIM_RULES +
            (lang.isDarija ? `\n${DARIJA_RULES}` : "") +
            (vocabulary.length > 0 ? `\n${vocabularyRules(vocabulary)}` : ""),
          generation_config: { temperature: 0, thinking_level: "low" },
        };
  const input: object[] = [{ type: "audio", data: await toBase64(audio), mime_type: "audio/wav" }];
  if (engine === "gemini-guided") input.push({ type: "text", text: "Transcris cet enregistrement mot à mot." });

  const contents = await requestGemini(key, { model: ENGINES[engine].model, input, ...options });
  const text = contents.map((content) => content.text ?? "").join("").trim();
  return text === "[silence]" ? "" : text;
}

export function transcribe(
  engine: EngineId, key: string, audio: Blob, name: string, lang: SpokenLanguage, vocabulary: string[]
) {
  return ENGINES[engine].provider === "groq"
    ? sendToGroq(ENGINES[engine].model, key, audio, name, lang)
    : sendToGemini(engine, key, audio, lang, vocabulary);
}
