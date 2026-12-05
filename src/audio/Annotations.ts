import type { AnnotationRegion, SingerAnnotationsShard } from "../types/catalog";
import { assetUrl } from "./assets";
import { Emitter } from "./emitter";

/** Lazily fetched public/data/annotations/<singer_id>.json shards (FULL_CATALOG_CONTRACT.md §4). */
export class AnnotationStore {
  readonly loaded = new Emitter<string>();
  private shards = new Map<string, SingerAnnotationsShard>();
  private pending = new Map<string, Promise<SingerAnnotationsShard>>();

  has(singerId: string) {
    return this.shards.has(singerId);
  }

  shard(singerId: string) {
    return this.shards.get(singerId);
  }

  /** Regions for a track if its singer's shard is already in memory. */
  peek(singerId: string, trackId: string): AnnotationRegion[] | undefined {
    return this.shards.get(singerId)?.[trackId];
  }

  load(singerId: string): Promise<SingerAnnotationsShard> {
    const hit = this.shards.get(singerId);
    if (hit) return Promise.resolve(hit);
    let job = this.pending.get(singerId);
    if (job) return job;
    job = fetch(assetUrl(`data/annotations/${encodeURIComponent(singerId)}.json`))
      .then((res) => (res.ok ? (res.json() as Promise<SingerAnnotationsShard>) : {}))
      .catch(() => ({}) as SingerAnnotationsShard)
      .then((shard) => {
        const clean: SingerAnnotationsShard = {};
        for (const [id, regions] of Object.entries(shard ?? {})) {
          if (Array.isArray(regions)) clean[id] = [...regions].sort((a, b) => a.s - b.s);
        }
        this.shards.set(singerId, clean);
        this.pending.delete(singerId);
        this.loaded.emit(singerId);
        return clean;
      });
    this.pending.set(singerId, job);
    return job;
  }

  async regions(singerId: string, trackId: string): Promise<AnnotationRegion[]> {
    return (await this.load(singerId))[trackId] ?? [];
  }
}

/** Sounding notes, i.e. the clickable/sliceable regions. */
export const soundRegions = (regions: AnnotationRegion[], minDur = 0.06) => regions.filter((r) => r.t === "S" && r.e - r.s >= minDur);
