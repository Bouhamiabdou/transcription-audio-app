export type Range = { start: number; end: number }; // en échantillons

/**
 * Découpe l'audio en parties d'au plus `partSec` secondes (10 % de plus pour la dernière).
 * Chaque coupure est placée au moment le plus calme des 10 dernières secondes, pour éviter
 * de couper un mot en deux.
 */
export function splitAtSilences(samples: Float32Array, rate: number, partSec: number): Range[] {
  const size = partSec * rate;
  const frame = Math.round(rate * 0.3);
  const hop = Math.round(rate * 0.1);
  const ranges: Range[] = [];
  let start = 0;
  while (samples.length - start > size * 1.1) {
    const limit = start + size;
    let cut = limit;
    let quietest = Infinity;
    for (let from = limit - 10 * rate; from + frame <= limit; from += hop) {
      let energy = 0;
      for (let i = from; i < from + frame; i++) energy += samples[i] * samples[i];
      if (energy < quietest) {
        quietest = energy;
        cut = from + Math.round(frame / 2);
      }
    }
    ranges.push({ start, end: cut });
    start = cut;
  }
  ranges.push({ start, end: samples.length });
  return ranges;
}
