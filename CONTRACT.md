# VocalSet Granular & Formant Sequencer-Synth — Data & Audio Contract

This document defines the canonical TypeScript interfaces, JSON schema for `public/data/samples_manifest.json`, audio encoding format, and directory layout under `public/samples/`.

All offline preprocessing scripts (`etl/`) MUST emit audio and manifest files conforming to this contract, and all Web Audio / Tone.js frontend modules (`src/`) MUST consume only the fields and invariants defined below.

---

## 1. Directory Layout & URL Resolution

```text
public/
├── data/
│   └── samples_manifest.json
└── samples/
    ├── notes/
    │   └── <singer_id>_<technique>_<vowel>.mp3   # or <sample_id>.mp3
    └── excerpts/
        ├── seed_caro_mio_ben.mp3
        └── seed_vibrato_drone.mp3
```

### URL Rule
- Every `url` field in `notes[]` and `excerpts[]` MUST be a root-relative web path starting with `/samples/`:
  - Note samples: `/samples/notes/<filename>.mp3`
  - Excerpt samples: `/samples/excerpts/<filename>.mp3`
- Never store filesystem paths or `public/` prefixes in `url`.
- `source_file` records the original VocalSet filename (or synthetic seed identifier when `is_seed: true`) for provenance.

### Atomic Write Rule (ETL)
- Write `public/data/samples_manifest.json.tmp` (UTF-8, RFC 8259 JSON), flush & `os.fsync()`, and swap via `os.replace()` so the frontend never reads an incomplete manifest.

---

## 2. Audio Encoding Specification

All `.mp3` files under `public/samples/` MUST satisfy:
- **Container / Codec:** MP3 (`libmp3lame`)
- **Channels:** Mono (`1` channel, `-ac 1`)
- **Sample Rate:** `44100` Hz (`-ar 44100`)
- **Bitrate:** `192k` CBR (`-c:a libmp3lame -b:a 192k`)
- **Pre-conditioning:** Peak/LUFS normalized with `>= 10 ms` zero-crossing fade-in and fade-out to prevent click artifacts in `Tone.Sampler` and `Tone.GrainPlayer`.

Canonical `ffmpeg` command:
```bash
ffmpeg -y -i input.wav -ac 1 -ar 44100 -c:a libmp3lame -b:a 192k output.mp3
```

---

## 3. TypeScript Interfaces (`src/types/samples.ts`)

```ts
export type Vowel = "a" | "e" | "i" | "o" | "u";
export type CoreTechnique = "breathy" | "straight" | "vibrato" | "belt" | "trill";
export type VoiceType =
  | "Soprano"
  | "Mezzo-Soprano"
  | "Alto"
  | "Tenor"
  | "Baritone"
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
```

---

## 4. JSON Schema & Behavioral Invariants

- **`is_seed`:** `true` for the synthetic seed bank (`4` singers x `5` vowels x `5` core techniques = `100` note files + `2` excerpts); `false` for the full VocalSet + Annotated-VocalSet extracted bank.
- **`vowels` & `techniques`:** The 5-element ordered axes used by the 3D Vocal Matrix Sampler (`X-Axis`: `a → e → i → o → u`; `Y-Axis`: `breathy → straight → vibrato → belt → trill`).
- **`all_techniques`:** Full list of techniques present in the bank (equals `techniques` in seed mode; includes additional VocalSet articulations such as `messa_di_voce`, `vocal_fry`, `trillo`, `lip_trill`, etc. in full ETL mode).
- **`singers[].sample_count`:** MUST equal the number of `notes[]` entries with matching `singer_id`.
- **`notes[].median_f0` & `midi_pitch`:** Consistent via $f_0 = 440 \cdot 2^{(\text{midi\_pitch} - 69)/12}$.
- **`total_bank_mb`:** Sum of byte sizes of all `.mp3` files referenced by `notes` and `excerpts`, divided by $1024^2$ (rounded to 3 decimal places).
