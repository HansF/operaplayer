import * as Tone from "tone";
import type { VocalNoteSample } from "../types/samples";
import { Emitter } from "./emitter";
import { mixTargets, type MorphParams } from "./morph";
import type { VocalBankLoader, LoadedNote } from "./VocalBankLoader";

export interface Adsr {
  attack: number;
  decay: number;
  sustain: number;
  release: number;
}

interface Layer {
  sample: VocalNoteSample;
  gain: Tone.Gain;
  source?: Tone.ToneBufferSource;
}

const MAX_VOICES = 14;
const FADE = 0.06;

class MorphVoice {
  private amp: Tone.Gain;
  private layers = new Map<string, Layer>();
  private started = false;
  private releasedEarly = false;
  private dead = false;
  private born = performance.now();
  released = false;

  constructor(
    private bank: VocalBankLoader,
    destination: Tone.ToneAudioNode,
    readonly midi: number,
    private velocity: number,
    private adsr: Adsr,
    private bend: number,
    private onDone: () => void,
  ) {
    this.amp = new Tone.Gain(0).connect(destination);
  }

  setMix(targets: { sample: VocalNoteSample; weight: number }[]) {
    if (this.dead) return;
    const now = Tone.immediate();
    const wanted = new Set(targets.map((t) => t.sample.id));
    for (const [id, layer] of this.layers) {
      if (wanted.has(id)) continue;
      this.layers.delete(id);
      layer.gain.gain.cancelAndHoldAtTime(now);
      layer.gain.gain.linearRampToValueAtTime(0, now + FADE);
      layer.source?.stop(now + FADE + 0.02);
      if (!layer.source) layer.gain.dispose();
    }
    for (const { sample, weight } of targets) {
      const existing = this.layers.get(sample.id);
      if (existing) {
        existing.gain.gain.cancelAndHoldAtTime(now);
        existing.gain.gain.linearRampToValueAtTime(weight, now + FADE);
        continue;
      }
      const layer: Layer = { sample, gain: new Tone.Gain(0).connect(this.amp) };
      this.layers.set(sample.id, layer);
      layer.gain.gain.setValueAtTime(0, now);
      layer.gain.gain.linearRampToValueAtTime(weight, now + FADE);
      const cached = this.bank.peek(sample);
      if (cached) this.attach(layer, cached, weight);
      else this.bank.load(sample).then((note) => this.attach(layer, note, weight), console.warn);
    }
  }

  private attach(layer: Layer, note: LoadedNote, weight: number) {
    if (this.dead || this.layers.get(layer.sample.id) !== layer) return;
    const now = Tone.immediate();
    const source = new Tone.ToneBufferSource({
      url: note.buffer,
      loop: note.loop,
      loopStart: note.loopStart,
      loopEnd: note.loopEnd,
      playbackRate: this.bank.playbackRate(note.sample, this.midi + this.bend),
    }).connect(layer.gain);
    source.onended = () => {
      source.dispose();
      layer.gain.dispose();
    };
    layer.source = source;
    if (!this.started) {
      // Don't let the layer ramp mask the attack of a new note.
      layer.gain.gain.cancelScheduledValues(now);
      layer.gain.gain.setValueAtTime(weight, now);
    }
    // Late joiners enter inside the sustain so they don't replay the onset.
    source.start(now, this.started && note.loop ? note.loopStart : 0);
    if (!this.started) this.begin(now);
  }

  private begin(now: number) {
    this.started = true;
    if (this.releasedEarly && performance.now() - this.born > 900) return this.dispose();
    const { attack, decay, sustain } = this.adsr;
    const peak = this.velocity;
    this.amp.gain.setValueAtTime(0, now);
    this.amp.gain.linearRampToValueAtTime(peak, now + attack);
    this.amp.gain.setTargetAtTime(peak * sustain, now + attack, Math.max(0.005, decay / 3));
    if (this.releasedEarly) this.fadeOut(now + Math.max(attack, 0.12));
  }

  setBend(bend: number) {
    this.bend = bend;
    for (const layer of this.layers.values()) {
      layer.source?.playbackRate.setTargetAtTime(this.bank.playbackRate(layer.sample, this.midi + bend), Tone.immediate(), 0.01);
    }
  }

  release(adsr: Adsr) {
    if (this.released) return;
    this.released = true;
    this.adsr = adsr;
    if (this.started) this.fadeOut(Tone.immediate());
    else this.releasedEarly = true;
  }

