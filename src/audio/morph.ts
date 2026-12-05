import type { Vowel } from "../types/samples";
import { clamp } from "./music";

export interface MorphParams {
  /** 0..1 across the vowel axis */
  x: number;
  /** 0..1 across the technique axis */
  y: number;
  voiceMode: "switch" | "blend";
  singerId: string;
  /** 0..1 across the ordered singer list, used in blend mode */
  z: number;
}

export interface Weighted<T> {
  item: T;
  weight: number;
}

/** Equal-power crossfade between the two items surrounding `pos` (0..1). */
export function equalPower<T>(items: readonly T[], pos: number): Weighted<T>[] {
  if (items.length === 0) return [];
  const p = clamp(pos, 0, 1) * (items.length - 1);
  const i = Math.min(Math.floor(p), Math.max(0, items.length - 2));
  const t = p - i;
  const out = [{ item: items[i], weight: Math.cos((t * Math.PI) / 2) }];
  if (items.length > 1) out.push({ item: items[i + 1], weight: Math.sin((t * Math.PI) / 2) });
  return out.filter((w) => w.weight > 0.02);
}

export interface MixTarget {
  singerId: string;
  vowel: Vowel;
  technique: string;
  weight: number;
}

export function mixTargets(p: MorphParams, vowels: readonly Vowel[], techniques: readonly string[], singerIds: string[]): MixTarget[] {
  const singers =
    p.voiceMode === "blend"
      ? equalPower(singerIds, p.z)
      : [{ item: singerIds.includes(p.singerId) ? p.singerId : singerIds[0], weight: 1 }];
  const out: MixTarget[] = [];
  for (const s of singers) {
    if (!s.item) continue;
    for (const v of equalPower(vowels, p.x)) {
      for (const t of equalPower(techniques, p.y)) {
        out.push({ singerId: s.item, vowel: v.item, technique: t.item, weight: s.weight * v.weight * t.weight });
      }
    }
  }
  return out;
}
