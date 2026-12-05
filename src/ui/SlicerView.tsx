import { memo, useEffect, useMemo, useState } from "react";
import { Scissors, Wand2 } from "lucide-react";
import type { Engine } from "../audio/engine";
import { categoryLabel, trackSubtitle, trackTitle } from "../audio/Catalog";
import { noteName } from "../audio/music";
import { keyCap, MAX_PADS, PAD_BASE_NOTE, PAD_KEYS } from "../audio/Slicer";
import type { FullCatalog, FullTrackEntry } from "../types/catalog";
import { Panel, pct, Slider, Toggle } from "./controls";
import { useCanvasLoop, useEmitter, useTick } from "./hooks";
import { pitchColor } from "./Timeline";

interface Props {
  engine: Engine;
  catalog: FullCatalog;
  active: boolean;
  onToast: (text: string) => void;
}

/** A few good starting points: a scale, an arpeggio and each song, playable on this host. */
function quickPicks(c: FullCatalog, playable: (t: FullTrackEntry) => boolean) {
  const want: [string, (t: FullTrackEntry) => boolean][] = [
    ["Scale", (t) => t.category === "scales" && t.technique === "straight" && t.has_annotations],
    ["Arpeggio", (t) => t.category === "arpeggios" && t.technique === "vibrato" && t.has_annotations],
    ["Caro Mio Ben", (t) => t.song === "Caro Mio Ben"],
    ["Dona Nobis", (t) => t.song === "Dona Nobis Pacem"],
    ["Row Your Boat", (t) => !!t.song && t.song.startsWith("Row")],
    ["Long tone", (t) => t.category === "long_tones" && (t.technique === "messa_di_voce" || t.technique === "messa")],
  ];
  return want
    .map(([label, test]) => [label, c.tracks.find((t) => playable(t) && test(t)) ?? c.tracks.find((t) => playable(t) && test({ ...t, has_annotations: true }))] as const)
    .filter((x): x is readonly [string, FullTrackEntry] => !!x[1]);
}

