/**
 * Compression FLAC, sans perte, d'un son mono 16 bits à 16 kHz.
 *
 * Dix minutes en WAV pèsent 26 Mo une fois envoyées en base64, au-dessus des 20 Mo que Gemini
 * accepte par requête. Format : https://www.rfc-editor.org/rfc/rfc9639
 */
const SAMPLE_RATE = 16000;
const BLOCK = 4096;
const MAX_ORDER = 4; // prédicteurs fixes de FLAC
const MAX_RICE = 14;
const PARTITION_ORDER = 4; // 16 groupes de 256 échantillons, chacun avec son réglage
const BLOCKS_PER_TURN = 256; // puis on rend la main, pour ne pas figer l'écran

const crcTable = (bits: 8 | 16, polynomial: number) =>
  Uint16Array.from({ length: 256 }, (_, byte) => {
    let crc = byte << (bits - 8);
    for (let i = 0; i < 8; i++) crc = crc & (1 << (bits - 1)) ? (crc << 1) ^ polynomial : crc << 1;
    return crc & ((1 << bits) - 1);
  });
const CRC8 = crcTable(8, 0x07);
const CRC16 = crcTable(16, 0x8005);

class BitWriter {
  bytes = new Uint8Array(1 << 16);
  length = 0;
  private current = 0;
  private free = 8;

  write(value: number, bits: number) {
    while (bits > 0) {
      const take = Math.min(bits, this.free);
      this.current |= ((value >>> (bits - take)) & ((1 << take) - 1)) << (this.free - take);
      this.free -= take;
      bits -= take;
      if (this.free === 0) this.flush();
    }
  }

  /** `value` en unaire, puis ses `k` bits de poids faible : le code de Rice. */
  rice(value: number, k: number) {
    let zeros = value >>> k;
    for (; zeros >= 16; zeros -= 16) this.write(0, 16);
    this.write(1, zeros + 1);
    if (k > 0) this.write(value, k);
  }

  align() {
    if (this.free < 8) this.flush();
  }

  private flush() {
    if (this.length === this.bytes.length) {
      const larger = new Uint8Array(this.bytes.length * 2);
      larger.set(this.bytes);
      this.bytes = larger;
    }
    this.bytes[this.length++] = this.current;
    this.current = 0;
    this.free = 8;
  }
}

/** Numéro de bloc, codé comme un caractère UTF-8. */
function writeNumber(out: BitWriter, n: number) {
  if (n < 0x80) return out.write(n, 8);
  const extra = n < 0x800 ? 1 : n < 0x10000 ? 2 : 3;
  out.write(((0xff00 >> (extra + 1)) & 0xff) | (n >>> (6 * extra)), 8);
  for (let i = extra - 1; i >= 0; i--) out.write(0x80 | ((n >>> (6 * i)) & 0x3f), 8);
}

/** Écarts avec la prédiction, pour chaque ordre ; renvoie l'ordre qui en laisse le moins. */
function predict(samples: Int16Array, errors: Int32Array[]): number {
  const count = samples.length;
  errors[0].set(samples);
  const totals = [0, 0, 0, 0, 0];
  const highest = Math.min(MAX_ORDER, count - 1);
  for (let order = 0; order <= highest; order++) {
    const current = errors[order];
    if (order > 0) {
      const previous = errors[order - 1];
      for (let i = count - 1; i >= order; i--) current[i] = previous[i] - previous[i - 1];
    }
    for (let i = highest; i < count; i++) totals[order] += Math.abs(current[i]);
  }
  let best = 0;
  for (let order = 1; order <= highest; order++) if (totals[order] < totals[best]) best = order;
  return best;
}

function writeBlock(out: BitWriter, samples: Int16Array, number: number, errors: Int32Array[]) {
  const count = samples.length;
  const from = out.length;
  out.write(0xfff8, 16); // début de bloc, taille fixe
  out.write(count === BLOCK ? 0xc : 0x7, 4);
  out.write(0x5, 4); // 16 kHz
  out.write(0x08, 8); // mono, 16 bits
  writeNumber(out, number);
  if (count !== BLOCK) out.write(count - 1, 16);
  let crc = 0;
  for (let i = from; i < out.length; i++) crc = CRC8[crc ^ out.bytes[i]];
  out.write(crc, 8);

  const order = predict(samples, errors);
  out.write((0x08 | order) << 1, 8);
  for (let i = 0; i < order; i++) out.write(samples[i] & 0xffff, 16);

  const partitionOrder = count === BLOCK ? PARTITION_ORDER : 0;
  out.write(partitionOrder, 6);
  const size = count >> partitionOrder;
  const error = errors[order];
  for (let start = 0; start < count; start += size) {
    const first = start === 0 ? order : start;
    const end = start + size;
    let total = 0;
    for (let i = first; i < end; i++) total += Math.abs(error[i]);
    const mean = (2 * total) / Math.max(1, end - first);
    const k = Math.max(0, Math.min(MAX_RICE, Math.floor(Math.log2(Math.max(1, mean * 0.7)))));
    out.write(k, 4);
    for (let i = first; i < end; i++) out.rice((error[i] << 1) ^ (error[i] >> 31), k);
  }
  out.align();

  crc = 0;
  for (let i = from; i < out.length; i++) crc = ((crc << 8) & 0xffff) ^ CRC16[(crc >> 8) ^ out.bytes[i]];
  out.write(crc, 16);
}

export async function encodeFlac(samples: Int16Array): Promise<Blob> {
  const out = new BitWriter();
  out.write(0x664c6143, 32); // « fLaC »
  out.write(0x80, 8); // une seule description, de 34 octets
  out.write(34, 24);
  out.write(BLOCK, 16);
  out.write(BLOCK, 16);
  out.write(0, 24); // tailles des blocs : inconnues
  out.write(0, 24);
  out.write(SAMPLE_RATE, 20);
  out.write(0, 3); // mono
  out.write(15, 5); // 16 bits
  out.write(0, 4); // 4 premiers bits de la longueur, sur 36
  out.write(samples.length, 32);
  for (let i = 0; i < 4; i++) out.write(0, 32); // empreinte MD5 : inconnue

  const errors = Array.from({ length: MAX_ORDER + 1 }, () => new Int32Array(BLOCK));
  for (let number = 0, at = 0; at < samples.length; number++, at += BLOCK) {
    writeBlock(out, samples.subarray(at, at + BLOCK), number, errors);
    if (number % BLOCKS_PER_TURN === BLOCKS_PER_TURN - 1) await new Promise((resolve) => setTimeout(resolve));
  }
  return new Blob([out.bytes.slice(0, out.length)], { type: "audio/flac" });
}
