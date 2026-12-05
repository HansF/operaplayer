import type { FullCatalog, FullSingerProfile, FullTrackEntry } from "../types/catalog";
import type { SamplesManifest } from "../types/samples";
import { assetUrl, type CorpusStatus } from "./assets";
import { hzToMidi } from "./music";

export const CATEGORY_ORDER = ["excerpts", "long_tones", "scales", "arpeggios"];
export const CATEGORY_LABEL: Record<string, string> = {
  excerpts: "Excerpts",
  long_tones: "Long Tones",
  scales: "Scales",
  arpeggios: "Arpeggios",
};

const TECHNIQUE_LABEL: Record<string, string> = {
  pp: "pianissimo",
  messa: "messa di voce",
  messa_di_voce: "messa di voce",
  vibrado: "vibrato (alt.)",
  lip_trill: "lip trill",
  vocal_fry: "vocal fry",
};

export const techniqueLabel = (t: string) => TECHNIQUE_LABEL[t] ?? t.replace(/_/g, " ");
export const categoryLabel = (c: string) => CATEGORY_LABEL[c] ?? c.replace(/_/g, " ");

export interface LoadedCatalog {
  catalog: FullCatalog;
  /** true when full_catalog.json was missing and the catalog was built from samples_manifest.json */
  synthesized: boolean;
}

/** Loads full_catalog.json, or builds a small browsable catalog from the fallback manifest. */
export async function loadCatalog(manifest: SamplesManifest | null): Promise<LoadedCatalog> {
  try {
    const res = await fetch(assetUrl("data/full_catalog.json"), { cache: "no-store" });
    if (res.ok) {
      const catalog = (await res.json()) as FullCatalog;
      if (Array.isArray(catalog.tracks) && catalog.tracks.length) return { catalog: normalize(catalog), synthesized: false };
    }
  } catch {
    /* fall through to the manifest */
  }
  if (!manifest) throw new Error("Neither full_catalog.json nor samples_manifest.json could be loaded");
  return { catalog: fromManifest(manifest), synthesized: true };
}

function normalize(c: FullCatalog): FullCatalog {
  const cats = new Set(c.tracks.map((t) => t.category));
  const singerIds = new Set(c.singers.map((s) => s.id));
  const extraSingers: FullSingerProfile[] = [...new Set(c.tracks.map((t) => t.singer_id))]
    .filter((id) => !singerIds.has(id))
    .map((id) => ({ id, short_id: id, label: id, gender: id.startsWith("male") ? "male" : "female", voice_type: "Unknown", track_count: 0, total_duration_s: 0, range_midi: null }));
  return {
    ...c,
    singers: [...c.singers, ...extraSingers].sort(singerSort),
    categories: CATEGORY_ORDER.filter((x) => cats.has(x)).concat([...cats].filter((x) => !CATEGORY_ORDER.includes(x))),
    techniques: c.techniques?.length ? [...c.techniques].sort() : [...new Set(c.tracks.map((t) => t.technique))].sort(),
    vowels: c.vowels?.length ? c.vowels : [...new Set(c.tracks.map((t) => t.vowel).filter((v): v is string => !!v))].sort(),
    songs: c.songs?.length ? c.songs : [...new Set(c.tracks.map((t) => t.song).filter((v): v is string => !!v))].sort(),
  };
}

const singerSort = (a: { id: string }, b: { id: string }) => {
  const ka = /^(female|male)(\d+)/.exec(a.id);
  const kb = /^(female|male)(\d+)/.exec(b.id);
  if (ka && kb) return ka[1] === kb[1] ? Number(ka[2]) - Number(kb[2]) : ka[1] === "female" ? -1 : 1;
  return a.id.localeCompare(b.id);
};

/** "f1_scales_belt_a.wav" → category; long tones are named "long_*". */
function categoryOf(source: string) {
  if (/_arpeggios?_/.test(source)) return "arpeggios";
  if (/_scales?_/.test(source)) return "scales";
  if (/_long_/.test(source)) return "long_tones";
  return "excerpts";
}

const SONG_BY_STEM: Record<string, string> = { caro: "Caro Mio Ben", dona: "Dona Nobis Pacem", row: "Row, Row, Row Your Boat" };

function fromManifest(m: SamplesManifest): FullCatalog {
  const tracks: FullTrackEntry[] = [];
  for (const x of m.excerpts) {
    const stem = /^[fm]\d+_([a-z]+)_/.exec(x.source_file)?.[1] ?? "";
    const song = SONG_BY_STEM[stem] ?? null;
    tracks.push({
      id: x.id, singer_id: x.singer_id, voice_type: x.voice_type,
      category: song ? "excerpts" : categoryOf(x.source_file), technique: x.technique,
      vowel: /_([aeiou])\.wav$/.exec(x.source_file)?.[1] ?? null, song,
      rel_path: "", full_url: "", fallback_url: x.url,
      duration_s: x.duration_s, sample_rate: 44100, bytes: 0,
      has_annotations: false, note_count: 0,
      min_midi: null, max_midi: null, median_f0: x.median_f0, mean_std_f0: null,
    });
  }
  for (const n of m.notes) {
    const midi = Math.round(n.midi_pitch);
    tracks.push({
      id: n.id, singer_id: n.singer_id, voice_type: n.voice_type,
      category: categoryOf(n.source_file), technique: n.technique, vowel: n.vowel, song: null,
      rel_path: "", full_url: "", fallback_url: n.url,
      duration_s: n.duration_s, sample_rate: 44100, bytes: 0,
      has_annotations: false, note_count: 1,
      min_midi: midi, max_midi: midi, median_f0: n.median_f0, mean_std_f0: n.std_f0,
    });
  }
  const singers: FullSingerProfile[] = m.singers.map((s) => {
    const own = tracks.filter((t) => t.singer_id === s.id);
    return {
      id: s.id, short_id: s.id.replace("female", "f").replace("male", "m"), label: s.label, gender: s.gender,
      voice_type: s.voice_type, track_count: own.length, total_duration_s: own.reduce((a, t) => a + t.duration_s, 0), range_midi: s.range_midi,
    };
  });
  return normalize({
    version: `${m.version}-fallback`,
    generated_at: m.generated_at,
    total_tracks: tracks.length,
    total_duration_s: tracks.reduce((a, t) => a + t.duration_s, 0),
    total_wav_bytes: 0,
    singers: singers.sort(singerSort),
    categories: [],
    techniques: [],
    vowels: [],
    songs: [],
    tracks,
  });
}

