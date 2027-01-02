"use client";

import { useState } from "react";
import { exportWord } from "@/lib/exportWord";
import {
  LABELS, SECTION_IDS, formatMinutes, type Minutes, type MinutesItem, type MinutesLanguage, type SectionId,
} from "@/lib/minutes";
import type { Segment } from "@/lib/savedTranscripts";

type Props = {
  minutes: Minutes | null;
  segments: Segment[];
  documentName: string;
  isBusy: boolean;
  isReady: boolean; // la transcription n'est pas en cours
  hasAudio: boolean;
  error: string | null;
  onWrite: (context: string, language: MinutesLanguage) => void;
  onChange: (minutes: Minutes) => void;
  onListen: (index: number) => void;
};

const LANGUAGE_KEY = "minutes_language";

/** Dernière langue choisie pour un compte rendu, gardée sur l'appareil. */
function savedLanguage(): MinutesLanguage | null {
  try {
    const value = localStorage.getItem(LANGUAGE_KEY);
    return value === "fr" || value === "ar" ? value : null;
  } catch {
    return null;
  }
}

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

const field =
  "w-full bg-slate-800/60 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500";
const button = "text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors";

export default function MinutesPanel({
  minutes, segments, documentName, isBusy, isReady, hasAudio, error, onWrite, onChange, onListen,
}: Props) {
  const [context, setContext] = useState(minutes?.context ?? "");
  const [language, setLanguage] = useState<MinutesLanguage>(() => savedLanguage() ?? minutes?.language ?? "fr");

  const unread = segments.filter((segment) => !segment.isReviewed && segment.text.trim()).length;
  const toCheck = minutes ? SECTION_IDS.flatMap((id) => minutes.sections[id]).filter((item) => item.needsCheck).length : 0;

  const changeItem = (id: SectionId, index: number, change: Partial<MinutesItem> | null) => {
    if (!minutes) return;
    const items = minutes.sections[id].flatMap((item, i) =>
      i !== index ? [item] : change === null ? [] : [{ ...item, ...change }]
    );
    onChange({ ...minutes, sections: { ...minutes.sections, [id]: items } });
  };

  const changeLanguage = (chosen: MinutesLanguage) => {
    setLanguage(chosen);
    try { localStorage.setItem(LANGUAGE_KEY, chosen); } catch {}
  };

  const write = () => {
    if (minutes && !window.confirm("Le compte rendu actuel sera remplacé, avec vos modifications. Continuer ?")) return;
    onWrite(context, language);
  };

  return (
    <div
      className="bg-slate-800/40 border border-slate-700 rounded-lg p-3 space-y-3"
      // Les raccourcis de relecture avec Ctrl ne doivent pas agir depuis ce panneau
      onKeyDown={(e) => { if (e.ctrlKey) e.stopPropagation(); }}
    >
      <p className="text-sm text-slate-300">📋 Compte rendu de réunion</p>
      <textarea
        dir="auto"
        rows={3}
        aria-label="Objet, date et participants"
        value={context}
        disabled={isBusy}
        onChange={(e) => {
          setContext(e.target.value);
          if (minutes) onChange({ ...minutes, context: e.target.value });
        }}
        placeholder={"Facultatif : objet, date, lieu, participants.\nL'application ne peut pas les deviner."}
        className={field}
      />
      <div className="flex flex-wrap items-center gap-2">
        <label className="text-sm text-slate-400">
          Rédiger en{" "}
          <select
            value={language}
            disabled={isBusy}
            onChange={(e) => changeLanguage(e.target.value as MinutesLanguage)}
            className="bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-white"
          >
            <option value="fr">français</option>
            <option value="ar">arabe</option>
          </select>
        </label>
        <button
          onClick={write}
          disabled={isBusy || !isReady}
          className="text-sm px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors disabled:bg-slate-700 disabled:text-slate-500"
        >
          {isBusy ? "⏳ Rédaction en cours…" : minutes ? "Rédiger à nouveau" : "Rédiger le compte rendu"}
        </button>
      </div>
      <p className="text-xs text-slate-500">Le texte de la transcription est envoyé à Google (Gemini), sans le son.</p>
      {unread > 0 && (
        <p className="text-xs text-amber-300">
          ⚠️ {unread} passage(s) non relu(s) : les erreurs de transcription se retrouveront dans le compte rendu.
        </p>
      )}
      {error && <p className="text-sm text-red-300">⚠️ {error}</p>}

      {minutes && (
        <div className="space-y-4 border-t border-slate-700 pt-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-xs text-slate-400">
              {toCheck > 0
                ? `⚠️ ${toCheck} point(s) à vérifier : leur citation est introuvable dans le texte.`
                : "Réécoutez la source de chaque décision et de chaque action avant de diffuser."}
            </p>
            <div className="flex gap-2">
              <button
                onClick={() =>
                  exportWord(formatMinutes(minutes), `${documentName.replace(/\.[^.]+$/, "")}_compte-rendu.docx`, LABELS[minutes.language].title)
                }
                className={button}
              >
                📝 Word
              </button>
              <button
                onClick={() => navigator.clipboard.writeText(formatMinutes(minutes).replace(/^## /gm, ""))}
                aria-label="Copier le compte rendu"
                className={button}
              >
                📋
              </button>
            </div>
          </div>
          {SECTION_IDS.map((id) => (
            <section key={id} className="space-y-2">
              <h4 dir="auto" className="text-sm font-medium text-white">{LABELS[minutes.language][id]}</h4>
              {minutes.sections[id].length === 0 && (
                <p dir="auto" className="text-xs text-slate-500">{LABELS[minutes.language].none}</p>
              )}
              {minutes.sections[id].map((item, index) => (
                <div key={index} className={`space-y-1 rounded-lg ${item.needsCheck ? "ring-1 ring-amber-600 p-2" : ""}`}>
                  <textarea
                    dir="auto"
                    aria-label={`${LABELS.fr[id]} ${index + 1}`}
                    rows={Math.max(1, Math.ceil(item.text.length / 60))}
                    value={item.text}
                    onChange={(e) => changeItem(id, index, { text: e.target.value })}
                    className={field}
                  />
                  {id === "actions" && (
                    <div className="grid grid-cols-2 gap-2">
                      {(["owner", "deadline"] as const).map((key) => (
                        <input
                          key={key}
                          type="text"
                          dir="auto"
                          aria-label={`${LABELS.fr[key]} de l'action ${index + 1}`}
                          value={item[key] ?? ""}
                          placeholder={`${LABELS.fr[key]} : non précisé`}
                          onChange={(e) => changeItem(id, index, { [key]: e.target.value })}
                          className={field}
                        />
                      ))}
                    </div>
                  )}
                  <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs">
                    {item.sources.map((source) => (
                      <button
                        key={source}
                        onClick={() => onListen(source)}
                        title={hasAudio ? "Écouter ce passage" : "Aller à ce passage"}
                        className="text-blue-400 hover:underline"
                      >
                        {hasAudio ? "🎧" : "↓"} {formatTime(segments[source]?.start ?? 0)}
                      </button>
                    ))}
                    {item.quote && <span dir="auto" className="text-slate-500">« {item.quote} »</span>}
                    {item.needsCheck && (
                      <button onClick={() => changeItem(id, index, { needsCheck: false })} className="text-amber-300 hover:underline">
                        ⚠️ À vérifier · marquer comme vérifié
                      </button>
                    )}
                    <button
                      onClick={() => changeItem(id, index, null)}
                      aria-label={`Supprimer : ${item.text.slice(0, 40)}`}
                      className="ml-auto text-slate-500 hover:text-white"
                    >
                      🗑️
                    </button>
                  </div>
                </div>
              ))}
            </section>
          ))}
        </div>
      )}
    </div>
  );
}
