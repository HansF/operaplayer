# VocalSet Full-Samples Corpus & Streaming Contract

This document defines the canonical contract for the **Full-Samples VocalSet Player & Performance Studio** in `/home/hans/opera/player`, covering all **3,613** lossless studio `.wav` recordings from VocalSet 1.1 and note-level timelines from Annotated-VocalSet, alongside backwards-compatible GitHub Pages static fallback via `samples_manifest.json`.

---

## 1. Extracted Local Full Corpus (`data/full_samples/`)

- All `.wav` files from `data/raw/vocalset11.zip` (excluding `__MACOSX`) are extracted under `/home/hans/opera/player/data/full_samples/`, preserving archive-relative paths:
  `data/full_samples/FULL/<singer>/<category>/<technique>/<file>.wav`
- `data/full_samples/` is ignored by `.gitignore` and never committed to git.

---

## 2. Vite Range-Streaming Middleware (`vite.config.ts`)

Both `configureServer` (dev) and `configurePreviewServer` (preview) MUST mount middleware handling `/full-samples/*`:

1. `GET /full-samples/__status.json`
   - When `data/full_samples/FULL` exists and contains `.wav` files:
     Return HTTP `200` (`application/json`) with `{ "available": true, "wav_count": <number>, "total_bytes": <number> }`.
   - When not present on disk:
     Return HTTP `200` (`application/json`) with `{ "available": false, "wav_count": 0, "total_bytes": 0 }`.
2. `GET /full-samples/<relpath>` (also supporting `HEAD`)
   - Strictly normalize & resolve `<relpath>` inside `path.resolve(__dirname, "data/full_samples")` and reject any path escaping that root with HTTP `403` (or `404` if missing/not a `.wav` file).
   - Serve `Content-Type: audio/wav`, `Accept-Ranges: bytes`, `Cache-Control: public, max-age=86400`.
   - Parse HTTP `Range: bytes=start-end` header and return `206 Partial Content` with `Content-Range: bytes <start>-<end>/<total>` and exact `Content-Length` slice.

On static hosts (e.g. GitHub Pages `/operaplayer/`), `/full-samples/__status.json` will fail/404 cleanly, and the frontend falls back automatically to `fallback_url` / `samples_manifest.json`.

---

## 3. Static Catalog (`public/data/full_catalog.json`)

Written atomically (`.tmp` -> `flush` + `os.fsync` -> `os.replace`) as compact valid RFC 8259 JSON:

```ts
export interface FullSingerProfile {
  id: string;            // e.g. "female1", "male9"
  short_id: string;      // e.g. "f1", "m9"
  label: string;         // e.g. "Female 1 · Soprano"
  gender: "female" | "male";
  voice_type: string;    // "Soprano" | "Mezzo-Soprano" | "Alto" | "Tenor" | "Baritone" | "Bass-Baritone" | "Bass" | "Countertenor"
  track_count: number;
  total_duration_s: number;
  range_midi: [number, number] | null;
}

export interface FullTrackEntry {
  id: string;            // unique stem e.g. "f1_caro_vibrato"
  singer_id: string;     // matches FullSingerProfile.id
  voice_type: string;
  category: string;      // "excerpts" | "long_tones" | "scales" | "arpeggios"
  technique: string;     // normalized technique key
  vowel: string | null;  // "a" | "e" | "i" | "o" | "u" | null
  song: string | null;   // "Caro Mio Ben" | "Dona Nobis Pacem" | "Row, Row, Row Your Boat" | null
  rel_path: string;      // e.g. "FULL/female1/excerpts/vibrato/f1_caro_vibrato.wav"
  full_url: string;      // "/full-samples/FULL/female1/excerpts/vibrato/f1_caro_vibrato.wav"
  fallback_url: string | null; // root-relative /samples/...mp3 if matched in samples_manifest.json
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
  generated_at: string; // ISO 8601 UTC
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
```

---

## 4. Per-Singer Annotation Shards (`public/data/annotations/<singer_id>.json`)

Each singer (`female1`..`female11`, `male1`..`male9`) gets an atomically written JSON shard mapping `track_id` -> chronologically sorted array of note/region events:

```ts
export interface AnnotationRegion {
  s: number;        // start time in seconds
  e: number;        // end time in seconds
  t: "S" | "R" | "T"; // Sound | Rest | Transition
  m: number | null; // MIDI pitch (Ground Truth MIDI code if > 0 else Estimated MIDI code)
  f0: number;       // Median F0 in Hz (0 for Rest)
  std: number;      // Standard deviation F0 in Hz (vibrato depth indicator)
  n: string | null; // Ground truth note name e.g. "C4"
  l: string | null; // Lyric / vowel e.g. "a"
}

export type SingerAnnotationsShard = Record<string, AnnotationRegion[]>;
```

Note on URL resolution in the frontend:
- `public/data/...` and `public/samples/...` fetches MUST prepend `import.meta.env.BASE_URL` (strip leading `/` from `fallback_url`) so both local `./` and GitHub Pages `/operaplayer/` resolve properly.
- `/full-samples/...` is a local dev/preview middleware route and should be probed from `${import.meta.env.BASE_URL}full-samples/__status.json` (or `/full-samples/__status.json` when running locally).
