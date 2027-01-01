"use client";

import { useEffect, useRef, useState } from "react";
import { openAudio, planParts, type AudioSource } from "@/lib/audioSource";

type Part = { name: string; start: number; end: number; blob: Blob; url: string };

type DirectoryHandle = {
  getFileHandle: (
    name: string,
    options?: { create: boolean }
  ) => Promise<{ createWritable: () => Promise<WritableStream & { close: () => Promise<void> }> }>;
};
type WindowWithPicker = Window & {
  showDirectoryPicker?: (options: { mode: "readwrite" }) => Promise<DirectoryHandle>;
};

const DURATIONS = [1, 3, 5, 10, 15, 30];

const formatDuration = (seconds: number) => {
  const total = Math.round(seconds);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = String(total % 60).padStart(2, "0");
  return h > 0 ? `${h}:${String(m).padStart(2, "0")}:${s}` : `${m}:${s}`;
};

const formatSize = (bytes: number) => `${(bytes / (1024 * 1024)).toFixed(1)} Mo`;

const download = (part: Part) => {
  const link = document.createElement("a");
  link.href = part.url;
  link.download = part.name;
  link.click();
};

export default function SplitTab({ onTranscribe }: { onTranscribe: (file: File) => void }) {
  const [file, setFile] = useState<File | null>(null);
  const [source, setSource] = useState<AudioSource | null>(null);
  const [minutes, setMinutes] = useState("10");
  const [atSilences, setAtSilences] = useState(true);
  const [prefix, setPrefix] = useState("");
  const [parts, setParts] = useState<Part[]>([]);
  const [busy, setBusy] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  // Libérer les liens des anciennes parties
  useEffect(() => () => parts.forEach((part) => URL.revokeObjectURL(part.url)), [parts]);

  const partSec = Number(minutes.replace(",", ".")) * 60;
  const isValidLength = partSec >= 10;

  const run = async (label: string, task: () => Promise<void>) => {
    setBusy(label);
    setError(null);
    setMessage(null);
    try {
      await task();
    } catch (err) {
      if ((err as Error)?.name !== "AbortError") {
        setError(err instanceof Error ? err.message : "Le découpage a échoué.");
      }
    } finally {
      setBusy(null);
    }
  };

  const choose = (chosen: File) =>
    run("Lecture du fichier…", async () => {
      setFile(chosen);
      setSource(null);
      setParts([]);
      setPrefix(chosen.name.replace(/\.[^.]+$/, ""));
      setSource(await openAudio(chosen));
    });

  const split = () =>
    run(atSilences ? "Recherche des silences…" : "Découpage…", async () => {
      if (!source) return;
      const ranges = await planParts(source, partSec, { atSilences });
      const digits = Math.max(2, String(ranges.length).length);
      const base = prefix.trim().replace(/[\\/:*?"<>|]+/g, "_") || "audio";
      setParts(
        ranges.map((range, index) => {
          const blob = source.slice(range);
          const number = String(index + 1).padStart(digits, "0");
          return { ...range, blob, name: `${base}_partie${number}.${source.extension}`, url: URL.createObjectURL(blob) };
        })
      );
    });

  const saveAll = () =>
    run("Enregistrement…", async () => {
      const picker = (window as WindowWithPicker).showDirectoryPicker;
      if (!picker) {
        for (const part of parts) {
          download(part);
          await new Promise((resolve) => setTimeout(resolve, 400));
        }
        return;
      }
      const folder = await picker.call(window, { mode: "readwrite" });
      const existing = await Promise.all(
        parts.map((part) => folder.getFileHandle(part.name).then(() => true, () => false))
      );
      const count = existing.filter(Boolean).length;
      if (count > 0 && !window.confirm(`${count} fichier(s) du même nom existent déjà dans ce dossier. Les remplacer ?`)) return;
      for (const [index, part] of parts.entries()) {
        setBusy(`Enregistrement ${index + 1}/${parts.length}…`);
        const handle = await folder.getFileHandle(part.name, { create: true });
        await part.blob.stream().pipeTo(await handle.createWritable());
      }
      setMessage(`${parts.length} fichier(s) enregistré(s) dans le dossier choisi.`);
    });

  const button = "text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors";

  return (
    <div className="space-y-5">
      <div
        onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
        onDragLeave={() => setIsDragging(false)}
        onDrop={(e) => {
          e.preventDefault();
          setIsDragging(false);
          const dropped = e.dataTransfer.files[0];
          if (dropped && !busy) choose(dropped);
        }}
        onClick={() => !busy && inputRef.current?.click()}
        className={`card p-8 text-center transition-colors ${busy ? "opacity-60" : "cursor-pointer"} ${
          isDragging ? "border-blue-500 bg-blue-950/30" : "hover:bg-slate-800/50"
        }`}
      >
        <input
          ref={inputRef}
          type="file"
          aria-label="Fichier à découper"
          accept="audio/*,video/*,.m4a,.aac,.flac,.opus,.ogg"
          className="hidden"
          onChange={(e) => {
            const chosen = e.target.files?.[0];
            if (chosen) choose(chosen);
            e.target.value = "";
          }}
        />
        <div className="text-4xl mb-3">✂️</div>
        {file ? (
          <>
            <p className="text-white font-medium text-sm">{file.name}</p>
            <p className="text-slate-400 text-xs mt-1">
              {formatSize(file.size)}
              {source && ` · ${formatDuration(source.duration)}`}
            </p>
            <p className="text-blue-400 text-xs mt-1">Cliquer pour changer de fichier</p>
          </>
        ) : (
          <>
            <p className="text-slate-300 text-sm">Glisser un fichier à découper ici</p>
            <p className="text-slate-500 text-xs mt-1">ou cliquer pour sélectionner</p>
            <p className="text-slate-500 text-xs mt-2">
              WAV et MP3 : toutes tailles, qualité d&apos;origine. Autres formats : parties en WAV mono 16 kHz.
            </p>
          </>
        )}
      </div>

      {source && (
        <div className="card px-4 py-4 space-y-4">
          <div className="space-y-2">
            <span className="text-sm text-slate-400">Durée de chaque partie</span>
            <div className="flex flex-wrap gap-2">
              {DURATIONS.map((value) => (
                <button
                  key={value}
                  onClick={() => setMinutes(String(value))}
                  aria-pressed={minutes === String(value)}
                  className={`px-3 py-1.5 rounded-lg text-sm transition-colors ${
                    minutes === String(value) ? "bg-blue-600 text-white" : "bg-slate-700 text-slate-300 hover:bg-slate-600"
                  }`}
                >
                  {value} min
                </button>
              ))}
              <label className="flex items-center gap-2 text-sm text-slate-400">
                Autre
                <input
                  type="text"
                  inputMode="decimal"
                  value={minutes}
                  onChange={(e) => setMinutes(e.target.value)}
                  className="w-16 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1.5 text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
                />
                min
              </label>
            </div>
            <p className="text-xs text-slate-500">
              {isValidLength
                ? `Environ ${Math.max(1, Math.ceil(source.duration / partSec))} partie(s).`
                : "Indiquez au moins 10 secondes, soit 0,17 minute."}
            </p>
          </div>

          <label className="flex items-center gap-2 text-sm text-slate-300">
            <input type="checkbox" checked={atSilences} onChange={(e) => setAtSilences(e.target.checked)} />
            Couper dans les silences, pour ne pas couper un mot
          </label>

          <label className="block text-sm text-slate-400 space-y-1">
            <span>Nom des fichiers</span>
            <input
              type="text"
              dir="auto"
              value={prefix}
              onChange={(e) => setPrefix(e.target.value)}
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-white focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
          </label>

          <button
            onClick={split}
            disabled={!!busy || !isValidLength}
            className="w-full py-3 rounded-xl font-medium text-sm transition-all bg-blue-600 hover:bg-blue-700 text-white disabled:bg-slate-700 disabled:text-slate-500 disabled:cursor-not-allowed"
          >
            ✂️ Découper
          </button>
        </div>
      )}

      {busy && <p className="text-sm text-slate-400 text-center animate-pulse">{busy}</p>}
      {message && <p className="text-sm text-green-400 text-center">✅ {message}</p>}
      {error && (
        <div className="bg-red-950/50 border border-red-800 text-red-300 text-sm px-4 py-3 rounded-xl">⚠️ {error}</div>
      )}

      {parts.length > 0 && (
        <div className="card p-4 space-y-4">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <h3 className="text-sm font-medium text-slate-300">✅ {parts.length} partie(s)</h3>
            <button onClick={saveAll} disabled={!!busy} className={button}>📂 Tout enregistrer</button>
          </div>
          {parts.map((part, index) => (
            <div key={part.url} className="space-y-2 border-t border-slate-800 pt-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <p className="text-xs text-slate-400">
                  <span className="text-slate-200">Partie {index + 1}</span> · {formatDuration(part.start)} –{" "}
                  {formatDuration(part.end)} · {formatSize(part.blob.size)}
                </p>
                <div className="flex gap-2">
                  <button onClick={() => download(part)} className={button}>⬇️ Télécharger</button>
                  <button
                    onClick={() => onTranscribe(new File([part.blob], part.name, { type: part.blob.type }))}
                    className={button}
                  >
                    📝 Transcrire
                  </button>
                </div>
              </div>
              <audio controls preload="none" src={part.url} className="w-full h-10" />
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
