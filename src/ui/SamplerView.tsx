import { useCallback, useEffect, useRef, useState } from "react";
import type { Engine } from "../audio/engine";
import { equalPower, type MorphParams } from "../audio/morph";
import { clamp, noteName } from "../audio/music";
import type { Adsr } from "../audio/SamplerSynth";
import { VOICE_ORDER } from "../audio/VocalBankLoader";
import type { SamplesManifest } from "../types/samples";
import { useTick } from "./hooks";
import { Panel, pct, secs, Slider, Toggle } from "./controls";
import { Keyboard, QWERTY } from "./Keyboard";
import { MorphPad } from "./MorphPad";

interface Props {
  engine: Engine;
  manifest: SamplesManifest;
  active: boolean;
  reverb: number;
  onReverb: (v: number) => void;
}

export function SamplerView({ engine, manifest, active, reverb, onReverb }: Props) {
  const { sampler, bank, midi, waveform } = engine;
  // the roster grows as full-corpus annotation shards arrive
  const tick = useTick(bank.changed);
  const [params, setParams] = useState<MorphParams>({ x: 0, y: 0.25, voiceMode: "switch", singerId: "", z: 0 });
  const [adsr, setAdsr] = useState<Adsr>(sampler.adsr);
  const [octave, setOctave] = useState(4);
  const [hold, setHold] = useState(false);
  const base = 12 * (octave + 1);

  const singers = bank.singers;
  const singer = bank.singer(params.singerId) ?? singers[0];
  const blend = equalPower(singers, params.z);

  useEffect(() => {
    sampler.setParams(params);
    const timer = setTimeout(() => sampler.prefetch(base, base + 12), 120);
    return () => clearTimeout(timer);
  }, [sampler, params, base, manifest, tick]);

  useEffect(() => {
    sampler.adsr = adsr;
  }, [sampler, adsr]);

  useEffect(
    () => midi.events.on((e) => e.type === "axis" && setParams((p) => ({ ...p, [e.axis]: e.value }))),
    [midi],
  );

  const baseRef = useRef(base);
  baseRef.current = base;
  useEffect(() => {
    if (!active) return;
    const down = new Set<string>();
    const releaseAll = () => {
      down.forEach((code) => sampler.noteOff(`qwerty:${code}`));
      down.clear();
    };
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("select, textarea, input:not([type=range])")) return;
      if (e.code === "KeyZ") return setOctave((o) => clamp(o - 1, 2, 6));
      if (e.code === "KeyX") return setOctave((o) => clamp(o + 1, 2, 6));
      const i = QWERTY.indexOf(e.code);
      if (i < 0) return;
      e.preventDefault();
      down.add(e.code);
      sampler.noteOn(`qwerty:${e.code}`, baseRef.current + i);
    };
    const onUp = (e: KeyboardEvent) => {
      if (down.delete(e.code)) sampler.noteOff(`qwerty:${e.code}`);
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", releaseAll);
    return () => {
      releaseAll();
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", releaseAll);
    };
  }, [active, sampler]);

  const scratch = useRef(0);
  const energy = useCallback(() => {
    const data = waveform.getValue() as Float32Array;
    let sum = 0;
    for (let i = 0; i < data.length; i += 8) sum += data[i] * data[i];
    scratch.current = Math.min(0.6, Math.sqrt(sum / (data.length / 8)) * 1.8);
    return scratch.current;
  }, [waveform]);

  const move = useCallback((x: number, y: number) => setParams((p) => ({ ...p, x, y })), []);
  const envelope = (key: keyof Adsr, label: string, min: number, max: number, format = secs) => (
    <Slider vertical label={label} min={min} max={max} step={0.005} value={adsr[key]} format={format} onChange={(v) => setAdsr({ ...adsr, [key]: v })} />
  );
  const readout = (items: readonly string[], pos: number) =>
    equalPower(items, pos)
      .map((w) => `${w.item} ${Math.round(w.weight ** 2 * 100)}`)
      .join(" · ");

  return (
    <div className="sampler">
      <Panel
        title="Vocal Matrix"
        className="area-pad"
        aside={<p className="readout">X {readout(manifest.vowels, params.x).toUpperCase()}<br />Y {readout(manifest.techniques, params.y)}</p>}
      >
        <MorphPad x={params.x} y={params.y} vowels={manifest.vowels} techniques={manifest.techniques} energy={energy} onMove={move} />
      </Panel>

      <Panel
        title="Z · Voice"
        className="area-voice"
        aside={
          <div className="segmented" role="group" aria-label="Voice selection mode">
            {(["switch", "blend"] as const).map((mode) => (
              <button key={mode} type="button" className="btn" aria-pressed={params.voiceMode === mode} onClick={() => setParams({ ...params, voiceMode: mode })}>
                {mode}
              </button>
            ))}
          </div>
        }
      >
        <ul className="voice-list">
          {VOICE_ORDER.map((type) => {
            const members = singers.filter((s) => s.voice_type === type);
            return (
              <li key={type}>
                <span className="voice-type">{type}</span>
                <span className="chips">
                  {members.length === 0 && <em>not in this bank</em>}
                  {bank.fullSingers.size > 0 && members.length > 0 && members.every((s) => bank.fullSingers.has(s.id)) && <span className="sr-only">full corpus</span>}
                  {members.map((s) => {
                    const weight = params.voiceMode === "blend" ? (blend.find((b) => b.item.id === s.id)?.weight ?? 0) ** 2 : s.id === singer?.id ? 1 : 0;
                    return (
                      <button
                        key={s.id}
                        type="button"
                        className="chip"
                        title={s.label}
                        aria-label={s.label}
                        aria-pressed={weight > 0.01}
                        style={{ "--weight": weight } as React.CSSProperties}
                        onClick={() => setParams({ ...params, singerId: s.id, z: singers.length > 1 ? singers.indexOf(s) / (singers.length - 1) : 0 })}
                      >
                        {members.length === 1 ? s.label : s.id}
                      </button>
                    );
                  })}
                </span>
              </li>
            );
          })}
        </ul>
        <Slider
          label="Blend"
          min={0}
          max={1}
          step={0.005}
          value={params.z}
          disabled={params.voiceMode !== "blend"}
          format={() => blend.map((b) => `${b.item.voice_type} ${Math.round(b.weight ** 2 * 100)}`).join(" / ")}
          onChange={(z) => setParams({ ...params, z })}
        />
      </Panel>

      <Panel title="Envelope & Hall" className="area-env">
        <div className="faders">
          {envelope("attack", "Attack", 0.005, 2)}
          {envelope("decay", "Decay", 0.02, 2)}
          {envelope("sustain", "Sustain", 0, 1, pct)}
          {envelope("release", "Release", 0.03, 4)}
          <Slider vertical label="La Scala" min={0} max={1} value={reverb} format={pct} onChange={onReverb} />
        </div>
      </Panel>

      <Panel
        title="Ribbon"
        className="area-keys"
        aside={
          <div className="toolbar">
            <button type="button" className="btn" onClick={() => setOctave(clamp(octave - 1, 2, 6))}>Z · Oct −</button>
            <output className="lcd">{noteName(base)}</output>
            <button type="button" className="btn" onClick={() => setOctave(clamp(octave + 1, 2, 6))}>X · Oct +</button>
            <Toggle pressed={hold} onChange={setHold}>Hold</Toggle>
          </div>
        }
      >
        <Keyboard sampler={sampler} base={base} hold={hold} />
      </Panel>
    </div>
  );
}
