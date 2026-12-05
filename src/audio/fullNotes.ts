import type { FullCatalog, SingerAnnotationsShard } from "../types/catalog";
import type { SingerProfile, VocalNoteSample, VoiceType, Vowel } from "../types/samples";
import { soundRegions } from "./Annotations";
import { hzToMidi, midiToHz } from "./music";

/** VocalSet folder technique → the five core matrix/sequencer techniques. */
const CORE: Record<string, string> = { breathy: "breathy", straight: "straight", vibrato: "vibrato", vibrado: "vibrato", belt: "belt", trill: "trill" };
const SUSTAIN_CATEGORIES = new Set(["long_tones", "scales", "arpeggios"]);
const VOWELS = new Set(["a", "e", "i", "o", "u"]);

export function catalogSingersAsProfiles(c: FullCatalog): SingerProfile[] {
  return c.singers.map((s) => ({
    id: s.id,
    label: s.label,
    gender: s.gender,
    voice_type: s.voice_type as VoiceType,
    range_midi: s.range_midi ?? [48, 72],
    sample_count: s.track_count,
  }));
}

/**
 * Turns one singer's Annotated-VocalSet shard into playable note samples: every sounding
 * region ≥ 300 ms of a long tone, scale or arpeggio in a core technique, keeping the longest
 * take per (vowel, technique, semitone).
 */
export function notesFromShard(c: FullCatalog, singerId: string, shard: SingerAnnotationsShard): VocalNoteSample[] {
  const best = new Map<string, VocalNoteSample>();
  for (const t of c.tracks) {
    if (t.singer_id !== singerId || !SUSTAIN_CATEGORIES.has(t.category)) continue;
    const technique = CORE[t.technique];
    if (!technique || !t.vowel || !VOWELS.has(t.vowel)) continue;
    const regions = shard[t.id];
    if (!regions) continue;
    soundRegions(regions, 0.3).forEach((r, i) => {
      const f0 = r.f0 > 0 ? r.f0 : r.m ? midiToHz(r.m) : 0;
      if (!(f0 > 40)) return;
      const midi = hzToMidi(f0);
      const key = `${t.vowel}|${technique}|${Math.round(midi)}`;
      const duration = r.e - r.s;
      const prior = best.get(key);
      if (prior && prior.duration_s >= duration) return;
      best.set(key, {
        id: `${t.id}@${i}`,
        singer_id: singerId,
        voice_type: t.voice_type as VoiceType,
        vowel: t.vowel as Vowel,
        technique,
        midi_pitch: midi,
        median_f0: f0,
        std_f0: r.std,
        duration_s: duration,
        url: `slice:${t.id}:${r.s.toFixed(4)}:${r.e.toFixed(4)}`,
        source_file: t.rel_path.split("/").pop() ?? t.id,
      });
    });
  }
  return [...best.values()];
}

/** Copies a region out of a decoded recording with short fades, for the note bank. */
export function sliceBuffer(ctx: BaseAudioContext, buffer: AudioBuffer, start: number, end: number): AudioBuffer {
  const sr = buffer.sampleRate;
  const from = Math.max(0, Math.floor(start * sr));
  const to = Math.min(buffer.length, Math.ceil(end * sr));
  const length = Math.max(1, to - from);
  const out = ctx.createBuffer(1, length, sr);
  const dst = out.getChannelData(0);
  dst.set(buffer.getChannelData(0).subarray(from, to));
  const fade = Math.min(Math.floor(sr * 0.008), length >> 2);
  for (let i = 0; i < fade; i++) {
    const g = i / fade;
    dst[i] *= g;
    dst[length - 1 - i] *= g;
  }
  return out;
}