  private fadeOut(at: number) {
    this.released = true;
    const release = Math.max(0.02, this.adsr.release);
    this.amp.gain.cancelAndHoldAtTime(at);
    this.amp.gain.setTargetAtTime(0, at, release / 5);
    for (const layer of this.layers.values()) layer.source?.stop(at + release * 1.3);
    setTimeout(() => this.dispose(), (at - Tone.immediate() + release * 1.3 + 0.2) * 1000);
  }

  dispose() {
    if (this.dead) return;
    this.dead = true;
    const now = Tone.immediate();
    this.amp.gain.cancelAndHoldAtTime(now);
    this.amp.gain.linearRampToValueAtTime(0, now + 0.02);
    for (const layer of this.layers.values()) layer.source?.stop(now + 0.03);
    this.layers.clear();
    setTimeout(() => this.amp.dispose(), 200);
    this.onDone();
  }
}

/** Polyphonic morphing sampler behind Mode A, the ribbon, QWERTY and MIDI. */
export class SamplerSynth {
  readonly activeNotes = new Emitter<Set<number>>();
  adsr: Adsr = { attack: 0.08, decay: 0.4, sustain: 0.85, release: 0.6 };
  private params: MorphParams = { x: 0, y: 0.25, voiceMode: "switch", singerId: "", z: 0 };
  private held = new Map<string, MorphVoice>();
  private voices: MorphVoice[] = [];
  private pedal = false;
  private pedalled = new Set<MorphVoice>();
  private bend = 0;

  constructor(private bank: VocalBankLoader, private output: Tone.ToneAudioNode) {}

  setParams(params: MorphParams) {
    this.params = params;
    for (const v of this.voices) if (!v.released) v.setMix(this.resolve(v.midi));
  }

  /** Decode the takes the current pad position needs around the played register. */
  prefetch(fromMidi: number, toMidi: number) {
    const seen = new Set<string>();
    for (let midi = fromMidi; midi <= toMidi; midi += 2) {
      for (const { sample } of this.resolve(midi)) {
        if (seen.has(sample.id)) continue;
        seen.add(sample.id);
        this.bank.load(sample).catch(console.warn);
      }
    }
  }

  noteOn(id: string, midi: number, velocity = 0.8) {
    this.noteOff(id);
    const voice: MorphVoice = new MorphVoice(this.bank, this.output, midi, 0.1 + 0.45 * velocity, { ...this.adsr }, this.bend, () => {
      this.voices = this.voices.filter((v) => v !== voice);
      this.pedalled.delete(voice);
      this.publish();
    });
    this.voices.push(voice);
    this.held.set(id, voice);
    while (this.voices.length > MAX_VOICES) (this.voices.find((v) => v.released) ?? this.voices[0]).dispose();
    voice.setMix(this.resolve(midi));
    this.publish();
  }

  noteOff(id: string) {
    const voice = this.held.get(id);
    if (!voice) return;
    this.held.delete(id);
    if (this.pedal) this.pedalled.add(voice);
    else voice.release({ ...this.adsr });
    this.publish();
  }

  setSustainPedal(down: boolean) {
    this.pedal = down;
    if (down) return;
    this.pedalled.forEach((v) => v.release({ ...this.adsr }));
    this.pedalled.clear();
    this.publish();
  }

  setPitchBend(semitones: number) {
    this.bend = semitones;
    this.voices.forEach((v) => v.setBend(semitones));
  }

  releaseAll() {
    this.held.clear();
    this.pedalled.clear();
    [...this.voices].forEach((v) => v.release({ ...this.adsr }));
    this.publish();
  }

  panic() {
    this.held.clear();
    [...this.voices].forEach((v) => v.dispose());
    this.publish();
  }

  private publish() {
    this.activeNotes.emit(new Set([...this.held.values(), ...this.pedalled].map((v) => v.midi)));
  }

  private resolve(midi: number) {
    const m = this.bank.manifest;
    if (!m) return [];
    const out = new Map<string, { sample: VocalNoteSample; weight: number }>();
    for (const t of mixTargets(this.params, m.vowels, m.techniques, this.bank.singers.map((s) => s.id))) {
      const sample = this.bank.find(t.singerId, t.vowel, t.technique, midi);
      if (!sample) continue;
      const prior = out.get(sample.id)?.weight ?? 0;
      out.set(sample.id, { sample, weight: Math.hypot(prior, t.weight) });
    }
    return [...out.values()];
  }
}
