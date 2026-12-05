import * as Tone from "tone";
import { Emitter } from "./emitter";
import { clamp } from "./music";

export interface CloudParams {
  /** seconds, 0.02..0.3 */
  grainSize: number;
  /** grains sounding at once, per choir voice */
  density: number;
  /** semitones */
  pitch: number;
  /** cents of random per-grain detune */
  jitter: number;
  /** 0..1 stereo width */
  spread: number;
  voices: number;
  /** seconds of random position scatter */
  scatter: number;
  /** playhead speed while unfrozen; 1 = real time */
  speed: number;
  frozen: boolean;
  level: number;
}

export interface GrainMark {
  position: number;
  pan: number;
  born: number;
  life: number;
}

const PAN_SLOTS = 9;
const MAX_GRAINS_PER_SECOND = 420;

/** GrainPlayer internals we drive directly: its clock decides when each grain fires. */
type GrainInternals = { _clock: { callback: (time: number) => void } };

/**
 * Multi-voice choir of Tone.GrainPlayers. Each player keeps its own grain clock, but we
 * take over grain scheduling so the read head can be scrubbed and frozen exactly, and so
 * every grain gets its own pitch jitter and stereo position.
 */
export class GrainCloud {
  readonly marks: GrainMark[] = [];
  readonly running = new Emitter<boolean>();
  isRunning = false;
  params: CloudParams = {
    grainSize: 0.12, density: 3, pitch: 0, jitter: 18, spread: 0.8, voices: 6, scatter: 0.05, speed: 0.15, frozen: false, level: 0.8,
  };
  private buffer: Tone.ToneAudioBuffer | null = null;
  private players: Tone.GrainPlayer[] = [];
  private bus: Tone.Gain | null = null;
  private panners: Tone.Panner[] = [];
  private anchor = { position: 0.1, time: 0 };

  constructor(private output: Tone.ToneAudioNode) {}

  get duration() {
    return this.buffer?.duration ?? 0;
  }

  /** Normalised read head (0..1) at the given context time. */
  positionAt(time = Tone.immediate()) {
    if (!this.isRunning || this.params.frozen || !this.duration) return this.anchor.position;
    const p = this.anchor.position + (Math.max(0, time - this.anchor.time) * this.params.speed) / this.duration;
    return p % 1;
  }

  seek(position: number) {
    this.anchor = { position: clamp(position, 0, 1), time: Tone.immediate() };
  }

  setBuffer(buffer: Tone.ToneAudioBuffer | null) {
    if (buffer === this.buffer) return;
    const wasRunning = this.isRunning;
    this.stop(0.08);
    this.buffer = buffer;
    this.marks.length = 0;
    if (wasRunning && buffer) this.start();
  }

  setParams(next: CloudParams) {
    const prev = this.params;
    this.anchor = { position: this.positionAt(), time: Tone.immediate() };
    this.params = next;
    if (!this.isRunning) return;
    if (next.voices !== prev.voices) {
      this.stop(0.15);
      this.start();
      return;
    }
    this.bus?.gain.rampTo(next.level, 0.05);
    this.players.forEach((p) => this.configure(p));
  }

  start() {
    if (this.isRunning || !this.buffer) return;
    this.isRunning = true;
    this.anchor.time = Tone.immediate();
    const bus = new Tone.Gain(0).connect(this.output);
    bus.gain.rampTo(this.params.level, 0.8);
    this.bus = bus;
    this.panners = Array.from({ length: PAN_SLOTS }, (_, i) => new Tone.Panner((i / (PAN_SLOTS - 1)) * 2 - 1).connect(bus));
    const panners = this.panners;
    const count = this.params.voices;
    this.players = Array.from({ length: count }, (_, voice) => {
      const player = new Tone.GrainPlayer({ url: this.buffer!, loop: true });
      // -1..1 seat of this singer in the virtual choir
      const seat = count === 1 ? 0 : (voice / (count - 1)) * 2 - 1;
      (player as unknown as GrainInternals)._clock.callback = (time) => this.grain(player, panners, seat, time);
      this.configure(player);
      player.start(Tone.now() + (voice / count) * this.interval());
      return player;
    });
    this.running.emit(true);
  }

  stop(release = 1.2) {
    if (!this.isRunning) return;
    this.anchor = { position: this.positionAt(), time: Tone.immediate() };
    this.isRunning = false;
    const { players, panners, bus } = this;
    this.players = [];
    this.panners = [];
    this.bus = null;
    bus?.gain.rampTo(0, release);
    players.forEach((p) => p.stop(Tone.now() + release));
    setTimeout(() => {
      players.forEach((p) => p.dispose());
      panners.forEach((p) => p.dispose());
      bus?.dispose();
    }, (release + 0.8) * 1000);
    this.running.emit(false);
  }

  private interval() {
    const { grainSize, density, voices } = this.params;
    return Math.max(grainSize / density, voices / MAX_GRAINS_PER_SECOND);
  }

  private configure(player: Tone.GrainPlayer) {
    // With playbackRate 1 the player's clock fires once per `grainSize`, i.e. our grain interval.
    player.grainSize = this.interval();
    player.detune = this.params.pitch * 100;
  }

  private grain(player: Tone.GrainPlayer, panners: Tone.Panner[], seat: number, time: number) {
    const p = this.params;
    const total = player.buffer.duration;
    const size = Math.min(p.grainSize, total);
    const random = () => Math.random() * 2 - 1;
    const cents = player.detune + seat * p.jitter * 0.4 + random() * p.jitter;
    const rate = 2 ** (cents / 1200);
    const span = Math.max(0, total - size * rate);
    const offset = clamp(this.positionAt(time) * total + seat * p.scatter + random() * p.scatter, 0, span);
    const pan = clamp(seat * p.spread + random() * p.spread * 0.45, -1, 1);
    const fade = size * 0.45;
    const overlap = Math.max(1, size / this.interval());

    const level = new Tone.Gain(1.6 / Math.sqrt(p.voices * overlap)).connect(panners[Math.round(((pan + 1) / 2) * (PAN_SLOTS - 1))]);
    const source = new Tone.ToneBufferSource({ url: player.buffer, fadeIn: fade, fadeOut: fade, playbackRate: rate }).connect(level);
    source.onended = () => {
      source.dispose();
      level.dispose();
    };
    source.start(time, offset);
    source.stop(time + size - fade);

    this.marks.push({ position: offset / total, pan, born: time, life: size });
    if (this.marks.length > 240) this.marks.splice(0, this.marks.length - 240);
  }
}
