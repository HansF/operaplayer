import * as Tone from "tone";
import type { AnnotationRegion, FullTrackEntry } from "../types/catalog";
import { soundRegions } from "./Annotations";
import { Emitter } from "./emitter";
import { hzToMidi, noteName } from "./music";
import { detectPitch } from "./pitch";
import type { LoadedTrack } from "./TrackCache";

export interface Slice {
  s: number;
  e: number;
  midi: number | null;
  f0: number;
  std: number;
  label: string;
  lyric: string | null;
}

export const MAX_PADS = 32;

/** Physical keys for the 4×8 pad grid, top row first. */
export const PAD_KEYS = [
  "Digit1", "Digit2", "Digit3", "Digit4", "Digit5", "Digit6", "Digit7", "Digit8",
  "KeyQ", "KeyW", "KeyE", "KeyR", "KeyT", "KeyY", "KeyU", "KeyI",
  "KeyA", "KeyS", "KeyD", "KeyF", "KeyG", "KeyH", "KeyJ", "KeyK",
  "KeyZ", "KeyX", "KeyC", "KeyV", "KeyB", "KeyN", "KeyM", "Comma",
];
export const keyCap = (code: string) => (code === "Comma" ? "," : code.replace(/^Key|^Digit/, ""));

/** MIDI note of pad 0 in pad mode (General MIDI drum-pad convention). */
export const PAD_BASE_NOTE = 36;

export function slicesFromAnnotations(regions: AnnotationRegion[]): Slice[] {
  const sounds = soundRegions(regions, 0.07);
  // Long recordings can hold 60+ notes: keep the longest MAX_PADS, in time order.
  const chosen = sounds.length > MAX_PADS ? [...sounds].sort((a, b) => b.e - b.s - (a.e - a.s)).slice(0, MAX_PADS).sort((a, b) => a.s - b.s) : sounds;
  return chosen.map((r) => {
    const midi = r.f0 > 0 ? hzToMidi(r.f0) : r.m;
    return { s: r.s, e: r.e, midi, f0: r.f0, std: r.std, label: r.n ?? (midi != null ? noteName(midi) : "—"), lyric: r.l };
  });
}

/** Energy-onset slicing for recordings without annotations (e.g. fallback clips). */
export function slicesFromOnsets(buffer: AudioBuffer): Slice[] {
  const data = buffer.getChannelData(0);
  const sr = buffer.sampleRate;
  const hop = Math.round(sr * 0.01);
  const env: number[] = [];
  let peak = 0;
  for (let i = 0; i + hop <= data.length; i += hop) {
    let sum = 0;
    for (let j = i; j < i + hop; j++) sum += data[j] * data[j];
    const v = Math.sqrt(sum / hop);
    env.push(v);
    peak = Math.max(peak, v);
  }
  const threshold = peak * 0.12;
  const segments: [number, number][] = [];
  let start = -1;
  let quiet = 0;
  for (let k = 0; k < env.length; k++) {
    if (env[k] > threshold) {
      if (start < 0) start = k;
      quiet = 0;
    } else if (start >= 0 && ++quiet > 6) {
      segments.push([start, k - quiet]);
      start = -1;
      quiet = 0;
    }
  }
  if (start >= 0) segments.push([start, env.length - 1]);

  // Split long sustained segments at local energy dips so a scale clip yields several pads.
  const out: [number, number][] = [];
  for (const [a, b] of segments) {
    if (b - a < 10) continue;
    let from = a;
    for (let k = a + 15; k < b - 15; k++) {
      const local = env.slice(k - 6, k + 7);
      if (env[k] === Math.min(...local) && env[k] < Math.max(...local) * 0.55 && k - from > 12) {
        out.push([from, k]);
        from = k;
      }
    }
    out.push([from, b]);
  }
  return out.slice(0, MAX_PADS).map(([a, b]) => {
    const s = (a * hop) / sr;
    const e = ((b + 1) * hop) / sr;
    const mid = Math.floor(((s + e) / 2) * sr);
    const win = data.subarray(Math.max(0, mid - 1024), Math.min(data.length, mid + 1024));
    const hz = win.length >= 1024 ? detectPitch(win, sr) : null;
    const midi = hz ? hzToMidi(hz) : null;
    return { s, e, midi, f0: hz ?? 0, std: 0, label: midi != null ? noteName(midi) : "slice", lyric: null };
  });
}

