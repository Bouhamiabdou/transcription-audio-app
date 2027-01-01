/**
 * Lecture et découpage d'un fichier audio dans le navigateur.
 *
 * WAV et MP3 sont coupés directement dans le fichier, sans réencodage et sans le charger en
 * mémoire : la taille n'est donc pas un problème. Les autres formats doivent être décodés en
 * entier, et leurs parties sont produites en WAV mono 16 kHz.
 */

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

/** Encode des échantillons mono 16 kHz en WAV 16 bits. */
export function speechWav(samples: Float32Array): Blob {
  const format = new Uint8Array(16);
  const view = new DataView(format.buffer);
  view.setUint16(0, 1, true); // PCM
  view.setUint16(2, 1, true); // mono
  view.setUint32(4, SPEECH_RATE, true);
  view.setUint32(8, SPEECH_RATE * 2, true);
  view.setUint16(12, 2, true);
  view.setUint16(14, 16, true);
  const pcm = new DataView(new ArrayBuffer(samples.length * 2));
  for (let i = 0; i < samples.length; i++) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    pcm.setInt16(i * 2, s < 0 ? s * 0x8000 : s * 0x7fff, true);
  }
  return new Blob([wavHeader(format, pcm.byteLength), pcm.buffer], { type: "audio/wav" });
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
      // PCM, flottant ou « extensible » : des blocs de taille fixe, que l'on peut couper partout
      if (![1, 3, 0xfffe].includes(codec) || !rate || !block) return null;
      // Taille absente ou fausse : enregistrement interrompu, ou fichier de plus de 4 Go
      const available = file.size - start;
      const dataBytes = size === 0 || size > available ? available : size;
      const blocks = Math.floor(dataBytes / block);
      const wavFormat = format;
      const slice = ({ start: from, end: to }: Range) => {
        const first = Math.min(blocks, Math.round(from * rate));
        const last = Math.min(blocks, Math.round(to * rate));
        const bytes = (last - first) * block;
        return new Blob([wavHeader(wavFormat, bytes), file.slice(start + first * block, start + last * block)], {
          type: "audio/wav",
        });
      };
      return {
        duration: blocks / rate,
        extension: "wav",
        isLossless: true,
        slice,
        samples: (range) => decodeMono(slice(range)),
      };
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

/** Aucun format audio ne commence par des zéros : le fichier est vide, ou son début a été effacé. */
async function rejectDamaged(file: Blob) {
  if (file.size > 0 && !(await isBlank(file.slice(0, 64 * 1024)))) return;
  if (await isBlank(file)) {
    throw new Error(
      "Ce fichier est vide : il ne contient aucun son. L'enregistrement ou la copie a échoué. " +
        "Vérifiez l'original sur l'enregistreur, ou l'autre piste si l'appareil en crée deux (Tr1 et Tr2)."
    );
  }
  throw new Error(
    "Le début de ce fichier est effacé, mais la suite contient des données. " +
      "Un outil de réparation audio peut parfois le récupérer. Gardez bien l'original."
  );
}

export async function openAudio(file: Blob): Promise<AudioSource> {
  await rejectDamaged(file);
  return (await openWav(file)) ?? (await openMp3(file)) ?? (await openDecoded(file));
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
