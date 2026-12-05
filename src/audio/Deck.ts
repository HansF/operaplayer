import * as Tone from "tone";
import type { AnnotationRegion, FullTrackEntry } from "../types/catalog";
import { Emitter } from "./emitter";
import { clamp } from "./music";
import type { LoadedTrack } from "./TrackCache";

export interface DeckState {
  track: FullTrackEntry | null;
  /** audio is a short preview clip, so annotation timing does not apply */
  aligned: boolean;
  kind: "full" | "fallback" | null;
  loading: boolean;
  error: string;
  playing: boolean;
  duration: number;
  /** semitones, -12..12 */
  transpose: number;
  /** playback speed, 0.5..1.5 */
  speed: number;
  /** keep pitch independent of speed (granular pitch shifter compensates) */
  pitchLock: boolean;
  loop: boolean;
  a: number;
  b: number;
  gain: number;
  pan: number;
  mute: boolean;
  solo: boolean;
  /** La Scala reverb send, 0..1 */
  send: number;
  /** singer's-formant presence band, dB at 2.9 kHz */
  formant: number;
  /** spectral tilt, -1 (dark) .. 1 (bright) */
  tilt: number;
  /** start delay for synchronized/canon starts, seconds */
  offset: number;
}

const INITIAL: DeckState = {
  track: null, aligned: true, kind: null, loading: false, error: "", playing: false, duration: 0,
  transpose: 0, speed: 1, pitchLock: true, loop: false, a: 0, b: 0,
  gain: 0.8, pan: 0, mute: false, solo: false, send: 0.25, formant: 0, tilt: 0, offset: 0,
};

/**
 * One playback channel: buffer source → pitch shifter (bypassed at 0 st) → formant & tilt
 * EQ → pan → fader → mute, with a post-fader send to the shared La Scala hall.
 */
export class Deck {
  readonly changed = new Emitter<DeckState>();
  state: DeckState = INITIAL;
  regions: AnnotationRegion[] = [];
  private loaded: LoadedTrack | null = null;
  private toneBuffer: Tone.ToneAudioBuffer | null = null;
  private source: Tone.ToneBufferSource | null = null;
  private anchor = { time: 0, pos: 0 };
  private cursor = 0;
  private audible = true;
  private loadToken = 0;

  private readonly input = new Tone.Gain(1);
  private readonly direct = new Tone.Gain(1);
  private readonly shifter = new Tone.PitchShift({ pitch: 0, windowSize: 0.07 });
  private readonly shifted = new Tone.Gain(0);
  private readonly formantEq = new Tone.Filter({ type: "peaking", frequency: 2900, Q: 1.3, gain: 0 });
  private readonly lowShelf = new Tone.Filter({ type: "lowshelf", frequency: 280, gain: 0 });
  private readonly highShelf = new Tone.Filter({ type: "highshelf", frequency: 3600, gain: 0 });
  private readonly panner = new Tone.Panner(0);
  private readonly fader = new Tone.Gain(INITIAL.gain);
  private readonly muter = new Tone.Gain(1);
  private readonly sendGain = new Tone.Gain(INITIAL.send);
  readonly meter = new Tone.Meter({ normalRange: true, smoothing: 0.82 });

  constructor(readonly name: string, output: Tone.InputNode, sendBus: Tone.InputNode) {
    this.input.connect(this.direct);
    this.input.chain(this.shifter, this.shifted);
    this.direct.connect(this.formantEq);
    this.shifted.connect(this.formantEq);
    this.formantEq.chain(this.lowShelf, this.highShelf, this.panner, this.fader, this.muter);
    this.muter.connect(output);
    this.muter.connect(this.sendGain);
    this.muter.connect(this.meter);
    this.sendGain.connect(sendBus);
  }

  subscribe = (listener: () => void) => this.changed.on(listener);
  getState = () => this.state;

  get buffer() {
    return this.loaded?.buffer ?? null;
  }

