"use client";

import { useEffect, useRef, useState, type RefObject } from "react";
import { isApp } from "@/lib/phone";

const SPEEDS = [0.5, 0.75, 1, 1.25, 1.5, 1.75, 2];
const SKIP_SEC = 5;

const SHORTCUTS = [
  ["Échap", "Écouter ou mettre en pause"],
  ["Alt + ←", `Reculer de ${SKIP_SEC} secondes`],
  ["Alt + →", `Avancer de ${SKIP_SEC} secondes`],
  ["Alt + ↑ / ↓", "Accélérer / ralentir"],
  ["Ctrl + Entrée", "Marquer comme relu et passer au suivant"],
  ["Ctrl + ↑ / ↓", "Passage précédent / suivant"],
];

const formatTime = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

type Props = {
  audioRef: RefObject<HTMLAudioElement | null>;
  hasAudio: boolean;
  active: number | null;
  total: number;
  reviewed: number;
  /** Lance ou arrête l'écoute du passage en cours. */
  onToggle: () => void;
  onMove: (step: 1 | -1) => void;
  onValidate: () => void;
};

/** Commandes de relecture, utilisables au clavier sans quitter le texte. */
export default function ReviewBar({
  audioRef, hasAudio, active, total, reviewed, onToggle, onMove, onValidate,
}: Props) {
  const [isPlaying, setIsPlaying] = useState(false);
  const [time, setTime] = useState(0);
  const [speed, setSpeed] = useState(1);
  const [showHelp, setShowHelp] = useState(false);

  // L'état de lecture est suivi ici, pour ne pas redessiner tous les passages à chaque instant
  useEffect(() => {
    const player = audioRef.current;
    if (!player || !hasAudio) return;
    const update = () => {
      setIsPlaying(!player.paused);
      setTime(player.currentTime);
    };
    const events = ["play", "pause", "timeupdate", "seeked", "ended"];
    events.forEach((event) => player.addEventListener(event, update));
    update();
    return () => events.forEach((event) => player.removeEventListener(event, update));
  }, [audioRef, hasAudio]);

  useEffect(() => {
    const player = audioRef.current;
    if (!player) return;
    player.defaultPlaybackRate = speed;
    player.playbackRate = speed;
  }, [audioRef, hasAudio, speed]);

  const skip = (seconds: number) => {
    const player = audioRef.current;
    if (player) player.currentTime = Math.max(0, player.currentTime + seconds);
  };
  const changeSpeed = (step: 1 | -1) =>
    setSpeed((current) => SPEEDS[Math.min(SPEEDS.length - 1, Math.max(0, SPEEDS.indexOf(current) + step))]);

  const handleKey = (event: KeyboardEvent) => {
    if (event.isComposing || event.metaKey || event.shiftKey) return;
    const { key, ctrlKey, altKey } = event;
    let action: (() => void) | undefined;
    // AltGr envoie Ctrl + Alt : les deux ensemble ne déclenchent rien
    if (!ctrlKey && !altKey) {
      if (key === "Escape") action = onToggle;
    } else if (altKey && !ctrlKey) {
      if (key === "ArrowLeft") action = () => skip(-SKIP_SEC);
      if (key === "ArrowRight") action = () => skip(SKIP_SEC);
      if (key === "ArrowUp") action = () => changeSpeed(1);
      if (key === "ArrowDown") action = () => changeSpeed(-1);
    } else if (ctrlKey && !altKey) {
      if (key === "Enter") action = onValidate;
      if (key === "ArrowUp") action = () => onMove(-1);
      if (key === "ArrowDown") action = () => onMove(1);
    }
    if (!action) return;
    event.preventDefault();
    // Une touche maintenue ne doit pas valider plusieurs passages
    if (!event.repeat || altKey) action();
  };
  const handleKeyRef = useRef(handleKey);
  useEffect(() => {
    handleKeyRef.current = handleKey;
  });
  useEffect(() => {
    const listener = (event: KeyboardEvent) => handleKeyRef.current(event);
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);

  // Garde le curseur dans le texte quand on clique sur une commande
  const keepFocus = (event: React.MouseEvent) => event.preventDefault();
  const button =
    "h-9 min-w-9 px-2 rounded-lg bg-slate-700 hover:bg-slate-600 text-sm text-white transition-colors disabled:opacity-40";

  return (
    <div
      role="region"
      aria-label="Relecture"
      className="fixed pb-[env(safe-area-inset-bottom)] bottom-0 inset-x-0 z-30 border-t border-slate-700 bg-slate-900/95 backdrop-blur"
    >
      <div className="max-w-2xl mx-auto px-4 py-2 space-y-2">
        {showHelp && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs text-slate-300 pb-1">
            {SHORTCUTS.map(([keys, label]) => (
              <div key={keys} className="contents">
                <dt className="font-mono text-blue-300 whitespace-nowrap">{keys}</dt>
                <dd>{label}</dd>
              </div>
            ))}
          </dl>
        )}
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div className="flex items-center gap-1.5">
            <button onMouseDown={keepFocus} onClick={() => skip(-SKIP_SEC)} disabled={!hasAudio} className={button} title="Alt + ←" aria-label="Reculer de 5 secondes">
              −5 s
            </button>
            <button onMouseDown={keepFocus} onClick={onToggle} disabled={!hasAudio} className={`${button} bg-blue-600 hover:bg-blue-700`} title="Échap" aria-label={isPlaying ? "Pause" : "Écouter"}>
              {isPlaying ? "⏸" : "▶"}
            </button>
            <button onMouseDown={keepFocus} onClick={() => skip(SKIP_SEC)} disabled={!hasAudio} className={button} title="Alt + →" aria-label="Avancer de 5 secondes">
              +5 s
            </button>
            <select
              aria-label="Vitesse"
              title="Alt + ↑ / ↓"
              value={speed}
              disabled={!hasAudio}
              onChange={(event) => setSpeed(Number(event.target.value))}
              className="h-9 rounded-lg bg-slate-700 px-1.5 text-sm text-white disabled:opacity-40"
            >
              {SPEEDS.map((value) => (
                <option key={value} value={value}>×{String(value).replace(".", ",")}</option>
              ))}
            </select>
            <span className="text-xs text-slate-400 tabular-nums">{hasAudio ? formatTime(time) : "sans son"}</span>
          </div>
          <div className="flex items-center gap-1.5">
            <span className="text-xs text-slate-400 whitespace-nowrap">
              {active !== null && `Passage ${active + 1} · `}{reviewed}/{total} relus
            </span>
            <button onMouseDown={keepFocus} onClick={onValidate} className={`${button} bg-green-700 hover:bg-green-600`} title="Ctrl + Entrée">
              ✓ Relu, suivant
            </button>
            {!isApp() && (
              <button onClick={() => setShowHelp(!showHelp)} aria-expanded={showHelp} aria-label="Raccourcis clavier" className={button}>
                ⌨️
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
