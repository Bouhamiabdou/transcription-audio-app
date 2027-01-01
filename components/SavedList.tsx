"use client";

import { ENGINES } from "@/lib/services";
import { countDone, type SavedTranscript } from "@/lib/savedTranscripts";

export const formatSavedAt = (time: number) =>
  new Date(time).toLocaleString("fr-FR", { day: "numeric", month: "short", hour: "2-digit", minute: "2-digit" });

type Props = {
  items: SavedTranscript[];
  openId: string | null;
  disabled: boolean;
  onOpen: (item: SavedTranscript) => void;
  onDelete: (item: SavedTranscript) => void;
};

export default function SavedList({ items, openId, disabled, onOpen, onDelete }: Props) {
  if (items.length === 0) return null;
  const button = "text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors disabled:opacity-50";
  return (
    <details className="card px-4 py-3">
      <summary className="text-sm text-slate-300 cursor-pointer">🕘 Transcriptions enregistrées ({items.length})</summary>
      <p className="text-xs text-slate-500 mt-2">
        Gardées dans ce navigateur, sans le son. Elles disparaissent si vous effacez ses données : exportez en Word les
        textes importants.
      </p>
      <ul className="mt-2 divide-y divide-slate-800">
        {items.map((item) => (
          <li key={item.run.id} className="py-2 flex flex-wrap items-center justify-between gap-2">
            <div className="min-w-0">
              <p className="text-sm text-slate-200 truncate">{item.run.fileName}</p>
              <p className="text-xs text-slate-500">
                {formatSavedAt(item.savedAt)} · {ENGINES[item.run.engine].title} ·{" "}
                {countDone(item.segments) === item.run.parts.length
                  ? "complète"
                  : `partie ${countDone(item.segments)}/${item.run.parts.length}`}
                {item.run.isTrial && " · essai"}
                {item.run.hasSpeakers && " · voix"}
                {item.minutes && " · compte rendu"}
                {item.isEdited && " · corrigée"}
              </p>
            </div>
            <div className="flex gap-2">
              <button onClick={() => onOpen(item)} disabled={disabled || item.run.id === openId} className={button}>
                {item.run.id === openId ? "Ouverte" : "Ouvrir"}
              </button>
              <button
                onClick={() => onDelete(item)}
                disabled={disabled}
                aria-label={`Supprimer ${item.run.fileName}`}
                className={button}
              >
                🗑️
              </button>
            </div>
          </li>
        ))}
      </ul>
    </details>
  );
}