  get peaks() {
    return this.loaded?.peaks ?? null;
  }

  private set(patch: Partial<DeckState>) {
    this.state = { ...this.state, ...patch };
    this.changed.emit(this.state);
  }

  /** Marks the deck as loading this track (callers then pass the decoded audio to attach). */
  beginLoad(track: FullTrackEntry) {
    this.stop();
    this.loadToken++;
    this.set({ track, loading: true, error: "" });
    return this.loadToken;
  }

  attach(token: number, loaded: LoadedTrack, regions: AnnotationRegion[]) {
    if (token !== this.loadToken) return;
    this.loaded = loaded;
    this.toneBuffer = new Tone.ToneAudioBuffer(loaded.buffer);
    this.regions = loaded.aligned ? regions : [];
    this.cursor = 0;
    const duration = loaded.buffer.duration;
    this.set({ track: loaded.track, loading: false, error: "", duration, a: 0, b: duration, aligned: loaded.aligned, kind: loaded.kind });
  }

  /** Late-arriving annotations (shard fetched after the audio). */
  setRegions(regions: AnnotationRegion[]) {
    if (!this.loaded?.aligned) return;
    this.regions = regions;
    this.changed.emit(this.state);
  }

  fail(token: number, error: string) {
    if (token !== this.loadToken) return;
    this.set({ loading: false, error });
  }

  eject() {
    this.stop();
    this.loadToken++;
    this.loaded = null;
    this.toneBuffer = null;
    this.regions = [];
    this.set({ ...INITIAL, gain: this.state.gain, pan: this.state.pan, send: this.state.send, mute: this.state.mute, solo: this.state.solo });
  }

  // ── transport ─────────────────────────────────────────────────────────────

  private get rate() {
    const { speed, transpose, pitchLock } = this.state;
    return pitchLock ? speed : speed * 2 ** (transpose / 12);
  }

  position(now = Tone.immediate()) {
    if (!this.source) return this.cursor;
    const { loop, a, b, duration } = this.state;
    let p = this.anchor.pos + Math.max(0, now - this.anchor.time) * this.rate;
    if (loop && b - a > 0.01 && p >= b) p = a + ((p - a) % (b - a));
    return Math.min(p, duration);
  }

  /** Starts at `when` (context time) from `from` (seconds), optionally stopping at `until`. */
  play(when = Tone.immediate() + 0.02, from?: number, until?: number) {
    if (!this.toneBuffer) return;
    this.halt(when);
    const { loop, a, b, duration } = this.state;
    let start = clamp(from ?? this.cursor, 0, Math.max(0, duration - 0.005));
    if (loop && (start < a || start >= b - 0.005)) start = a;
    if (!loop && start >= duration - 0.01) start = 0;
    const src = new Tone.ToneBufferSource({
      url: this.toneBuffer,
      loop,
      loopStart: a,
      loopEnd: b,
      playbackRate: this.rate,
      fadeIn: 0.004,
      fadeOut: 0.012,
    }).connect(this.input);
    src.onended = () => {
      if (this.source === src) {
        this.cursor = this.position();
        if (this.cursor >= this.state.duration - 0.02) this.cursor = this.state.loop ? this.state.a : 0;
        this.source = null;
        this.set({ playing: false });
      }
      setTimeout(() => src.dispose(), 50);
    };
    src.start(when, start);
    if (until !== undefined && until > start) src.stop(when + (until - start) / this.rate + 0.02);
    this.source = src;
    this.anchor = { time: when, pos: start };
    this.cursor = start;
    if (!this.state.playing) this.set({ playing: true });
  }

  private halt(at = Tone.immediate()) {
    const src = this.source;
    if (!src) return;
    this.cursor = this.position(at);
    this.source = null;
    src.stop(at + 0.012);
  }

  stop() {
    if (!this.source) return;
    this.halt();
    this.set({ playing: false });
  }

