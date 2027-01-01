import { ENGINES, type EngineId } from "@/lib/services";

/** Passage transcrit, que l'utilisateur peut réécouter et corriger. Temps en secondes. */
export type Segment = { start: number; end: number | null; text: string };
export type PartRange = { start: number; end: number | null };

/** Réglages d'une transcription, fixés à son lancement. */
export type Run = {
  id: string;
  fileName: string;
  fileSize: number;
  languageCode: string;
  engine: EngineId;
  isTrial: boolean;
  parts: PartRange[]; // parties prévues, pour reprendre exactement au même endroit
};

export type SavedTranscript = { run: Run; segments: Segment[]; isEdited: boolean; savedAt: number };

const PREFIX = "transcript:";

function isSaved(value: unknown): value is SavedTranscript {
  const saved = value as SavedTranscript | null;
  return (
    !!saved?.run?.id &&
    typeof saved.run.fileName === "string" &&
    saved.run.engine in ENGINES &&
    Array.isArray(saved.run.parts) &&
    Array.isArray(saved.segments)
  );
}

/** Transcriptions gardées dans ce navigateur, de la plus récente à la plus ancienne. */
export function listSaved(): SavedTranscript[] {
  const found: SavedTranscript[] = [];
  try {
    for (let i = 0; i < localStorage.length; i++) {
      const key = localStorage.key(i);
      if (!key?.startsWith(PREFIX)) continue;
      try {
        const value: unknown = JSON.parse(localStorage.getItem(key) ?? "");
        if (isSaved(value)) found.push(value);
      } catch {}
    }
  } catch {}
  return found.sort((a, b) => b.savedAt - a.savedAt);
}

/** Renvoie false si le navigateur refuse : stockage plein ou bloqué. */
export function saveTranscript(transcript: SavedTranscript): boolean {
  try {
    localStorage.setItem(PREFIX + transcript.run.id, JSON.stringify(transcript));
    return true;
  } catch {
    return false;
  }
}

export function deleteSaved(id: string) {
  try { localStorage.removeItem(PREFIX + id); } catch {}
}
