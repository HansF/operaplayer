import * as Tone from "tone";
import type { SamplesManifest, SingerProfile, VocalNoteSample, VoiceType, Vowel } from "../types/samples";
import { Emitter } from "./emitter";
import { prepareLoop } from "./loop";
import { midiToHz } from "./music";

export const VOICE_ORDER: VoiceType[] = ["Soprano", "Mezzo-Soprano", "Alto", "Countertenor", "Tenor", "Baritone", "Bass-Baritone", "Bass"];

export interface LoadedNote {
  sample: VocalNoteSample;
  buffer: Tone.ToneAudioBuffer;
  loop: boolean;
  loopStart: number;
  loopEnd: number;
}

/** Manifest URLs are root-relative (CONTRACT.md); prefix the deploy base, e.g. GitHub Pages. */
const assetUrl = (path: string) => import.meta.env.BASE_URL + path.replace(/^\//, "");

/** Closest substitutes, used when a singer has no take of the requested technique. */
const TECHNIQUE_FALLBACK: Record<string, string[]> = {
  breathy: ["straight", "vibrato"],
  straight: ["vibrato", "breathy"],
  vibrato: ["straight", "belt"],
  belt: ["vibrato", "straight"],
  trill: ["vibrato", "straight"],
};

/** Decoded audio kept in memory before the least recently used take is dropped. */
const CACHE_SECONDS = 900;

export const sortSingers = (list: SingerProfile[]) =>
  [...list].sort((a, b) => VOICE_ORDER.indexOf(a.voice_type) - VOICE_ORDER.indexOf(b.voice_type) || a.id.localeCompare(b.id, undefined, { numeric: true }));

/** Decodes `slice:<trackId>:<start>:<end>` note URLs out of full-corpus recordings. */
export type SliceSource = (trackId: string, start: number, end: number) => Promise<AudioBuffer>;

export class VocalBankLoader {
  manifest: SamplesManifest | null = null;
  singers: SingerProfile[] = [];
  /** Fires when the roster or note index changes (full-corpus shards arriving). */
  readonly changed = new Emitter<void>();
  sliceSource: SliceSource | null = null;
  /** Singers whose notes now come from full-corpus annotations. */
  readonly fullSingers = new Set<string>();
  private roster: SingerProfile[] = [];
  private index = new Map<string, VocalNoteSample[]>();
  private bySinger = new Map<string, VocalNoteSample[]>();
  private ready = new Map<string, LoadedNote>();
  private pending = new Map<string, Promise<LoadedNote>>();
  private raw = new Map<string, Promise<Tone.ToneAudioBuffer>>();
  private cachedSeconds = 0;
  private generation = 0;

  async loadManifest(url = "/data/samples_manifest.json"): Promise<SamplesManifest> {
    const res = await fetch(assetUrl(url), { cache: "no-store" });
    if (!res.ok) throw new Error(`Manifest request failed (${res.status})`);
    const manifest = (await res.json()) as SamplesManifest;
    if (!Array.isArray(manifest.notes) || !Array.isArray(manifest.singers)) {
      throw new Error("Manifest is missing notes[] or singers[]");
    }
    this.generation++;
    this.manifest = manifest;
    this.ready.clear();
    this.pending.clear();
    this.raw.clear();
    this.cachedSeconds = 0;
    this.index.clear();
    this.bySinger.clear();
    for (const note of manifest.notes) {
      push(this.index, `${note.singer_id}|${note.vowel}|${note.technique}`, note);
      push(this.bySinger, note.singer_id, note);
    }
    this.fullSingers.clear();
    this.roster = manifest.singers;
    this.refreshSingers();
    return manifest;
  }

  /** Switches the roster to the full corpus singers (notes arrive per singer via setFullNotes). */
  setRoster(singers: SingerProfile[]) {
    const known = new Map(this.roster.map((s) => [s.id, s]));
    for (const s of singers) known.set(s.id, s);
    this.roster = [...known.values()];
    this.refreshSingers();
  }

  /** Replaces a singer's notes with slices of their full-corpus recordings. */
  setFullNotes(singerId: string, notes: VocalNoteSample[]) {
    if (!notes.length) return;
    for (const key of [...this.index.keys()]) if (key.startsWith(`${singerId}|`)) this.index.delete(key);
    this.bySinger.set(singerId, []);
    for (const note of notes) {
      push(this.index, `${note.singer_id}|${note.vowel}|${note.technique}`, note);
      push(this.bySinger, note.singer_id, note);
    }
    this.fullSingers.add(singerId);
    this.refreshSingers();
  }

  private refreshSingers() {
    this.singers = sortSingers(this.roster.filter((s) => (this.bySinger.get(s.id)?.length ?? 0) > 0));
    this.changed.emit();
  }

  singer(id: string | null | undefined) {
    return this.singers.find((s) => s.id === id);
  }

  /** First singer of the voice type, otherwise of the nearest voice type in the bank. */
  singerForVoiceType(type: VoiceType): SingerProfile | undefined {
    const want = VOICE_ORDER.indexOf(type);
    let best: SingerProfile | undefined;
    let distance = Infinity;
    for (const s of this.singers) {
      const d = Math.abs(VOICE_ORDER.indexOf(s.voice_type) - want);
      if (d < distance) {
        best = s;
        distance = d;
      }
    }
    return best;
  }

  /** Nearest-pitch take for the target note, degrading technique then vowel if absent. */
  find(singerId: string, vowel: Vowel, technique: string, midi: number): VocalNoteSample | undefined {
    for (const t of [technique, ...(TECHNIQUE_FALLBACK[technique] ?? [])]) {
      const list = this.index.get(`${singerId}|${vowel}|${t}`);
      if (list) return nearest(list, midi);
    }
    const all = this.bySinger.get(singerId);
    if (!all) return undefined;
    const sameVowel = all.filter((n) => n.vowel === vowel);
    return nearest(sameVowel.length ? sameVowel : all, midi);
  }

  playbackRate(sample: VocalNoteSample, midi: number) {
    return midiToHz(midi) / sample.median_f0;
  }

  peek(sample: VocalNoteSample): LoadedNote | undefined {
    const hit = this.ready.get(sample.url);
    if (hit) {
      // refresh LRU position
      this.ready.delete(sample.url);
      this.ready.set(sample.url, hit);
    }
    return hit;
  }

  load(sample: VocalNoteSample): Promise<LoadedNote> {
    const hit = this.peek(sample);
    if (hit) return Promise.resolve(hit);
    let job = this.pending.get(sample.url);
    if (job) return job;
    const generation = this.generation;
    job = this.decode(sample.url).then((decoded) => {
      const prepared = prepareLoop(decoded.getChannelData(0), decoded.sampleRate, sample.median_f0);
      let audio = decoded;
      if (prepared) {
        audio = Tone.getContext().createBuffer(1, prepared.data.length, decoded.sampleRate);
        audio.getChannelData(0).set(prepared.data);
      }
      const note: LoadedNote = {
        sample,
        buffer: new Tone.ToneAudioBuffer(audio),
        loop: !!prepared,
        loopStart: prepared?.loopStart ?? 0,
        loopEnd: prepared?.loopEnd ?? 0,
      };
      if (generation === this.generation) {
        this.pending.delete(sample.url);
        this.remember(sample.url, note);
      }
      return note;
    });
    this.pending.set(sample.url, job);
    job.catch(() => this.pending.delete(sample.url));
    return job;
  }

  /** Unprocessed buffer, for granular excerpts. */
  loadRaw(url: string): Promise<Tone.ToneAudioBuffer> {
    let job = this.raw.get(url);
    if (!job) {
      job = this.decode(url).then((b) => new Tone.ToneAudioBuffer(b));
      this.raw.set(url, job);
      job.catch(() => this.raw.delete(url));
    }
    return job;
  }

  private async decode(url: string): Promise<AudioBuffer> {
    if (url.startsWith("slice:")) {
      const m = /^slice:(.+):([\d.]+):([\d.]+)$/.exec(url);
      if (!m || !this.sliceSource) throw new Error(`No slice source for ${url}`);
      return this.sliceSource(m[1], Number(m[2]), Number(m[3]));
    }
    const res = await fetch(assetUrl(url));
    if (!res.ok) throw new Error(`${url} (${res.status})`);
    return Tone.getContext().rawContext.decodeAudioData(await res.arrayBuffer());
  }

  private remember(url: string, note: LoadedNote) {
    this.ready.set(url, note);
    this.cachedSeconds += note.buffer.duration;
    for (const [key, old] of this.ready) {
      if (this.cachedSeconds <= CACHE_SECONDS || key === url) break;
      this.ready.delete(key);
      this.cachedSeconds -= old.buffer.duration;
    }
  }
}

function push<K, V>(map: Map<K, V[]>, key: K, value: V) {
  const list = map.get(key);
  if (list) list.push(value);
  else map.set(key, [value]);
}

function nearest(list: VocalNoteSample[], midi: number) {
  return list.reduce((a, b) => (Math.abs(b.midi_pitch - midi) < Math.abs(a.midi_pitch - midi) ? b : a));
}
