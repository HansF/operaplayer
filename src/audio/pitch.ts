/** McLeod-style normalised autocorrelation; returns the dominant F0 in Hz, or null. */
export function detectPitch(x: Float32Array, sampleRate: number, minHz = 60, maxHz = 1400): number | null {
  let energy = 0;
  for (let i = 0; i < x.length; i++) energy += x[i] * x[i];
  if (Math.sqrt(energy / x.length) < 0.006) return null;

  const maxLag = Math.min(Math.ceil(sampleRate / minHz), x.length >> 1);
  const minLag = Math.floor(sampleRate / maxHz);
  const window = x.length - maxLag;
  const nsdf = new Float32Array(maxLag + 1);
  for (let lag = 0; lag <= maxLag; lag++) {
    let acf = 0;
    let norm = 1e-12;
    for (let i = 0; i < window; i++) {
      const a = x[i];
      const b = x[i + lag];
      acf += a * b;
      norm += a * a + b * b;
    }
    nsdf[lag] = (2 * acf) / norm;
  }

  // Skip the zero-lag lobe, then keep the highest point of every positive lobe.
  let lag = 1;
  while (lag < maxLag && nsdf[lag] > 0) lag++;
  const peaks: number[] = [];
  let top = -1;
  for (; lag < maxLag; lag++) {
    if (nsdf[lag] > 0) {
      if (lag >= minLag && nsdf[lag] >= nsdf[lag - 1] && nsdf[lag] >= nsdf[lag + 1] && (top < 0 || nsdf[lag] > nsdf[top])) top = lag;
    } else if (top >= 0) {
      peaks.push(top);
      top = -1;
    }
  }
  if (top >= 0) peaks.push(top);
  if (!peaks.length) return null;
  const highest = Math.max(...peaks.map((p) => nsdf[p]));
  if (highest < 0.55) return null;
  const p = peaks.find((i) => nsdf[i] >= highest * 0.9)!;
  const a = nsdf[p - 1];
  const b = nsdf[p];
  const c = nsdf[p + 1];
  const shift = (a - c) / (2 * (a - 2 * b + c) || 1);
  return sampleRate / (p + shift);
}
