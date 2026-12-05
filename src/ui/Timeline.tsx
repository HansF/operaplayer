import { useRef } from "react";
import type { AnnotationRegion } from "../types/catalog";
import type { Deck } from "../audio/Deck";
import { clamp, hzToMidi, noteName } from "../audio/music";
import { useCanvasLoop } from "./hooks";

const TOP = 22;
const BOTTOM = 18;
const HANDLE_PX = 7;
const SNAP_PX = 10;

/** Jewel-toned pitch-class wheel so each note name keeps one colour across the corpus. */
export const pitchColor = (midi: number, alpha = 1) => `hsla(${(Math.round(midi) * 30 + 18) % 360}, 62%, 62%, ${alpha})`;

export const regionMidi = (r: AnnotationRegion) => (r.f0 > 0 ? hzToMidi(r.f0) : r.m);
export const regionLabel = (r: AnnotationRegion) => {
  const midi = regionMidi(r);
  return r.n ?? (midi != null ? noteName(midi) : "—");
};

export function describeRegion(r: AnnotationRegion) {
  const parts = [regionLabel(r)];
  if (r.f0 > 0) parts.push(`${r.f0.toFixed(1)} Hz`);
  if (r.std > 0) parts.push(`vibrato ±${r.std.toFixed(1)} Hz`);
  if (r.l) parts.push(`“${r.l}”`);
  parts.push(`${r.s.toFixed(2)}–${r.e.toFixed(2)} s`);
  return parts.join(" · ");
}

interface Props {
  deck: Deck;
  snap: boolean;
  onInspect: (text: string) => void;
  label: string;
}

type Drag =
  | { kind: "a" | "b" }
  | { kind: "scrub"; wasPlaying: boolean }
  | { kind: "range"; anchor: number }
  | { kind: "note"; region: AnnotationRegion; x0: number; shift: boolean };

/**
 * Full-recording waveform with the Annotated-VocalSet notes drawn at their F0 height.
 * Click a note to audition it, Shift-click to loop it, drag A/B handles (snapping to note
 * bounds), drag empty space to scrub, Shift-drag to draw a loop.
 */
