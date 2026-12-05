import * as Tone from "tone";
import type { FullCatalog, FullTrackEntry } from "../types/catalog";
import { AnnotationStore } from "./Annotations";
import { OFFLINE_CORPUS, type CorpusStatus } from "./assets";
import { Deck } from "./Deck";
import { Emitter } from "./emitter";
import { catalogSingersAsProfiles, notesFromShard, sliceBuffer } from "./fullNotes";
import { GrainCloud } from "./GrainCloud";
import { MidiManager } from "./midi";
import { createScalaImpulse } from "./reverb";
import { SamplerSynth } from "./SamplerSynth";
import { Sequencer } from "./Sequencer";
import { Slicer } from "./Slicer";
import { TrackCache } from "./TrackCache";
import { VocalBankLoader } from "./VocalBankLoader";

export type MidiTarget = "matrix" | "slicer";
export const DECK_COUNT = 4;

function createEngine() {
  const bank = new VocalBankLoader();
  const tracks = new TrackCache();
  const annotations = new AnnotationStore();
  let catalog: FullCatalog | null = null;
  let byId = new Map<string, FullTrackEntry>();

  // ── master section ───────────────────────────────────────────────────────
  // decks ─┐                       ┌→ compressor → limiter → out
  // synths ┼→ bus ─────────────────┤
  //        └→ sends → La Scala ────┘
  const bus = new Tone.Gain(1);
  const master = new Tone.Gain(0.85);
  const compressor = new Tone.Compressor({ threshold: -16, ratio: 4, knee: 8, attack: 0.006, release: 0.2 });
  const limiter = new Tone.Limiter(-1);
  const sendBus = new Tone.Gain(1);
  const hall = new Tone.Convolver();
  hall.buffer = new Tone.ToneAudioBuffer(createScalaImpulse(2.1));
  const hallReturn = new Tone.Gain(0.9);
  sendBus.chain(hall, hallReturn, master);
  bus.connect(master);
  master.chain(compressor, limiter, Tone.getDestination());

  const fft = new Tone.Analyser("fft", 2048);
  fft.smoothing = 0.78;
  const waveform = new Tone.Analyser("waveform", 2048);
  limiter.connect(fft);
  limiter.connect(waveform);

  // Synth engines share one strip with a global hall send.
  const synthBus = new Tone.Gain(1);
  const synthSend = new Tone.Gain(0.35);
  synthBus.connect(bus);
  synthBus.connect(synthSend);
  synthSend.connect(sendBus);

  const preview = new Deck("Vault", bus, sendBus);
  const decks = Array.from({ length: DECK_COUNT }, (_, i) => new Deck(`Deck ${i + 1}`, bus, sendBus));
  const applySolo = () => {
    const soloing = decks.some((d) => d.state.solo);
    decks.forEach((d) => d.setAudible(!soloing || d.state.solo));
  };
  decks.forEach((d) => d.changed.on(applySolo));

  const sampler = new SamplerSynth(bank, synthBus);
  const sequencer = new Sequencer(bank, synthBus);
  const cloud = new GrainCloud(synthBus);
  const slicer = new Slicer(synthBus);
  const midi = new MidiManager();
  const power = new Emitter<boolean>();
  const corpusChanged = new Emitter<CorpusStatus>();
  let corpus: CorpusStatus = OFFLINE_CORPUS;
  let midiTarget: MidiTarget = "matrix";

  bank.sliceSource = async (trackId, start, end) => {
    const track = byId.get(trackId);
    if (!track) throw new Error(`Unknown track ${trackId}`);
    const loaded = await tracks.load(track);
    return sliceBuffer(Tone.getContext().rawContext as unknown as BaseAudioContext, loaded.buffer, start, end);
  };

  midi.events.on((e) => {
    if (midiTarget === "slicer") {
      if (e.type === "on") slicer.midiOn(`midi:${e.channel}:${e.note}`, e.note, e.velocity);
      else if (e.type === "off") slicer.noteOff(`midi:${e.channel}:${e.note}`);
      else if (e.type === "panic") slicer.panic();
      return;
    }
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

  /** Builds the full-corpus note bank shard by shard, without blocking the UI. */
  let shardRun = 0;
  async function buildFullBank(c: FullCatalog) {
    const run = ++shardRun;
    bank.setRoster(catalogSingersAsProfiles(c));
    for (const s of c.singers) {
      if (run !== shardRun) return;
      const shard = await annotations.load(s.id);
      if (run !== shardRun) return;
      bank.setFullNotes(s.id, notesFromShard(c, s.id, shard));
      await new Promise((r) => setTimeout(r, 30));
    }
  }

  async function loadInto(deck: Deck, track: FullTrackEntry) {
    const token = deck.beginLoad(track);
    try {
      const shard = track.has_annotations ? annotations.peek(track.singer_id, track.id) : [];
      const loaded = await tracks.load(track);
      deck.attach(token, loaded, shard ?? []);
      if (!shard && track.has_annotations) annotations.regions(track.singer_id, track.id).then((r) => deck.state.track?.id === track.id && deck.setRegions(r));
    } catch (err) {
      deck.fail(token, (err as Error).message);
    }
  }

  return {
    bank,
    tracks,
    annotations,
    preview,
    decks,
    sampler,
    sequencer,
    cloud,
    slicer,
    midi,
    power,
    fft,
    waveform,
    corpusChanged,
    running,
    get corpus() {
      return corpus;
    },
    get catalog() {
      return catalog;
    },
    track(id: string) {
      return byId.get(id);
    },
    setCorpus(status: CorpusStatus) {
      corpus = status;
      tracks.corpus = status;
      tracks.clear();
      corpusChanged.emit(status);
    },
    setCatalog(c: FullCatalog, synthesized: boolean) {
      catalog = c;
      byId = new Map(c.tracks.map((t) => [t.id, t]));
      shardRun++;
      if (!synthesized && corpus.available) void buildFullBank(c);
    },
    setMidiTarget(target: MidiTarget) {
      if (target === midiTarget) return;
      if (midiTarget === "slicer") slicer.panic();
      else sampler.releaseAll();
      midiTarget = target;
    },
    loadInto,
    async loadSlicer(track: FullTrackEntry) {
      const [loaded, regions] = await Promise.all([tracks.load(track), track.has_annotations ? annotations.regions(track.singer_id, track.id) : Promise.resolve([])]);
      slicer.load(loaded, regions);
    },
    /** Must be called from a user gesture. Safe to call repeatedly. */
    async engage() {
      void midi.connect();
      if (!running()) await Tone.start();
      power.emit(running());
    },
    setHall(value: number) {
      hallReturn.gain.rampTo(value, 0.05);
    },
    setSynthSend(value: number) {
      synthSend.gain.rampTo(value, 0.05);
    },
    setMasterGain(value: number) {
      master.gain.rampTo(value, 0.05);
    },
    /** Starts every loaded deck on one shared clock, honoring per-deck canon offsets. */
    playDecks() {
      const at = Tone.immediate() + 0.12;
      decks.forEach((d) => d.buffer && d.play(at + d.state.offset, d.state.loop ? d.state.a : 0));
    },
    stopDecks() {
      decks.forEach((d) => d.stop());
    },
    reductionDb() {
      return compressor.reduction;
    },
    stopAll() {
      preview.stop();
      decks.forEach((d) => d.stop());
      sequencer.stop();
      cloud.stop(0.2);
      slicer.panic();
      sampler.setSustainPedal(false);
      sampler.panic();
    },
  };
}

export type Engine = ReturnType<typeof createEngine>;

let instance: Engine | null = null;
export const getEngine = () => (instance ??= createEngine());
