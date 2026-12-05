import { useCallback, useEffect, useState } from "react";
import { AudioLines, Cloud, Grid3x3, OctagonX, Piano, Power, RefreshCw } from "lucide-react";
import { getEngine } from "./audio/engine";
import type { MidiStatus } from "./audio/midi";
import type { SamplesManifest } from "./types/samples";
import { CloudView } from "./ui/CloudView";
import { pct, Slider } from "./ui/controls";
import { SamplerView } from "./ui/SamplerView";
import { SequencerView } from "./ui/SequencerView";
import { PitchTrace, Spectrum } from "./ui/Visualizer";

const MODES = [
  { id: "matrix", label: "A · Vocal Matrix", icon: Piano },
  { id: "sequencer", label: "B · Syllable Sequencer", icon: Grid3x3 },
  { id: "cloud", label: "C · Diva Cloud", icon: Cloud },
] as const;

function midiLabel(status: MidiStatus) {
  if (status.state === "ready") return status.inputs.length ? `MIDI · ${status.inputs.join(", ")}` : "MIDI · no device";
  if (status.state === "unsupported") return "MIDI unsupported · use QWERTY";
  if (status.state === "denied") return "MIDI blocked · use QWERTY";
  return "MIDI standby";
}

export function App() {
  const engine = getEngine();
  const [manifest, setManifest] = useState<SamplesManifest | null>(null);
  const [error, setError] = useState("");
  const [on, setOn] = useState(engine.running());
  const [midi, setMidi] = useState(engine.midi.current);
  const [mode, setMode] = useState<(typeof MODES)[number]["id"]>("matrix");
  const [reverb, setReverb] = useState(0.32);
  const [gain, setGain] = useState(0.8);

  const loadBank = useCallback(() => {
    setError("");
    engine.stopAll();
    engine.bank.loadManifest().then(setManifest, (e: Error) => setError(e.message));
  }, [engine]);

  useEffect(loadBank, [loadBank]);
  useEffect(() => engine.power.on(setOn), [engine]);
  useEffect(() => engine.midi.status.on(setMidi), [engine]);
  useEffect(() => engine.setReverbMix(reverb), [engine, reverb]);
  useEffect(() => engine.setMasterGain(gain), [engine, gain]);

  // Browsers only unlock audio from a gesture, so the first one anywhere engages.
  useEffect(() => {
    if (on) return;
    const engage = () => void engine.engage();
    window.addEventListener("pointerdown", engage, true);
    window.addEventListener("keydown", engage, true);
    return () => {
      window.removeEventListener("pointerdown", engage, true);
      window.removeEventListener("keydown", engage, true);
    };
  }, [engine, on]);

  return (
    <div className="console">
      <header className="masthead">
        <div className="brand">
          <AudioLines aria-hidden="true" />
          <div>
            <h1>VocalSet Sequencer-Synth</h1>
            <p>Granular &amp; formant voice instrument</p>
          </div>
        </div>
        <nav aria-label="Exploration modes" className="modes">
          {MODES.map(({ id, label, icon: Icon }) => (
            <button key={id} type="button" className="btn" aria-current={mode === id ? "page" : undefined} onClick={() => setMode(id)}>
              <Icon size={16} aria-hidden="true" /> {label}
            </button>
          ))}
        </nav>
        <button type="button" className={on ? "btn engage on" : "btn engage"} onClick={() => void engine.engage()}>
          <Power size={16} aria-hidden="true" /> {on ? "Engine live" : "Engage Audio Engine"}
        </button>
      </header>

      <section className="visualizer" aria-label="Live visualizer">
        <Spectrum engine={engine} />
        <PitchTrace engine={engine} />
        <div className="master">
          <Slider label="Master" min={0} max={1.2} value={gain} format={pct} onChange={setGain} />
          <Slider label="La Scala" min={0} max={1} value={reverb} format={pct} onChange={setReverb} />
          <div className="badges">
            <span className="badge" data-tone={manifest && !manifest.is_seed ? "live" : "seed"}>
              {manifest ? `${manifest.is_seed ? "Seed Bank" : `VocalSet ${manifest.version.replace(/^v/, "").split(/[.-]/).slice(0, 2).join(".")} Live`} · ${manifest.total_bank_mb} MB` : "Loading bank…"}
            </span>
            <span className="badge" data-tone={midi.state === "ready" ? "live" : "off"}>{midiLabel(midi)}</span>
            <button type="button" className="btn small" onClick={loadBank} aria-label="Reload sample bank">
              <RefreshCw size={13} aria-hidden="true" /> Bank
            </button>
            <button type="button" className="btn small danger" onClick={engine.stopAll}>
              <OctagonX size={13} aria-hidden="true" /> Stop all
            </button>
          </div>
        </div>
      </section>

      <main>
        {error && (
          <p className="error" role="alert">
            Sample bank unavailable: {error} <button type="button" className="btn small" onClick={loadBank}>Retry</button>
          </p>
        )}
        {manifest && (
          <>
            <div hidden={mode !== "matrix"}>
              <SamplerView engine={engine} manifest={manifest} active={mode === "matrix"} reverb={reverb} onReverb={setReverb} />
            </div>
            <div hidden={mode !== "sequencer"}>
              <SequencerView engine={engine} manifest={manifest} />
            </div>
            <div hidden={mode !== "cloud"}>
              <CloudView engine={engine} manifest={manifest} active={mode === "cloud"} />
            </div>
          </>
        )}
      </main>
    </div>
  );
}
