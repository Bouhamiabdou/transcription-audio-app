/**
 * Sous-titres SRT. Chaque mot garde l'instant donné par Gemini, même après correction du texte :
 * les mots corrigés sont calés entre leurs voisins inchangés.
 */
import type { Segment } from "@/lib/savedTranscripts";

export const SUBTITLE_FORMATS = {
  vertical: { title: "📱 Vertical (Shorts, TikTok)", suffix: "vertical", lineChars: 20, maxSec: 3, minSec: 0.7 },
  horizontal: { title: "🖥️ Horizontal (YouTube)", suffix: "horizontal", lineChars: 40, maxSec: 6, minSec: 1 },
} as const;

export type SubtitleFormat = keyof typeof SUBTITLE_FORMATS;

type Timed = { text: string; start: number; end: number };
type Cue = { lines: string[]; start: number; end: number };

const MAX_LINES = 2;
const PAUSE_SEC = 0.6; // une pause plus longue sépare deux sous-titres
const BLINK_SEC = 0.3; // un trou plus court ferait clignoter le texte
const CHARS_PER_SEC = 14;

const splitWords = (text: string) => text.split(/\s+/).filter(Boolean);

// ─── Instants des mots ────────────────────────────────────────────────────────

/** Instants des mots d'un texte, en centièmes de seconde : début et fin de chaque mot, à la suite. */
export function packTimes(pieces: Timed[], origin: number): { source: string; times: number[] } {
  const words: Timed[] = [];
  let isInsideWord = false;
  for (const { text, start, end } of pieces) {
    for (const part of text.split(/(\s+)/)) {
      if (part === "") continue;
      if (part.trim() === "") isInsideWord = false;
      else if (isInsideWord) {
        const last = words[words.length - 1];
        last.text += part;
        last.end = end;
      } else {
        words.push({ text: part, start, end });
        isInsideWord = true;
      }
    }
  }
  const centi = (seconds: number) => Math.round((seconds - origin) * 100);
  return {
    source: words.map((word) => word.text).join(" "),
    times: words.flatMap((word) => [centi(word.start), centi(word.end)]),
  };
}

/** Forme comparable d'un mot : sans ponctuation, voyelles arabes ni majuscules. */
export const normalizeWord = (word: string) =>
  word.toLowerCase().replace(/[\p{P}\p{S}\u064B-\u065F\u0670\u0640]/gu, "") || word;

/** Paires de mots identiques, dans l'ordre (plus longue sous-suite commune). */
function matchWords(before: string[], after: string[]): [number, number][] {
  const a = before.map(normalizeWord);
  const b = after.map(normalizeWord);
  const size = b.length + 1;
  const best = new Uint32Array((a.length + 1) * size);
  for (let i = a.length - 1; i >= 0; i--) {
    for (let j = b.length - 1; j >= 0; j--) {
      best[i * size + j] =
        a[i] === b[j] ? best[(i + 1) * size + j + 1] + 1 : Math.max(best[(i + 1) * size + j], best[i * size + j + 1]);
    }
  }
  const pairs: [number, number][] = [];
  for (let i = 0, j = 0; i < a.length && j < b.length; ) {
    if (a[i] === b[j]) pairs.push([i++, j++]);
    else if (best[(i + 1) * size + j] >= best[i * size + j + 1]) i++;
    else j++;
  }
  return pairs;
}

/** Répartit des mots sur une durée, selon leur longueur. */
function spread(words: string[], start: number, end: number): Timed[] {
  const total = words.reduce((sum, word) => sum + word.length + 1, 0);
  let at = start;
  return words.map((text) => {
    const from = at;
    at += ((end - start) * (text.length + 1)) / total;
    return { text, start: from, end: at };
  });
}

function timeWords(segment: Segment, duration: number | null): Timed[] {
  const words = splitWords(segment.text);
  const end = segment.end ?? duration ?? segment.start + segment.text.length / CHARS_PER_SEC;
  const { source, times } = segment;
  const before = source ? splitWords(source) : [];
  if (!times || before.length === 0 || times.length !== before.length * 2) return spread(words, segment.start, end);

  const startOf = (i: number) => segment.start + times[i * 2] / 100;
  const endOf = (i: number) => segment.start + times[i * 2 + 1] / 100;
  const timed: Timed[] = [];
  let i = 0;
  let j = 0;
  for (const [nextI, nextJ] of [...matchWords(before, words), [before.length, words.length]]) {
    const changed = words.slice(j, nextJ);
    if (changed.length > 0 && changed.length === nextI - i) {
      // Autant de mots qu'avant : chacun prend la place du mot qu'il corrige
      changed.forEach((text, k) => timed.push({ text, start: startOf(i + k), end: endOf(i + k) }));
    } else if (changed.length > 0) {
      const from = nextI > i ? startOf(i) : i > 0 ? endOf(i - 1) : segment.start;
      const to = nextI > i ? endOf(nextI - 1) : nextI < before.length ? startOf(nextI) : end;
      timed.push(...spread(changed, from, Math.max(from, to)));
    }
    if (nextJ < words.length) timed.push({ text: words[nextJ], start: startOf(nextI), end: endOf(nextI) });
    i = nextI + 1;
    j = nextJ + 1;
  }
  return timed;
}

