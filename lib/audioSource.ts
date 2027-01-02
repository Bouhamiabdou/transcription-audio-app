/**
 * Lecture et découpage d'un fichier audio dans le navigateur.
 *
 * WAV et MP3 sont coupés directement dans le fichier, sans réencodage et sans le charger en
 * mémoire : la taille n'est donc pas un problème. Les autres formats doivent être décodés en
 * entier, et leurs parties sont produites en WAV mono 16 kHz.
 */
import { encodeFlac } from "@/lib/flac";

export const SPEECH_RATE = 16000;

export type Range = { start: number; end: number }; // en secondes

export type AudioSource = {
  duration: number;
  /** Extension des parties produites. */
  extension: "wav" | "mp3";
  /** Vrai si les parties gardent la qualité du fichier d'origine. */
  isLossless: boolean;
  slice: (range: Range) => Blob;
  /** Échantillons mono à 16 kHz. */
  samples: (range: Range) => Promise<Float32Array>;
};

// ─── Outils ───────────────────────────────────────────────────────────────────

async function decodeMono(blob: Blob): Promise<Float32Array> {
  const context = new OfflineAudioContext(1, 1, SPEECH_RATE);
  const audio = await context.decodeAudioData(await blob.arrayBuffer());
  const mono = audio.getChannelData(0);
  for (let channel = 1; channel < audio.numberOfChannels; channel++) {
    const other = audio.getChannelData(channel);
    for (let i = 0; i < mono.length; i++) mono[i] += other[i];
  }
  if (audio.numberOfChannels > 1) {
    for (let i = 0; i < mono.length; i++) mono[i] /= audio.numberOfChannels;
  }
  return mono;
}

const ascii = (view: DataView, offset: number, length: number) =>
  Array.from({ length }, (_, i) => String.fromCharCode(view.getUint8(offset + i))).join("");

function wavHeader(format: Uint8Array<ArrayBuffer>, dataBytes: number): ArrayBuffer {
  const padding = format.length % 2;
  const header = new ArrayBuffer(28 + format.length + padding);
  const view = new DataView(header);
  const write = (offset: number, text: string) =>
    [...text].forEach((char, i) => view.setUint8(offset + i, char.charCodeAt(0)));
  write(0, "RIFF");
  view.setUint32(4, header.byteLength - 8 + dataBytes, true);
  write(8, "WAVEfmt ");
  view.setUint32(16, format.length, true);
  new Uint8Array(header).set(format, 20);
  write(header.byteLength - 8, "data");
  view.setUint32(header.byteLength - 4, dataBytes, true);
  return header;
}

function pcmFormat(rate: number, channels: number, bits: number): Uint8Array<ArrayBuffer> {
  const format = new Uint8Array(16);
  const view = new DataView(format.buffer);
  const block = (channels * bits) / 8;
  view.setUint16(0, 1, true); // PCM
  view.setUint16(2, channels, true);
  view.setUint32(4, rate, true);
  view.setUint32(8, rate * block, true);
  view.setUint16(12, block, true);
  view.setUint16(14, bits, true);
  return format;
}

/** Encode des échantillons mono 16 kHz en WAV 16 bits. */
export function speechWav(samples: Float32Array): Blob {
  const pcm = toPcm16(samples); // petit-boutiste, comme le WAV, sur tous les appareils visés
  return new Blob([wavHeader(pcmFormat(SPEECH_RATE, 1, 16), pcm.byteLength), pcm], { type: "audio/wav" });
}

/** Le même son, compressé sans perte. */
export const speechFlac = (samples: Float32Array): Promise<Blob> => encodeFlac(toPcm16(samples));

function toPcm16(samples: Float32Array): Int16Array<ArrayBuffer> {
  const pcm = new Int16Array(samples.length);
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm[i] = s < 0 ? s * 0x8000 : s * 0x7fff;
  }
  return pcm;
}