/** Where a track's audio can be fetched from right now, or null if unreachable on this host. */
export function trackUrl(track: FullTrackEntry, corpus: CorpusStatus): { url: string; kind: "full" | "fallback" } | null {
  if (corpus.available && corpus.base && (track.rel_path || track.full_url)) {
    const rel = track.rel_path || track.full_url.replace(/^\/?full-samples\//, "");
    return { url: corpus.base + rel.split("/").map(encodeURIComponent).join("/"), kind: "full" };
  }
  if (track.fallback_url) return { url: assetUrl(track.fallback_url), kind: "fallback" };
  return null;
}

/** Human title for a list row. */
export function trackTitle(t: FullTrackEntry) {
  if (t.song) return `${t.song}`;
  const cat = categoryLabel(t.category).replace(/s$/, "");
  return `${cat} · ${techniqueLabel(t.technique)}`;
}

export function trackSubtitle(t: FullTrackEntry) {
  const parts = [t.song ? techniqueLabel(t.technique) : null, t.vowel ? `“${t.vowel}”` : null].filter(Boolean);
  return parts.join(" · ");
}

export const trackRootMidi = (t: FullTrackEntry) => (t.median_f0 ? hzToMidi(t.median_f0) : t.min_midi);

export interface Filters {
  query: string;
  voice: string;
  singer: string;
  category: string;
  technique: string;
  vowel: string;
  song: string;
  lo: number;
  hi: number;
  annotated: boolean;
  playable: boolean;
  sort: "catalog" | "singer" | "duration" | "pitch" | "vibrato";
}

export const PITCH_MIN = 36;
export const PITCH_MAX = 96;

export const EMPTY_FILTERS: Filters = {
  query: "", voice: "", singer: "", category: "", technique: "", vowel: "", song: "",
  lo: PITCH_MIN, hi: PITCH_MAX, annotated: false, playable: false, sort: "catalog",
};

/** Precomputed lowercase haystacks so typing in the search box stays cheap over 3,613 rows. */
export function buildSearchIndex(c: FullCatalog) {
  const label = new Map(c.singers.map((s) => [s.id, s.label]));
  return c.tracks.map((t) =>
    [t.id, t.singer_id, label.get(t.singer_id), t.voice_type, t.category, categoryLabel(t.category), t.technique, techniqueLabel(t.technique), t.vowel, t.song]
      .filter(Boolean)
      .join(" ")
      .toLowerCase(),
  );
}

export function filterTracks(c: FullCatalog, haystacks: string[], f: Filters, isPlayable: (t: FullTrackEntry) => boolean) {
  const terms = f.query.toLowerCase().split(/\s+/).filter(Boolean);
  const pitchActive = f.lo > PITCH_MIN || f.hi < PITCH_MAX;
  const out: FullTrackEntry[] = [];
  c.tracks.forEach((t, i) => {
    if (f.voice && t.voice_type !== f.voice) return;
    if (f.singer && t.singer_id !== f.singer) return;
    if (f.category && t.category !== f.category) return;
    if (f.technique && t.technique !== f.technique) return;
    if (f.vowel && t.vowel !== f.vowel) return;
    if (f.song && t.song !== f.song) return;
    if (f.annotated && !t.has_annotations) return;
    if (f.playable && !isPlayable(t)) return;
    if (pitchActive) {
      if (t.min_midi == null || t.max_midi == null) return;
      if (t.max_midi < f.lo || t.min_midi > f.hi) return;
    }
    if (terms.length && !terms.every((term) => haystacks[i].includes(term))) return;
    out.push(t);
  });
  const by: Record<Filters["sort"], ((a: FullTrackEntry, b: FullTrackEntry) => number) | null> = {
    catalog: null,
    singer: (a, b) => singerSort({ id: a.singer_id }, { id: b.singer_id }) || a.id.localeCompare(b.id),
    duration: (a, b) => b.duration_s - a.duration_s,
    pitch: (a, b) => (trackRootMidi(a) ?? 0) - (trackRootMidi(b) ?? 0),
    vibrato: (a, b) => (b.mean_std_f0 ?? -1) - (a.mean_std_f0 ?? -1),
  };
  const sorter = by[f.sort];
  return sorter ? out.sort(sorter) : out;
}
