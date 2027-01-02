"use client";

import { useState, useEffect, useRef, useCallback } from "react";
import { exportWord } from "@/lib/exportWord";
import {
  ENGINES, MAX_AUTO_WAIT_MS, PROVIDERS, ServiceError, formatWait, parseVocabulary, transcribe, transcribeWords,
  type EngineId, type Provider, type SpokenLanguage,
} from "@/lib/services";
import { openAudio, planParts, speechFlac, speechWav, type AudioSource } from "@/lib/audioSource";
import { SPEAKER_PART_SEC, formatTranscript, joinSamples, pickSamples, toSegments } from "@/lib/speakers";
import { SUBTITLE_FORMATS, hasWordTimes, toSrt, type SubtitleFormat } from "@/lib/subtitles";
import SplitTab from "@/components/SplitTab";
import { writeMinutes, type Minutes, type MinutesLanguage } from "@/lib/minutes";
import MinutesPanel from "@/components/MinutesPanel";
import Link from "next/link";
import { Phone, deliver, getDictation, isApp, type Dictation } from "@/lib/phone";
import ReviewBar from "@/components/ReviewBar";
import SavedList, { formatSavedAt } from "@/components/SavedList";
import {
  countDone, deleteSaved, listSaved, saveTranscript,
  type PartRange, type Run, type SavedTranscript, type Segment, type SpeakerNames,
} from "@/lib/savedTranscripts";

// ─── Types ────────────────────────────────────────────────────────────────────

type TranscriptEntry = {
  id: number;
  text: string;
  isFinal: boolean;
  timestamp: Date;
};

type Language = SpokenLanguage & {
  code: string;
  label: string;
  flag: string;
};

type Tab = "mic" | "file" | "split";

// ─── Constants ────────────────────────────────────────────────────────────────

const LANGUAGES: Language[] = [
  { code: "fr-FR", label: "Français", flag: "🇫🇷", groqLang: "fr", geminiLang: "fr-FR" },
  { code: "en-US", label: "English", flag: "🇺🇸", groqLang: "en", geminiLang: "en-US" },
  { code: "ar-SA", label: "العربية", flag: "🇸🇦", groqLang: "ar" },
  {
    // Détection automatique : la darija mêle arabe, français et amazigh
    code: "ar-MA",
    label: "Darija (MA)",
    flag: "🇲🇦",
    isDarija: true,
    groqPrompt: "الدارجة المغربية، اللهجة المغربية، Darija marocaine, dialecte marocain",
  },
  { code: "es-ES", label: "Español", flag: "🇪🇸", groqLang: "es" },
  { code: "de-DE", label: "Deutsch", flag: "🇩🇪", groqLang: "de", geminiLang: "de-DE" },
];

const TRIAL_SEC = 120;
const VOCABULARY_KEY = "vocabulary";
const MIC_KEY = "mic_entries";
const DIRECT_MAX_BYTES = 24 * 1024 * 1024; // pour Groq : en dessous, envoi sans conversion
const DIRECT_FORMATS = ["flac", "mp3", "mp4", "mpeg", "mpga", "m4a", "ogg", "wav", "webm"];

/** Transcription en cours, conservée après une erreur pour pouvoir la reprendre. */
type Job = {
  parts: PartRange[];
  source: AudioSource | null; // null : fichier envoyé tel quel
  getAudio: (index: number) => Promise<{ blob: Blob; name: string }>;
};

const formatPosition = (seconds: number) =>
  `${Math.floor(seconds / 60)}:${String(Math.floor(seconds % 60)).padStart(2, "0")}`;

// ─── Helpers ─────────────────────────────────────────────────────────────────

function formatTime(date: Date) {
  return date.toLocaleTimeString("fr-FR", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
  });
}

function formatDuration(seconds: number) {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  return h > 0 ? `${h}h${m.toString().padStart(2, "0")}m` : `${m}m${s.toString().padStart(2, "0")}s`;
}

const exportTXT = (text: string, name: string, type = "text/plain") =>
  deliver([{ name, blob: new Blob([text], { type: `${type};charset=utf-8` }) }]);

function escapeHtml(value: string) {
  return value
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&#39;");
}