/** Son non compressé, de `start` à `start + bytes` : des blocs de taille fixe, que l'on peut couper partout. */
function pcmSource(file: Blob, format: Uint8Array<ArrayBuffer>, start: number, bytes: number): AudioSource {
  const info = new DataView(format.buffer);
  const rate = info.getUint32(4, true);
  const block = info.getUint16(12, true);
  const blocks = Math.floor(bytes / block);
  const slice = ({ start: from, end: to }: Range) => {
    const first = Math.min(blocks, Math.round(from * rate));
    const last = Math.min(blocks, Math.round(to * rate));
    return new Blob(
      [wavHeader(format, (last - first) * block), file.slice(start + first * block, start + last * block)],
      { type: "audio/wav" }
    );
  };
  return {
    duration: blocks / rate,
    extension: "wav",
    isLossless: true,
    slice,
    samples: (range) => decodeMono(slice(range)),
  };
}

// ─── WAV ──────────────────────────────────────────────────────────────────────

async function openWav(file: Blob): Promise<AudioSource | null> {
  const read = async (start: number, length: number) =>
    new DataView(await file.slice(start, start + length).arrayBuffer());

  const riff = await read(0, 12);
  if (riff.byteLength < 12 || !["RIFF", "RF64"].includes(ascii(riff, 0, 4)) || ascii(riff, 8, 4) !== "WAVE") return null;

  let format: Uint8Array<ArrayBuffer> | null = null;
  let offset = 12;
  while (offset + 8 <= file.size) {
    const chunk = await read(offset, 8);
    const id = ascii(chunk, 0, 4);
    const size = chunk.getUint32(4, true);
    const start = offset + 8;
    if (id === "fmt ") {
      if (size < 16 || size > 1024) return null;
      format = new Uint8Array(await file.slice(start, start + size).arrayBuffer());
    } else if (id === "data") {
      if (!format) return null;
      const info = new DataView(format.buffer);
      const codec = info.getUint16(0, true);
      const rate = info.getUint32(4, true);
      const block = info.getUint16(12, true);
      // PCM, flottant ou « extensible »
      if (![1, 3, 0xfffe].includes(codec) || !rate || !block) return null;
      // Taille absente ou fausse : enregistrement interrompu, ou fichier de plus de 4 Go
      const available = file.size - start;
      return pcmSource(file, format, start, size === 0 || size > available ? available : size);
    }
    offset = start + size + (size % 2);
  }
  return null;
}

// ─── MP3 ──────────────────────────────────────────────────────────────────────

const BITRATES_V1 = [0, 32, 40, 48, 56, 64, 80, 96, 112, 128, 160, 192, 224, 256, 320];
const BITRATES_V2 = [0, 8, 16, 24, 32, 40, 48, 56, 64, 80, 96, 112, 128, 144, 160];
const SAMPLE_RATES = [44100, 48000, 32000];

/** Lit l'en-tête d'une trame MPEG audio Layer III. */
function mp3Frame(bytes: Uint8Array, i: number) {
  if (bytes[i] !== 0xff || (bytes[i + 1] & 0xe0) !== 0xe0) return null;
  const version = (bytes[i + 1] >> 3) & 3; // 3 = MPEG 1, 2 = MPEG 2, 0 = MPEG 2.5
  const layer = (bytes[i + 1] >> 1) & 3;
  const bitrate = bytes[i + 2] >> 4;
  const rateIndex = (bytes[i + 2] >> 2) & 3;
  if (version === 1 || layer !== 1 || bitrate === 0 || bitrate === 15 || rateIndex === 3) return null;
  const isV1 = version === 3;
  const rate = SAMPLE_RATES[rateIndex] / (isV1 ? 1 : version === 2 ? 2 : 4);
  const kbps = (isV1 ? BITRATES_V1 : BITRATES_V2)[bitrate];
  const size = Math.floor(((isV1 ? 144 : 72) * kbps * 1000) / rate) + ((bytes[i + 2] >> 1) & 1);
  return { size, rate, samples: isV1 ? 1152 : 576 };
}

