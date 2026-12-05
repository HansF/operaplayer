import type { FullCatalog, FullTrackEntry } from "../types/catalog";

export interface DeckSetup {
  track: FullTrackEntry;
  pan: number;
  gain: number;
  send: number;
  loop: boolean;
  offset: number;
  transpose: number;
  speed: number;
}

export interface Ensemble {
  id: string;
  name: string;
  blurb: string;
  hall: number;
  build: (c: FullCatalog, playable: (t: FullTrackEntry) => boolean) => DeckSetup[];
}

const VOICE_RANK = ["Soprano", "Mezzo-Soprano", "Alto", "Countertenor", "Tenor", "Baritone", "Bass-Baritone", "Bass"];
const SPREAD = [-0.65, -0.22, 0.22, 0.65];

/** Up to `n` tracks from distinct singers, preferring distinct voice types, high to low. */
function choose(pool: FullTrackEntry[], n: number, rank: (t: FullTrackEntry) => number = () => 0) {
  const sorted = [...pool].sort((a, b) => rank(b) - rank(a));
  const out: FullTrackEntry[] = [];
  const voices = new Set<string>();
  const singers = new Set<string>();
  for (const pass of [0, 1]) {
    for (const t of sorted) {
      if (out.length >= n) break;
      if (singers.has(t.singer_id)) continue;
      if (pass === 0 && voices.has(t.voice_type)) continue;
      out.push(t);
      singers.add(t.singer_id);
      voices.add(t.voice_type);
    }
  }
  return out.sort((a, b) => VOICE_RANK.indexOf(a.voice_type) - VOICE_RANK.indexOf(b.voice_type));
}

const setup = (tracks: FullTrackEntry[], patch: (t: FullTrackEntry, i: number) => Partial<DeckSetup>): DeckSetup[] =>
  tracks.map((track, i) => ({ track, pan: SPREAD[i] ?? 0, gain: 0.75, send: 0.3, loop: false, offset: 0, transpose: 0, speed: 1, ...patch(track, i) }));

/** Anything playable, so presets still sound on the cloud fallback bank. */
const anyPlayable = (c: FullCatalog, playable: (t: FullTrackEntry) => boolean, prefer: (t: FullTrackEntry) => boolean) => {
  const preferred = c.tracks.filter((t) => playable(t) && prefer(t));
  return preferred.length >= 2 ? preferred : c.tracks.filter((t) => playable(t) && t.category === "excerpts");
};

export const ENSEMBLES: Ensemble[] = [
  {
    id: "caro",
    name: "Caro Mio Ben Quartet",
    blurb: "Four voice types sing Giordani’s aria together, panned across the stage.",
    hall: 0.85,
    build: (c, playable) => {
      const pool = anyPlayable(c, playable, (t) => t.song === "Caro Mio Ben");
      return setup(choose(pool, 4, (t) => (t.technique === "vibrato" ? 1 : 0)), () => ({ send: 0.32 }));
    },
  },
  {
    id: "dona",
    name: "Dona Nobis Choir",
    blurb: "Straight-tone Dona Nobis Pacem from four singers, deep in the hall.",
    hall: 1,
    build: (c, playable) => {
      const pool = anyPlayable(c, playable, (t) => t.song === "Dona Nobis Pacem");
      return setup(choose(pool, 4, (t) => (t.technique === "straight" ? 1 : 0)), () => ({ send: 0.5, gain: 0.7 }));
    },
  },
  {
    id: "cathedral",
    name: "20-Singer Vibrato Cathedral",
    blurb: "The four widest-vibrato long tones across all 20 singers, looped as a drone.",
    hall: 1.15,
    build: (c, playable) => {
      const pool = anyPlayable(c, playable, (t) => t.category === "long_tones");
      return setup(choose(pool, 4, (t) => t.mean_std_f0 ?? 0), (_, i) => ({ loop: true, send: 0.78, gain: 0.62, offset: i * 0.37, speed: 0.92 }));
    },
  },
  {
    id: "canon",
    name: "Arpeggio Canon",
    blurb: "One arpeggio exercise, four singers, entering a beat apart.",
    hall: 0.8,
    build: (c, playable) => {
      const pool = anyPlayable(c, playable, (t) => t.category === "arpeggios" && (t.technique === "slow_forte" || t.technique === "straight") && (t.vowel === "a" || !t.vowel));
      return setup(choose(pool, 4, (t) => (t.technique === "slow_forte" ? 1 : 0)), (_, i) => ({ offset: i * 0.85, send: 0.35 }));
    },
  },
];
