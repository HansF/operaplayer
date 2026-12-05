import * as Tone from "tone";
import type { FullTrackEntry } from "../types/catalog";
import type { CorpusStatus } from "./assets";
import { OFFLINE_CORPUS } from "./assets";
import { trackUrl } from "./Catalog";
import { Emitter } from "./emitter";

export interface LoadedTrack {
  track: FullTrackEntry;
  buffer: AudioBuffer;
  /** interleaved [min, max] per bin, PEAK_BINS bins */
  peaks: Float32Array;
  kind: "full" | "fallback";
  /** false when the audio is a short preview clip whose timing doesn't match the annotations */
  aligned: boolean;
}

export const PEAK_BINS = 2048;

/** Decoded full-length recordings kept in RAM; browsing all 3,613 WAVs never holds more. */
export const TRACK_CACHE_CAP = 24;

export function computePeaks(buffer: AudioBuffer, bins = PEAK_BINS) {
  const data = buffer.getChannelData(0);
  const out = new Float32Array(bins * 2);
  const per = data.length / bins;
  for (let b = 0; b < bins; b++) {
    const from = Math.floor(b * per);
    const to = Math.max(from + 1, Math.floor((b + 1) * per));
    let lo = 0;
    let hi = 0;
    for (let i = from; i < to && i < data.length; i++) {
      const v = data[i];
      if (v < lo) lo = v;
      else if (v > hi) hi = v;
    }
    out[b * 2] = lo;
    out[b * 2 + 1] = hi;
  }
  return out;
}

/** LRU cache of decoded tracks with in-flight de-duplication. */
export class TrackCache {
  corpus: CorpusStatus = OFFLINE_CORPUS;
  readonly stats = new Emitter<{ cached: number; loading: number; bytes: number }>();
  private ready = new Map<string, LoadedTrack>();
  private pending = new Map<string, Promise<LoadedTrack>>();
  private bytes = 0;

  playable(track: FullTrackEntry) {
    return trackUrl(track, this.corpus) !== null;
  }

  peek(id: string): LoadedTrack | undefined {
    const hit = this.ready.get(id);
    if (hit) {
      this.ready.delete(id);
      this.ready.set(id, hit);
    }
    return hit;
  }

  get size() {
    return this.ready.size;
  }

  load(track: FullTrackEntry): Promise<LoadedTrack> {
    const hit = this.peek(track.id);
    if (hit) return Promise.resolve(hit);
    const inflight = this.pending.get(track.id);
    if (inflight) return inflight;
    const source = trackUrl(track, this.corpus);
    if (!source) return Promise.reject(new Error("Only in the full studio corpus (not on this host)"));
    const job = (async () => {
      const res = await fetch(source.url);
      if (!res.ok) throw new Error(`${track.id}: HTTP ${res.status}`);
      const bytes = await res.arrayBuffer();
      const buffer = await Tone.getContext().rawContext.decodeAudioData(bytes);
      const loaded: LoadedTrack = {
        track,
        buffer: buffer as AudioBuffer,
        peaks: computePeaks(buffer as AudioBuffer),
        kind: source.kind,
        aligned: source.kind === "full" || buffer.duration >= track.duration_s * 0.9,
      };
      this.bytes += bytes.byteLength;
      this.remember(loaded);
      return loaded;
    })();
    this.pending.set(track.id, job);
    this.publish();
    const settle = () => {
      this.pending.delete(track.id);
      this.publish();
    };
    job.then(settle, settle);
    return job;
  }

  clear() {
    this.ready.clear();
    this.pending.clear();
    this.publish();
  }

  private remember(loaded: LoadedTrack) {
    this.ready.set(loaded.track.id, loaded);
    while (this.ready.size > TRACK_CACHE_CAP) {
      const oldest = this.ready.keys().next().value as string;
      this.ready.delete(oldest);
    }
  }

  private publish() {
    this.stats.emit({ cached: this.ready.size, loading: this.pending.size, bytes: this.bytes });
  }
}
