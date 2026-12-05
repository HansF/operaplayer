import * as Tone from "tone";

/** Early reflections of a horseshoe house: [delay ms, gain, pan -1..1]. */
const EARLY: [number, number, number][] = [
  [11, 0.62, -0.7], [17, 0.55, 0.75], [23, 0.48, -0.25], [29, 0.5, 0.4],
  [37, 0.4, -0.9], [41, 0.38, 0.9], [53, 0.33, 0.1], [61, 0.3, -0.55],
  [71, 0.27, 0.6], [83, 0.22, -0.1],
];

/**
 * Synthetic "Teatro alla Scala" impulse response: pre-delay, discrete box-tier
 * reflections, then a decorrelated diffuse tail whose highs die faster than its lows
 * (velvet, wood and an audience soak up the top end).
 */
export function createScalaImpulse(rt60 = 1.9): AudioBuffer {
  const ctx = Tone.getContext();
  const sr = ctx.sampleRate;
  const preDelay = 0.022;
  const length = Math.ceil(sr * (rt60 * 1.25 + preDelay));
  const ir = ctx.createBuffer(2, length, sr);
  let seed = 1778; // opening year; deterministic noise
  const rand = () => {
    seed = (seed * 16807) % 2147483647;
    return (seed / 2147483647) * 2 - 1;
  };
  const lowCoef = 1 - Math.exp((-2 * Math.PI * 500) / sr);
  const midCoef = 1 - Math.exp((-2 * Math.PI * 4200) / sr);

  for (let ch = 0; ch < 2; ch++) {
    const out = ir.getChannelData(ch);
    let low = 0;
    let mid = 0;
    const first = Math.floor(preDelay * sr);
    for (let i = first; i < length; i++) {
      const t = (i - first) / sr;
      const noise = rand();
      low += lowCoef * (noise - low);
      mid += midCoef * (noise - mid);
      const decay = (r: number) => Math.exp((-6.91 * t) / r);
      const build = Math.min(1, t / 0.06);
      out[i] = build * 0.32 * (low * 1.8 * decay(rt60 * 1.2) + (mid - low) * decay(rt60) + (noise - mid) * 0.6 * decay(rt60 * 0.45));
    }
    for (const [ms, gain, pan] of EARLY) {
      const side = ch === 0 ? (1 - pan) / 2 : (1 + pan) / 2;
      const at = Math.floor((preDelay + (ms + ch * 0.7 * (1 + pan)) / 1000) * sr);
      for (let k = 0; k < 24 && at + k < length; k++) out[at + k] += gain * side * Math.exp(-k / 6) * (k % 2 ? -0.7 : 1);
    }
  }
  return ir;
}
