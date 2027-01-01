export const GROQ_URL = "https://api.groq.com/openai/v1/audio/transcriptions";

/** Au-delà, on n'attend pas automatiquement : il s'agit sans doute d'une limite quotidienne. */
export const MAX_AUTO_WAIT_MS = 65 * 60 * 1000;

export class GroqError extends Error {
  constructor(
    message: string,
    readonly status: number,
    /** Délai demandé par Groq avant un nouvel essai, pour une limite d'usage. */
    readonly retryMs: number | null = null
  ) {
    super(message);
    this.name = "GroqError";
  }
}

/** Lit « Please try again in 1h4m5.99s » (ou « 850ms ») et renvoie des millisecondes. */
export function parseRetryDelay(message: string): number | null {
  const found = message.match(/try again in\s+((?:\d+(?:\.\d+)?(?:ms|h|m|s))+)/i);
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

export async function toGroqError(res: Response): Promise<GroqError> {
  const raw = await res.text();
  let detail = raw;
  try {
    detail = JSON.parse(raw).error?.message ?? raw;
  } catch {}

  if (res.status === 429) {
    const header = Number(res.headers.get("retry-after"));
    const retryMs = parseRetryDelay(detail) ?? (header > 0 ? header * 1000 : null);
    return new GroqError(
      retryMs
        ? `Limite d'usage de Groq atteinte. Nouvel essai possible dans ${formatWait(retryMs)}.`
        : "Limite d'usage de Groq atteinte. Réessayez plus tard.",
      429,
      retryMs
    );
  }
  if (res.status === 401) {
    return new GroqError("Clé API Groq refusée. Vérifiez qu'elle est complète et toujours active.", 401);
  }
  if (res.status === 413) {
    return new GroqError("Fichier trop volumineux pour Groq.", 413);
  }
  if (res.status >= 500) {
    return new GroqError("Groq est momentanément indisponible.", res.status);
  }
  return new GroqError(`Erreur Groq (${res.status}) : ${detail.slice(0, 300)}`, res.status);
}
