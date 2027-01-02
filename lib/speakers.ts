/**
 * Identification des voix d'une partie à l'autre.
 *
 * Gemini numérote les voix au hasard à chaque requête. Pour retrouver les mêmes personnes, chaque
 * partie est précédée d'un court extrait de chaque voix déjà connue : l'étiquette donnée à
 * l'extrait indique qui parle dans la suite.
 */
import { SPEECH_RATE, type Range } from "@/lib/audioSource";
import type { Segment } from "@/lib/savedTranscripts";
import { packTimes } from "@/lib/subtitles";

/** Mot reconnu, avec ce qui le suit (espace, ponctuation). Temps en secondes depuis le début de l'envoi. */
export type Word = { text: string; label: string; start: number; end: number };

/** Avec 8 extraits et une dernière partie un peu plus longue, l'envoi reste sous les 15 minutes permises par Gemini. */
export const SPEAKER_PART_SEC = 600;

const MAX_SPEAKERS = 8;
const SAMPLE_SEC = 8;
const MIN_SAMPLE_SEC = 2;
const GAP_SEC = 1;

// Un long monologue est coupé en passages plus faciles à relire : à la première pause après
// `LONG_TURN_SEC`, et au plus tard après `MAX_TURN_SEC`
const LONG_TURN_SEC = 25;
const MAX_TURN_SEC = 50;
const PAUSE_SEC = 0.4;

export type VoiceSample = { speaker: number; range: Range };

/** Le plus long passage de chaque voix, limité à quelques secondes prises au milieu. */
export function pickSamples(segments: Segment[]): VoiceSample[] {
  const longest = new Map<number, Range>();
  const spoken = new Map<number, number>();
  for (const { speaker, start, end } of segments) {
    if (speaker === undefined || end === null) continue;
    spoken.set(speaker, (spoken.get(speaker) ?? 0) + end - start);
    const known = longest.get(speaker);
    if (!known || end - start > known.end - known.start) longest.set(speaker, { start, end });
  }
  return [...longest]
    .filter(([, { start, end }]) => end - start >= MIN_SAMPLE_SEC)
    .sort(([a], [b]) => (spoken.get(b) ?? 0) - (spoken.get(a) ?? 0))
    .slice(0, MAX_SPEAKERS)
    .map(([speaker, { start, end }]) => {
      const length = Math.min(SAMPLE_SEC, end - start);
      const from = (start + end - length) / 2;
      return { speaker, range: { start: from, end: from + length } };
    });
}

/** Met bout à bout les extraits de voix, séparés par des silences, puis la partie à transcrire. */
export function joinSamples(clips: Float32Array[], part: Float32Array) {
  const gap = GAP_SEC * SPEECH_RATE;
  const lead = clips.reduce((total, clip) => total + clip.length + gap, 0);
  const audio = new Float32Array(lead + part.length);
  const windows: Range[] = [];
  let at = 0;
  for (const clip of clips) {
    audio.set(clip, at);
    windows.push({ start: at / SPEECH_RATE, end: (at + clip.length) / SPEECH_RATE });
    at += clip.length + gap;
  }
  audio.set(part, lead);
  return { audio, windows, lead: lead / SPEECH_RATE };
}

/** Associe chaque étiquette de Gemini à une voix connue, ou à un nouveau numéro. */
function matchLabels(words: Word[], samples: VoiceSample[], windows: Range[], lead: number, nextSpeaker: number) {
  const scores: { label: string; speaker: number; time: number }[] = [];
  windows.forEach((window, i) => {
    const times = new Map<string, number>();
    for (const word of words) {
      const overlap = Math.min(word.end, window.end) - Math.max(word.start, window.start);
      if (overlap > 0) times.set(word.label, (times.get(word.label) ?? 0) + overlap);
    }
    for (const [label, time] of times) scores.push({ label, speaker: samples[i].speaker, time });
  });

  const speakers = new Map<string, number>();
  const taken = new Set<number>();
  for (const { label, speaker } of scores.sort((a, b) => b.time - a.time)) {
    if (speakers.has(label) || taken.has(speaker)) continue;
    speakers.set(label, speaker);
    taken.add(speaker);
  }
  for (const { label, start } of words) {
    if (start >= lead && !speakers.has(label)) speakers.set(label, nextSpeaker++);
  }
  return speakers;
}

/** Transforme les mots d'une partie en passages, un par prise de parole. */
export function toSegments(
  words: Word[],
  part: { index: number; range: Range },
  known: Segment[],
  { samples, windows, lead }: { samples: VoiceSample[]; windows: Range[]; lead: number } = {
    samples: [], windows: [], lead: 0,
  },
  hasSpeakers = true
): Segment[] {
  const nextSpeaker = Math.max(-1, ...known.map(({ speaker }) => speaker ?? -1)) + 1;
  const speakers = matchLabels(words, samples, windows, lead, nextSpeaker);
  const length = part.range.end - part.range.start;
  // Les mots des extraits de voix ne font pas partie de la transcription
  const spoken = words.filter((word) => (word.start + word.end) / 2 >= lead - GAP_SEC / 2);

  const segments: Segment[] = [];
  const pieces: { text: string; start: number; end: number }[][] = []; // mots de chaque passage
  let previousEnd = 0;
  for (const word of spoken) {
    const start = Math.min(length, Math.max(0, word.start - lead));
    const end = Math.min(length, Math.max(start, word.end - lead));
    const speaker = hasSpeakers ? speakers.get(word.label) : undefined;
    const last = segments.at(-1);
    const duration = last ? start - (last.start - part.range.start) : 0;
    const isSameTurn =
      last?.speaker === speaker &&
      duration < MAX_TURN_SEC &&
      !(duration > LONG_TURN_SEC && start - previousEnd >= PAUSE_SEC);
    const piece = { text: word.text, start: part.range.start + start, end: part.range.start + end };
    if (last && isSameTurn) {
      pieces[pieces.length - 1].push(piece);
      last.text += word.text;
      last.end = part.range.start + end;
    } else {
      pieces.push([piece]);
      segments.push({ part: part.index, speaker, ...piece });
    }
    previousEnd = end;
  }
  if (segments.length === 0) return [{ part: part.index, text: "", ...part.range }];
  return segments.map((segment, i) => ({
    ...segment,
    text: segment.text.trim(),
    ...packTimes(pieces[i], segment.start),
  }));
}

/** Texte à exporter : un paragraphe par prise de parole, précédé du nom. */
export function formatTranscript(segments: Segment[], nameOf: (speaker: number) => string): string {
  const paragraphs: { name: string | null; text: string }[] = [];
  for (const { speaker, text } of segments) {
    const trimmed = text.trim();
    if (!trimmed) continue;
    const name = speaker === undefined ? null : nameOf(speaker);
    const last = paragraphs.at(-1);
    if (last && name !== null && last.name === name) last.text += ` ${trimmed}`;
    else paragraphs.push({ name, text: trimmed });
  }
  return paragraphs.map(({ name, text }) => (name === null ? text : `${name} : ${text}`)).join("\n");
}