function exportPDF(text: string, filename: string) {
  const html = `<!DOCTYPE html>
<html lang="fr">
<head>
<meta charset="UTF-8">
<title>${escapeHtml(filename)}</title>
<style>
  body { font-family: Arial, sans-serif; max-width: 800px; margin: 40px auto; padding: 0 20px; color: #222; line-height: 1.7; }
  h1 { font-size: 1.4em; border-bottom: 2px solid #2563eb; padding-bottom: 8px; color: #1e3a8a; }
  .meta { font-size: 0.85em; color: #555; margin-bottom: 24px; }
  p { text-align: justify; }
</style>
</head>
<body>
<h1>Transcription Audio</h1>
<div class="meta">Généré le ${new Date().toLocaleString("fr-FR")} | Application Transcription Audio</div>
${text
  .split("\n")
  .map((line) => `<p dir="${/[\u0600-\u06FF]/.test(line) ? "rtl" : "ltr"}">${escapeHtml(line)}</p>`)
  .join("\n")}
</body>
</html>`;
  if (isApp()) {
    void Phone.print({ html, name: filename }); // Android propose « Enregistrer au format PDF »
    return;
  }
  const blob = new Blob([html], { type: "text/html;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const win = window.open(url, "_blank");
  if (win) {
    win.onload = () => {
      win.print();
      URL.revokeObjectURL(url);
    };
  }
}

// ─── Main Component ───────────────────────────────────────────────────────────

export default function TranscriptionApp() {
  // — Tabs
  const [activeTab, setActiveTab] = useState<Tab>("mic");

  // — Language
  const [language, setLanguage] = useState<Language>(LANGUAGES[0]);
  const [showLangModal, setShowLangModal] = useState(false);
  const languageRef = useRef(language);

  // — Mic tab
  const [isListening, setIsListening] = useState(false);
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [interim, setInterim] = useState("");
  const [isSupported, setIsSupported] = useState(true);
  const [micError, setMicError] = useState<string | null>(null);
  const recognitionRef = useRef<Dictation | null>(null);
  const idCounterRef = useRef(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const restartRef = useRef(false);

  // — File tab
  const [apiKeys, setApiKeys] = useState<Record<Provider, string>>({ groq: "", gemini: "" });
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isDragging, setIsDragging] = useState(false);
  const [isTranscribing, setIsTranscribing] = useState(false);
  const [fileProgressText, setFileProgressText] = useState("");
  const [segments, setSegments] = useState<Segment[]>([]);
  const [isEdited, setIsEdited] = useState(false);
  const [fileError, setFileError] = useState<string | null>(null);
  const [audioUrl, setAudioUrl] = useState<string | null>(null);
  const [engine, setEngine] = useState<EngineId>("gemini-literal");
  const [isTrial, setIsTrial] = useState(false);
  const [wantsSpeakers, setWantsSpeakers] = useState(false);
  const [names, setNames] = useState<SpeakerNames>({});
  const [showSubtitles, setShowSubtitles] = useState(false);
  const [minutes, setMinutes] = useState<Minutes | null>(null);
  const [showMinutes, setShowMinutes] = useState(false);
  const [isWritingMinutes, setIsWritingMinutes] = useState(false);
  const [minutesError, setMinutesError] = useState<string | null>(null);
  const [active, setActive] = useState<number | null>(null); // passage en cours de relecture
  const [vocabulary, setVocabulary] = useState("");
  // Réglages et nombre de parties de la transcription affichée
  const [run, setRun] = useState<Run | null>(null);
  const [saved, setSaved] = useState<SavedTranscript[]>([]);
  const [isSaveFailing, setIsSaveFailing] = useState(false);
  const [reminder, setReminder] = useState<SavedTranscript | null>(null);
  const [isWaiting, setIsWaiting] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);
  const audioRef = useRef<HTMLAudioElement>(null);
  const jobRef = useRef<Job | null>(null);
  const stopRef = useRef(false);
  const pauseAtRef = useRef<number | null>(null);

  const provider = ENGINES[engine].provider;
  const hasSpeakers = wantsSpeakers && engine === "gemini-literal";
  const isArabic = (run?.languageCode ?? language.code).startsWith("ar");
  const defaultName = (speaker: number) => `${isArabic ? "متكلم" : "Intervenant"} ${speaker + 1}`;
  const nameOf = (speaker: number) => names[speaker]?.trim() || defaultName(speaker);
  const speakerIds = [...new Set(segments.flatMap(({ speaker }) => (speaker === undefined ? [] : [speaker])))].sort(
    (a, b) => a - b
  );
  const doneParts = countDone(segments);
  const fileTranscript = formatTranscript(segments, nameOf);
  const documentName = run?.fileName ?? selectedFile?.name ?? "transcription";
  const isComplete = run !== null && doneParts === run.parts.length;
  const canResume =
    !isTranscribing && run !== null && !isComplete &&
    run.engine === engine && run.isTrial === isTrial && !!run.hasSpeakers === hasSpeakers;

  // ── Keep languageRef in sync
  useEffect(() => {
    languageRef.current = language;
  }, [language]);

  // ── Libérer l'ancien fichier du lecteur audio
  useEffect(() => {
    return () => {
      if (audioUrl) URL.revokeObjectURL(audioUrl);
    };
  }, [audioUrl]);

  // ── Check browser support
  useEffect(() => {
    if (!getDictation()) setIsSupported(false);
  }, []);

  // ── Auto-scroll mic transcript
  useEffect(() => {
    if (scrollRef.current) {
      scrollRef.current.scrollTop = scrollRef.current.scrollHeight;
    }
  }, [entries, interim]);

  // ── Relire les clés API de la session
  useEffect(() => {
    try {
      setApiKeys({
        groq: sessionStorage.getItem(PROVIDERS.groq.storageKey) ?? "",
        gemini: sessionStorage.getItem(PROVIDERS.gemini.storageKey) ?? "",
      });
    } catch {}
  }, []);

  // ── Retrouver les transcriptions et la dictée de la dernière visite
  useEffect(() => {
    const found = listSaved();
    setSaved(found);
    setReminder(found[0] ?? null);
    try {
      const dictated: TranscriptEntry[] = JSON.parse(localStorage.getItem(MIC_KEY) ?? "[]");
      if (dictated.length === 0) return;
      idCounterRef.current = Math.max(...dictated.map((entry) => entry.id)) + 1;
      setEntries(dictated.map((entry) => ({ ...entry, timestamp: new Date(entry.timestamp) })));
    } catch {}
  }, []);

  // ── Enregistrer la transcription à chaque changement
  useEffect(() => {
    if (!run || segments.length === 0) return;
    let isPending = true;
    const save = () => {
      if (!isPending) return;
      isPending = false;
      const ok = saveTranscript({ run, segments, isEdited, names, minutes, savedAt: Date.now() });
      setIsSaveFailing(!ok);
      setSaved(listSaved());
    };
    const timer = setTimeout(save, 400);
    window.addEventListener("pagehide", save);
    return () => {
      clearTimeout(timer);
      window.removeEventListener("pagehide", save);
      save(); // rien ne se perd si le texte change avant la fin du délai
    };
  }, [run, segments, isEdited, names, minutes]);

  // ── Dernière version des passages, pour la boucle de transcription
  const segmentsRef = useRef(segments);
  const runIdRef = useRef<string | null>(null);
  useEffect(() => {
    segmentsRef.current = segments;
  }, [segments]);
  useEffect(() => {
    runIdRef.current = run?.id ?? null;
  }, [run]);

  // ── Relire le vocabulaire, gardé d'une visite à l'autre
  useEffect(() => {
    try { setVocabulary(localStorage.getItem(VOCABULARY_KEY) ?? ""); } catch {}
  }, []);

  const changeVocabulary = (text: string) => {
    setVocabulary(text);
    try { localStorage.setItem(VOCABULARY_KEY, text); } catch {}
  };

  // ─────────────────────────── MIC TAB LOGIC ──────────────────────────────────

  const startListening = useCallback(() => {
    setMicError(null);
    const SR = getDictation();
    if (!SR) return;

    const recognition = new SR();
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.lang = languageRef.current.code;

    recognition.onstart = () => setIsListening(true);
    recognition.onend = () => {
      setIsListening(false);
      setInterim("");
      if (restartRef.current) {
        restartRef.current = false;
        setTimeout(() => startListening(), 80);
      }
    };
    recognition.onerror = (e) => {
      const msgs: Record<string, string> = {
        "not-allowed": "Accès au microphone refusé.",
        "no-speech": "Aucune parole détectée.",
        network: "Erreur réseau.",
        "service-not-allowed": "La dictée n'est pas disponible sur ce téléphone. Installez ou activez l'application Google.",
        "language-not-supported": "Cette langue n'est pas disponible pour la dictée sur ce téléphone.",
      };
      setMicError(
        e.error.startsWith("service ")
          ? `La dictée du téléphone ne répond pas (code ${e.error.slice(8)}). Vérifiez que l'application Google est installée, à jour et autorisée à utiliser le microphone.`
          : msgs[e.error] ?? `Erreur: ${e.error}`
      );
      setIsListening(false);
    };
    recognition.onresult = (event) => {
      let interimText = "";
      for (let i = event.resultIndex; i < event.results.length; i++) {
        const result = event.results[i];
        if (result.isFinal) {
          const text = result[0].transcript.trim();
          if (text) {
            setEntries((prev) => [
              ...prev,
              { id: idCounterRef.current++, text, isFinal: true, timestamp: new Date() },
            ]);
          }
          setInterim("");
        } else {
          interimText += result[0].transcript;
        }
      }
      setInterim(interimText);
    };

    recognitionRef.current = recognition;
    recognition.start();
  }, []);

  const stopListening = useCallback(() => {
    recognitionRef.current?.stop();
    setIsListening(false);
    setInterim("");
  }, []);

  const toggleListening = () => {
    if (isListening) stopListening();
    else startListening();
  };

  // ── Écran allumé pendant une dictée ou une transcription : Android suspend sinon l'application
  const isWorking = isListening || isTranscribing;
  useEffect(() => {
    if (isApp()) void Phone.keepAwake({ on: isWorking });
  }, [isWorking]);

  const clearMic = () => {
    stopListening();
    setEntries([]);
    setInterim("");
    setMicError(null);
  };

  // Après le premier affichage seulement : sinon la dictée enregistrée serait écrasée par une liste vide
  const isMicLoadedRef = useRef(false);
  useEffect(() => {
    if (!isMicLoadedRef.current) {
      isMicLoadedRef.current = true;
      return;
    }
    try {
      if (entries.length > 0) localStorage.setItem(MIC_KEY, JSON.stringify(entries));
      else localStorage.removeItem(MIC_KEY);
    } catch {}
  }, [entries]);

  const micFullText = entries.map((e) => e.text).join(" ");
  const wordCount = entries.reduce((acc, e) => acc + e.text.split(/\s+/).length, 0);

  // ─────────────────────────── FILE TAB LOGIC ─────────────────────────────────

  const handleFileDrop = (e: React.DragEvent) => {
    e.preventDefault();
    setIsDragging(false);
    const file = e.dataTransfer.files[0];
    if (file) handleFileSelected(file);
  };

  const confirmDiscard = () =>
    !isEdited ||
    !isSaveFailing ||
    window.confirm("Vos corrections n'ont pas pu être enregistrées et seront perdues. Continuer ?");

  const handleFileSelected = (file: File) => {
    if (isTranscribing) return;
    // Même fichier que la transcription rouverte : on lui rend son audio, sans toucher au texte
    if (run && !selectedFile && run.fileName === file.name && run.fileSize === file.size) {
      setSelectedFile(file);
      setAudioUrl(URL.createObjectURL(file));
      setFileError(null);
      return;
    }
    if (!confirmDiscard()) return;
    jobRef.current = null;
    setSelectedFile(file);
    setAudioUrl(URL.createObjectURL(file));
    setSegments([]);
    setNames({});
    setMinutes(null);
    setMinutesError(null);
    setActive(null);
    setIsEdited(false);
    setRun(null);
    setFileError(null);
    setFileProgressText("");
  };

  const openSaved = (item: SavedTranscript) => {
    if (isTranscribing || !confirmDiscard()) return;
    jobRef.current = null;
    stopRef.current = false;
    setSelectedFile(null);
    setAudioUrl(null);
    setRun(item.run);
    setSegments(item.segments);
    setActive(null);
    setIsEdited(item.isEdited);
    setNames(item.names ?? {});
    setMinutes(item.minutes ?? null);
    setMinutesError(null);
    setWantsSpeakers(!!item.run.hasSpeakers);
    setEngine(item.run.engine);
    setIsTrial(item.run.isTrial);
    const spoken = LANGUAGES.find(({ code }) => code === item.run.languageCode);
    if (spoken) changeLang(spoken);
    setFileError(null);
    setFileProgressText("");
    setReminder(null);
    setActiveTab("file");
  };

  const removeSaved = (item: SavedTranscript) => {
    if (!window.confirm(`Supprimer la transcription de « ${item.run.fileName} » ? Cette action est définitive.`)) return;
    if (run?.id === item.run.id) {
      setRun(null);
      setSegments([]);
      setIsEdited(false);
      jobRef.current = null;
    }
    // Après la dernière écriture automatique, qui sinon la recréerait
    setTimeout(() => {
      deleteSaved(item.run.id);
      setSaved(listSaved());
    }, 0);
    if (reminder?.run.id === item.run.id) setReminder(null);
  };

  /** Attend en affichant un compte à rebours. Renvoie false si l'utilisateur arrête. */
  const waitFor = async (ms: number, label: string): Promise<boolean> => {
    const end = Date.now() + ms;
    setIsWaiting(true);
    try {
      while (Date.now() < end) {
        if (stopRef.current) return false;
        setFileProgressText(`${label} dans ${formatWait(end - Date.now())}`);
        await new Promise((resolve) => setTimeout(resolve, 500));
      }
      return !stopRef.current;
    } finally {
      setIsWaiting(false);
    }
  };

  /** Transcrit une partie. Renvoie null si l'utilisateur arrête. */
  const transcribePart = async (job: Job, index: number): Promise<Segment[] | null> => {
    const key = apiKeys[provider].trim();
    const terms = parseVocabulary(vocabulary);
    const range = job.parts[index];
    if (engine === "gemini-literal" && job.source && !hasSpeakers) {
      const { blob } = await job.getAudio(index);
      const words = await withRetries(job, index, () =>
        transcribeWords(key, blob, languageRef.current, terms, false)
      );
      if (words === null) return null;
      if (typeof words === "string") return [{ ...range, part: index, text: words }];
      const whole = { start: range.start, end: range.end ?? job.source.duration };
      return toSegments(words, { index, range: whole }, [], undefined, false);
    }
    if (!hasSpeakers || !job.source) {
      const { blob, name } = await job.getAudio(index);
      const text = await withRetries(job, index, () =>
        transcribe(engine, key, blob, name, languageRef.current, terms)
      );
      return text === null ? null : [{ ...range, part: index, text }];
    }

    const { source } = job;
    const known = segmentsRef.current;
    const samples = pickSamples(known);
    const clips = await Promise.all(samples.map((sample) => source.samples(sample.range)));
    const whole = { start: range.start, end: range.end ?? source.duration };
    const { audio, windows, lead } = joinSamples(clips, await source.samples(whole));
    const blob = await speechFlac(audio);
    const words = await withRetries(job, index, () => transcribeWords(key, blob, languageRef.current, terms, true));
    if (words === null || typeof words === "string") return null;
    return toSegments(words, { index, range: whole }, known, { samples, windows, lead });
  };

  /** Lance une requête et patiente si le service le demande. Renvoie null si l'utilisateur arrête. */
  const withRetries = async <T,>(job: Job, index: number, send: () => Promise<T>): Promise<T | null> => {
    const label = `Partie ${index + 1}/${job.parts.length}`;
    let failures = 0;
    for (;;) {
      if (stopRef.current) return null;
      setFileProgressText(`${label} : transcription…`);
      try {
        return await send();
      } catch (err) {
        if (!(err instanceof ServiceError)) throw err;
        if (err.status === 429 && err.retryMs !== null && err.retryMs <= MAX_AUTO_WAIT_MS) {
          // 2 s de marge, pour ne pas revenir juste avant la fin du délai
          if (!(await waitFor(err.retryMs + 2000, `${label} : limite ${PROVIDERS[provider].name} atteinte, reprise`))) return null;
        } else if ((err.status === 0 || err.status >= 500) && failures < 2) {
          failures++;
          if (!(await waitFor(failures * 5000, `${label} : ${err.message} Nouvel essai`))) return null;
        } else {
          throw err;
        }
      }
    }
  };

  const readDuration = (file: File): Promise<number | null> =>
    new Promise((resolve) => {
      const probe = document.createElement("audio");
      const url = URL.createObjectURL(file);
      const finish = (value: number | null) => {
        clearTimeout(timer);
        URL.revokeObjectURL(url);
        resolve(value);
      };
      const timer = setTimeout(() => finish(null), 5000);
      probe.preload = "metadata";
      probe.onloadedmetadata = () => finish(Number.isFinite(probe.duration) ? probe.duration : null);
      probe.onerror = () => finish(null);
      probe.src = url;
    });

  /** `planned` : parties d'une transcription rouverte, à reprendre telles quelles. */
  const prepareJob = async (file: File, planned?: PartRange[]): Promise<Job> => {
    const partSec = hasSpeakers ? SPEAKER_PART_SEC : ENGINES[engine].partSec;
    // Petit fichier court dans un format accepté par Groq : envoi direct
    const ext = file.name.split(".").pop()?.toLowerCase() ?? "";
    const direct: Job = {
      parts: [{ start: 0, end: null }],
      source: null,
      getAudio: async () => ({ blob: file, name: `audio.${ext}` }),
    };
    const canSendDirectly =
      provider === "groq" && !isTrial && file.size <= DIRECT_MAX_BYTES && DIRECT_FORMATS.includes(ext);
    if (planned?.length === 1 && planned[0].end === null) return direct;
    if (canSendDirectly && !planned) {
      const duration = await readDuration(file);
      if (duration === null || duration <= partSec) return direct;
    }

    const source = await openAudio(file);
    setFileProgressText("Recherche des silences…");
    const ranges =
      planned?.map(({ start, end }) => ({ start, end: end ?? source.duration })) ??
      (await planParts(source, partSec, { until: isTrial ? TRIAL_SEC : source.duration }));
    return {
      parts: ranges,
      source,
      getAudio: async (index) => {
        const samples = await source.samples(ranges[index]);
        return provider === "gemini"
          ? { blob: await speechFlac(samples), name: `partie_${index + 1}.flac` }
          : { blob: speechWav(samples), name: `partie_${index + 1}.wav` };
      },
    };
  };

  const runFileTranscription = async (resume: boolean) => {
    if (!selectedFile || isTranscribing) return;
    const key = apiKeys[provider].trim();
    if (!key) {
      setFileError(`Entrez votre clé API ${PROVIDERS[provider].name}.`);
      return;
    }
    if (!resume && !confirmDiscard()) return;

    stopRef.current = false;
    setIsTranscribing(true);
    setFileError(null);

    try {
      try { sessionStorage.setItem(PROVIDERS[provider].storageKey, key); } catch {}

      let done = doneParts;
      if (resume && run && !jobRef.current) {
        setFileProgressText("Lecture du fichier…");
        jobRef.current = await prepareJob(selectedFile, run.parts);
      } else if (!resume || !jobRef.current) {
        done = 0;
        jobRef.current = null;
        segmentsRef.current = [];
        setSegments([]);
        setNames({});
        setMinutes(null);
        setMinutesError(null);
        setActive(null);
        setIsEdited(false);
        setRun(null);
        setFileProgressText("Lecture du fichier…");
        jobRef.current = await prepareJob(selectedFile);
        setRun({
          id: `${Date.now()}`,
          fileName: selectedFile.name,
          fileSize: selectedFile.size,
          languageCode: languageRef.current.code,
          engine,
          isTrial,
          hasSpeakers,
          parts: jobRef.current.parts,
        });
      }

      const job = jobRef.current;
      for (let index = done; index < job.parts.length; index++) {
        const found = await transcribePart(job, index);
        if (found === null) {
          setFileProgressText("");
          return;
        }
        // Le texte obtenu s'affiche tout de suite et survit à une erreur
        segmentsRef.current = [...segmentsRef.current, ...found];
        setSegments((previous) => [...previous, ...found]);
      }

      jobRef.current = null; // libère l'audio décodé
      setFileProgressText("Transcription terminée ✓");
    } catch (err: unknown) {
      setFileError(err instanceof Error ? err.message : "Erreur lors de la transcription.");
      setFileProgressText("");
    } finally {
      setIsTranscribing(false);
    }
  };

  const listenTo = (start: number, end: number | null) => {
    const player = audioRef.current;
    if (!player) return;
    player.pause();
    player.currentTime = start;
    pauseAtRef.current = end;
    player.play().catch(() => {});
  };

  const pauseAtSegmentEnd = () => {
    const player = audioRef.current;
    if (!player || pauseAtRef.current === null || player.currentTime < pauseAtRef.current) return;
    pauseAtRef.current = null;
    player.pause();
  };

  const exportSubtitles = (format: SubtitleFormat) => {
    const duration = audioRef.current?.duration;
    const srt = toSrt(segments, format, duration && Number.isFinite(duration) ? duration : null);
    const name = documentName.replace(/\.[^.]+$/, "");
    exportTXT(srt, `${name}_${SUBTITLE_FORMATS[format].suffix}.srt`, "application/x-subrip");
  };

  const generateMinutes = async (context: string, minutesLanguage: MinutesLanguage) => {
    if (!run || isWritingMinutes) return;
    const key = apiKeys.gemini.trim();
    if (!key) {
      setMinutesError("Choisissez un moteur Gemini en haut de la page, puis entrez votre clé.");
      return;
    }
    const { id } = run;
    setIsWritingMinutes(true);
    setMinutesError(null);
    try {
      try { sessionStorage.setItem(PROVIDERS.gemini.storageKey, key); } catch {}
      const written = await writeMinutes(key, segments, nameOf, context, minutesLanguage);
      if (runIdRef.current === id) {
        setMinutes(written);
      } else {
        // Une autre transcription a été ouverte entre-temps : ranger le résultat avec la bonne
        const other = listSaved().find((item) => item.run.id === id);
        if (other) saveTranscript({ ...other, minutes: written });
        setSaved(listSaved());
      }
    } catch (err) {
      if (runIdRef.current === id) setMinutesError(err instanceof Error ? err.message : "La rédaction a échoué.");
    } finally {
      setIsWritingMinutes(false);
    }
  };

  // ── Relecture ──────────────────────────────────────────────────────────────

  const goTo = (index: number) => {
    const segment = segments[index];
    if (!segment) return;
    setActive(index);
    const field = document.getElementById(`segment-${index}`);
    field?.focus({ preventScroll: true });
    field?.scrollIntoView({ block: "center", behavior: "smooth" });
    if (audioUrl) listenTo(segment.start, segment.end);
  };

  const firstToReview = () => {
    const index = segments.findIndex((segment) => !segment.isReviewed);
    return index === -1 ? 0 : index;
  };

  const toggleReview = () => {
    const player = audioRef.current;
    if (!player || !audioUrl) return;
    if (!player.paused) return player.pause();
    if (active === null) return goTo(firstToReview());
    const { start, end } = segments[active];
    const isInside = player.currentTime >= start && player.currentTime < (end ?? Infinity) - 0.1;
    listenTo(isInside ? player.currentTime : start, end);
  };

  const validateSegment = () => {
    if (active === null) return goTo(firstToReview());
    setSegments((previous) => previous.map((item, i) => (i === active ? { ...item, isReviewed: true } : item)));
    if (active + 1 < segments.length) goTo(active + 1);
    else audioRef.current?.pause();
  };

  const moveTo = (step: 1 | -1) =>
    goTo(active === null ? firstToReview() : Math.min(segments.length - 1, Math.max(0, active + step)));

  const editSegment = (index: number, change: Partial<Segment>) => {
    setIsEdited(true);
    setSegments((previous) => previous.map((segment, i) => (i === index ? { ...segment, ...change } : segment)));
  };

  const fileProgress = run ? Math.round((doneParts / run.parts.length) * 100) : 0;

  // ─────────────────────────── LANGUAGE CHANGE ────────────────────────────────

  const changeLang = (lang: Language) => {
    languageRef.current = lang;
    setLanguage(lang);
    setShowLangModal(false);
    if (isListening) {
      restartRef.current = true;
      recognitionRef.current?.stop();
    }
  };

  // ─────────────────────────── RENDER ─────────────────────────────────────────

  if (!isSupported) {
    return (
      <div className="flex min-h-dvh items-center justify-center p-6">
        <div className="card p-8 text-center max-w-sm w-full">
          <div className="text-5xl mb-4">🚫</div>
          <h2 className="text-xl font-bold mb-2">Non supporté</h2>
          <p className="text-slate-400 text-sm">
            La reconnaissance vocale n&apos;est pas disponible sur ce navigateur. Essayez Chrome ou Edge.
          </p>
        </div>
      </div>
    );
  }

  return (
    <div className="flex flex-col min-h-dvh">
      {/* ── Header ──────────────────────────────────────────────────────── */}
      <header className="safe-top sticky top-0 z-10 bg-slate-950/80 backdrop-blur-sm border-b border-slate-800">
        <div className="max-w-2xl mx-auto px-4 py-3 flex items-center justify-between gap-3">
          <div className="flex items-center gap-2 min-w-0">
            <div
              className={`w-2 h-2 rounded-full flex-shrink-0 transition-colors ${
                isListening ? "bg-red-500 animate-pulse" : "bg-slate-600"
              }`}
            />
            <h1 className="font-bold text-base sm:text-lg truncate">Transcription Audio</h1>
          </div>

          {/* Language button */}
          <button
            onClick={() => setShowLangModal(true)}
            className="flex items-center gap-1.5 px-3 py-1.5 rounded-full bg-slate-800 hover:bg-slate-700 text-sm font-medium transition-colors"
          >
            <span>{language.flag}</span>
            <span className="hidden sm:inline">{language.label}</span>
            <svg className="w-3 h-3 text-slate-400" fill="none" viewBox="0 0 24 24" stroke="currentColor">
              <path strokeLinecap="round" strokeLinejoin="round" strokeWidth={2} d="M19 9l-7 7-7-7" />
            </svg>
          </button>
        </div>
      </header>

      {/* ── Tabs ────────────────────────────────────────────────────────── */}
      <div className="border-b border-slate-800 bg-slate-950/60">
        <div className="max-w-2xl mx-auto flex">
          <button
            onClick={() => setActiveTab("mic")}
            className={`flex-1 py-3 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
              activeTab === "mic"
                ? "text-blue-400 border-b-2 border-blue-500"
                : "text-slate-500 hover:text-slate-300"
            }`}
          >
            🎤 Microphone
          </button>
          <button
            onClick={() => setActiveTab("file")}
            className={`flex-1 py-3 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
              activeTab === "file"
                ? "text-blue-400 border-b-2 border-blue-500"
                : "text-slate-500 hover:text-slate-300"
            }`}
          >
            📁 Fichier Audio
          </button>
          <button
            onClick={() => setActiveTab("split")}
            className={`flex-1 py-3 text-sm font-medium transition-colors flex items-center justify-center gap-2 ${
              activeTab === "split"
                ? "text-blue-400 border-b-2 border-blue-500"
                : "text-slate-500 hover:text-slate-300"
            }`}
          >
            ✂️ Découper
          </button>
        </div>
      </div>

      {/* ── Dernière transcription ──────────────────────────────────────── */}
      {reminder && !run && (
        <div className="bg-blue-950/50 border-b border-blue-900">
          <div className="max-w-2xl mx-auto px-4 py-2 flex items-center justify-between gap-3 text-sm">
            <p className="text-blue-200 min-w-0 truncate">
              🕘 « {reminder.run.fileName} », enregistrée le {formatSavedAt(reminder.savedAt)}
            </p>
            <div className="flex gap-2 shrink-0">
              <button
                onClick={() => openSaved(reminder)}
                disabled={isTranscribing}
                className="px-3 py-1 rounded-lg bg-blue-600 hover:bg-blue-700 text-white text-xs"
              >
                Ouvrir
              </button>
              <button onClick={() => setReminder(null)} aria-label="Masquer" className="text-blue-300 hover:text-white">
                ×
              </button>
            </div>
          </div>
        </div>
      )}

      {/* ══════════════════════ MIC TAB ═══════════════════════════════════ */}
      {activeTab === "mic" && (
        <>
          {/* Stats bar */}
          {entries.length > 0 && (
            <div className="bg-slate-900/50 border-b border-slate-800 px-4 py-2">
              <div className="max-w-2xl mx-auto flex items-center justify-between text-xs text-slate-500">
                <span>
                  {entries.length} segment{entries.length > 1 ? "s" : ""} · {wordCount} mot
                  {wordCount > 1 ? "s" : ""}
                </span>
                <div className="flex gap-3">
                  <button
                    onClick={() => exportTXT(micFullText, "transcription.txt")}
                    className="flex items-center gap-1 hover:text-white transition-colors"
                  >
                    📄 TXT
                  </button>
                  <button
                    onClick={() => exportWord(micFullText, "transcription")}
                    className="flex items-center gap-1 hover:text-white transition-colors"
                  >
                    📝 Word
                  </button>
                  <button
                    onClick={() => exportPDF(micFullText, "transcription")}
                    className="flex items-center gap-1 hover:text-white transition-colors"
                  >
                    📑 PDF
                  </button>
                  <button
                    onClick={() => navigator.clipboard.writeText(micFullText)}
                    className="flex items-center gap-1 hover:text-white transition-colors"
                  >
                    📋 Copier
                  </button>
                  <button
                    onClick={clearMic}
                    className="flex items-center gap-1 hover:text-red-400 transition-colors"
                  >
                    🗑️ Effacer
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* Transcript area */}
          <main className="flex-1 overflow-hidden flex flex-col max-w-2xl w-full mx-auto px-4">
            <div ref={scrollRef} className="flex-1 overflow-y-auto py-4 space-y-3 scroll-smooth">
              {entries.length === 0 && !interim && !isListening && (
                <div className="flex flex-col items-center justify-center h-full text-center py-16">
                  <div className="text-6xl mb-4 opacity-30">🎙️</div>
                  <p className="text-slate-500 text-sm max-w-xs">
                    Appuyez sur le bouton pour commencer la transcription en {language.label}
                  </p>
                </div>
              )}
              {entries.length === 0 && !interim && isListening && (
                <div className="flex flex-col items-center justify-center h-full py-16">
                  <p className="text-slate-400 text-sm animate-pulse">En attente de la parole…</p>
                </div>
              )}

              {entries.map((entry) => (
                <div key={entry.id} className="card px-4 py-3 space-y-1">
                  <p className="text-white text-sm sm:text-base leading-relaxed">{entry.text}</p>
                  <p className="text-slate-600 text-xs">{formatTime(entry.timestamp)}</p>
                </div>
              ))}

              {interim && (
                <div className="card px-4 py-3 border-blue-800/50 bg-blue-950/20">
                  <p className="text-blue-300 text-sm sm:text-base leading-relaxed italic">{interim}</p>
                </div>
              )}
            </div>
          </main>

          {/* Error */}
          {micError && (
            <div className="max-w-2xl w-full mx-auto px-4 pb-2">
              <div className="bg-red-950/50 border border-red-800 text-red-300 text-sm px-4 py-2.5 rounded-xl flex items-center gap-2">
                ⚠️ {micError}
              </div>
            </div>
          )}

          {/* Bottom controls */}
          <footer className="safe-bottom bg-slate-950/80 backdrop-blur-sm border-t border-slate-800 px-4 pt-4 pb-6">
            <div className="max-w-2xl mx-auto flex flex-col items-center gap-4">
              {/* Waveform */}
              <div className="flex items-center gap-0.5 h-8">
                {isListening
                  ? Array.from({ length: 10 }).map((_, i) => (
                      <div
                        key={i}
                        className="wave-bar h-full"
                        style={{ animationDelay: `${i * 0.1}s` }}
                      />
                    ))
                  : Array.from({ length: 10 }).map((_, i) => (
                      <div key={i} className="w-1 h-1 bg-slate-700 rounded-full" />
                    ))}
              </div>

              {/* Mic button */}
              <button
                onClick={toggleListening}
                className={`btn-primary w-20 h-20 text-white shadow-lg ${
                  isListening
                    ? "bg-red-600 hover:bg-red-700 shadow-red-900/50 ring-4 ring-red-500/20"
                    : "bg-blue-600 hover:bg-blue-700 shadow-blue-900/50 ring-4 ring-blue-500/20"
                }`}
              >
                {isListening ? (
                  <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
                    <rect x="6" y="6" width="12" height="12" rx="2" />
                  </svg>
                ) : (
                  <svg className="w-8 h-8" fill="currentColor" viewBox="0 0 24 24">
                    <path d="M12 1a4 4 0 014 4v6a4 4 0 01-8 0V5a4 4 0 014-4z" />
                    <path d="M19 10a1 1 0 012 0 9 9 0 01-18 0 1 1 0 012 0 7 7 0 0014 0z" />
                    <path d="M12 19v4m-3 0h6" strokeLinecap="round" strokeWidth={2} stroke="currentColor" fill="none" />
                  </svg>
                )}
              </button>

              <p className="text-xs text-slate-600">
                {isListening ? "Appuyez pour arrêter" : "Appuyez pour dicter"}
              </p>
              <Link href="/confidentialite" className="text-xs text-slate-500 underline">Confidentialité</Link>
            </div>
          </footer>
        </>
      )}

      {/* ══════════════════════ FILE TAB ══════════════════════════════════ */}
      {activeTab === "file" && (
        <main className="flex-1 overflow-y-auto max-w-2xl w-full mx-auto px-4 py-6 space-y-5">
          {/* API Key */}
          <div className="card p-4 space-y-2">
            <label className="text-sm font-medium text-slate-300 flex items-center gap-2">
              🔑 Clé API {PROVIDERS[provider].name}{" "}
              <a
                href={PROVIDERS[provider].keyUrl}
                target="_blank"
                rel="noreferrer"
                className="text-blue-400 text-xs hover:underline"
              >
                (gratuit — obtenir une clé)
              </a>
            </label>
            <input
              type="password"
              value={apiKeys[provider]}
              onChange={(e) => setApiKeys({ ...apiKeys, [provider]: e.target.value })}
              placeholder={PROVIDERS[provider].placeholder}
              disabled={isTranscribing}
              autoComplete="off"
              className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
            />
            <p className="text-xs text-slate-500">
              {provider === "gemini"
                ? "L'audio est envoyé à Google. Avec l'offre gratuite, Google peut l'utiliser pour améliorer ses produits : évitez les enregistrements confidentiels."
                : "L'audio est envoyé à Groq."}{" "}
              La clé est oubliée à la fermeture.
            </p>
          </div>

          {/* File drop zone */}
          <div
            onDragOver={(e) => { e.preventDefault(); setIsDragging(true); }}
            onDragLeave={() => setIsDragging(false)}
            onDrop={handleFileDrop}
            onClick={() => !isTranscribing && fileInputRef.current?.click()}
            className={`card p-8 text-center transition-colors ${
              isTranscribing ? "opacity-60 cursor-not-allowed" : "cursor-pointer"
            } ${
              isDragging ? "border-blue-500 bg-blue-950/30" : "hover:bg-slate-800/50"
            }`}
          >
            <input
              ref={fileInputRef}
              type="file"
              accept="audio/*,video/*,.m4a,.aac,.flac,.opus,.wma,.caf,.aiff,.au,.ra,.3gp,.amr"
              className="hidden"
              onChange={(e) => {
                const file = e.target.files?.[0];
                if (file) handleFileSelected(file);
                e.target.value = ""; // permet de choisir à nouveau le même fichier
              }}
            />
            <div className="text-4xl mb-3">{isDragging ? "📂" : "🎵"}</div>
            {selectedFile ? (
              <div className="space-y-1">
                <p className="text-white font-medium text-sm">{selectedFile.name}</p>
                <p className="text-slate-400 text-xs">
                  {(selectedFile.size / (1024 * 1024)).toFixed(1)} Mo
                </p>
                <p className="text-blue-400 text-xs">Cliquer pour changer de fichier</p>
              </div>
            ) : (
              <div className="space-y-1">
                <p className="text-slate-300 text-sm">Choisir un fichier audio ou vidéo</p>
                <p className="text-slate-500 text-xs">ou le glisser ici</p>
                <p className="text-slate-600 text-xs mt-2">MP3, M4A, MP4, WAV, OGG… fichiers volumineux supportés</p>
              </div>
            )}
          </div>

          {/* Transcription rouverte, sans son */}
          {run && !selectedFile && (
            <div className="bg-amber-950/40 border border-amber-800 text-amber-200 text-sm px-4 py-3 rounded-xl">
              « {run.fileName} » est rouverte. Pour la réécouter{!isComplete && " ou la reprendre"}, choisissez à nouveau
              ce fichier ci-dessus.
            </div>
          )}

          <SavedList
            items={saved}
            openId={run?.id ?? null}
            disabled={isTranscribing}
            onOpen={openSaved}
            onDelete={removeSaved}
          />

          {/* Lecteur audio */}
          {audioUrl && (
            <div className="card p-4 space-y-3">
              <span className="text-sm font-medium text-slate-300">🎧 Écouter le fichier</span>
              <audio ref={audioRef} controls preload="metadata" src={audioUrl} onTimeUpdate={pauseAtSegmentEnd} className="w-full" />
            </div>
          )}

          {/* Moteur */}
          <div className="card px-4 py-3 space-y-2">
            <span className="text-sm text-slate-400">Moteur de transcription</span>
            <div className="grid grid-cols-2 gap-2">
              {(Object.keys(ENGINES) as EngineId[]).map((id) => (
                <button
                  key={id}
                  onClick={() => setEngine(id)}
                  disabled={isTranscribing}
                  aria-pressed={engine === id}
                  className={`py-2 px-1 rounded-lg text-sm font-medium transition-all disabled:opacity-60 ${
                    engine === id ? "bg-blue-600 text-white" : "bg-slate-700 text-slate-400 hover:bg-slate-600"
                  }`}
                >
                  {ENGINES[id].title}
                </button>
              ))}
            </div>
            <p className="text-xs text-slate-500">{ENGINES[engine].detail}</p>
            <label className="flex items-center gap-2 text-sm text-slate-300 pt-1">
              <input
                type="checkbox"
                checked={isTrial}
                disabled={isTranscribing}
                onChange={(e) => setIsTrial(e.target.checked)}
              />
              Essai : seulement les 2 premières minutes
            </label>
            {engine === "gemini-literal" && (
              <label className="flex items-center gap-2 text-sm text-slate-300">
                <input
                  type="checkbox"
                  checked={wantsSpeakers}
                  disabled={isTranscribing}
                  onChange={(e) => setWantsSpeakers(e.target.checked)}
                />
                Identifier les voix, pour une réunion (8 au maximum)
              </label>
            )}
          </div>

          {/* Vocabulaire */}
          {provider === "gemini" && (
            <div className="card px-4 py-3 space-y-2">
              <div className="flex items-center justify-between">
                <label htmlFor="vocabulary" className="text-sm text-slate-400">Noms et termes à respecter</label>
                {vocabulary.trim() && (
                  <span className="text-xs text-slate-500">{parseVocabulary(vocabulary).length} terme(s)</span>
                )}
              </div>
              <textarea
                id="vocabulary"
                dir="auto"
                rows={4}
                value={vocabulary}
                disabled={isTranscribing}
                onChange={(e) => changeVocabulary(e.target.value)}
                placeholder={"Un par ligne, par exemple :\nAïn Chock\nعين الشق"}
                className="w-full bg-slate-800 border border-slate-700 rounded-lg px-3 py-2 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500 disabled:opacity-60"
              />
              <p className="text-xs text-slate-500">
                Noms de personnes, de lieux, d&apos;organismes et termes de métier. La liste reste sur cet appareil
                et n&apos;est envoyée qu&apos;à Google, avec l&apos;audio.
              </p>
            </div>
          )}

          {/* Language selection for file tab */}
          <div className="flex items-center justify-between card px-4 py-3">
            <span className="text-sm text-slate-400">Langue de transcription</span>
            <button
              onClick={() => setShowLangModal(true)}
              disabled={isTranscribing}
              className="flex items-center gap-2 px-3 py-1.5 rounded-full bg-slate-700 hover:bg-slate-600 text-sm transition-colors disabled:opacity-60"
            >
              {language.flag} {language.label}
            </button>
          </div>

          {/* Transcribe button */}
          <button
            onClick={() => runFileTranscription(canResume)}
            disabled={!selectedFile || isTranscribing}
            className={`w-full py-3 rounded-xl font-medium text-sm transition-all ${
              !selectedFile || isTranscribing
                ? "bg-slate-700 text-slate-500 cursor-not-allowed"
                : "bg-blue-600 hover:bg-blue-700 text-white shadow-lg shadow-blue-900/30"
            }`}
          >
            {isTranscribing
              ? isWaiting ? "⏸️ En attente…" : "⏳ Transcription en cours…"
              : canResume
                ? `▶️ Reprendre à la partie ${doneParts + 1}/${run?.parts.length}`
                : "▶️ Démarrer la transcription"}
          </button>
          {canResume && (
            <button
              onClick={() => runFileTranscription(false)}
              className="w-full text-xs text-slate-400 hover:text-white transition-colors"
            >
              Recommencer depuis le début
            </button>
          )}

          {/* Progress */}
          {isTranscribing && (
            <div className="card p-4 space-y-3">
              <div className="flex justify-between text-xs text-slate-400">
                <span>{fileProgressText}</span>
                <span>{fileProgress}%</span>
              </div>
              <div className="w-full bg-slate-700 rounded-full h-2">
                <div
                  className="bg-blue-500 h-2 rounded-full transition-all duration-300"
                  style={{ width: `${fileProgress}%` }}
                />
              </div>
              {run && (
                <div className="flex justify-between text-xs">
                  <button onClick={() => {
                      const part = jobRef.current?.parts[doneParts];
                      if (part) listenTo(part.start, part.end);
                    }} className="text-blue-400 hover:underline">
                    🎧 Écouter la partie en cours
                  </button>
                  <button
                    onClick={() => { stopRef.current = true; }}
                    className="text-slate-400 hover:text-white transition-colors"
                  >
                    Arrêter
                  </button>
                </div>
              )}
              {isWaiting && (
                <p className="text-xs text-slate-500">
                  Gardez l&apos;application ouverte : la transcription reprendra toute seule.
                </p>
              )}
            </div>
          )}

          {/* File error */}
          {fileError && (
            <div className="bg-red-950/50 border border-red-800 text-red-300 text-sm px-4 py-3 rounded-xl">
              ⚠️ {fileError}
            </div>
          )}

          {/* File transcript result */}
          {segments.length > 0 && (
            <div className="card p-4 space-y-4">
              {run?.isTrial && (
                <p className="bg-amber-950/50 border border-amber-800 text-amber-200 text-sm px-3 py-2 rounded-lg">
                  Essai : seules les 2 premières minutes sont transcrites. Pour tout le fichier, décochez
                  « Essai » puis relancez la transcription.
                </p>
              )}
              <div className="flex flex-wrap items-center justify-between gap-2">
                <h3 className="text-sm font-medium text-slate-300">
                  {isComplete ? "✅ Transcription" : `📝 Partie ${doneParts}/${run?.parts.length}`}{" "}
                  — {fileTranscript.split(/\s+/).filter(Boolean).length} mots
                </h3>
                <div className="flex flex-wrap gap-2">
                  <button
                    onClick={() => exportTXT(fileTranscript, `${documentName}.txt`)}
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    📄 TXT
                  </button>
                  <button
                    onClick={() => exportWord(fileTranscript, documentName)}
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    📝 Word
                  </button>
                  <button
                    onClick={() => exportPDF(fileTranscript, documentName)}
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    📑 PDF
                  </button>
                  <button
                    onClick={() => setShowSubtitles(!showSubtitles)}
                    aria-expanded={showSubtitles}
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    🎬 SRT
                  </button>
                  <button
                    onClick={() => setShowMinutes(!showMinutes)}
                    aria-expanded={showMinutes}
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    📋 Compte rendu
                  </button>
                  <button
                    onClick={() => navigator.clipboard.writeText(fileTranscript)}
                    aria-label="Copier la transcription"
                    title="Copier la transcription"
                    className="text-xs px-2.5 py-1 rounded-lg bg-slate-700 hover:bg-slate-600 transition-colors"
                  >
                    Copier
                  </button>
                </div>
              </div>
              {showSubtitles && (
                <div className="bg-slate-800/40 border border-slate-700 rounded-lg p-3 space-y-2">
                  <p className="text-sm text-slate-300">🎬 Sous-titres SRT</p>
                  <div className="flex flex-wrap gap-2">
                    {(Object.keys(SUBTITLE_FORMATS) as SubtitleFormat[]).map((format) => (
                      <button
                        key={format}
                        onClick={() => exportSubtitles(format)}
                        className="text-sm px-3 py-1.5 rounded-lg bg-blue-600 hover:bg-blue-700 text-white transition-colors"
                      >
                        {SUBTITLE_FORMATS[format].title}
                      </button>
                    ))}
                  </div>
                  <p className="text-xs text-slate-500">
                    Les noms des voix ne sont pas inclus. Corrigez le texte avant d&apos;exporter.
                  </p>
                  {!hasWordTimes(segments) && (
                    <p className="text-xs text-amber-300">
                      ⚠️ Calage approximatif : l&apos;instant de chaque mot n&apos;est pas connu. Pour un calage précis,
                      relancez la transcription avec « Gemini mot à mot ».
                    </p>
                  )}
                </div>
              )}
              <p className="text-xs text-slate-500">
                Réécoutez chaque passage et corrigez le texte directement. Les exports reprennent vos corrections.{" "}
                {isSaveFailing ? (
                  <span className="text-red-400">
                    ⚠️ Enregistrement impossible : stockage plein ou bloqué. Exportez votre texte.
                  </span>
                ) : (
                  <span className="text-green-500">Enregistré automatiquement sur cet appareil.</span>
                )}
              </p>
              {showMinutes && (
                <MinutesPanel
                  key={run?.id}
                  minutes={minutes}
                  segments={segments}
                  documentName={documentName}
                  isBusy={isWritingMinutes}
                  isReady={!isTranscribing}
                  hasAudio={!!audioUrl}
                  error={minutesError}
                  defaultLanguage="fr"
                  onWrite={generateMinutes}
                  onChange={setMinutes}
                  onListen={goTo}
                />
              )}
              {speakerIds.length > 0 && (
                <div className="bg-slate-800/40 border border-slate-700 rounded-lg p-3 space-y-2">
                  <p className="text-sm text-slate-300">👥 Voix reconnues</p>
                  {speakerIds.map((speaker) => {
                    const sample = pickSamples(segments).find((found) => found.speaker === speaker)?.range;
                    return (
                      <div key={speaker} className="flex items-center gap-2">
                        <button
                          onClick={() => sample && listenTo(sample.start, sample.end)}
                          disabled={!sample || !audioUrl}
                          aria-label={`Écouter ${nameOf(speaker)}`}
                          className="text-sm disabled:opacity-40"
                        >
                          🎧
                        </button>
                        <input
                          type="text"
                          dir="auto"
                          aria-label={`Nom de la voix ${speaker + 1}`}
                          value={names[speaker] ?? ""}
                          placeholder={defaultName(speaker)}
                          onChange={(e) => setNames({ ...names, [speaker]: e.target.value })}
                          className="flex-1 min-w-0 bg-slate-800 border border-slate-700 rounded-lg px-2 py-1 text-sm text-white placeholder-slate-500 focus:outline-none focus:ring-2 focus:ring-blue-500"
                        />
                      </div>
                    );
                  })}
                  <p className="text-xs text-slate-500">
                    Si une même personne apparaît deux fois, donnez-lui le même nom. L&apos;attribution peut se tromper :
                    vérifiez-la avant de citer quelqu&apos;un.
                  </p>
                </div>
              )}
              {segments.map((segment, index) => (
                <div
                  key={index}
                  className={`space-y-1 rounded-lg p-2 -mx-2 ${active === index ? "bg-blue-950/40 ring-1 ring-blue-700" : ""}`}
                >
                  {segment.speaker !== undefined && (
                    <select
                      aria-label={`Voix du passage ${index + 1}`}
                      value={segment.speaker}
                      onChange={(e) => editSegment(index, { speaker: Number(e.target.value) })}
                      className="mr-2 max-w-[50%] bg-slate-800 border border-slate-700 rounded-md px-1.5 py-0.5 text-xs text-slate-200"
                    >
                      {speakerIds.map((speaker) => (
                        <option key={speaker} value={speaker}>{nameOf(speaker)}</option>
                      ))}
                    </select>
                  )}
                  <button
                    onClick={() => {
                      setActive(index);
                      listenTo(segment.start, segment.end);
                    }}
                    className="text-xs text-blue-400 hover:underline"
                  >
                    🎧 {formatPosition(segment.start)}
                    {segment.end !== null && ` – ${formatPosition(segment.end)}`}
                  </button>
                  <button
                    onClick={() =>
                      setSegments((previous) =>
                        previous.map((item, i) => (i === index ? { ...item, isReviewed: !item.isReviewed } : item))
                      )
                    }
                    aria-pressed={!!segment.isReviewed}
                    className={`float-right text-xs ${segment.isReviewed ? "text-green-400" : "text-slate-500 hover:text-white"}`}
                  >
                    {segment.isReviewed ? "✓ Relu" : "À relire"}
                  </button>
                  <textarea
                    id={`segment-${index}`}
                    onFocus={() => setActive(index)}
                    dir="auto"
                    aria-label={`Texte du passage ${index + 1}`}
                    value={segment.text}
                    placeholder="(aucune parole)"
                    onChange={(e) => editSegment(index, { text: e.target.value })}
                    rows={Math.min(14, Math.max(2, Math.ceil(segment.text.length / 60)))}
                    className="w-full bg-slate-800/60 border border-slate-700 rounded-lg px-3 py-2 text-sm text-slate-200 leading-relaxed focus:outline-none focus:ring-2 focus:ring-blue-500"
                  />
                </div>
              ))}
            </div>
          )}
        </main>
      )}

      {activeTab === "file" && segments.length > 0 && !showLangModal && (
        <>
          <div className="h-32" />
          <ReviewBar
            audioRef={audioRef}
            hasAudio={!!audioUrl}
            active={active}
            total={segments.length}
            reviewed={segments.filter((segment) => segment.isReviewed).length}
            onToggle={toggleReview}
            onMove={moveTo}
            onValidate={validateSegment}
          />
        </>
      )}

      {/* ══════════════════════ SPLIT TAB ═════════════════════════════════ */}
      {/* Reste monté, pour garder les parties quand on change d'onglet */}
      <main className={activeTab === "split" ? "flex-1 max-w-2xl mx-auto w-full px-4 py-6" : "hidden"}>
        <SplitTab
          onTranscribe={(file) => {
            handleFileSelected(file);
            setActiveTab("file");
          }}
        />
      </main>

      {/* ══════════════════════ LANGUAGE MODAL ════════════════════════════ */}
      {showLangModal && (
        <>
          {/* Backdrop */}
          <div
            className="fixed inset-0 z-40 bg-black/60 backdrop-blur-sm"
            onClick={() => setShowLangModal(false)}
          />
          {/* Modal centré */}
          <div className="fixed inset-0 z-50 flex items-center justify-center p-4 pointer-events-none">
            <div className="bg-slate-900 border border-slate-700 rounded-2xl shadow-2xl w-full max-w-xs overflow-hidden pointer-events-auto">
              <div className="flex items-center justify-between px-4 py-3 border-b border-slate-800">
                <span className="font-semibold text-sm">Choisir la langue</span>
                <button
                  onClick={() => setShowLangModal(false)}
                  className="text-slate-500 hover:text-white text-lg leading-none"
                >
                  ×
                </button>
              </div>
              {LANGUAGES.map((lang) => (
                <button
                  key={lang.code}
                  onClick={() => changeLang(lang)}
                  className={`w-full flex items-center gap-3 px-4 py-3.5 text-sm text-left hover:bg-slate-800 transition-colors ${
                    lang.code === language.code ? "text-blue-400 font-medium bg-slate-800/50" : ""
                  }`}
                >
                  <span className="text-xl">{lang.flag}</span>
                  <span>{lang.label}</span>
                  {lang.code === language.code && <span className="ml-auto text-blue-400 text-xs">✓</span>}
                </button>
              ))}
            </div>
          </div>
        </>
      )}
    </div>
  );
}
