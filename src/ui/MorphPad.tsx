import { useRef } from "react";
import { clamp } from "../audio/music";
import { equalPower } from "../audio/morph";
import { useCanvasLoop } from "./hooks";

interface Props {
  x: number;
  y: number;
  vowels: readonly string[];
  techniques: readonly string[];
  energy: () => number;
  onMove: (x: number, y: number) => void;
}

const PAD = { left: 74, right: 26, top: 22, bottom: 36 };

export function MorphPad({ x, y, vowels, techniques, energy, onMove }: Props) {
  const level = useRef(0);
  const ref = useCanvasLoop((ctx, w, h) => {
    level.current = Math.max(energy(), level.current * 0.92);
    const iw = w - PAD.left - PAD.right;
    const ih = h - PAD.top - PAD.bottom;
    const px = (v: number) => PAD.left + v * iw;
    const py = (v: number) => PAD.top + (1 - v) * ih;
    const cx = px(x);
    const cy = py(y);
    const now = performance.now() / 1000;
    ctx.clearRect(0, 0, w, h);

    const glow = ctx.createRadialGradient(cx, cy, 0, cx, cy, 120 + level.current * 420);
    glow.addColorStop(0, `rgba(255,176,58,${0.22 + level.current * 0.9})`);
    glow.addColorStop(1, "rgba(255,176,58,0)");
    ctx.fillStyle = glow;
    ctx.fillRect(0, 0, w, h);

    ctx.lineWidth = 1;
    for (let i = 0; i < 4; i++) {
      const phase = (now * 0.35 + i / 4) % 1;
      ctx.strokeStyle = `rgba(255,205,120,${(1 - phase) * (0.08 + level.current)})`;
      ctx.beginPath();
      ctx.arc(cx, cy, 14 + phase * 170, 0, Math.PI * 2);
      ctx.stroke();
    }

    const wx = new Map(equalPower(vowels, x).map((v) => [v.item, v.weight]));
    const wy = new Map(equalPower(techniques, y).map((t) => [t.item, t.weight]));
    ctx.textAlign = "center";
    ctx.textBaseline = "middle";
    vowels.forEach((vowel, i) => {
      const gx = px(i / (vowels.length - 1));
      techniques.forEach((tech, j) => {
        const weight = (wx.get(vowel) ?? 0) * (wy.get(tech) ?? 0);
        const gy = py(j / (techniques.length - 1));
        ctx.fillStyle = weight ? `rgba(255,196,92,${0.35 + weight * 0.65})` : "rgba(190,180,160,0.22)";
        ctx.beginPath();
        ctx.arc(gx, gy, 2 + weight * 7, 0, Math.PI * 2);
        ctx.fill();
      });
      ctx.font = "italic 600 19px Georgia, serif";
      ctx.fillStyle = wx.has(vowel) ? "#ffd58a" : "#8d857a";
      ctx.fillText(vowel.toUpperCase(), gx, h - PAD.bottom / 2 + 4);
    });
    ctx.textAlign = "right";
    ctx.font = "11px ui-monospace, monospace";
    techniques.forEach((tech, j) => {
      ctx.fillStyle = wy.has(tech) ? "#ffd58a" : "#8d857a";
      ctx.fillText(tech.toUpperCase(), PAD.left - 14, py(j / (techniques.length - 1)));
    });

    ctx.strokeStyle = "rgba(255,196,92,0.35)";
    ctx.beginPath();
    ctx.moveTo(cx, PAD.top);
    ctx.lineTo(cx, PAD.top + ih);
    ctx.moveTo(PAD.left, cy);
    ctx.lineTo(PAD.left + iw, cy);
    ctx.stroke();
    ctx.shadowColor = "#ffb03a";
    ctx.shadowBlur = 18;
    ctx.fillStyle = "#ffe2ad";
    ctx.beginPath();
    ctx.arc(cx, cy, 9, 0, Math.PI * 2);
    ctx.fill();
    ctx.shadowBlur = 0;
    ctx.strokeStyle = "#ffb03a";
    ctx.beginPath();
    ctx.arc(cx, cy, 15, 0, Math.PI * 2);
    ctx.stroke();
  });

  const fromPointer = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    onMove(
      clamp((e.clientX - r.left - PAD.left) / (r.width - PAD.left - PAD.right), 0, 1),
      clamp(1 - (e.clientY - r.top - PAD.top) / (r.height - PAD.top - PAD.bottom), 0, 1),
    );
  };

  return (
    <canvas
      ref={ref}
      className="morph-pad"
      tabIndex={0}
      role="application"
      aria-label={`Vowel and technique morph pad. Vowel ${Math.round(x * 100)} percent, technique ${Math.round(y * 100)} percent. Arrow keys move.`}
      onPointerDown={(e) => {
        e.currentTarget.setPointerCapture(e.pointerId);
        fromPointer(e);
      }}
      onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && fromPointer(e)}
      onKeyDown={(e) => {
        const d = e.shiftKey ? 0.25 : 0.025;
        const move: Record<string, [number, number]> = { ArrowLeft: [-d, 0], ArrowRight: [d, 0], ArrowUp: [0, d], ArrowDown: [0, -d] };
        const m = move[e.key];
        if (!m) return;
        e.preventDefault();
        onMove(clamp(x + m[0], 0, 1), clamp(y + m[1], 0, 1));
      }}
    />
  );
}