// ─── Découpage ────────────────────────────────────────────────────────────────

/** Longueur affichée : les voyelles arabes se placent sur les lettres. */
const width = (text: string) => text.replace(/[\u064B-\u065F\u0670]/g, "").length;

/** Place les mots sur une ou deux lignes équilibrées. Renvoie null s'ils n'y tiennent pas. */
function wrap(words: string[], lineChars: number): string[] | null {
  const whole = words.join(" ");
  if (width(whole) <= lineChars || words.length === 1) return [whole];
  let best: string[] | null = null;
  let bestWidth = Infinity;
  for (let i = 1; i < words.length; i++) {
    const lines = [words.slice(0, i).join(" "), words.slice(i).join(" ")];
    const widest = Math.max(...lines.map(width));
    if (widest <= lineChars && widest < bestWidth) {
      best = lines;
      bestWidth = widest;
    }
  }
  return best;
}

const endsSentence = (word: string) => /[.!?؟…][»"')\]]*$/.test(word);
const endsClause = (word: string) => /[,،;؛:][»"')\]]*$/.test(word);

/** Coupe une phrase en sous-titres équilibrés, de préférence après une virgule. */
function splitPhrase(words: Timed[], { lineChars, maxSec }: { lineChars: number; maxSec: number }): Cue[] {
  const capacity = lineChars * MAX_LINES;
  const cost = [0];
  const from = [0];
  const lines: string[][] = [[]];
  for (let end = 1; end <= words.length; end++) {
    cost[end] = Infinity;
    for (let start = end - 1; start >= 0; start--) {
      const group = words.slice(start, end);
      const isSingle = group.length === 1;
      if (!isSingle && words[end - 1].end - words[start].start > maxSec) break;
      const wrapped = wrap(group.map((word) => word.text), lineChars);
      if (!wrapped) break;
      const unused = Math.max(0, 1 - width(wrapped.join(" ")) / capacity);
      const total = cost[start] + unused ** 2 + 0.1 - (endsClause(words[end - 1].text) ? 0.15 : 0);
      if (total < cost[end]) {
        cost[end] = total;
        from[end] = start;
        lines[end] = wrapped;
      }
    }
  }
  const cues: Cue[] = [];
  for (let end = words.length; end > 0; end = from[end]) {
    cues.unshift({ lines: lines[end], start: words[from[end]].start, end: words[end - 1].end });
  }
  return cues;
}

function buildCues(segments: Segment[], format: SubtitleFormat, duration: number | null): Cue[] {
  const settings = SUBTITLE_FORMATS[format];
  const cues: Cue[] = [];
  let phrase: Timed[] = [];
  let speaker: number | undefined;
  const flush = () => {
    if (phrase.length > 0) cues.push(...splitPhrase(phrase, settings));
    phrase = [];
  };
  for (const segment of segments) {
    if (segment.speaker !== speaker) flush();
    speaker = segment.speaker;
    for (const word of timeWords(segment, duration)) {
      const last = phrase.at(-1);
      if (last && (endsSentence(last.text) || word.start - last.end >= PAUSE_SEC)) flush();
      phrase.push(word);
    }
  }
  flush();

  // Jamais deux sous-titres à la fois, et le temps de lire chacun quand la suite le permet
  cues.forEach((cue, i) => {
    if (i > 0) cue.start = Math.max(cue.start, cues[i - 1].start + 0.05);
  });
  cues.forEach((cue, i) => {
    const next = cues[i + 1]?.start ?? Infinity;
    const end = Math.max(cue.end, cue.start + settings.minSec);
    cue.end = next - end < BLINK_SEC ? next : end;
  });
  return cues;
}

/**
 * Beaucoup de lecteurs supposent un texte de gauche à droite, et placent alors la ponctuation
 * arabe du mauvais côté. Ces marques invisibles imposent le sens de lecture.
 */
const markDirection = (line: string) => (/[\u0600-\u06FF]/.test(line) ? `\u202B${line}\u202C` : line);

const formatTime = (seconds: number) => {
  const ms = Math.round(seconds * 1000);
  const pad = (value: number, length = 2) => String(value).padStart(length, "0");
  return `${pad(Math.floor(ms / 3_600_000))}:${pad(Math.floor(ms / 60_000) % 60)}:${pad(Math.floor(ms / 1000) % 60)},${pad(ms % 1000, 3)}`;
};

/** `duration` : durée du son, utile si la fin du dernier passage est inconnue. */
export function toSrt(segments: Segment[], format: SubtitleFormat, duration: number | null): string {
  return buildCues(segments, format, duration)
    .map((cue, i) => `${i + 1}\r\n${formatTime(cue.start)} --> ${formatTime(cue.end)}\r\n${cue.lines.map(markDirection).join("\r\n")}\r\n`)
    .join("\r\n");
}

/** Vrai si l'instant de chaque mot est connu, et non estimé. */
export const hasWordTimes = (segments: Segment[]) =>
  segments.every(({ text, times }) => !text.trim() || !!times?.length);