interface Voice {
  pad: number;
  amp: Tone.Gain;
  source: Tone.ToneBufferSource;
}

/** Polyphonic note-slice player behind the Slicer pads, QWERTY and WebMIDI. */
export class Slicer {
  readonly active = new Emitter<Set<number>>();
  readonly changed = new Emitter<void>();
  track: FullTrackEntry | null = null;
  slices: Slice[] = [];
  source: "annotations" | "onsets" | null = null;
  mode: "pads" | "chromatic" = "pads";
  gate = false;
  choke = false;
  transpose = 0;
  level = 0.8;
  release = 0.12;
  private buffer: Tone.ToneAudioBuffer | null = null;
  private held = new Map<string, Voice>();
  private voices = new Set<Voice>();

  constructor(private output: Tone.InputNode) {}

  load(loaded: LoadedTrack, regions: AnnotationRegion[]) {
    this.panic();
    this.track = loaded.track;
    this.buffer = new Tone.ToneAudioBuffer(loaded.buffer);
    const annotated = loaded.aligned ? slicesFromAnnotations(regions) : [];
    if (annotated.length >= 2) {
      this.slices = annotated;
      this.source = "annotations";
    } else {
      this.slices = slicesFromOnsets(loaded.buffer);
      this.source = "onsets";
    }
    this.changed.emit();
  }

  get peaks(): AudioBuffer | null {
    return this.buffer?.get() ?? null;
  }

  /** Nearest-pitch slice for chromatic play, repitched to the requested note. */
  private nearest(midi: number) {
    let best = -1;
    let distance = Infinity;
    this.slices.forEach((s, i) => {
      if (s.midi == null) return;
      const d = Math.abs(s.midi - midi);
      if (d < distance) {
        best = i;
        distance = d;
      }
    });
    return best;
  }

  noteOn(id: string, pad: number, velocity = 0.85, semitones = 0) {
    const slice = this.slices[pad];
    if (!slice || !this.buffer) return;
    this.noteOff(id, true);
    if (this.choke) this.voices.forEach((v) => this.fade(v, 0.02));
    const now = Tone.immediate();
    const rate = 2 ** ((semitones + this.transpose) / 12);
    const amp = new Tone.Gain(0).connect(this.output);
    const level = this.level * (0.25 + 0.75 * velocity);
    amp.gain.setValueAtTime(0, now);
    amp.gain.linearRampToValueAtTime(level, now + 0.006);
    const len = slice.e - slice.s;
    const source = new Tone.ToneBufferSource({ url: this.buffer, playbackRate: rate, fadeOut: 0.03 }).connect(amp);
    const voice: Voice = { pad, amp, source };
    source.onended = () => {
      this.voices.delete(voice);
      for (const [key, v] of this.held) if (v === voice) this.held.delete(key);
      source.dispose();
      setTimeout(() => amp.dispose(), 40);
      this.publish();
    };
    source.start(now, slice.s);
    if (!this.gate) source.stop(now + len / rate + 0.03);
    else source.stop(now + (this.buffer.duration - slice.s) / rate);
    this.voices.add(voice);
    this.held.set(id, voice);
    this.publish();
  }

  /** MIDI/QWERTY entry point honoring the pad/chromatic mode. */
  midiOn(id: string, midi: number, velocity: number) {
    if (this.mode === "pads") return this.noteOn(id, midi - PAD_BASE_NOTE, velocity);
    const i = this.nearest(midi);
    if (i < 0) return this.noteOn(id, ((midi % this.slices.length) + this.slices.length) % this.slices.length, velocity);
    this.noteOn(id, i, velocity, midi - (this.slices[i].midi ?? midi));
  }

  noteOff(id: string, immediate = false) {
    const voice = this.held.get(id);
    if (!voice) return;
    this.held.delete(id);
    if (this.gate || immediate) this.fade(voice, immediate ? 0.015 : this.release);
    this.publish();
  }

  private fade(voice: Voice, release: number) {
    const now = Tone.immediate();
    voice.amp.gain.cancelAndHoldAtTime(now);
    voice.amp.gain.linearRampToValueAtTime(0, now + release);
    voice.source.stop(now + release + 0.01);
  }

  panic() {
    this.held.clear();
    this.voices.forEach((v) => this.fade(v, 0.02));
    this.publish();
  }

  private publish() {
    this.active.emit(new Set([...this.voices].map((v) => v.pad)));
  }
}
