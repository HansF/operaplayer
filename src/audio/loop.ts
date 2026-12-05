/**
 * Turns a one-shot sustained note into a seamlessly loopable one: the loop length is
 * snapped to the best-correlating whole period, then the tail of the loop is
 * crossfaded into the material that precedes the loop start.
 */
export function prepareLoop(data: Float32Array, sampleRate: number, f0: number) {
  const n = data.length;
  if (n < sampleRate * 0.25 || !(f0 > 0)) return null;
  const start = Math.floor(n * 0.2);
  const period = sampleRate / f0;
  const periods = Math.floor((n * 0.85 - start) / period);
  const fade = Math.min(start, Math.floor(sampleRate * 0.08));
  const guess = start + Math.round(periods * period);
  const radius = Math.ceil(period);

  let end = guess;
  let best = -Infinity;
  for (let e = guess - radius; e <= Math.min(n, guess + radius); e++) {
    let dot = 0;
    let energy = 1e-9;
    for (let i = 1; i <= fade; i += 3) {
      const a = data[e - i];
      dot += a * data[start - i];
      energy += a * a;
    }
    const score = dot / Math.sqrt(energy);
    if (score > best) {
      best = score;
      end = e;
    }
  }

  const out = data.slice();
  for (let i = 0; i < fade; i++) {
    const t = i / fade;
    out[end - fade + i] = data[end - fade + i] * (1 - t) + data[start - fade + i] * t;
  }
  return { data: out, loopStart: start / sampleRate, loopEnd: end / sampleRate };
}
