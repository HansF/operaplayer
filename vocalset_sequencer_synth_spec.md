# VocalSet Granular & Formant Sequencer-Synth — Project Specification

## 1. Project Vision
A browser-based (or hybrid local) vocal synthesizer, granular sampler, and polyphonic step sequencer built directly on **VocalSet**—turning 10+ hours of studio-recorded operatic and classical singing techniques into a playable, expressive musical instrument.

---

## 2. Core Datasets & Technical Specifications

### A. VocalSet (Original Audio Corpus)
* **Description:** Studio-quality, monophonic recordings of trained classical/operatic vocalists performing scales, arpeggios, sustained tones, and musical excerpts.
* **Access & Identifiers:**
  * Zenodo Archive (Version `1.1`): `https://zenodo.org/records/1203819` (`10.5281/zenodo.1203819`)
* **Format & Scale:**
  * **3,560 `.wav` files** (~10.1 hours total, uncompressed mono PCM, ~695 MB–1.5 GB depending on archive revision).
  * **20 Professional Singers:** 11 female, 9 male (categorized in `readme-anon.txt` by voice type: Soprano, Mezzo-Soprano, Alto, Tenor, Baritone, Bass).
  * **5 Vowels:** `a`, `e`, `i`, `o`, `u`.
  * **17 Vocal Techniques / Articulations:**
    * *Sustained / Timbral:* `straight`, `vibrato`, `breathy`, `belt`, `vocal_fry`, `inhaled`, `trill`, `trillo`, `lip_trill`.
    * *Dynamic / Melodic:* `fast_forte`, `fast_piano`, `slow_forte`, `slow_piano`, `forte`, `piano`, `messa_di_voce` (crescendo-decrescendo swell on a single note).
    * *Repertoire Excerpts:* *Caro Mio Ben*, *Dona Nobis Pacem*, *Row, Row, Row Your Boat* (sung and spoken).

### B. Annotated-VocalSet (Pitch, Onset & Note Metadata)
* **Description:** Companion dataset providing frame-level and note-level ground-truth annotations for VocalSet.
* **Access & Identifiers:**
  * Zenodo Archive: `https://zenodo.org/records/7061507` (`10.5281/zenodo.7061507`)
* **Key Data Fields (CSV files per recording):**
  * `Start time` / `End time` / `Duration` (exact note onset and offset timestamps)
  * `Type` (`sound`, `rest`, `transition`)
  * `Average F0` / `Median F0` / `Min F0` / `Max F0` (fundamental frequency in Hz)
  * `STD` (pitch standard deviation—useful for automatically measuring vibrato depth)
  * `Midi pitch` & `Interval to previous note`

---

## 3. Audio Prep & Sample Indexing Pipeline

Raw VocalSet files are multi-second exercises (e.g., an entire ascending/descending arpeggio). To make them playable as a low-latency instrument, run a Python preprocessing pipeline first:

1. **Note & Steady-State Extraction:**
   * Cross-reference each `.wav` file with its corresponding CSV from **Annotated-VocalSet**.
   * Slice out clean single-note segments (`Type == 'sound'`, duration > 400ms) from `long_tones`, `scales`, and `arpeggios`.
2. **Pitch Normalization & Metadata Tagging:**
   * Store the exact `median_f0` and `midi_pitch` in a master `samples_manifest.json`. This allows the synth engine to repitch any sample accurately to match incoming MIDI notes without sounding out of tune.
   * Normalize loudness (LUFS / peak normalization) and apply tiny 10ms zero-crossing fade-ins/outs to prevent clicks.
3. **Format Conversion for Web:**
   * Encode curated sample banks to `.ogg` or `.mp3` (at 192–256 kbps) so an entire 20-singer multi-vowel bank loads into browser memory in under 15 MB.

---

## 4. Exploration Paths & Prototype Concepts

### Path A: The 3D Vocal Matrix Sampler (X/Y/Z Morphing Pad)
* **Concept:** Treat the human voice as a continuous timbral space rather than static presets.
* **UI & Sound Design:**
  * **X-Axis (Vowel Formant):** Smooth equal-power crossfading across `A → E → I → O → U`.
  * **Y-Axis (Vocal Technique):** Crossfade from `Breathy → Straight → Vibrato → Belt → Trill`.
  * **Z-Axis / Selector (Voice Type):** Switch or blend between Soprano, Mezzo, Tenor, and Bass singers.
  * **Playability:** Playable via computer keyboard, WebMIDI controller, or an on-screen polyphonic ribbon keyboard, complete with an ADSR amplitude envelope and a synthetic "Teatro alla Scala" convolution reverb.

### Path B: Polyphonic "Operatic Syllable" Step Sequencer
* **Concept:** A 16-step groovebox/sequencer where every step programs **Pitch + Vowel + Technique + Singer**.
* **UI & Sound Design:**
  * Sequence patterns like: *Step 1 (Bass, Low C, "O", Straight)* → *Step 5 (Tenor, G, "A", Belt)* → *Step 9 (Soprano, High E, "I", Trill)*.
  * Include a **"Messa di Voce" LFO** (automating volume swell + vibrato intensity per step) and Euclidean rhythm generators for rapid algorithmic choral patterns.

### Path C: Granular "Diva Cloud" Pad Synthesizer
* **Concept:** Use granular synthesis to freeze and stretch operatic vocal textures into ambient drones or rhythmic clouds.
* **UI & Sound Design:**
  * Load full excerpts (like *Caro Mio Ben*) or long vibrato tones into a multi-voice granular engine (`Tone.GrainPlayer`).
  * Controls for **Grain Size** (20ms–300ms), **Overlap/Density**, **Position Scrub** (scrubbing through a phrase in slow motion), **Pitch Jitter**, and **Stereo Spread** (panning individual grains across the stereo field to turn one soloist into a 40-voice choir).

---

## 5. Recommended Tech Stack
* **Audio Preprocessing (Offline):** Python 3.12+, `soundfile` / `librosa`, `pandas` (for parsing Annotated-VocalSet CSVs), `pydub` / `ffmpeg`.
* **Web Audio Engine:**
  * **Tone.js** (`Sampler`, `GrainPlayer`, `PitchShift`, `Convolver`, `Transport`) or custom **AudioWorklet** DSP nodes for true granular/formant processing.
  * **WebMIDI API** for hardware controller support.
* **Frontend UI:** React or Svelte + HTML5 Canvas / WebGL for real-time **FFT spectrum analyzers**, **pitch-contour traces**, and **interactive X/Y morph pads**.