export function Timeline({ deck, snap, onInspect, label }: Props) {
  const hover = useRef<AnnotationRegion | null>(null);
  const drag = useRef<Drag | null>(null);
  const size = useRef({ w: 1, h: 1 });

  const geometry = () => {
    const { w, h } = size.current;
    const duration = deck.state.duration || 1;
    const sounds = deck.regions.filter((r) => r.t === "S");
    let lo = Infinity;
    let hi = -Infinity;
    for (const r of sounds) {
      const m = regionMidi(r);
      if (m == null) continue;
      lo = Math.min(lo, m);
      hi = Math.max(hi, m);
    }
    if (!Number.isFinite(lo)) {
      lo = 48;
      hi = 72;
    }
    lo -= 1.5;
    hi += 1.5;
    if (hi - lo < 8) {
      const mid = (hi + lo) / 2;
      lo = mid - 4;
      hi = mid + 4;
    }
    const innerH = h - TOP - BOTTOM;
    return {
      w, h, duration, sounds,
      x: (t: number) => (t / duration) * w,
      t: (x: number) => clamp((x / w) * duration, 0, duration),
      y: (m: number) => TOP + 6 + (1 - (m - lo) / (hi - lo)) * (innerH - 12),
    };
  };

  const snapTime = (t: number) => {
    if (!snap || !deck.regions.length) return t;
    const g = geometry();
    let best = t;
    let distance = SNAP_PX;
    for (const r of g.sounds) {
      for (const edge of [r.s, r.e]) {
        const d = Math.abs(g.x(edge) - g.x(t));
        if (d < distance) {
          distance = d;
          best = edge;
        }
      }
    }
    return best;
  };

  const ref = useCanvasLoop((ctx, w, h) => {
    size.current = { w, h };
    const st = deck.state;
    const g = geometry();
    const pos = deck.position();
    ctx.clearRect(0, 0, w, h);

    const bg = ctx.createLinearGradient(0, 0, 0, h);
    bg.addColorStop(0, "#1d130d");
    bg.addColorStop(1, "#120b07");
    ctx.fillStyle = bg;
    ctx.fillRect(0, 0, w, h);

    if (!deck.peaks) {
      ctx.fillStyle = "#8a7660";
      ctx.font = "italic 15px 'Iowan Old Style', Palatino, Georgia, serif";
      ctx.textAlign = "center";
      ctx.fillText(st.loading ? "Decoding recording…" : st.error || "Choose a recording from the vault", w / 2, h / 2);
      ctx.textAlign = "left";
      return;
    }

    const xa = g.x(st.a);
    const xb = g.x(st.b);
    if (st.loop) {
      ctx.fillStyle = "rgba(212,160,74,0.10)";
      ctx.fillRect(xa, 0, xb - xa, h);
    }

    // waveform
    const peaks = deck.peaks;
    const bins = peaks.length / 2;
    const mid = TOP + (h - TOP - BOTTOM) / 2;
    const amp = (h - TOP - BOTTOM) / 2;
    const xp = g.x(pos);
    for (let x = 0; x < w; x++) {
      const b0 = Math.floor((x / w) * bins);
      const b1 = Math.max(b0 + 1, Math.floor(((x + 1) / w) * bins));
      let lo = 0;
      let hi = 0;
      for (let b = b0; b < b1 && b < bins; b++) {
        lo = Math.min(lo, peaks[b * 2]);
        hi = Math.max(hi, peaks[b * 2 + 1]);
      }
      const inLoop = !st.loop || (x >= xa && x <= xb);
      ctx.fillStyle = x < xp ? (inLoop ? "rgba(236,190,112,0.78)" : "rgba(160,120,70,0.4)") : inLoop ? "rgba(176,132,78,0.55)" : "rgba(110,82,52,0.3)";
      ctx.fillRect(x, mid - hi * amp, 1, Math.max(1, (hi - lo) * amp));
    }

    // annotated notes
    ctx.font = "600 10px ui-monospace, 'JetBrains Mono', monospace";
    const pxPerSec = w / g.duration;
    let prev: { x: number; y: number } | null = null;
    for (const r of deck.regions) {
      if (r.t !== "S") {
        if (r.t === "R") prev = null;
        continue;
      }
      const m = regionMidi(r);
      if (m == null) continue;
      const x0 = g.x(r.s);
      const x1 = Math.max(x0 + 2, g.x(r.e));
      const y = g.y(m);
      const live = pos >= r.s && pos < r.e && st.playing;
      const hovered = hover.current === r;
      if (prev) {
        ctx.strokeStyle = "rgba(240,220,190,0.22)";
        ctx.lineWidth = 1;
        ctx.beginPath();
        ctx.moveTo(prev.x, prev.y);
        ctx.lineTo(x0, y);
        ctx.stroke();
      }
      prev = { x: x1, y };
      ctx.fillStyle = pitchColor(m, live ? 0.95 : hovered ? 0.85 : 0.6);
      if (live) {
        ctx.shadowColor = pitchColor(m);
        ctx.shadowBlur = 14;
      }
      ctx.beginPath();
      ctx.roundRect(x0, y - 4, x1 - x0, 8, 3);
      ctx.fill();
      ctx.shadowBlur = 0;
      if (hovered) {
        ctx.strokeStyle = "#fff3dc";
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
      // vibrato depth: a wiggle whose amplitude follows the F0 standard deviation
      const depth = clamp(r.std / 9, 0, 1);
      if (depth > 0.08 && x1 - x0 > 10) {
        ctx.strokeStyle = "rgba(30,14,8,0.75)";
        ctx.lineWidth = 1.2;
        ctx.beginPath();
        const period = pxPerSec / 5.6;
        for (let x = x0 + 2; x <= x1 - 2; x += 1) {
          const yy = y + Math.sin(((x - x0) / Math.max(2, period)) * Math.PI * 2) * depth * 3;
          if (x === x0 + 2) ctx.moveTo(x, yy);
          else ctx.lineTo(x, yy);
        }
        ctx.stroke();
      }
      if (x1 - x0 > 24 || hovered) {
        ctx.fillStyle = hovered || live ? "#fff3dc" : "rgba(248,232,206,0.8)";
        ctx.fillText(`${regionLabel(r)}${r.l ? ` ${r.l}` : ""}`, x0 + 1, y - 7);
      }
    }

    // ruler
    ctx.fillStyle = "rgba(220,196,160,0.45)";
    ctx.font = "10px ui-monospace, monospace";
    const step = g.duration > 40 ? 10 : g.duration > 16 ? 5 : g.duration > 6 ? 2 : g.duration > 2 ? 0.5 : 0.25;
    for (let t = 0; t <= g.duration; t += step) {
      const x = g.x(t);
      ctx.fillRect(x, h - BOTTOM, 1, 5);
      ctx.fillText(step < 1 ? t.toFixed(2) : `${t}s`, x + 3, h - 5);
    }

    // A/B handles
    const flag = (x: number, text: string) => {
      ctx.fillStyle = st.loop ? "#e3b45c" : "rgba(227,180,92,0.45)";
      ctx.fillRect(x - 0.75, 0, 1.5, h - BOTTOM);
      ctx.beginPath();
      ctx.moveTo(x, 0);
      ctx.lineTo(x + (text === "A" ? 14 : -14), 0);
      ctx.lineTo(x + (text === "A" ? 14 : -14), 12);
      ctx.lineTo(x, 16);
      ctx.fill();
      ctx.fillStyle = "#1a0f08";
      ctx.font = "700 10px ui-monospace, monospace";
      ctx.fillText(text, x + (text === "A" ? 4 : -10), 10);
    };
    flag(xa, "A");
    flag(xb, "B");

    // playhead
    ctx.fillStyle = "#e0475a";
    ctx.fillRect(xp - 1, 0, 2, h - BOTTOM);
    ctx.beginPath();
    ctx.moveTo(xp - 6, h - BOTTOM);
    ctx.lineTo(xp + 6, h - BOTTOM);
    ctx.lineTo(xp, h - BOTTOM - 8);
    ctx.fill();
  });

  const local = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    return { x: e.clientX - r.left, y: e.clientY - r.top };
  };

  const noteAt = (x: number, y: number) => {
    const g = geometry();
    for (const r of g.sounds) {
      const m = regionMidi(r);
      if (m == null) continue;
      if (x >= g.x(r.s) - 2 && x <= g.x(r.e) + 2 && Math.abs(y - g.y(m)) <= 9) return r;
    }
    return null;
  };

  const handleAt = (x: number) => {
    if (!deck.buffer) return null;
    const g = geometry();
    if (Math.abs(x - g.x(deck.state.a)) <= HANDLE_PX) return "a" as const;
    if (Math.abs(x - g.x(deck.state.b)) <= HANDLE_PX) return "b" as const;
    return null;
  };

  const onDown = (e: React.PointerEvent<HTMLCanvasElement>) => {
    if (!deck.buffer || e.button !== 0) return;
    e.currentTarget.setPointerCapture(e.pointerId);
    const { x, y } = local(e);
    const g = geometry();
    const handle = handleAt(x);
    if (handle) {
      drag.current = { kind: handle };
      return;
    }
    const note = noteAt(x, y);
    if (note) {
      drag.current = { kind: "note", region: note, x0: x, shift: e.shiftKey };
      return;
    }
    if (e.shiftKey) {
      const anchor = snapTime(g.t(x));
      drag.current = { kind: "range", anchor };
      deck.setLoop(anchor, anchor + 0.02, true);
      return;
    }
    drag.current = { kind: "scrub", wasPlaying: deck.state.playing };
    deck.seek(g.t(x));
  };

  const onMove = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const { x, y } = local(e);
    const g = geometry();
    const d = drag.current;
    if (!d) {
      const note = noteAt(x, y);
      if (note !== hover.current) {
        hover.current = note;
        onInspect(note ? describeRegion(note) : "");
      }
      e.currentTarget.style.cursor = handleAt(x) ? "ew-resize" : note ? "pointer" : "crosshair";
      return;
    }
    const t = g.t(x);
    if (d.kind === "a" || d.kind === "b") {
      const value = snapTime(t);
      const { a, b } = deck.state;
      const next = d.kind === "a" ? [value, b] : [a, value];
      // dragging past the other handle swaps roles
      if (next[0] > next[1]) drag.current = { kind: d.kind === "a" ? "b" : "a" };
      deck.setLoop(next[0], next[1], true);
    } else if (d.kind === "range") deck.setLoop(d.anchor, snapTime(t), true);
    else if (d.kind === "scrub") deck.seek(t);
    else if (d.kind === "note" && Math.abs(x - d.x0) > 4) {
      drag.current = { kind: "range", anchor: d.region.s };
      deck.setLoop(d.region.s, snapTime(t), true);
    }
  };

  const onUp = () => {
    const d = drag.current;
    drag.current = null;
    if (d?.kind === "note") {
      if (d.shift) {
        deck.setLoop(d.region.s, d.region.e, true);
        deck.play(undefined, d.region.s);
      } else deck.audition(d.region);
    }
  };

  const onKey = (e: React.KeyboardEvent<HTMLCanvasElement>) => {
    if (!deck.buffer) return;
    const pos = deck.position();
    const sounds = deck.regions.filter((r) => r.t === "S");
    const step = e.shiftKey ? 5 : 1;
    const actions: Record<string, () => void> = {
      " ": () => deck.toggle(),
      ArrowLeft: () => deck.seek(pos - step),
      ArrowRight: () => deck.seek(pos + step),
      Home: () => deck.seek(deck.state.loop ? deck.state.a : 0),
      "[": () => deck.setLoop(snapTime(pos), deck.state.b, true),
      "]": () => deck.setLoop(deck.state.a, snapTime(pos), true),
      l: () => deck.setLoopOn(!deck.state.loop),
      n: () => {
        const next = sounds.find((r) => r.s > pos + 0.01);
        if (next) {
          onInspect(describeRegion(next));
          deck.audition(next);
        }
      },
      p: () => {
        const prior = [...sounds].reverse().find((r) => r.s < pos - 0.05);
        if (prior) {
          onInspect(describeRegion(prior));
          deck.audition(prior);
        }
      },
    };
    const act = actions[e.key] ?? actions[e.key.toLowerCase()];
    if (!act) return;
    e.preventDefault();
    act();
  };

  return (
    <canvas
      ref={ref}
      className="timeline"
      tabIndex={0}
      role="application"
      aria-roledescription="note timeline"
      aria-label={`${label}. Space plays, arrows seek, N and P step through notes, [ and ] set loop points, L toggles the loop.`}
      onPointerDown={onDown}
      onPointerMove={onMove}
      onPointerUp={onUp}
      onPointerCancel={() => (drag.current = null)}
      onPointerLeave={() => {
        if (!drag.current && hover.current) {
          hover.current = null;
          onInspect("");
        }
      }}
      onKeyDown={onKey}
    />
  );
}

