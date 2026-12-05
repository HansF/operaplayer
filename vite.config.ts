/// <reference types="node" />
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import type { IncomingMessage, ServerResponse } from "node:http";
import { defineConfig, type Plugin } from "vite";
import react from "@vitejs/plugin-react";

const here = path.dirname(fileURLToPath(import.meta.url));
/** Extracted VocalSet 1.1 corpus (FULL_CATALOG_CONTRACT.md §1). Never served from public/. */
const FULL_ROOT = path.resolve(here, "data/full_samples");

interface CorpusStatus {
  available: boolean;
  wav_count: number;
  total_bytes: number;
}

let statusCache: { at: number; value: CorpusStatus } | null = null;

/** Walks data/full_samples/FULL once every 15 s at most (the ETL may still be extracting). */
function corpusStatus(): CorpusStatus {
  if (statusCache && Date.now() - statusCache.at < 15_000) return statusCache.value;
  let wav_count = 0;
  let total_bytes = 0;
  const walk = (dir: string) => {
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) walk(full);
      else if (entry.isFile() && entry.name.toLowerCase().endsWith(".wav")) {
        wav_count++;
        try {
          total_bytes += fs.statSync(full).size;
        } catch {
          /* file vanished mid-walk */
        }
      }
    }
  };
  walk(path.join(FULL_ROOT, "FULL"));
  const value = { available: wav_count > 0, wav_count, total_bytes };
  statusCache = { at: Date.now(), value };
  return value;
}

function send(res: ServerResponse, status: number, body = "", type = "text/plain; charset=utf-8") {
  res.statusCode = status;
  res.setHeader("Content-Type", type);
  res.setHeader("Content-Length", Buffer.byteLength(body));
  res.end(body);
}

/**
 * Resolves a request path inside FULL_ROOT, or returns null when it would escape it
 * (`..`, encoded separators, NUL bytes, absolute paths or symlinks pointing outside).
 */
function resolveInside(rel: string): string | null {
  if (!rel || rel.includes("\0") || rel.includes("\\")) return null;
  if (rel.split("/").some((part) => part === ".." || part === ".")) return null;
  const normalized = path.posix.normalize("/" + rel);
  const abs = path.resolve(FULL_ROOT, "." + normalized);
  if (abs !== FULL_ROOT && !abs.startsWith(FULL_ROOT + path.sep)) return null;
  try {
    const real = fs.realpathSync(abs);
    const realRoot = fs.realpathSync(FULL_ROOT);
    if (real !== realRoot && !real.startsWith(realRoot + path.sep)) return null;
    return real;
  } catch {
    return abs; // missing file: let the caller answer 404
  }
}

function serveWav(req: IncomingMessage, res: ServerResponse, rel: string) {
  if (req.method !== "GET" && req.method !== "HEAD") {
    res.setHeader("Allow", "GET, HEAD");
    return send(res, 405, "Method Not Allowed");
  }
  const abs = resolveInside(rel);
  if (!abs) return send(res, 403, "Forbidden");
  if (!abs.toLowerCase().endsWith(".wav")) return send(res, 404, "Not Found");
  let stat: fs.Stats;
  try {
    stat = fs.statSync(abs);
  } catch {
    return send(res, 404, "Not Found");
  }
  if (!stat.isFile()) return send(res, 404, "Not Found");

  const total = stat.size;
  res.setHeader("Content-Type", "audio/wav");
  res.setHeader("Accept-Ranges", "bytes");
  res.setHeader("Cache-Control", "public, max-age=86400");
  res.setHeader("Last-Modified", stat.mtime.toUTCString());
  res.setHeader("ETag", `"${total.toString(16)}-${Math.floor(stat.mtimeMs).toString(16)}"`);

  let start = 0;
  let end = total - 1;
  const range = req.headers.range;
  if (range) {
    // Single byte range only; multi-range requests fall through to a full 200 response.
    const m = /^bytes=(\d*)-(\d*)$/.exec(range.trim());
    if (m && (m[1] !== "" || m[2] !== "")) {
      if (m[1] === "") {
        const suffix = Number(m[2]);
        start = Math.max(0, total - suffix);
      } else {
        start = Number(m[1]);
        if (m[2] !== "") end = Math.min(Number(m[2]), total - 1);
      }
      if (!Number.isFinite(start) || !Number.isFinite(end) || start > end || start >= total) {
        res.setHeader("Content-Range", `bytes */${total}`);
        return send(res, 416, "Range Not Satisfiable");
      }
      res.statusCode = 206;
      res.setHeader("Content-Range", `bytes ${start}-${end}/${total}`);
    } else res.statusCode = 200;
  } else res.statusCode = 200;

  res.setHeader("Content-Length", end - start + 1);
  if (req.method === "HEAD" || total === 0) return res.end();
  const stream = fs.createReadStream(abs, { start, end });
  stream.on("error", () => res.destroy());
  res.on("close", () => stream.destroy());
  stream.pipe(res);
}

/** Dev + preview middleware for /full-samples/* (FULL_CATALOG_CONTRACT.md §2). */
function fullSamplesStreaming(): Plugin {
  const handler = (base: string) => (req: IncomingMessage, res: ServerResponse, next: () => void) => {
    const raw = req.url ?? "/";
    // Reject dot-segments aimed at the corpus before URL parsing can normalize them away.
    const at = raw.indexOf("full-samples/");
    if (at >= 0 && /(^|\/)(\.|%2e){2}(\/|%2f|\\|%5c|$)/i.test(raw.slice(at - 1).split("?")[0])) return send(res, 403, "Forbidden");
    let pathname: string;
    try {
      pathname = new URL(req.url ?? "/", "http://localhost").pathname;
    } catch {
      return next();
    }
    const prefixes = [...new Set([`${base.replace(/\/?$/, "/")}full-samples/`, "/full-samples/"])];
    const prefix = prefixes.find((p) => pathname.startsWith(p));
    if (!prefix) return next();
    let rel: string;
    try {
      rel = decodeURIComponent(pathname.slice(prefix.length));
    } catch {
      return send(res, 400, "Bad Request");
    }
    if (rel === "__status.json") {
      const body = JSON.stringify(corpusStatus());
      res.setHeader("Cache-Control", "no-store");
      return send(res, 200, body, "application/json; charset=utf-8");
    }
    return serveWav(req, res, rel);
  };
  return {
    name: "vocalset-full-samples",
    configureServer(server) {
      server.middlewares.use(handler(server.config.base));
    },
    configurePreviewServer(server) {
      server.middlewares.use(handler(server.config.base));
    },
  };
}

export default defineConfig({
  plugins: [react(), fullSamplesStreaming()],
  build: {
    rolldownOptions: {
      output: {
        codeSplitting: {
          groups: [
            { name: "tone", test: /node_modules[\\/].*tone/ },
            { name: "react", test: /node_modules[\\/].*(react|react-dom|scheduler)[\\/]/ },
          ],
        },
      },
    },
  },
  // Own port: the default 5173 is shared by every Vite app, so a service worker left
  // behind by another project on that origin can hijack this one.
  preview: { port: 5392, strictPort: true },
  server: {
    port: 5391,
    strictPort: true,
    // The ETL workspace holds multi-GB archives and the 2.6 GB corpus; keep the watcher out.
    watch: {
      ignored: ["**/data/full_samples/**", "**/data/raw/**", "**/data/extracted/**", "**/etl/**", "**/.venv/**"],
    },
  },
});
