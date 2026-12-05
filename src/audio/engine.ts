import * as Tone from "tone";
import { Emitter } from "./emitter";
import { GrainCloud } from "./GrainCloud";
import { MidiManager } from "./midi";
import { createScalaImpulse } from "./reverb";
import { SamplerSynth } from "./SamplerSynth";
import { Sequencer } from "./Sequencer";
import { VocalBankLoader } from "./VocalBankLoader";

function createEngine() {
  const bank = new VocalBankLoader();

  const mix = new Tone.Gain(1);
  const master = new Tone.Gain(0.8);
  const glue = new Tone.Compressor({ threshold: -12, ratio: 12, knee: 6, attack: 0.003, release: 0.18 });
  const trim = new Tone.Gain(0.75);
  // Transparent below 0.75, then a soft knee that can never reach full scale (catches compressor overshoot).
  const ceiling = new Tone.WaveShaper((x) => {
    const a = Math.abs(x);
    return a < 0.75 ? x : Math.sign(x) * (0.75 + 0.22 * Math.tanh((a - 0.75) / 0.22));
  }, 4096);
  const dry = new Tone.Gain(1);
  const wet = new Tone.Gain(0);
  const hall = new Tone.Convolver();
  hall.buffer = new Tone.ToneAudioBuffer(createScalaImpulse());
  mix.connect(dry);
  mix.chain(hall, wet);
  dry.connect(master);
  wet.connect(master);
  master.chain(glue, trim, ceiling, Tone.getDestination());

  const fft = new Tone.Analyser("fft", 2048);
  fft.smoothing = 0.75;
  const waveform = new Tone.Analyser("waveform", 2048);
  ceiling.connect(fft);
  ceiling.connect(waveform);

  const sampler = new SamplerSynth(bank, mix);
  const sequencer = new Sequencer(bank, mix);
  const cloud = new GrainCloud(mix);
  const midi = new MidiManager();
  const power = new Emitter<boolean>();

  midi.events.on((e) => {
    if (e.type === "on") sampler.noteOn(`midi:${e.channel}:${e.note}`, e.note, e.velocity);
    else if (e.type === "off") sampler.noteOff(`midi:${e.channel}:${e.note}`);
    else if (e.type === "bend") sampler.setPitchBend(e.semitones);
    else if (e.type === "sustain") sampler.setSustainPedal(e.down);
    else if (e.type === "panic") {
      sampler.setSustainPedal(false);
      sampler.releaseAll();
    }
  });

  const running = () => Tone.getContext().state === "running";
  Tone.getContext().rawContext.addEventListener("statechange", () => power.emit(running()));

  return {
    bank,
    sampler,
    sequencer,
    cloud,
    midi,
    power,
    fft,
    waveform,
    running,
    /** Must be called from a user gesture. Safe to call repeatedly. */
    async engage() {
      void midi.connect();
      if (!running()) await Tone.start();
      power.emit(running());
    },
    setReverbMix(value: number) {
      dry.gain.rampTo(Math.cos((value * Math.PI) / 2), 0.05);
      wet.gain.rampTo(Math.sin((value * Math.PI) / 2), 0.05);
    },
    setMasterGain(value: number) {
      master.gain.rampTo(value, 0.05);
    },
    stopAll() {
      sequencer.stop();
      cloud.stop(0.2);
      sampler.setSustainPedal(false);
      sampler.panic();
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;

let instance: Engine | null = null;
export const getEngine = () => (instance ??= createEngine());
