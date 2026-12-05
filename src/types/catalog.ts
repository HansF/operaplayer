// Mirrors FULL_CATALOG_CONTRACT.md §3–4.
export interface FullSingerProfile {
  id: string;
  short_id: string;
  label: string;
  gender: "female" | "male";
  voice_type: string;
  track_count: number;
  total_duration_s: number;
  range_midi: [number, number] | null;
}

export interface FullTrackEntry {
  id: string;
  singer_id: string;
  voice_type: string;
  category: string;
  technique: string;
  vowel: string | null;
  song: string | null;
  rel_path: string;
  full_url: string;
  fallback_url: string | null;
  duration_s: number;
  sample_rate: number;
  bytes: number;
  has_annotations: boolean;
  note_count: number;
  min_midi: number | null;
  max_midi: number | null;
  median_f0: number | null;
  mean_std_f0: number | null;
}

export interface FullCatalog {
  version: string;
  generated_at: string;
  total_tracks: number;
  total_duration_s: number;
  total_wav_bytes: number;
  singers: FullSingerProfile[];
  categories: string[];
  techniques: string[];
  vowels: string[];
  songs: string[];
  tracks: FullTrackEntry[];
}

export interface AnnotationRegion {
  s: number;
  e: number;
  t: "S" | "R" | "T";
  m: number | null;
  f0: number;
  std: number;
  n: string | null;
  l: string | null;
}

export type SingerAnnotationsShard = Record<string, AnnotationRegion[]>;
