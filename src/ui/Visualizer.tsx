import { useRef } from "react";
import * as Tone from "tone";
import type { Engine } from "../audio/engine";
import { hzToMidi, noteName } from "../audio/music";
import { detectPitch } from "../audio/pitch";
import { useCanvasLoop } from "./hooks";

const HISTORY = 300;
const LOW_MIDI = 36;
const HIGH_MIDI = 88;

export function Spectrum({ engine }: { engine: Engine }) {
  const ref = useCanvasLoop((ctx, w, h) => {
    const data = engine.fft.getValue() as Float32Array;
    const nyquist = Tone.getContext().sampleRate / 2;
    ctx.clearRect(0, 0, w, h);
    const bars = Math.floor(w / 5);
    const freq = (i: number) => 40 * (16000 / 40) ** (i / bars);
    const fill = ctx.createLinearGradient(0, h, 0, 0);
    fill.addColorStop(0, "#7a4a12");
    fill.addColorStop(0.6, "#ffb03a");
    fill.addColorStop(1, "#fff0cf");
    ctx.fillStyle = fill;
    for (let i = 0; i < bars; i++) {
      const from = Math.floor((freq(i) / nyquist) * data.length);
      const to = Math.max(from + 1, Math.floor((freq(i + 1) / nyquist) * data.length));
      let db = -Infinity;
      for (let j = from; j < to && j < data.length; j++) db = Math.max(db, data[j]);
      const v = Math.max(0, Math.min(1, (db + 100) / 80));
      ctx.fillRect(i * 5, h - v * h, 3.5, v * h);
    }
    ctx.fillStyle = "#a89f91";
    ctx.font = "10px ui-monospace, monospace";
    for (const f of [100, 1000, 10000]) ctx.fillText(f >= 1000 ? `${f / 1000}k` : `${f}`, (Math.log(f / 40) / Math.log(400)) * w, 10);
  });
  return <canvas ref={ref} className="scope" role="img" aria-label="Live FFT spectrum analyzer" />;
}

export function PitchTrace({ engine }: { engine: Engine }) {
  const history = useRef<(number | null)[]>(Array(HISTORY).fill(null));
  const readout = useRef<HTMLOutputElement>(null);
  const meter = useRef<HTMLMeterElement>(null);
  const ref = useCanvasLoop((ctx, w, h) => {
    const wave = engine.waveform.getValue() as Float32Array;
    const hz = engine.running() ? detectPitch(wave, Tone.getContext().sampleRate) : null;
    history.current.push(hz ? hzToMidi(hz) : null);
    history.current.shift();
    let peak = 0;
    for (let i = 0; i < wave.length; i++) peak = Math.max(peak, Math.abs(wave[i]));
    if (meter.current) meter.current.value = peak;
    if (readout.current) {
      if (hz) {
        const midi = hzToMidi(hz);
        const cents = Math.round((midi - Math.round(midi)) * 100);
        readout.current.textContent = `${noteName(midi)} ${cents >= 0 ? "+" : ""}${cents}¢ · ${hz.toFixed(1)} Hz`;
      } else readout.current.textContent = "— · — Hz";
    }

    ctx.clearRect(0, 0, w, h);
    const y = (midi: number) => h - ((midi - LOW_MIDI) / (HIGH_MIDI - LOW_MIDI)) * h;
    ctx.font = "10px ui-monospace, monospace";
    for (let c = LOW_MIDI; c <= HIGH_MIDI; c += 12) {
      ctx.fillStyle = "rgba(190,180,160,0.18)";
      ctx.fillRect(0, y(c), w, 1);
      ctx.fillStyle = "#a89f91";
      ctx.fillText(noteName(c), 2, Math.max(9, y(c) - 2));
    }
    ctx.strokeStyle = "#ffcf7a";
    ctx.lineWidth = 1.8;
    ctx.beginPath();
    let last: number | null = null;
    history.current.forEach((midi, i) => {
      if (midi !== null) {
        const x = (i / (HISTORY - 1)) * w;
        // break the line on leaps so note changes don't draw false glides
        if (last === null || Math.abs(midi - last) > 2.5) ctx.moveTo(x, y(midi));
        ctx.lineTo(x + 0.5, y(midi));
      }
      last = midi;
    });
    ctx.stroke();
  });
  return (
    <div className="pitch">
      <canvas ref={ref} className="scope" role="img" aria-label="Pitch contour trace of the master output" />
      <div className="pitch-foot">
        <output ref={readout} className="lcd">— · — Hz</output>
        <meter ref={meter} min={0} max={1} low={0.6} high={0.85} optimum={0.3} aria-label="Master peak level" />
      </div>
    </div>
  );
}
