import { useCallback, useEffect, useRef, useState } from "react";
import { Archive, FlaskConical, OctagonX, Power, RefreshCw, SlidersHorizontal } from "lucide-react";
import { getEngine } from "./audio/engine";
import type { MidiStatus } from "./audio/midi";
import { formatBytes, formatCount, OFFLINE_CORPUS, probeCorpus, type CorpusStatus } from "./audio/assets";
import { loadCatalog } from "./audio/Catalog";
import type { FullCatalog, FullTrackEntry } from "./types/catalog";
import type { SamplesManifest } from "./types/samples";
import { pct, Slider } from "./ui/controls";
import { useEmitter } from "./ui/hooks";
import { LabView, type LabTab } from "./ui/LabView";
import { MixerView } from "./ui/MixerView";
import { VaultView, type SendTarget } from "./ui/VaultView";
import { PitchTrace, Spectrum } from "./ui/Visualizer";

const VIEWS = [
  { id: "vault", label: "Vault & Timeline", numeral: "I", icon: Archive },
  { id: "mixer", label: "Ensemble Mixer", numeral: "II", icon: SlidersHorizontal },
  { id: "lab", label: "Slicer & Synth Lab", numeral: "III", icon: FlaskConical },
] as const;
type View = (typeof VIEWS)[number]["id"];

function midiLabel(status: MidiStatus) {
  if (status.state === "ready") return status.inputs.length ? `MIDI · ${status.inputs.join(", ")}` : "MIDI · no device";
  if (status.state === "unsupported") return "MIDI unsupported";
  if (status.state === "denied") return "MIDI blocked";
  return "MIDI standby";
}

