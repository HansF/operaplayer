import { memo, useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { Cloud, Grid2x2, Lock, Pause, Play, Repeat, Scissors, Magnet, Square, X } from "lucide-react";
import type { Engine } from "../audio/engine";
import {
  buildSearchIndex, categoryLabel, EMPTY_FILTERS, filterTracks, PITCH_MAX, PITCH_MIN, techniqueLabel, trackSubtitle, trackTitle,
  type Filters,
} from "../audio/Catalog";
import { noteName } from "../audio/music";
import type { CorpusStatus } from "../audio/assets";
import type { FullCatalog, FullTrackEntry } from "../types/catalog";
import { Slider, Toggle } from "./controls";
import { useDeck } from "./hooks";
import { Timeline } from "./Timeline";

export type SendTarget = { kind: "deck"; index: number } | { kind: "slicer" } | { kind: "cloud" };

interface Props {
  engine: Engine;
  catalog: FullCatalog;
  corpus: CorpusStatus;
  onSend: (target: SendTarget, track: FullTrackEntry) => void;
}

const ROW = 54;
const OVERSCAN = 8;
const VOICE_TYPES = ["Soprano", "Mezzo-Soprano", "Alto", "Countertenor", "Tenor", "Baritone", "Bass-Baritone", "Bass"];

const fmtTime = (s: number) => `${Math.floor(s / 60)}:${(s % 60).toFixed(1).padStart(4, "0")}`;

export const VaultView = memo(function VaultView({ engine, catalog, corpus, onSend }: Props) {
  const [filters, setFilters] = useState<Filters>(EMPTY_FILTERS);
  const deferred = useDeferredValue(filters);
  const haystacks = useMemo(() => buildSearchIndex(catalog), [catalog]);
  const playable = (t: FullTrackEntry) => engine.tracks.playable(t);
  // corpus is a dependency because playability depends on it
  const results = useMemo(() => filterTracks(catalog, haystacks, deferred, playable), [catalog, haystacks, deferred, corpus]); // eslint-disable-line react-hooks/exhaustive-deps
  const singerLabel = useMemo(() => new Map(catalog.singers.map((s) => [s.id, s.label])), [catalog]);
  const voices = useMemo(() => VOICE_TYPES.filter((v) => catalog.singers.some((s) => s.voice_type === v)).concat([...new Set(catalog.singers.map((s) => s.voice_type))].filter((v) => !VOICE_TYPES.includes(v))), [catalog]);
  const set = (patch: Partial<Filters>) => setFilters((f) => ({ ...f, ...patch }));
  const deck = engine.preview;
  const st = useDeck(deck);

  const audition = (t: FullTrackEntry) => {
    if (st.track?.id === t.id && deck.buffer) return deck.toggle();
    void engine.engage();
    void engine.loadInto(deck, t).then(() => deck.state.track?.id === t.id && !deck.state.error && deck.play());
  };
  const select = (t: FullTrackEntry) => {
    if (st.track?.id !== t.id) void engine.loadInto(deck, t);
  };

  const active = Object.entries(filters).filter(([k, v]) => k !== "sort" && v !== (EMPTY_FILTERS as unknown as Record<string, unknown>)[k]).length;

  return (
    <div className="vault">
      <aside className="panel vault-filters" aria-labelledby="vault-filter-title">
        <header className="panel-head">
          <h2 id="vault-filter-title">The Vault</h2>
          {active > 0 && (
            <button type="button" className="btn small" onClick={() => setFilters({ ...EMPTY_FILTERS, sort: filters.sort })}>
              <X size={12} aria-hidden="true" /> Clear {active}
            </button>
          )}
        </header>
        <search className="facets">
          <label className="field wide">
            <span>Search</span>
            <input type="search" placeholder="caro vibrato soprano…" value={filters.query} onChange={(e) => set({ query: e.target.value })} />
          </label>
          <Facet label="Voice type" value={filters.voice} onChange={(voice) => set({ voice, singer: "" })} options={voices.map((v) => [v, v])} />
          <Facet
            label={`Singer · ${catalog.singers.length}`}
            value={filters.singer}
            onChange={(singer) => set({ singer })}
            options={catalog.singers.filter((s) => !filters.voice || s.voice_type === filters.voice).map((s) => [s.id, `${s.label}`])}
          />
          <Facet label="Category" value={filters.category} onChange={(category) => set({ category })} options={catalog.categories.map((c) => [c, categoryLabel(c)])} />
          <Facet label={`Technique · ${catalog.techniques.length}`} value={filters.technique} onChange={(technique) => set({ technique })} options={catalog.techniques.map((t) => [t, techniqueLabel(t)])} />
          <div className="vowel-row" role="group" aria-label="Vowel">
            <button type="button" className="chip" aria-pressed={!filters.vowel} onClick={() => set({ vowel: "" })}>any</button>
            {catalog.vowels.map((v) => (
              <button key={v} type="button" className="chip vowel" aria-pressed={filters.vowel === v} onClick={() => set({ vowel: filters.vowel === v ? "" : v })}>
                {v}
              </button>
            ))}
          </div>
          <Facet label="Song" value={filters.song} onChange={(song) => set({ song })} options={catalog.songs.map((s) => [s, s])} />
          <fieldset className="pitch-range">
            <legend>Pitch range · {noteName(filters.lo)}–{noteName(filters.hi)}</legend>
            <input type="range" min={PITCH_MIN} max={PITCH_MAX} step={1} value={filters.lo} aria-label="Lowest pitch" aria-valuetext={noteName(filters.lo)} onChange={(e) => set({ lo: Math.min(Number(e.target.value), filters.hi) })} />
            <input type="range" min={PITCH_MIN} max={PITCH_MAX} step={1} value={filters.hi} aria-label="Highest pitch" aria-valuetext={noteName(filters.hi)} onChange={(e) => set({ hi: Math.max(Number(e.target.value), filters.lo) })} />
          </fieldset>
          <div className="toggles">
            <Toggle pressed={filters.annotated} onChange={(annotated) => set({ annotated })}>Annotated</Toggle>
            <Toggle pressed={filters.playable} onChange={(playable) => set({ playable })}>Playable here</Toggle>
          </div>
          <label className="field wide">
            <span>Sort</span>
            <select value={filters.sort} onChange={(e) => set({ sort: e.target.value as Filters["sort"] })}>
              <option value="catalog">Catalog order</option>
              <option value="singer">Singer</option>
              <option value="duration">Longest first</option>
              <option value="pitch">Lowest pitch first</option>
              <option value="vibrato">Widest vibrato first</option>
            </select>
          </label>
        </search>
      </aside>

      <TimelineDeck engine={engine} onSend={onSend} />

      <section className="panel vault-list" aria-labelledby="vault-list-title">
        <header className="panel-head">
          <h2 id="vault-list-title">Recordings</h2>
          <p className="readout" role="status">
            {results.length.toLocaleString("en-US")} of {catalog.tracks.length.toLocaleString("en-US")}
            {filters !== deferred ? " · filtering…" : ""}
          </p>
        </header>
        <VirtualList
          items={results}
          render={(t) => {
            const isCurrent = st.track?.id === t.id;
            const can = engine.tracks.playable(t);
            return (
              <div className="row" data-current={isCurrent || undefined} data-disabled={!can || undefined}>
                <button
                  type="button"
                  className="row-play"
                  disabled={!can}
                  aria-label={`${isCurrent && st.playing ? "Pause" : "Audition"} ${trackTitle(t)}, ${singerLabel.get(t.singer_id) ?? t.singer_id}`}
                  onClick={() => audition(t)}
                >
                  {isCurrent && st.loading ? <span className="spinner" aria-hidden="true" /> : isCurrent && st.playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />}
                </button>
                <button type="button" className="row-main" disabled={!can} onClick={() => select(t)} aria-describedby={can ? undefined : "vault-full-only"}>
                  <span className="row-title">
                    <strong>{trackTitle(t)}</strong>
                    <em>{trackSubtitle(t)}</em>
                  </span>
                  <span className="row-meta">
                    <span className="tag" data-voice={t.voice_type}>{singerLabel.get(t.singer_id) ?? t.singer_id}</span>
                    <span className="tag cat">{categoryLabel(t.category)}</span>
                    {t.min_midi != null && t.max_midi != null && <span className="tag mono">{t.min_midi === t.max_midi ? noteName(t.min_midi) : `${noteName(t.min_midi)}–${noteName(t.max_midi)}`}</span>}
                    {t.note_count > 0 && t.has_annotations && <span className="tag mono">{t.note_count} notes</span>}
                    <span className="tag mono dur">{fmtTime(t.duration_s)}</span>
                  </span>
                </button>
              </div>
            );
          }}
        />
        <p id="vault-full-only" className="sr-only">Only available with the full studio corpus.</p>
      </section>
    </div>
  );
});

function Facet({ label, value, onChange, options }: { label: string; value: string; onChange: (v: string) => void; options: [string, string][] }) {
  return (
    <label className="field">
      <span>{label}</span>
      <select value={value} onChange={(e) => onChange(e.target.value)}>
        <option value="">All</option>
        {options.map(([v, text]) => <option key={v} value={v}>{text}</option>)}
      </select>
    </label>
  );
}

/** Fixed-height windowing: only ~30 of 3,613 rows are in the DOM at once. */
function VirtualList<T extends { id: string }>({ items, render }: { items: T[]; render: (item: T) => React.ReactNode }) {
  const scroller = useRef<HTMLDivElement>(null);
  const [view, setView] = useState({ top: 0, height: 600 });
  useEffect(() => {
    const el = scroller.current!;
    let frame = 0;
    const update = () => {
      frame = 0;
      setView({ top: el.scrollTop, height: el.clientHeight });
    };
    const onScroll = () => (frame ||= requestAnimationFrame(update));
    const observer = new ResizeObserver(onScroll);
    observer.observe(el);
    el.addEventListener("scroll", onScroll, { passive: true });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
      el.removeEventListener("scroll", onScroll);
    };
  }, []);
  useEffect(() => {
    scroller.current?.scrollTo({ top: 0 });
  }, [items]);
  const first = Math.max(0, Math.floor(view.top / ROW) - OVERSCAN);
  const last = Math.min(items.length, Math.ceil((view.top + view.height) / ROW) + OVERSCAN);
  return (
    <div ref={scroller} className="vlist" tabIndex={-1}>
      {items.length === 0 && <p className="empty">No recordings match these filters.</p>}
      <ul style={{ height: items.length * ROW }} aria-setsize={items.length}>
        {items.slice(first, last).map((item, i) => (
          <li key={item.id} style={{ transform: `translateY(${(first + i) * ROW}px)` }} aria-posinset={first + i + 1}>
            {render(item)}
          </li>
        ))}
      </ul>
    </div>
  );
}

