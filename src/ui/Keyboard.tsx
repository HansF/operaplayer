import { useEffect, useRef, useState } from "react";
import type { SamplerSynth } from "../audio/SamplerSynth";
import { noteName } from "../audio/music";

/** Physical key codes, one semitone apart from the octave's C. */
export const QWERTY = ["KeyA", "KeyW", "KeyS", "KeyE", "KeyD", "KeyF", "KeyT", "KeyG", "KeyY", "KeyH", "KeyU", "KeyJ", "KeyK"];
const BLACK = new Set([1, 3, 6, 8, 10]);

interface Props {
  sampler: SamplerSynth;
  /** MIDI note of the C that the "A" key plays */
  base: number;
  hold: boolean;
}

export function Keyboard({ sampler, base, hold }: Props) {
  const [active, setActive] = useState(new Set<number>());
  const pointers = useRef(new Map<number, number | null>());
  useEffect(() => sampler.activeNotes.on(setActive), [sampler]);

  const first = base - 12;
  const notes = Array.from({ length: 37 }, (_, i) => first + i);
  const whites = notes.filter((n) => !BLACK.has(n % 12)).length;

  const noteAt = (x: number, y: number) => {
    const midi = (document.elementFromPoint(x, y) as HTMLElement | null)?.closest<HTMLElement>("[data-midi]")?.dataset.midi;
    return midi ? Number(midi) : null;
  };

  const enter = (pointer: number, midi: number | null) => {
    const previous = pointers.current.get(pointer);
    if (previous === midi) return;
    pointers.current.set(pointer, midi);
    if (hold) {
      if (midi === null) return;
      if (active.has(midi)) sampler.noteOff(`latch:${midi}`);
      else sampler.noteOn(`latch:${midi}`, midi);
      return;
    }
    sampler.noteOff(`ptr:${pointer}:${previous}`);
    if (midi !== null) sampler.noteOn(`ptr:${pointer}:${midi}`, midi);
  };

  const lift = (pointer: number) => {
    if (!pointers.current.has(pointer)) return;
    if (!hold) sampler.noteOff(`ptr:${pointer}:${pointers.current.get(pointer)}`);
    pointers.current.delete(pointer);
  };

  useEffect(() => {
    // Turning hold off releases whatever was latched.
    if (!hold) return;
    return () => {
      for (let n = 0; n < 128; n++) sampler.noteOff(`latch:${n}`);
    };
  }, [hold, sampler]);

  let white = 0;
  return (
    <div
      className="ribbon"
      role="group"
      aria-label="Polyphonic ribbon keyboard"
      style={{ "--whites": whites } as React.CSSProperties}
      onPointerDown={(e) => {
        if (e.button !== 0) return;
        e.preventDefault();
        e.currentTarget.setPointerCapture(e.pointerId);
        enter(e.pointerId, noteAt(e.clientX, e.clientY));
      }}
      onPointerMove={(e) => pointers.current.has(e.pointerId) && enter(e.pointerId, noteAt(e.clientX, e.clientY))}
      onPointerUp={(e) => lift(e.pointerId)}
      onPointerCancel={(e) => lift(e.pointerId)}
      onLostPointerCapture={(e) => lift(e.pointerId)}
    >
      {notes.map((midi) => {
        const black = BLACK.has(midi % 12);
        const at = black ? white : white++;
        const key = QWERTY[midi - base]?.slice(3);
        return (
          <button
            key={midi}
            type="button"
            data-midi={midi}
            className={black ? "key black" : "key"}
            style={{ "--at": at } as React.CSSProperties}
            aria-label={noteName(midi)}
            aria-pressed={active.has(midi)}
            onKeyDown={(e) => {
              if ((e.key === " " || e.key === "Enter") && !e.repeat) {
                e.preventDefault();
                sampler.noteOn(`focus:${midi}`, midi);
              }
            }}
            onKeyUp={(e) => (e.key === " " || e.key === "Enter") && sampler.noteOff(`focus:${midi}`)}
            onBlur={() => sampler.noteOff(`focus:${midi}`)}
          >
            {key && <kbd>{key}</kbd>}
            {midi % 12 === 0 && <small>{noteName(midi)}</small>}
          </button>
        );
      })}
    </div>
  );
}