export function App() {
  const engine = getEngine();
  const [manifest, setManifest] = useState<SamplesManifest | null>(null);
  const [catalog, setCatalog] = useState<FullCatalog | null>(null);
  const [synthesized, setSynthesized] = useState(false);
  const [corpus, setCorpus] = useState<CorpusStatus>(OFFLINE_CORPUS);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [view, setView] = useState<View>("vault");
  const [labTab, setLabTab] = useState<LabTab>("slicer");
  const [cloudSource, setCloudSource] = useState<FullTrackEntry | null>(null);
  const [hall, setHall] = useState(0.9);
  const [synthSend, setSynthSend] = useState(0.35);
  const [gain, setGain] = useState(0.85);
  const [toast, setToast] = useState("");
  const on = useEmitter(engine.power, engine.running());
  const midi = useEmitter(engine.midi.status, engine.midi.current);
  const cache = useEmitter(engine.tracks.stats, { cached: 0, loading: 0, bytes: 0 });
  const toastTimer = useRef(0);

  const say = useCallback((text: string) => {
    setToast(text);
    clearTimeout(toastTimer.current);
    toastTimer.current = window.setTimeout(() => setToast(""), 3800);
  }, []);

  const boot = useCallback(async () => {
    setError("");
    setLoading(true);
    engine.stopAll();
    try {
      const [status, m] = await Promise.all([probeCorpus(), engine.bank.loadManifest().catch(() => null)]);
      engine.setCorpus(status);
      setCorpus(status);
      setManifest(m);
      const loaded = await loadCatalog(m);
      engine.setCatalog(loaded.catalog, loaded.synthesized);
      setCatalog(loaded.catalog);
      setSynthesized(loaded.synthesized);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setLoading(false);
    }
  }, [engine]);

  useEffect(() => void boot(), [boot]);
  useEffect(() => engine.setHall(hall), [engine, hall]);
  useEffect(() => engine.setSynthSend(synthSend), [engine, synthSend]);
  useEffect(() => engine.setMasterGain(gain), [engine, gain]);
  useEffect(() => engine.setMidiTarget(view === "lab" && labTab === "slicer" ? "slicer" : "matrix"), [engine, view, labTab]);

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

  // Space = transport for the visible view (focused controls keep their own Space).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.code !== "Space" || e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("input, select, textarea, button, [role=application], [contenteditable]")) return;
      if (view === "vault" && engine.preview.buffer) {
        e.preventDefault();
        engine.preview.toggle();
      } else if (view === "mixer") {
        e.preventDefault();
        if (engine.decks.some((d) => d.state.playing)) engine.stopDecks();
        else engine.playDecks();
      }
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [engine, view]);

  const send = useCallback(
    (target: SendTarget, track: FullTrackEntry) => {
      if (target.kind === "deck") {
        void engine.loadInto(engine.decks[target.index], track);
        say(`Loaded into Deck ${target.index + 1} · open the Ensemble Mixer`);
      } else if (target.kind === "slicer") {
        engine.loadSlicer(track).then(
          () => say(`Sliced into ${engine.slicer.slices.length} pads · open the Lab`),
          (e: Error) => say(`Slicer: ${e.message}`),
        );
        setLabTab("slicer");
      } else {
        setCloudSource(track);
        setLabTab("cloud");
        say("Sent to the Diva Cloud · open the Lab");
      }
    },
    [engine, say],
  );

  const corpusBadge = corpus.available
    ? `Full Studio Corpus · ${formatCount(corpus.wav_count)} WAVs · ${formatBytes(corpus.total_bytes)}`
    : `Cloud Fallback Bank · ${catalog ? formatCount(catalog.tracks.filter((t) => t.fallback_url).length) : "…"} clips${manifest ? ` · ${manifest.total_bank_mb.toFixed(1)} MB` : ""}`;

  return (
    <div className="studio">
      <header className="marquee">
        <div className="brand">
          <svg className="crest" viewBox="0 0 48 48" aria-hidden="true">
            <path d="M24 3 C14 3 8 12 8 22 v18 h32 V22 C40 12 34 3 24 3 Z" fill="none" stroke="currentColor" strokeWidth="2" />
            <path d="M14 40 V24 a10 10 0 0 1 20 0 V40" fill="none" stroke="currentColor" strokeWidth="1.5" opacity=".7" />
            <circle cx="24" cy="25" r="3.2" fill="currentColor" />
            <path d="M4 44 h40" stroke="currentColor" strokeWidth="2" />
          </svg>
          <div>
            <h1>VocalSet <span>Studio</span></h1>
            <p>Full-corpus player &amp; performance studio · 20 voices · Annotated-VocalSet timelines</p>
          </div>
        </div>
        <nav className="views" aria-label="Studio views">
          {VIEWS.map(({ id, label, numeral, icon: Icon }) => (
            <button key={id} type="button" className="view-tab" aria-current={view === id ? "page" : undefined} onClick={() => setView(id)}>
              <span className="numeral" aria-hidden="true">{numeral}</span>
              <Icon size={16} aria-hidden="true" />
              <span>{label}</span>
            </button>
          ))}
        </nav>
        <div className="marquee-side">
          <span className="badge" data-tone={corpus.available ? "live" : "fallback"}>
            <span className="led" aria-hidden="true" />
            {corpusBadge}
          </span>
          <button type="button" className={on ? "btn engage on" : "btn engage"} onClick={() => void engine.engage()}>
            <Power size={15} aria-hidden="true" /> {on ? "Engine live" : "Engage audio"}
          </button>
        </div>
      </header>

      <section className="telemetry" aria-label="Master telemetry">
        <Spectrum engine={engine} />
        <PitchTrace engine={engine} />
        <div className="master">
          <Slider label="Master" min={0} max={1.2} value={gain} format={pct} onChange={setGain} />
          <Slider label="La Scala return" min={0} max={1.4} value={hall} format={pct} onChange={setHall} />
          <Slider label="Synth hall send" min={0} max={1} value={synthSend} format={pct} onChange={setSynthSend} />
          <div className="badges">
            <span className="badge" data-tone={midi.state === "ready" ? "live" : "off"}>{midiLabel(midi)}</span>
            <span className="badge mono" data-tone="off">
              RAM {cache.cached}/24 tracks{cache.loading ? ` · decoding ${cache.loading}` : ""}
            </span>
            <button type="button" className="btn small" onClick={() => void boot()} aria-label="Reload catalog and probe the corpus">
              <RefreshCw size={12} aria-hidden="true" /> Rescan
            </button>
            <button type="button" className="btn small danger" onClick={engine.stopAll}>
              <OctagonX size={12} aria-hidden="true" /> Stop all
            </button>
          </div>
        </div>
      </section>

      <p className="toast" role="status" aria-live="polite" data-show={toast ? true : undefined}>{toast}</p>

      <main>
        {error && (
          <p className="error" role="alert">
            Catalog unavailable: {error}{" "}
            <button type="button" className="btn small" onClick={() => void boot()}>Retry</button>
          </p>
        )}
        {loading && !catalog && <p className="loading">Opening the vault…</p>}
        {catalog && synthesized && (
          <p className="notice">
            <strong>full_catalog.json</strong> is not published yet, so the vault lists the {formatCount(catalog.tracks.length)} clips of the fallback bank.
            Press Rescan once the ETL has written it.
          </p>
        )}
        {catalog && (
          <>
            <div hidden={view !== "vault"}>
              <VaultView engine={engine} catalog={catalog} corpus={corpus} onSend={send} />
            </div>
            <div hidden={view !== "mixer"}>
              <MixerView engine={engine} catalog={catalog} hall={hall} onHall={setHall} onToast={say} />
            </div>
            {manifest && (
              <div hidden={view !== "lab"}>
                <LabView
                  engine={engine}
                  catalog={catalog}
                  manifest={manifest}
                  active={view === "lab"}
                  tab={labTab}
                  onTab={setLabTab}
                  synthSend={synthSend}
                  onSynthSend={setSynthSend}
                  cloudSource={cloudSource}
                  onCloudSource={setCloudSource}
                  onToast={say}
                />
              </div>
            )}
          </>
        )}
      </main>
      <footer className="colophon">
        VocalSet 1.1 (Wilkins et al., Zenodo 1203819) · Annotated-VocalSet (Zenodo 7061507) · synthetic Teatro alla Scala impulse
      </footer>
    </div>
  );
}
