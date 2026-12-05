/** Static assets under public/ are root-relative in the data files; prefix the deploy base (GitHub Pages). */
export const assetUrl = (path: string) => import.meta.env.BASE_URL + path.replace(/^\/+/, "");

export interface CorpusStatus {
  available: boolean;
  wav_count: number;
  total_bytes: number;
  /** URL prefix that answered, ending in "full-samples/"; null on static hosts. */
  base: string | null;
}

export const OFFLINE_CORPUS: CorpusStatus = { available: false, wav_count: 0, total_bytes: 0, base: null };

/**
 * Probes the dev/preview range-streaming middleware. On a static host (GitHub Pages)
 * the request 404s or returns HTML, and the studio runs on the fallback bank.
 */
export async function probeCorpus(): Promise<CorpusStatus> {
  const candidates = [...new Set([`${import.meta.env.BASE_URL}full-samples/`, "/full-samples/"])];
  for (const base of candidates) {
    try {
      const res = await fetch(`${base}__status.json`, { cache: "no-store" });
      if (!res.ok || !(res.headers.get("content-type") ?? "").includes("json")) continue;
      const json = (await res.json()) as Partial<CorpusStatus>;
      if (typeof json.available !== "boolean") continue;
      return {
        available: json.available && (json.wav_count ?? 0) > 0,
        wav_count: json.wav_count ?? 0,
        total_bytes: json.total_bytes ?? 0,
        base: json.available ? base : null,
      };
    } catch {
      /* static host or offline: try the next candidate */
    }
  }
  return OFFLINE_CORPUS;
}

export const formatBytes = (bytes: number) =>
  bytes >= 1024 ** 3 ? `${(bytes / 1024 ** 3).toFixed(1)} GB` : bytes >= 1024 ** 2 ? `${(bytes / 1024 ** 2).toFixed(0)} MB` : `${Math.round(bytes / 1024)} KB`;

export const formatCount = (n: number) => n.toLocaleString("en-US");