async function openMp3(file: Blob): Promise<AudioSource | null> {
  const head = new Uint8Array(await file.slice(0, 10).arrayBuffer());
  let position = 0;
  if (head[0] === 0x49 && head[1] === 0x44 && head[2] === 0x33) {
    // Étiquette ID3 : titre, pochette…
    position = 10 + ((head[6] << 21) | (head[7] << 14) | (head[8] << 7) | head[9]);
  }

  const CHUNK = 8 * 1024 * 1024;
  const offsets: number[] = []; // début de chaque trame
  let end = 0;
  let rate = 0;
  let samplesPerFrame = 0;
  let skipped = 0;
  while (position < file.size) {
    const bytes = new Uint8Array(await file.slice(position, position + CHUNK).arrayBuffer());
    const isLast = position + bytes.length >= file.size;
    let i = 0;
    while (i + 4 <= bytes.length) {
      const frame = mp3Frame(bytes, i);
      if (frame && (rate === 0 || frame.rate === rate)) {
        if (i + frame.size > bytes.length) {
          if (isLast) i = bytes.length; // dernière trame incomplète
          break;
        }
        if (offsets.length === 0) {
          // La première trame doit être suivie d'une autre, sinon ce n'est qu'une coïncidence
          const next = i + frame.size;
          if (next + 4 <= bytes.length && !mp3Frame(bytes, next)) {
            i++;
            skipped++;
            continue;
          }
          rate = frame.rate;
          samplesPerFrame = frame.samples;
        }
        offsets.push(position + i);
        end = position + i + frame.size;
        i += frame.size;
      } else {
        i++;
        if (offsets.length === 0 && ++skipped > 1024 * 1024) return null;
      }
    }
    if (isLast || i === 0) break;
    position += i;
  }
  if (offsets.length < 10) return null;

  // Trame « Xing/Info/VBRI » : elle décrit la durée du fichier entier, fausse pour une partie
  const first = new Uint8Array(await file.slice(offsets[0], offsets[0] + 200).arrayBuffer());
  if (/Xing|Info|VBRI/.test(String.fromCharCode(...first))) offsets.shift();

  const secondsPerFrame = samplesPerFrame / rate;
  const at = (seconds: number) => offsets[Math.round(seconds / secondsPerFrame)] ?? end;
  const slice = (range: Range) => file.slice(at(range.start), at(range.end), "audio/mpeg");
  return {
    duration: offsets.length * secondsPerFrame,
    extension: "mp3",
    isLossless: true,
    slice,
    samples: async ({ start, end }) => {
      // Une trame MP3 dépend des précédentes : sans cette avance, le début serait muet
      const lead = Math.min(start, 0.5);
      const decoded = await decodeMono(slice({ start: start - lead, end }));
      return decoded.subarray(Math.round(lead * SPEECH_RATE));
    },
  };
}

// ─── Autres formats ───────────────────────────────────────────────────────────

async function openDecoded(file: Blob): Promise<AudioSource> {
  let mono: Float32Array;
  try {
    mono = await decodeMono(file);
  } catch {
    throw new Error(
      "Ce navigateur n'arrive pas à lire ce fichier : format inconnu, fichier abîmé ou trop long. " +
        "Convertissez-le en MP3 ou en WAV, puis réessayez."
    );
  }
  const part = ({ start, end }: Range) =>
    mono.subarray(Math.round(start * SPEECH_RATE), Math.round(end * SPEECH_RATE));
  return {
    duration: mono.length / SPEECH_RATE,
    extension: "wav",
    isLossless: false,
    slice: (range) => speechWav(part(range)),
    samples: async (range) => part(range),
  };
}