/** Compact waveform + loop + playhead for mixer strips; click to seek. */
export function MiniWave({ deck, label }: { deck: Deck; label: string }) {
  const ref = useCanvasLoop((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const peaks = deck.peaks;
    const st = deck.state;
    if (!peaks || !st.duration) {
      ctx.fillStyle = "rgba(140,118,96,0.5)";
      ctx.fillRect(0, h / 2, w, 1);
      return;
    }
    const bins = peaks.length / 2;
    const x = (t: number) => (t / st.duration) * w;
    if (st.loop) {
      ctx.fillStyle = "rgba(212,160,74,0.14)";
      ctx.fillRect(x(st.a), 0, x(st.b) - x(st.a), h);
    }
    const pos = x(deck.position());
    for (let px = 0; px < w; px++) {
      const b0 = Math.floor((px / w) * bins);
      const b1 = Math.max(b0 + 1, Math.floor(((px + 1) / w) * bins));
      let lo = 0;
      let hi = 0;
      for (let b = b0; b < b1 && b < bins; b++) {
        lo = Math.min(lo, peaks[b * 2]);
        hi = Math.max(hi, peaks[b * 2 + 1]);
      }
      ctx.fillStyle = px < pos ? "rgba(236,190,112,0.85)" : "rgba(176,132,78,0.5)";
      ctx.fillRect(px, h / 2 - hi * h * 0.48, 1, Math.max(1, (hi - lo) * h * 0.48));
    }
    ctx.fillStyle = "#e0475a";
    ctx.fillRect(pos - 1, 0, 2, h);
  });
  return (
    <canvas
      ref={ref}
      className="miniwave"
      role="img"
      aria-label={label}
      onPointerDown={(e) => {
        if (!deck.state.duration) return;
        const r = e.currentTarget.getBoundingClientRect();
        deck.seek(((e.clientX - r.left) / r.width) * deck.state.duration);
      }}
    />
  );
}