function TimelineDeck({ engine, onSend }: { engine: Engine; onSend: Props["onSend"] }) {
  const deck = engine.preview;
  const st = useDeck(deck);
  const [snap, setSnap] = useState(true);
  const [inspect, setInspect] = useState("");
  const t = st.track;
  const singer = t ? engine.catalog?.singers.find((s) => s.id === t.singer_id) : undefined;
  const notes = deck.regions.filter((r) => r.t === "S").length;

  return (
    <section className="panel timeline-deck" aria-labelledby="timeline-title">
      <header className="panel-head">
        <div className="deck-title">
          <h2 id="timeline-title">Note-Timeline Deck</h2>
          {t ? (
            <p className="now">
              <strong>{trackTitle(t)}</strong> <em>{trackSubtitle(t)}</em> · {singer?.label ?? t.singer_id} · {categoryLabel(t.category)}
              {st.kind === "fallback" && <span className="tag warn">{st.aligned ? "fallback audio" : "preview clip · timeline hidden"}</span>}
            </p>
          ) : (
            <p className="now dim">Audition any of the recordings below</p>
          )}
        </div>
        <div className="toolbar">
          <button type="button" className="btn primary" disabled={!deck.buffer} onClick={() => deck.toggle()}>
            {st.playing ? <Pause size={15} aria-hidden="true" /> : <Play size={15} aria-hidden="true" />} {st.playing ? "Pause" : "Play"}
          </button>
          <button type="button" className="btn" disabled={!deck.buffer} onClick={() => { deck.stop(); deck.seek(st.loop ? st.a : 0); }}>
            <Square size={14} aria-hidden="true" /> Stop
          </button>
          <Toggle pressed={st.loop} onChange={(on) => deck.setLoopOn(on)}><Repeat size={14} aria-hidden="true" /> A/B loop</Toggle>
          <Toggle pressed={snap} onChange={setSnap}><Magnet size={14} aria-hidden="true" /> Snap to notes</Toggle>
        </div>
      </header>
      <Timeline deck={deck} snap={snap} onInspect={setInspect} label={t ? `Timeline of ${trackTitle(t)}` : "Empty timeline"} />
      <p className="inspector" aria-live="polite">
        {inspect ||
          (t
            ? `${notes ? `${notes} annotated notes · click to audition · Shift-click loops a note · Shift-drag draws a loop` : st.aligned ? "No note annotations for this recording" : "Preview clip: notes refer to the full recording"} · A ${st.a.toFixed(2)} s · B ${st.b.toFixed(2)} s`
            : "Notes are drawn at their F0 height and coloured by pitch class; the wiggle shows vibrato depth.")}
      </p>
      <div className="deck-controls">
        <Slider label="Transpose" min={-12} max={12} step={1} value={st.transpose} format={(v) => `${v > 0 ? "+" : ""}${v} st`} onChange={(v) => deck.setTranspose(v)} />
        <Slider label="Speed" min={0.5} max={1.5} step={0.01} value={st.speed} format={(v) => `${v.toFixed(2)}×`} onChange={(v) => deck.setSpeed(v)} />
        <Slider label="Formant ring" min={-12} max={12} step={0.5} value={st.formant} format={(v) => `${v > 0 ? "+" : ""}${v} dB`} onChange={(v) => deck.setFormant(v)} />
        <Slider label="Tilt" min={-1} max={1} step={0.01} value={st.tilt} format={(v) => (Math.abs(v) < 0.02 ? "flat" : v < 0 ? `dark ${Math.round(-v * 100)}` : `bright ${Math.round(v * 100)}`)} onChange={(v) => deck.setTilt(v)} />
        <Slider label="La Scala send" min={0} max={1} step={0.01} value={st.send} format={(v) => `${Math.round(v * 100)}%`} onChange={(v) => deck.setSend(v)} />
        <Toggle pressed={st.pitchLock} onChange={(v) => deck.setPitchLock(v)}><Lock size={13} aria-hidden="true" /> Pitch lock</Toggle>
      </div>
      <div className="send-row" role="group" aria-label="Send this recording to">
        <span className="send-label">Send to</span>
        {engine.decks.map((_, i) => (
          <button key={i} type="button" className="btn small" disabled={!t || !deck.buffer} onClick={() => t && onSend({ kind: "deck", index: i }, t)}>
            <Grid2x2 size={12} aria-hidden="true" /> Deck {i + 1}
          </button>
        ))}
        <button type="button" className="btn small" disabled={!t || !deck.buffer} onClick={() => t && onSend({ kind: "slicer" }, t)}>
          <Scissors size={12} aria-hidden="true" /> Slicer
        </button>
        <button type="button" className="btn small" disabled={!t || !deck.buffer} onClick={() => t && onSend({ kind: "cloud" }, t)}>
          <Cloud size={12} aria-hidden="true" /> Diva Cloud
        </button>
      </div>
    </section>
  );
}