/** Vrai si tous les octets sont nuls. S'arrête au premier octet non nul. */
async function isBlank(file: Blob): Promise<boolean> {
  const CHUNK = 16 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const buffer = await file.slice(offset, offset + CHUNK).arrayBuffer();
    const words = new Uint32Array(buffer, 0, Math.floor(buffer.byteLength / 4));
    for (let i = 0; i < words.length; i++) if (words[i] !== 0) return false;
    if (new Uint8Array(buffer, words.byteLength).some((byte) => byte !== 0)) return false;
  }
  return true;
}

export type RawFormat = { rate: number; channels: 1 | 2; bits: 16 | 24 };

/** Fichier WAV dont le début est illisible, mais qui contient encore du son. */
export class DamagedWavError extends Error {
  constructor(readonly guess: RawFormat, readonly isSure: boolean) {
    super(
      "Le début de ce fichier est abîmé, mais la suite contient des données. " +
        "Ouvrez-le dans l'onglet Découper pour essayer de le réparer."
    );
    this.name = "DamagedWavError";
  }
}

async function firstNonZero(file: Blob): Promise<number> {
  const CHUNK = 4 * 1024 * 1024;
  for (let offset = 0; offset < file.size; offset += CHUNK) {
    const bytes = new Uint8Array(await file.slice(offset, offset + CHUNK).arrayBuffer());
    const index = bytes.findIndex((byte) => byte !== 0);
    if (index >= 0) return offset + index;
  }
  return file.size;
}

/**
 * Devine la taille, l'alignement et le nombre de canaux des échantillons. Un son lu avec les
 * bons réglages varie peu d'un échantillon au suivant ; avec les mauvais, il ressemble à du
 * bruit. La fréquence, elle, ne se voit pas dans les données.
 */
async function guessFormat(file: Blob) {
  const WINDOW = 96 * 1024;
  const WINDOWS = 24;
  const begin = await firstNonZero(file);
  const views: DataView[] = [];
  for (let i = 0; i < WINDOWS; i++) {
    // Position multiple de 12, pour que l'alignement soit le même dans toutes les fenêtres
    const at = Math.floor((begin + ((file.size - begin) * (i + 0.5)) / WINDOWS) / 12) * 12;
    views.push(new DataView(await file.slice(at, at + WINDOW).arrayBuffer()));
  }

  let best = { bits: 24 as 16 | 24, phase: 0, channels: 1 as 1 | 2, roughness: Infinity };
  for (const bits of [16, 24] as const) {
    const size = bits / 8;
    for (let phase = 0; phase < size; phase++) {
      const scores: { roughness: number; isStereo: boolean }[] = [];
      for (const view of views) {
        const count = Math.floor((view.byteLength - phase) / size);
        const samples = new Float32Array(Math.max(0, count));
        let mean = 0;
        for (let i = 0; i < count; i++) {
          const at = phase + i * size;
          samples[i] = bits === 16 ? view.getInt16(at, true) : view.getInt8(at + 2) * 65536 + view.getUint16(at, true);
          mean += samples[i] / count;
        }
        let energy = 0;
        let even = 0; // écart entre un échantillon pair et le suivant
        let odd = 0;
        let skip = 0; // écart entre un échantillon et le deuxième qui suit
        for (let i = 0; i + 2 < count; i++) {
          energy += (samples[i] - mean) ** 2;
          const step = (samples[i + 1] - samples[i]) ** 2;
          if (i % 2) odd += step;
          else even += step;
          skip += (samples[i + 2] - samples[i]) ** 2;
        }
        if (energy === 0) continue;
        const next = even + odd;
        // En stéréo, les échantillons voisins appartiennent à deux canaux différents
        const isStereo = next > skip * 0.8 || Math.abs(even - odd) > next * 0.2;
        scores.push({ roughness: Math.min(next, skip) / (2 * energy), isStereo });
      }
      if (scores.length === 0) continue;
      scores.sort((a, b) => a.roughness - b.roughness);
      const roughness = scores[Math.floor(scores.length / 2)].roughness;
      if (roughness < best.roughness) {
        const stereo = scores.filter((score) => score.isStereo).length;
        best = { bits, phase, channels: stereo > scores.length / 2 ? 2 : 1, roughness };
      }
    }
  }
  return { begin, ...best };
}

