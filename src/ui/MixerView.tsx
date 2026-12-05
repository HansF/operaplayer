import { memo, useEffect, useRef, useState } from "react";
import { Eject, Pause, Play, Repeat, Square, Users } from "lucide-react";
import type { Deck } from "../audio/Deck";
import type { Engine } from "../audio/engine";
import { ENSEMBLES } from "../audio/ensembles";
import { categoryLabel, trackSubtitle, trackTitle } from "../audio/Catalog";
import type { FullCatalog } from "../types/catalog";
import { pct, Slider, Toggle } from "./controls";
import { useCanvasLoop, useDeck } from "./hooks";
import { MiniWave } from "./Timeline";

interface Props {
  engine: Engine;
  catalog: FullCatalog;
  hall: number;
  onHall: (v: number) => void;
  onToast: (text: string) => void;
}

export const MixerView = memo(function MixerView({ engine, catalog, hall, onHall, onToast }: Props) {
  const [preset, setPreset] = useState("");
  const [busy, setBusy] = useState(false);
  const states = engine.decks.map((d) => d.state);
  const anyPlaying = engine.decks.some((d) => d.state.playing);
  // re-render the transport whenever any deck changes
  const [, bump] = useState(0);
  useEffect(() => {
    const offs = engine.decks.map((d) => d.changed.on(() => bump((x) => x + 1)));
    return () => offs.forEach((off) => off());
  }, [engine]);
  const loaded = states.filter((s) => s.track).length;

  const applyEnsemble = async (id: string) => {
    const ensemble = ENSEMBLES.find((e) => e.id === id);
    if (!ensemble) return;
    setPreset(id);
    setBusy(true);
    void engine.engage();
    engine.stopDecks();
    const setups = ensemble.build(catalog, (t) => engine.tracks.playable(t));
    if (!setups.length) {
      setBusy(false);
      return onToast(`${ensemble.name}: no playable recordings on this host`);
    }
    await Promise.all(
      engine.decks.map(async (deck, i) => {
        const s = setups[i];
        if (!s) return deck.eject();
        await engine.loadInto(deck, s.track);
        deck.setPan(s.pan);
        deck.setGain(s.gain);
        deck.setSend(s.send);
        deck.setOffset(s.offset);
        deck.setTranspose(s.transpose);
        deck.setSpeed(s.speed);
        deck.setMute(false);
        deck.setSolo(false);
        deck.setLoop(0, deck.state.duration, s.loop);
      }),
    );
    onHall(ensemble.hall);
    setBusy(false);
    engine.playDecks();
    onToast(`${ensemble.name} · ${setups.length} voices`);
  };

  return (
    <div className="mixer">
      <section className="panel ensemble-bar" aria-labelledby="ens-title">
        <header className="panel-head">
          <h2 id="ens-title">Operatic Ensemble</h2>
          <div className="toolbar">
            <button type="button" className="btn primary" disabled={!loaded} onClick={() => (anyPlaying ? engine.stopDecks() : (void engine.engage(), engine.playDecks()))}>
              {anyPlaying ? <Square size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
              {anyPlaying ? "Stop ensemble" : "Play in sync"}
            </button>
            <Slider label="La Scala hall" min={0} max={1.4} value={hall} format={pct} onChange={onHall} />
          </div>
        </header>
        <ul className="presets">
          {ENSEMBLES.map((e) => (
            <li key={e.id}>
              <button type="button" className="preset" aria-pressed={preset === e.id} disabled={busy} onClick={() => void applyEnsemble(e.id)}>
                <Users size={16} aria-hidden="true" />
                <strong>{e.name}</strong>
                <span>{e.blurb}</span>
              </button>
            </li>
          ))}
        </ul>
      </section>
      <div className="strips">
        {engine.decks.map((deck, i) => (
          <DeckStrip key={i} index={i} deck={deck} engine={engine} />
        ))}
      </div>
    </div>
  );
});

function DeckStrip({ deck, index, engine }: { deck: Deck; index: number; engine: Engine }) {
  const st = useDeck(deck);
  const t = st.track;
  const singer = t ? engine.catalog?.singers.find((s) => s.id === t.singer_id) : undefined;
  const meterRef = useRef(0);
  const meter = useCanvasLoop((ctx, w, h) => {
    const v = Math.min(1, (deck.meter.getValue() as number) * 2.2);
    meterRef.current = Math.max(v, meterRef.current * 0.94);
    ctx.clearRect(0, 0, w, h);
    const fill = ctx.createLinearGradient(0, h, 0, 0);
    fill.addColorStop(0, "#7b5420");
    fill.addColorStop(0.75, "#e3b45c");
    fill.addColorStop(1, "#e0475a");
    ctx.fillStyle = "rgba(255,255,255,0.05)";
    ctx.fillRect(0, 0, w, h);
    ctx.fillStyle = fill;
    ctx.fillRect(0, h - v * h, w, v * h);
    ctx.fillStyle = "#f6d9a0";
    ctx.fillRect(0, h - meterRef.current * h - 1, w, 2);
  });

  return (
    <section className="panel strip" aria-label={`Deck ${index + 1}`} data-playing={st.playing || undefined}>
      <header className="strip-head">
        <span className="deck-no" aria-hidden="true">{index + 1}</span>
        <div className="strip-title">
          <h3>{t ? trackTitle(t) : `Deck ${index + 1}`}</h3>
          <p>{t ? `${singer?.label ?? t.singer_id} · ${categoryLabel(t.category)} ${trackSubtitle(t) ? `· ${trackSubtitle(t)}` : ""}` : st.loading ? "Decoding…" : "Empty · send a recording from the Vault"}</p>
          {st.error && <p className="error-text">{st.error}</p>}
        </div>
      </header>
      <MiniWave deck={deck} label={t ? `Waveform of deck ${index + 1}; click to seek` : `Deck ${index + 1} is empty`} />
      <div className="toolbar">
        <button type="button" className="btn" disabled={!deck.buffer} aria-label={st.playing ? `Pause deck ${index + 1}` : `Play deck ${index + 1}`} onClick={() => (void engine.engage(), deck.toggle())}>
          {st.playing ? <Pause size={14} aria-hidden="true" /> : <Play size={14} aria-hidden="true" />}
        </button>
        <Toggle pressed={st.loop} onChange={(on) => deck.setLoopOn(on)} aria-label={`Loop deck ${index + 1}`}><Repeat size={13} aria-hidden="true" /></Toggle>
        <Toggle pressed={st.mute} onChange={(v) => deck.setMute(v)} aria-label={`Mute deck ${index + 1}`}>M</Toggle>
        <Toggle pressed={st.solo} onChange={(v) => deck.setSolo(v)} aria-label={`Solo deck ${index + 1}`}>S</Toggle>
        <button type="button" className="btn" disabled={!t} aria-label={`Eject deck ${index + 1}`} onClick={() => deck.eject()}>
          <Eject size={14} aria-hidden="true" />
        </button>
      </div>
      <div className="strip-body">
        <div className="strip-knobs">
          <Slider label="Pitch" min={-12} max={12} step={1} value={st.transpose} format={(v) => `${v > 0 ? "+" : ""}${v} st`} onChange={(v) => deck.setTranspose(v)} />
          <Slider label="Speed" min={0.5} max={1.5} step={0.01} value={st.speed} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => deck.setSpeed(v)} />
          <Slider label="Pan" min={-1} max={1} step={0.01} value={st.pan} format={(v) => (Math.abs(v) < 0.02 ? "C" : v < 0 ? `L${Math.round(-v * 100)}` : `R${Math.round(v * 100)}`)} onChange={(v) => deck.setPan(v)} />
          <Slider label="Hall send" min={0} max={1} step={0.01} value={st.send} format={pct} onChange={(v) => deck.setSend(v)} />
          <Slider label="Entry" min={0} max={4} step={0.05} value={st.offset} format={(v) => `+${v.toFixed(2)} s`} onChange={(v) => deck.setOffset(v)} />
        </div>
        <div className="strip-fader">
          <Slider vertical label="Gain" min={0} max={1.2} step={0.01} value={st.gain} format={pct} onChange={(v) => deck.setGain(v)} />
          <canvas ref={meter} className="meter" role="img" aria-label={`Deck ${index + 1} level`} />
        </div>
      </div>
    </section>
  );
}
