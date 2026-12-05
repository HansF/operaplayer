import { memo, useEffect, useMemo, useRef, useState } from "react";
import * as Tone from "tone";
import { Play, Square, Snowflake } from "lucide-react";
import type { Engine } from "../audio/engine";
import type { CloudParams } from "../audio/GrainCloud";
import { clamp, noteName, hzToMidi } from "../audio/music";
import type { SamplesManifest } from "../types/samples";
import { Panel, pct, secs, Slider, Toggle } from "./controls";
import { useCanvasLoop } from "./hooks";

export const CloudView = memo(function CloudView({ engine, manifest, active }: { engine: Engine; manifest: SamplesManifest; active: boolean }) {
  const { cloud, bank } = engine;
  const [chosen, setChosen] = useState("");
  const [params, setParams] = useState<CloudParams>(cloud.params);
  const [buffer, setBuffer] = useState<Tone.ToneAudioBuffer | null>(null);
  const [status, setStatus] = useState("");
  const [running, setRunning] = useState(cloud.isRunning);
  const excerpt = manifest.excerpts.find((e) => e.id === chosen) ?? manifest.excerpts[0];
  // Excerpts are only decoded once this mode has been opened.
  const [opened, setOpened] = useState(active);
  if (active && !opened) setOpened(true);

  useEffect(() => cloud.running.on(setRunning), [cloud]);
  useEffect(() => cloud.setParams(params), [cloud, params]);
  useEffect(() => {
    if (!opened) return;
    let stale = false;
    setBuffer(null);
    if (!excerpt) return setStatus("This bank has no excerpts.");
    setStatus("Decoding…");
    bank.loadRaw(excerpt.url).then(
      (b) => {
        if (stale) return;
        cloud.setBuffer(b);
        setBuffer(b);
        setStatus("");
      },
      (err: Error) => !stale && setStatus(`Could not load excerpt: ${err.message}`),
    );
    return () => {
      stale = true;
    };
  }, [opened, bank, cloud, excerpt?.url, manifest]);

  const peaks = useMemo(() => {
    if (!buffer) return null;
    const data = buffer.getChannelData(0) as Float32Array;
    const bins = 800;
    const out = new Float32Array(bins);
    for (let i = 0; i < bins; i++) {
      const from = Math.floor((i * data.length) / bins);
      const to = Math.floor(((i + 1) * data.length) / bins);
      for (let j = from; j < to; j++) out[i] = Math.max(out[i], Math.abs(data[j]));
    }
    return out;
  }, [buffer]);

  const slider = useRef<HTMLInputElement>(null);
  const ref = useCanvasLoop((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const mid = h / 2;
    const position = cloud.positionAt();
    if (peaks) {
      const bar = w / peaks.length;
      for (let i = 0; i < peaks.length; i++) {
        const near = Math.max(0, 1 - Math.abs(i / peaks.length - position) * 18);
        ctx.fillStyle = `rgba(${150 + near * 105},${128 + near * 70},${96 - near * 20},${0.5 + near * 0.5})`;
        const amp = Math.max(1, peaks[i] * h * 0.46);
        ctx.fillRect(i * bar, mid - amp, Math.max(1, bar - 0.4), amp * 2);
      }
    }
    const now = Tone.immediate();
    for (const mark of cloud.marks) {
      const age = (now - mark.born) / mark.life;
      if (age < 0 || age > 1) continue;
      ctx.fillStyle = `rgba(255,214,138,${Math.sin(Math.PI * age) * 0.9})`;
      ctx.beginPath();
      ctx.arc(mark.position * w, mid + mark.pan * h * 0.4, 2 + mark.life * 14, 0, Math.PI * 2);
      ctx.fill();
    }
    ctx.fillStyle = params.frozen ? "#9fd8ff" : "#ffb03a";
    ctx.fillRect(position * w - 1, 0, 2, h);
    // keep the scrub slider following the drifting read head
    if (slider.current && document.activeElement !== slider.current) slider.current.value = String(position);
  });

  const scrub = (e: React.PointerEvent<HTMLCanvasElement>) => {
    const r = e.currentTarget.getBoundingClientRect();
    cloud.seek(clamp((e.clientX - r.left) / r.width, 0, 1));
  };
  const set = (patch: Partial<CloudParams>) => setParams((p) => ({ ...p, ...patch }));
  const control = (key: Exclude<keyof CloudParams, "frozen">, label: string, min: number, max: number, step: number, format: (v: number) => string) => (
    <Slider label={label} min={min} max={max} step={step} value={params[key]} format={format} onChange={(v) => set({ [key]: v })} />
  );

  return (
    <div className="cloud">
      <Panel
        title="Diva Cloud"
        className="cloud-wave"
        aside={
          <div className="toolbar">
            <label className="field">
              <span>Excerpt</span>
              <select value={excerpt?.id ?? ""} onChange={(e) => setChosen(e.target.value)}>
                {manifest.excerpts.map((x) => <option key={x.id} value={x.id}>{x.title} · {bank.singer(x.singer_id)?.label ?? x.singer_id}</option>)}
              </select>
            </label>
            <button type="button" className="btn primary" disabled={!buffer && !running} onClick={() => (running ? cloud.stop() : cloud.start())}>
              {running ? <Square size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
              {running ? "Release cloud" : "Summon cloud"}
            </button>
            <Toggle pressed={params.frozen} onChange={(frozen) => set({ frozen })}>
              <Snowflake size={15} aria-hidden="true" /> Freeze
            </Toggle>
          </div>
        }
      >
        <canvas
          ref={ref}
          className="waveform"
          role="img"
          aria-label="Excerpt waveform with grain positions; drag to scrub"
          onPointerDown={(e) => {
            e.currentTarget.setPointerCapture(e.pointerId);
            scrub(e);
          }}
          onPointerMove={(e) => e.currentTarget.hasPointerCapture(e.pointerId) && scrub(e)}
        />
        <label className="scrub">
          <span className="slider-label">Position scrub</span>
          <input ref={slider} type="range" min={0} max={1} step={0.001} defaultValue={cloud.positionAt()} onChange={(e) => cloud.seek(Number(e.target.value))} />
        </label>
        <p className="readout" role="status">
          {status || (excerpt && `${excerpt.voice_type} · ${excerpt.technique} · ${excerpt.duration_s.toFixed(1)} s · root ${noteName(hzToMidi(excerpt.median_f0))}`)}
        </p>
      </Panel>

      <Panel title="Grain" className="cloud-grain">
        {control("grainSize", "Grain size", 0.02, 0.3, 0.005, secs)}
        {control("density", "Overlap / density", 1, 8, 0.25, (v) => `${v.toFixed(2)}×`)}
        {control("speed", "Scan speed", 0, 1.5, 0.01, (v) => `${v.toFixed(2)}×`)}
        {control("scatter", "Position scatter", 0, 0.4, 0.005, secs)}
      </Panel>
      <Panel title="Pitch" className="cloud-pitch">
        {control("pitch", "Pitch shift", -24, 24, 1, (v) => `${v > 0 ? "+" : ""}${v} st`)}
        {control("jitter", "Pitch jitter", 0, 200, 1, (v) => `±${v} ¢`)}
      </Panel>
      <Panel title="Choir" className="cloud-choir">
        {control("voices", "Voices", 1, 12, 1, (v) => `${v}`)}
        {control("spread", "Stereo spread", 0, 1, 0.01, pct)}
        {control("level", "Cloud level", 0, 1.2, 0.01, pct)}
      </Panel>
    </div>
  );
});
