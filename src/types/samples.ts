// Mirrors CONTRACT.md section 3 (plus "Countertenor" and "Bass-Baritone", which the full catalog uses).
export type Vowel = "a" | "e" | "i" | "o" | "u";
export type CoreTechnique = "breathy" | "straight" | "vibrato" | "belt" | "trill";
export type VoiceType =
  | "Soprano"
  | "Mezzo-Soprano"
  | "Alto"
  | "Countertenor"
  | "Tenor"
  | "Baritone"
  | "Bass-Baritone"
  | "Bass";

export interface SingerProfile {
  id: string;
  label: string;
  gender: "female" | "male";
  voice_type: VoiceType;
  range_midi: [number, number]; // [min_midi, max_midi]
  sample_count: number;
}

export interface VocalNoteSample {
  id: string;
  singer_id: string;
  voice_type: VoiceType;
  vowel: Vowel;
  technique: CoreTechnique | string;
  midi_pitch: number; // integer or fractional MIDI note number (69 = A4 = 440 Hz)
  median_f0: number; // Hz (> 0), used by Tone.js / DSP for exact pitch repitching
  std_f0: number; // Hz, pitch standard deviation (vibrato depth indicator)
  duration_s: number; // seconds (> 0)
  url: string; // MUST start with "/samples/notes/"
  source_file: string;
}

export interface VocalExcerptSample {
  id: string;
  title: string;
  singer_id: string;
  voice_type: string;
  technique: string;
  duration_s: number; // seconds (> 0)
  median_f0: number; // Hz (> 0)
  url: string; // MUST start with "/samples/excerpts/"
  source_file: string;
}

export interface SamplesManifest {
  version: string;
  generated_at: string; // ISO 8601 UTC timestamp
  is_seed: boolean;
  total_bank_mb: number; // total size of all referenced MP3 files in MB
  vowels: ["a", "e", "i", "o", "u"];
  techniques: ["breathy", "straight", "vibrato", "belt", "trill"];
  all_techniques: string[];
  singers: SingerProfile[];
  notes: VocalNoteSample[];
  excerpts: VocalExcerptSample[];
}