export const SlicerView = memo(function SlicerView({ engine, catalog, active, onToast }: Props) {
  const { slicer } = engine;
  useTick(slicer.changed);
  const lit = useEmitter(slicer.active, new Set<number>());
  const [mode, setMode] = useState(slicer.mode);
  const [gate, setGate] = useState(slicer.gate);
  const [choke, setChoke] = useState(slicer.choke);
  const [transpose, setTranspose] = useState(slicer.transpose);
  const [level, setLevel] = useState(slicer.level);
  const [loading, setLoading] = useState("");
  const picks = useMemo(() => quickPicks(catalog, (t) => engine.tracks.playable(t)), [catalog, engine, engine.corpus]);
  const t = slicer.track;
  const slices = slicer.slices;

  useEffect(() => {
    slicer.mode = mode;
    slicer.gate = gate;
    slicer.choke = choke;
    slicer.transpose = transpose;
    slicer.level = level;
  }, [slicer, mode, gate, choke, transpose, level]);

  const load = (track: FullTrackEntry) => {
    setLoading(trackTitle(track));
    void engine.engage();
    engine.loadSlicer(track).then(
      () => setLoading(""),
      (err: Error) => {
        setLoading("");
        onToast(`Slicer: ${err.message}`);
      },
    );
  };

  // QWERTY pads while this tab is visible
  useEffect(() => {
    if (!active) return;
    const down = new Set<string>();
    const onDown = (e: KeyboardEvent) => {
      if (e.repeat || e.ctrlKey || e.metaKey || e.altKey) return;
      if ((e.target as HTMLElement).closest("select, textarea, input:not([type=range])")) return;
      const pad = PAD_KEYS.indexOf(e.code);
      if (pad < 0 || pad >= slicer.slices.length) return;
      e.preventDefault();
      down.add(e.code);
      void engine.engage();
      slicer.noteOn(`key:${e.code}`, pad);
    };
    const onUp = (e: KeyboardEvent) => {
      if (down.delete(e.code)) slicer.noteOff(`key:${e.code}`);
    };
    const blur = () => {
      down.forEach((code) => slicer.noteOff(`key:${code}`));
      down.clear();
    };
    window.addEventListener("keydown", onDown);
    window.addEventListener("keyup", onUp);
    window.addEventListener("blur", blur);
    return () => {
      blur();
      window.removeEventListener("keydown", onDown);
      window.removeEventListener("keyup", onUp);
      window.removeEventListener("blur", blur);
    };
  }, [active, slicer, engine]);

  const wave = useCanvasLoop((ctx, w, h) => {
    ctx.clearRect(0, 0, w, h);
    const buffer = slicer.peaks;
    if (!buffer) return;
    const data = buffer.getChannelData(0);
    const dur = buffer.duration;
    const per = Math.max(1, Math.floor(data.length / w));
    ctx.fillStyle = "rgba(176,132,78,0.45)";
    for (let x = 0; x < w; x++) {
      let peak = 0;
      const from = Math.floor((x / w) * data.length);
      for (let i = from; i < from + per && i < data.length; i += 4) peak = Math.max(peak, Math.abs(data[i]));
      ctx.fillRect(x, h / 2 - peak * h * 0.46, 1, Math.max(1, peak * h * 0.92));
    }
    slicer.slices.forEach((s, i) => {
      const x0 = (s.s / dur) * w;
      const x1 = (s.e / dur) * w;
      const on = lit.has(i);
      ctx.fillStyle = s.midi != null ? pitchColor(s.midi, on ? 0.5 : 0.18) : `rgba(227,180,92,${on ? 0.5 : 0.15})`;
      ctx.fillRect(x0, 0, Math.max(1, x1 - x0), h);
      ctx.fillStyle = "rgba(255,240,215,0.7)";
      ctx.fillRect(x0, 0, 1, h);
      if (x1 - x0 > 14) {
        ctx.font = "600 10px ui-monospace, monospace";
        ctx.fillText(String(i + 1), x0 + 3, 11);
      }
    });
  });

  return (
    <div className="slicer">
      <Panel
        title="Note Slicer"
        className="slicer-source"
        aside={
          <div className="toolbar">
            <button type="button" className="btn primary" disabled={!engine.preview.state.track} onClick={() => engine.preview.state.track && load(engine.preview.state.track)}>
              <Scissors size={14} aria-hidden="true" /> Slice the Vault deck
            </button>
          </div>
        }
      >
        <p className="now">
          {loading ? `Slicing ${loading}…` : t ? (
            <>
              <strong>{trackTitle(t)}</strong> <em>{trackSubtitle(t)}</em> · {catalog.singers.find((s) => s.id === t.singer_id)?.label ?? t.singer_id} · {categoryLabel(t.category)} ·{" "}
              {slices.length} pads from {slicer.source === "annotations" ? "Annotated-VocalSet notes" : "energy onsets"}
            </>
          ) : (
            "Pick a recording: every annotated note becomes a pad."
          )}
        </p>
        <div className="quick-picks" role="group" aria-label="Quick picks">
          <Wand2 size={14} aria-hidden="true" />
          {picks.map(([label, track]) => (
            <button key={label} type="button" className="chip" aria-pressed={t?.id === track.id} onClick={() => load(track)}>
              {label} · {track.singer_id.replace("female", "F").replace("male", "M")}
            </button>
          ))}
        </div>
        <canvas ref={wave} className="slice-wave" role="img" aria-label={t ? `Waveform of ${trackTitle(t)} with ${slices.length} slices` : "No recording sliced yet"} />
      </Panel>

      <Panel title={`Pads · ${slices.length}/${MAX_PADS}`} className="slicer-pads">
        <ol className="pads">
          {Array.from({ length: MAX_PADS }, (_, i) => {
            const s = slices[i];
            return (
              <li key={i}>
                <button
                  type="button"
                  className="pad"
                  disabled={!s}
                  data-lit={lit.has(i) || undefined}
                  style={s?.midi != null ? ({ "--pad": pitchColor(s.midi) } as React.CSSProperties) : undefined}
                  aria-label={s ? `Pad ${i + 1}: ${s.label}${s.lyric ? ` “${s.lyric}”` : ""}, key ${keyCap(PAD_KEYS[i])}` : `Pad ${i + 1} empty`}
                  onPointerDown={(e) => {
                    if (!s || e.button !== 0) return;
                    e.currentTarget.setPointerCapture(e.pointerId);
                    void engine.engage();
                    slicer.noteOn(`ptr:${e.pointerId}`, i, 0.5 + 0.5 * (e.pressure || 0.6));
                  }}
                  onPointerUp={(e) => slicer.noteOff(`ptr:${e.pointerId}`)}
                  onPointerCancel={(e) => slicer.noteOff(`ptr:${e.pointerId}`)}
                  onKeyDown={(e) => {
                    if ((e.key === " " || e.key === "Enter") && !e.repeat && s) {
                      e.preventDefault();
                      e.stopPropagation();
                      slicer.noteOn(`focus:${i}`, i);
                    }
                  }}
                  onKeyUp={(e) => (e.key === " " || e.key === "Enter") && slicer.noteOff(`focus:${i}`)}
                >
                  <kbd>{keyCap(PAD_KEYS[i])}</kbd>
                  {s && (
                    <>
                      <span className="pad-note">{s.label}</span>
                      <span className="pad-meta">
                        {s.lyric ? `“${s.lyric}” ` : ""}
                        {(s.e - s.s).toFixed(2)}s{s.std > 3 ? " · vib" : ""}
                      </span>
                    </>
                  )}
                </button>
              </li>
            );
          })}
        </ol>
      </Panel>

      <Panel title="Play" className="slicer-play">
        <div className="segmented" role="group" aria-label="MIDI mapping">
          <button type="button" className="btn" aria-pressed={mode === "pads"} onClick={() => setMode("pads")}>Pads · MIDI {noteName(PAD_BASE_NOTE)}+</button>
          <button type="button" className="btn" aria-pressed={mode === "chromatic"} onClick={() => setMode("chromatic")}>Chromatic · nearest note</button>
        </div>
        <div className="toggles">
          <Toggle pressed={gate} onChange={setGate}>Gate (hold)</Toggle>
          <Toggle pressed={choke} onChange={setChoke}>Mono choke</Toggle>
        </div>
        <Slider label="Transpose" min={-12} max={12} step={1} value={transpose} format={(v) => `${v > 0 ? "+" : ""}${v} st`} onChange={setTranspose} />
        <Slider label="Level" min={0} max={1.2} value={level} format={pct} onChange={setLevel} />
        <p className="hint">
          Keys <kbd>1</kbd>–<kbd>8</kbd>, <kbd>Q</kbd>–<kbd>I</kbd>, <kbd>A</kbd>–<kbd>K</kbd>, <kbd>Z</kbd>–<kbd>,</kbd> play the pads. WebMIDI follows the mapping above while this tab is open.
        </p>
      </Panel>
    </div>
  );
});
