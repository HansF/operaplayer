import { useEffect, useRef, useState, useSyncExternalStore } from "react";
import type { Deck, DeckState } from "../audio/Deck";
import type { Emitter } from "../audio/emitter";

/** Animation loop for a DPR-aware canvas; skips frames while the canvas is hidden. */
export function useCanvasLoop(draw: (ctx: CanvasRenderingContext2D, width: number, height: number) => void) {
  const ref = useRef<HTMLCanvasElement>(null);
  const drawRef = useRef(draw);
  drawRef.current = draw;
  useEffect(() => {
    const canvas = ref.current!;
    const ctx = canvas.getContext("2d")!;
    let width = 0;
    let height = 0;
    const observer = new ResizeObserver(([entry]) => {
      const dpr = window.devicePixelRatio || 1;
      width = entry.contentRect.width;
      height = entry.contentRect.height;
      canvas.width = Math.round(width * dpr);
      canvas.height = Math.round(height * dpr);
      ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
    });
    observer.observe(canvas);
    let frame = requestAnimationFrame(function loop() {
      if (width > 0 && height > 0) drawRef.current(ctx, width, height);
      frame = requestAnimationFrame(loop);
    });
    return () => {
      cancelAnimationFrame(frame);
      observer.disconnect();
    };
  }, []);
  return ref;
}


/** Re-renders on every deck state change. */
export function useDeck(deck: Deck): DeckState {
  return useSyncExternalStore(deck.subscribe, deck.getState);
}

/** Latest value published by an emitter, starting from `initial`. */
export function useEmitter<T>(emitter: Emitter<T>, initial: T): T {
  const [value, setValue] = useState(initial);
  useEffect(() => emitter.on(setValue), [emitter]);
  return value;
}

/** Bumps a counter whenever a void emitter fires. */
export function useTick(emitter: Emitter<void>) {
  const [tick, setTick] = useState(0);
  useEffect(() => emitter.on(() => setTick((t) => t + 1)), [emitter]);
  return tick;
}
