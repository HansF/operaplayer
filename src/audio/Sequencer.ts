import * as Tone from "tone";
import { Emitter } from "./emitter";
import { clamp } from "./music";
import { STEPS, type Lane, type Pattern, type SeqSettings, type Step } from "./pattern";
import type { LoadedNote, VocalBankLoader } from "./VocalBankLoader";

const CURVE_RATE = 120; // automation points per second

export class Sequencer {
  /** step index being heard, -1 when stopped */
  readonly playhead = new Emitter<number>();
  readonly playing = new Emitter<boolean>();
  isPlaying = false;
  private pattern: Pattern | null = null;
  private counter = 0;
  private eventId: number | null = null;
  private live = new Set<{ amp: Tone.Gain; source: Tone.ToneBufferSource }>();

  constructor(private bank: VocalBankLoader, private output: Tone.ToneAudioNode) {}

  setPattern(pattern: Pattern) {
    this.pattern = pattern;
    Tone.getTransport().bpm.value = pattern.settings.bpm;
    this.preload().catch(console.warn);
  }

  private sampleFor(lane: Lane, step: Step) {
    const singer =
      this.bank.singer(step.singerId) ?? this.bank.singer(lane.singerId) ?? this.bank.singerForVoiceType(lane.voiceType);
    return singer && this.bank.find(singer.id, step.vowel, step.technique, step.midi);
  }

  private preload() {
    const jobs: Promise<unknown>[] = [];
    for (const lane of this.pattern?.lanes ?? []) {
      for (const step of lane.steps) {
        const sample = step.on ? this.sampleFor(lane, step) : undefined;
        if (sample) jobs.push(this.bank.load(sample));
      }
    }
    return Promise.allSettled(jobs);
  }

  async play() {
    if (this.isPlaying) return;
    this.isPlaying = true;
    this.playing.emit(true);
    await this.preload();
    if (!this.isPlaying || this.eventId !== null) return;
    const transport = Tone.getTransport();
    this.counter = 0;
    this.eventId = transport.scheduleRepeat((time) => this.tick(time), "16n", 0);
    transport.start("+0.05");
  }

  stop() {
    if (!this.isPlaying) return;
    this.isPlaying = false;
    const transport = Tone.getTransport();
    if (this.eventId !== null) transport.clear(this.eventId);
    this.eventId = null;
    transport.stop();
    const now = Tone.immediate();
    for (const { amp, source } of this.live) {
      amp.gain.cancelAndHoldAtTime(now);
      amp.gain.linearRampToValueAtTime(0, now + 0.08);
      source.stop(now + 0.1);
    }
    Tone.getDraw().cancel();
    this.playing.emit(false);
    this.playhead.emit(-1);
  }

  private tick(time: number) {
    const pattern = this.pattern;
    if (!pattern) return;
    const n = this.counter++;
    const index = n % STEPS;
    const s = pattern.settings;
    const stepDur = 60 / s.bpm / 4;
    const swung = time + (index % 2 ? s.swing * stepDur * 0.66 : 0);
    for (const lane of pattern.lanes) {
      const step = lane.steps[index];
      if (lane.muted || !step.on) continue;
      const sample = this.sampleFor(lane, step);
      if (!sample) continue;
      const note = this.bank.peek(sample);
      if (note) this.trigger(note, lane, step, s, swung, stepDur, n);
      else this.bank.load(sample).catch(console.warn); // sounds on the next pass
    }
    Tone.getDraw().schedule(() => this.isPlaying && this.playhead.emit(index), swung);
  }

  private trigger(note: LoadedNote, lane: Lane, step: Step, s: SeqSettings, time: number, stepDur: number, n: number) {
    const duration = s.gate * stepDur;
    const attack = Math.min(0.03, duration * 0.3);
    const release = 0.14;
    const level = 0.5 * lane.level * step.velocity;
    const rate = this.bank.playbackRate(note.sample, step.midi);

    const amp = new Tone.Gain(0).connect(this.output);
    const swell = new Tone.Gain(1).connect(amp);
    const source = new Tone.ToneBufferSource({
      url: note.buffer,
      loop: note.loop,
      loopStart: note.loopStart,
      loopEnd: note.loopEnd,
      playbackRate: rate,
    }).connect(swell);

    if (step.messa) {
      const points = Math.max(8, Math.ceil((duration + release) * CURVE_RATE));
      const gains: number[] = [];
      const rates: number[] = [];
      for (let i = 0; i < points; i++) {
        const t = (i / (points - 1)) * (duration + release);
        const phase = s.messaCycle ? ((n * stepDur + t) / (s.messaCycle * stepDur)) % 1 : clamp(t / duration, 0, 1);
        const shape = Math.sin(Math.PI * phase) ** 2;
        gains.push(1 - s.messaDepth * (1 - shape) * 0.92);
        const cents = s.vibratoCents * shape * Math.sin(2 * Math.PI * s.vibratoHz * t);
        rates.push(rate * 2 ** (cents / 1200));
      }
      swell.gain.setValueCurveAtTime(gains, time, duration + release);
      source.playbackRate.setValueCurveAtTime(rates, time, duration + release);
    }

    amp.gain.setValueAtTime(0, time);
    amp.gain.linearRampToValueAtTime(level, time + attack);
    amp.gain.setValueAtTime(level, time + duration);
    amp.gain.linearRampToValueAtTime(0, time + duration + release);

    const voice = { amp, source };
    this.live.add(voice);
    source.onended = () => {
      this.live.delete(voice);
      source.dispose();
      swell.dispose();
      amp.dispose();
    };
    source.start(time, 0);
    source.stop(time + duration + release + 0.01);
  }
}