/** Reconstruit un WAV abîmé avec les réglages donnés, sans modifier le fichier d'origine. */
export async function repairWav(file: Blob, { rate, channels, bits }: RawFormat): Promise<AudioSource> {
  const guess = await guessFormat(file);
  const size = bits / 8;
  const phase = bits === guess.bits ? guess.phase : 0;
  const start = Math.ceil((guess.begin - phase) / size) * size + phase;
  return pcmSource(file, pcmFormat(rate, channels, bits), start, file.size - start);
}

async function rejectDamaged(file: Blob): Promise<never> {
  const { bits, channels, roughness } = await guessFormat(file);
  throw new DamagedWavError({ rate: 48000, channels, bits }, roughness < 0.5);
}

export async function openAudio(file: Blob): Promise<AudioSource> {
  const isWav = file instanceof File && /\.wav$/i.test(file.name);
  // Aucun format audio ne commence par des zéros : le fichier est vide, ou son début est effacé
  if (await isBlank(file.slice(0, 64 * 1024))) {
    if (await isBlank(file)) {
      throw new Error(
        "Ce fichier est vide : il ne contient aucun son. L'enregistrement ou la copie a échoué. " +
          "Vérifiez l'original sur l'enregistreur, ou l'autre piste si l'appareil en crée deux (Tr1 et Tr2)."
      );
    }
    await rejectDamaged(file);
  }
  const wav = await openWav(file);
  if (wav) return wav;
  if (!isWav) return (await openMp3(file)) ?? (await openDecoded(file));
  // WAV compressé, ou autre format mal nommé ; un gros fichier est plutôt un WAV abîmé
  if (file.size > 200 * 1024 * 1024) return rejectDamaged(file);
  return openDecoded(file).catch(() => rejectDamaged(file));
}

// ─── Découpage ────────────────────────────────────────────────────────────────

const SEARCH_SEC = 10;

/**
 * Milieu des 0,3 s les plus calmes, en secondes depuis le début des échantillons. Part de la
 * fin et ne recule que vers un moment nettement plus calme : sans vrai silence, la partie
 * garde ainsi presque toute sa durée.
 */
function quietestMoment(samples: Float32Array): number {
  const frame = Math.round(SPEECH_RATE * 0.3);
  const hop = Math.round(SPEECH_RATE * 0.1);
  let best = samples.length;
  let quietest = Infinity;
  for (let from = samples.length - frame; from >= 0; from -= hop) {
    let energy = 0;
    for (let i = from; i < from + frame; i++) energy += samples[i] * samples[i];
    if (energy < quietest * 0.8) {
      quietest = energy;
      best = from + frame / 2;
    }
  }
  return best / SPEECH_RATE;
}

/**
 * Découpe en parties d'au plus `partSec` secondes (10 % de plus pour la dernière). Avec
 * `atSilences`, chaque coupure est placée au moment le plus calme des secondes qui précèdent
 * la limite, pour éviter de couper un mot en deux.
 */
export async function planParts(
  source: AudioSource,
  partSec: number,
  { atSilences = true, until = source.duration } = {}
): Promise<Range[]> {
  const total = Math.min(until, source.duration);
  const search = Math.min(SEARCH_SEC, partSec / 4);
  const ranges: Range[] = [];
  let start = 0;
  while (total - start > partSec * (atSilences ? 1.1 : 1) + 0.05) {
    let cut = start + partSec;
    if (atSilences) {
      const from = cut - search;
      const samples = await source.samples({ start: from, end: cut }).catch(() => null);
      if (samples) cut = Math.min(cut, from + quietestMoment(samples));
    }
    ranges.push({ start, end: cut });
    start = cut;
  }
  ranges.push({ start, end: total });
  return ranges;
}