  toggle() {
    if (this.state.playing) this.stop();
    else this.play();
  }

  seek(t: number) {
    const pos = clamp(t, 0, this.state.duration);
    if (this.source) this.play(Tone.immediate() + 0.01, pos);
    else {
      this.cursor = pos;
      this.changed.emit(this.state);
    }
  }

  /** Plays one annotated note once. */
  audition(region: { s: number; e: number }) {
    if (this.state.loop && (region.s < this.state.a || region.e > this.state.b)) this.set({ loop: false });
    this.play(undefined, region.s, this.state.loop ? undefined : region.e + 0.04);
  }

  // ── parameters ────────────────────────────────────────────────────────────

  setLoop(a: number, b: number, on = this.state.loop) {
    const d = this.state.duration;
    let lo = clamp(Math.min(a, b), 0, d);
    let hi = clamp(Math.max(a, b), 0, d);
    if (hi - lo < 0.02) hi = Math.min(d, lo + 0.02);
    if (hi - lo < 0.02) lo = Math.max(0, hi - 0.02);
    const wasOn = this.state.loop;
    this.set({ a: lo, b: hi, loop: on });
    if (!this.source) return;
    const pos = this.position();
    if (on !== wasOn || (on && (pos < lo || pos >= hi))) this.play(Tone.immediate() + 0.01, on && (pos < lo || pos >= hi) ? lo : pos);
    else if (on) {
      this.source.loopStart = lo;
      this.source.loopEnd = hi;
    }
  }

  setLoopOn(on: boolean) {
    this.setLoop(this.state.a, this.state.b, on);
  }

  private reanchorRate() {
    if (this.source) {
      const now = Tone.immediate();
      this.anchor = { time: now, pos: this.position(now) };
      this.source.playbackRate.setValueAtTime(this.rate, now);
    }
    const { transpose, speed, pitchLock } = this.state;
    const shift = pitchLock ? transpose - 12 * Math.log2(speed) : 0;
    const bypass = Math.abs(shift) < 0.01;
    this.shifter.pitch = shift;
    this.direct.gain.rampTo(bypass ? 1 : 0, 0.03);
    this.shifted.gain.rampTo(bypass ? 0 : 1, 0.03);
  }

  setTranspose(st: number) {
    this.set({ transpose: clamp(Math.round(st), -12, 12) });
    this.reanchorRate();
  }

  setSpeed(speed: number) {
    this.set({ speed: clamp(speed, 0.5, 1.5) });
    this.reanchorRate();
  }

  setPitchLock(pitchLock: boolean) {
    this.set({ pitchLock });
    this.reanchorRate();
  }

  setGain(gain: number) {
    this.set({ gain });
    this.fader.gain.rampTo(gain, 0.04);
  }

  setPan(pan: number) {
    this.set({ pan });
    this.panner.pan.rampTo(pan, 0.04);
  }

  setSend(send: number) {
    this.set({ send });
    this.sendGain.gain.rampTo(send, 0.04);
  }

  setFormant(db: number) {
    this.set({ formant: db });
    this.formantEq.gain.rampTo(db, 0.05);
  }

  setTilt(tilt: number) {
    this.set({ tilt });
    this.lowShelf.gain.rampTo(-tilt * 7, 0.05);
    this.highShelf.gain.rampTo(tilt * 7, 0.05);
  }

  setOffset(offset: number) {
    this.set({ offset: Math.max(0, offset) });
  }

  setMute(mute: boolean) {
    this.set({ mute });
    this.applyAudible();
  }

  setSolo(solo: boolean) {
    this.set({ solo });
  }

  /** Called by the mixer when solo state elsewhere changes. */
  setAudible(audible: boolean) {
    this.audible = audible;
    this.applyAudible();
  }

  private applyAudible() {
    this.muter.gain.rampTo(this.audible && !this.state.mute ? 1 : 0, 0.03);
  }
}
