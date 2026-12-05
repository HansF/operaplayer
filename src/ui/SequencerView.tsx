import { memo, useEffect, useState } from "react";
import { Play, Square, Eraser } from "lucide-react";
import type { Engine } from "../audio/engine";
import { euclid } from "../audio/euclid";
import { noteName } from "../audio/music";
import { PRESETS, STEPS, type Lane, type Pattern, type SeqSettings, type Step } from "../audio/pattern";
import type { SamplesManifest, Vowel, CoreTechnique } from "../types/samples";
import { useTick } from "./hooks";
import { Panel, pct, Slider, Toggle } from "./controls";

const NOTES = Array.from({ length: 53 }, (_, i) => 36 + i);

export const SequencerView = memo(function SequencerView({ engine, manifest }: { engine: Engine; manifest: SamplesManifest }) {
  const { sequencer, bank } = engine;
  const tick = useTick(bank.changed);
  const [preset, setPreset] = useState(Object.keys(PRESETS)[0]);
  const [pattern, setPattern] = useState<Pattern>(() => PRESETS[Object.keys(PRESETS)[0]]());
  const [selected, setSelected] = useState({ lane: 0, step: 8 });
  const [head, setHead] = useState(-1);
  const [playing, setPlaying] = useState(sequencer.isPlaying);

  useEffect(() => sequencer.setPattern(pattern), [sequencer, pattern, manifest, tick]);
  useEffect(() => sequencer.playhead.on(setHead), [sequencer]);
  useEffect(() => sequencer.playing.on(setPlaying), [sequencer]);

  const { settings } = pattern;
  const lane = pattern.lanes[selected.lane];
  const step = lane.steps[selected.step];

  const set = (patch: Partial<SeqSettings>) => setPattern((p) => ({ ...p, settings: { ...p.settings, ...patch } }));
  const setLane = (i: number, patch: Partial<Lane>) =>
    setPattern((p) => ({ ...p, lanes: p.lanes.map((l, j) => (j === i ? { ...l, ...patch } : l)) }));
  const setStep = (li: number, si: number, patch: Partial<Step>) =>
    setPattern((p) => ({
      ...p,
      lanes: p.lanes.map((l, j) => (j === li ? { ...l, steps: l.steps.map((s, k) => (k === si ? { ...s, ...patch } : s)) } : l)),
    }));

  /** Regenerates the lane rhythm; steps that switch on inherit the previous sounding step. */
  const applyEuclid = (i: number, next: Lane["euclid"]) => {
    const l = pattern.lanes[i];
    const gates = euclid(next.pulses, next.steps, next.rotation);
    const sounding = l.steps.filter((s) => s.on);
    let n = 0;
    const steps = l.steps.map((s, k) => {
      const on = gates[k % next.steps];
      if (!on) return { ...s, on };
      const source = s.on ? s : (sounding[n % (sounding.length || 1)] ?? s);
      n++;
      return { ...source, on };
    });
    setLane(i, { euclid: next, steps });
  };

  const singerOptions = bank.singers.map((s) => <option key={s.id} value={s.id}>{s.label}</option>);

  return (
    <div className="sequencer">
      <Panel title="Transport" className="seq-transport">
        <div className="toolbar">
          <button type="button" className="btn primary" onClick={() => (playing ? sequencer.stop() : void sequencer.play())}>
            {playing ? <Square size={16} aria-hidden="true" /> : <Play size={16} aria-hidden="true" />}
            {playing ? "Stop" : "Play"}
          </button>
          <label className="field">
            <span>Preset</span>
            <select
              value={preset}
              onChange={(e) => {
                setPreset(e.target.value);
                setPattern(PRESETS[e.target.value]());
              }}
            >
              {Object.keys(PRESETS).map((name) => <option key={name}>{name}</option>)}
            </select>
          </label>
          <button type="button" className="btn" onClick={() => setPattern((p) => ({ ...p, lanes: p.lanes.map((l) => ({ ...l, steps: l.steps.map((s) => ({ ...s, on: false })) })) }))}>
            <Eraser size={16} aria-hidden="true" /> Clear
          </button>
        </div>
        <div className="slider-grid">
          <Slider label="BPM" min={40} max={180} step={1} value={settings.bpm} format={(v) => `${v}`} onChange={(bpm) => set({ bpm })} />
          <Slider label="Swing" min={0} max={0.6} value={settings.swing} format={pct} onChange={(swing) => set({ swing })} />
          <Slider label="Note length" min={0.5} max={6} step={0.25} value={settings.gate} format={(v) => `${v} st`} onChange={(gate) => set({ gate })} />
          <Slider label="Messa depth" min={0} max={1} value={settings.messaDepth} format={pct} onChange={(messaDepth) => set({ messaDepth })} />
          <Slider label="Messa cycle" min={0} max={64} step={8} value={settings.messaCycle} format={(v) => (v ? `${v / 16} bar` : "per note")} onChange={(messaCycle) => set({ messaCycle })} />
          <Slider label="Vibrato rate" min={3} max={9} step={0.1} value={settings.vibratoHz} format={(v) => `${v.toFixed(1)} Hz`} onChange={(vibratoHz) => set({ vibratoHz })} />
          <Slider label="Vibrato depth" min={0} max={120} step={1} value={settings.vibratoCents} format={(v) => `${v} ¢`} onChange={(vibratoCents) => set({ vibratoCents })} />
        </div>
      </Panel>

      <Panel title="Operatic Syllables" className="seq-grid-panel">
        <div className="seq-scroll">
          {pattern.lanes.map((l, li) => (
            <div className="lane" key={l.name} role="group" aria-label={`${l.name} lane`}>
              <div className="lane-head">
                <h3>{l.name}</h3>
                <select aria-label={`${l.name} singer`} value={bank.singer(l.singerId)?.id ?? ""} onChange={(e) => setLane(li, { singerId: e.target.value || null })}>
                  <option value="">Auto · {bank.singerForVoiceType(l.voiceType)?.label}</option>
                  {singerOptions}
                </select>
                <div className="lane-mix">
                  <Toggle pressed={l.muted} onChange={(muted) => setLane(li, { muted })} aria-label={`Mute ${l.name}`}>M</Toggle>
                  <input type="range" min={0} max={1} step={0.01} value={l.level} aria-label={`${l.name} level`} onChange={(e) => setLane(li, { level: Number(e.target.value) })} />
                </div>
                <fieldset className="euclid">
                  <legend>Euclid</legend>
                  {(["pulses", "steps", "rotation"] as const).map((key) => (
                    <label key={key}>
                      <span>{{ pulses: "hits", steps: "len", rotation: "rot" }[key]}</span>
                      <input
                        type="number"
                        min={key === "steps" ? 1 : 0}
                        max={key === "rotation" ? 15 : STEPS}
                        value={l.euclid[key]}
                        onChange={(e) => {
                          const v = Math.round(Number(e.target.value));
                          const min = key === "steps" ? 1 : 0;
                          const max = key === "rotation" ? 15 : STEPS;
                          applyEuclid(li, { ...l.euclid, [key]: Math.min(max, Math.max(min, v || min)) });
                        }}
                      />
                    </label>
                  ))}
                  <button type="button" className="btn small" onClick={() => applyEuclid(li, l.euclid)}>Apply</button>
                </fieldset>
              </div>
              <ol className="steps">
                {l.steps.map((s, si) => (
                  <li key={si}>
                    <button
                      type="button"
                      className="step"
                      data-on={s.on || undefined}
                      data-head={head === si || undefined}
                      data-selected={(selected.lane === li && selected.step === si) || undefined}
                      aria-label={`${l.name} step ${si + 1}: ${s.on ? `${noteName(s.midi)} ${s.vowel} ${s.technique}` : "rest"}`}
                      aria-pressed={s.on}
                      style={{ "--velocity": s.velocity } as React.CSSProperties}
                      onClick={() => {
                        const same = selected.lane === li && selected.step === si;
                        // First click selects; clicking a rest or the selected step toggles it.
                        if (same || !s.on) setStep(li, si, { on: !s.on });
                        setSelected({ lane: li, step: si });
                      }}
                    >
                      <span className="step-vowel">{s.on ? s.vowel : "·"}</span>
                      <span className="step-note">{s.on ? noteName(s.midi) : si + 1}</span>
                      <span className="step-tech">{s.on ? s.technique.slice(0, 3) : ""}{s.on && s.messa ? " ◇" : ""}</span>
                    </button>
                  </li>
                ))}
              </ol>
            </div>
          ))}
        </div>
      </Panel>

      <Panel title={`Step ${selected.step + 1} · ${lane.name}`} className="seq-editor">
        <div className="editor">
          <Toggle pressed={step.on} onChange={(on) => setStep(selected.lane, selected.step, { on })}>Active</Toggle>
          <label className="field">
            <span>Pitch</span>
            <select value={step.midi} onChange={(e) => setStep(selected.lane, selected.step, { midi: Number(e.target.value), on: true })}>
              {NOTES.map((n) => <option key={n} value={n}>{noteName(n)}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Vowel</span>
            <select value={step.vowel} onChange={(e) => setStep(selected.lane, selected.step, { vowel: e.target.value as Vowel, on: true })}>
              {manifest.vowels.map((v) => <option key={v} value={v}>{v.toUpperCase()}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Technique</span>
            <select value={step.technique} onChange={(e) => setStep(selected.lane, selected.step, { technique: e.target.value as CoreTechnique, on: true })}>
              {manifest.techniques.map((t) => <option key={t}>{t}</option>)}
            </select>
          </label>
          <label className="field">
            <span>Singer</span>
            <select value={bank.singer(step.singerId)?.id ?? ""} onChange={(e) => setStep(selected.lane, selected.step, { singerId: e.target.value || null })}>
              <option value="">Follow lane</option>
              {singerOptions}
            </select>
          </label>
          <Slider label="Velocity" min={0.05} max={1} value={step.velocity} format={pct} onChange={(velocity) => setStep(selected.lane, selected.step, { velocity })} />
          <Toggle pressed={step.messa} onChange={(messa) => setStep(selected.lane, selected.step, { messa })}>Messa di voce</Toggle>
        </div>
      </Panel>
    </div>
  );
});
