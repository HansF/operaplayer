import type { CoreTechnique, VoiceType, Vowel } from "../types/samples";
import { euclid } from "./euclid";

export const STEPS = 16;

export interface Step {
  on: boolean;
  midi: number;
  vowel: Vowel;
  technique: CoreTechnique;
  /** null = follow the lane's singer */
  singerId: string | null;
  velocity: number;
  messa: boolean;
}

export interface Lane {
  name: string;
  voiceType: VoiceType;
  singerId: string | null;
  muted: boolean;
  level: number;
  euclid: { pulses: number; steps: number; rotation: number };
  steps: Step[];
}

export interface SeqSettings {
  bpm: number;
  swing: number;
  /** note length in 16th steps */
  gate: number;
  messaDepth: number;
  /** swell cycle length in 16th steps; 0 = one swell per note */
  messaCycle: number;
  vibratoHz: number;
  vibratoCents: number;
}

export interface Pattern {
  lanes: Lane[];
  settings: SeqSettings;
}

const LANES: [string, VoiceType, number][] = [
  ["Soprano", "Soprano", 72],
  ["Mezzo / Alto", "Mezzo-Soprano", 64],
  ["Tenor", "Tenor", 55],
  ["Bass", "Bass", 48],
];

/** [step, midi, vowel, technique, velocity, messa?] */
type Event = [number, number, Vowel, CoreTechnique, number, boolean?];

function build(settings: Partial<SeqSettings>, events: Event[][]): Pattern {
  return {
    settings: { bpm: 84, swing: 0, gate: 2, messaDepth: 0.75, messaCycle: 0, vibratoHz: 5.6, vibratoCents: 35, ...settings },
    lanes: LANES.map(([name, voiceType, base], lane) => {
      const steps: Step[] = Array.from({ length: STEPS }, () => ({
        on: false, midi: base, vowel: "a", technique: "straight", singerId: null, velocity: 0.8, messa: false,
      }));
      for (const [i, midi, vowel, technique, velocity, messa] of events[lane]) {
        steps[i] = { on: true, midi, vowel, technique, singerId: null, velocity, messa: !!messa };
      }
      const hits = events[lane].length;
      return { name, voiceType, singerId: null, muted: false, level: 0.8, euclid: { pulses: hits || 4, steps: 16, rotation: 0 }, steps };
    }),
  };
}

export const PRESETS: Record<string, () => Pattern> = {
  "Scala Ascension": () =>
    build({ bpm: 76, gate: 2.5 }, [
      [[8, 76, "i", "trill", 0.8], [12, 79, "a", "vibrato", 0.9, true]],
      [[6, 69, "e", "vibrato", 0.65], [14, 71, "e", "vibrato", 0.7]],
      [[4, 55, "a", "belt", 0.85], [10, 60, "o", "straight", 0.7]],
      [[0, 48, "o", "straight", 0.9, true], [8, 43, "u", "breathy", 0.75]],
    ]),
  "Messa di Voce Chorale": () =>
    build({ bpm: 60, gate: 4, messaDepth: 0.9 }, [
      [[0, 72, "a", "vibrato", 0.75, true], [4, 74, "a", "vibrato", 0.75, true], [8, 71, "e", "vibrato", 0.75, true], [12, 72, "a", "vibrato", 0.8, true]],
      [[0, 67, "o", "straight", 0.65, true], [4, 69, "o", "straight", 0.65, true], [8, 67, "u", "straight", 0.65, true], [12, 64, "o", "straight", 0.65, true]],
      [[0, 64, "a", "vibrato", 0.6, true], [4, 65, "a", "vibrato", 0.6, true], [8, 62, "e", "vibrato", 0.6, true], [12, 55, "a", "vibrato", 0.6, true]],
      [[0, 48, "u", "straight", 0.85, true], [4, 53, "o", "straight", 0.85, true], [8, 43, "u", "straight", 0.85, true], [12, 48, "o", "straight", 0.9, true]],
    ]),
  "Coloratura Run": () =>
    build({ bpm: 108, gate: 1, swing: 0.15, vibratoCents: 20 }, [
      [0, 2, 4, 5, 7, 8, 9, 10, 11, 12, 14].map((s, i): Event => [s, [69, 71, 72, 74, 76, 77, 79, 81, 79, 76, 72][i], i % 2 ? "i" : "a", i === 7 ? "trill" : "straight", 0.75]),
      [[2, 64, "e", "breathy", 0.55], [6, 65, "e", "breathy", 0.55], [10, 67, "e", "breathy", 0.6], [14, 64, "e", "breathy", 0.55]],
      [[0, 57, "o", "belt", 0.7], [8, 55, "o", "belt", 0.7]],
      [[0, 45, "u", "straight", 0.85], [4, 52, "u", "straight", 0.65], [8, 43, "u", "straight", 0.85], [12, 50, "u", "straight", 0.65]],
    ]),
  "Euclidean Vespers": () => {
    const spec: [number, number, number[], Vowel, CoreTechnique][] = [
      [5, 1, [74, 77, 81, 79, 76], "i", "vibrato"],
      [3, 3, [65, 69, 67], "e", "breathy"],
      [7, 0, [57, 62, 60, 57, 64, 62, 55], "a", "straight"],
      [4, 0, [38, 45, 41, 43], "o", "belt"],
    ];
    return build(
      { bpm: 92, gate: 1.5, swing: 0.08, messaCycle: 32 },
      spec.map(([pulses, rot, notes, vowel, technique]) => {
        let n = 0;
        return euclid(pulses, 16, rot).flatMap((on, i): Event[] => (on ? [[i, notes[n++ % notes.length], vowel, technique, 0.75, true]] : []));
      }),
    );
  },
};
