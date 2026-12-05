import type { ReactNode } from "react";

interface SliderProps {
  label: string;
  value: number;
  min: number;
  max: number;
  step?: number;
  format?: (v: number) => string;
  vertical?: boolean;
  disabled?: boolean;
  onChange: (v: number) => void;
}

export function Slider({ label, value, min, max, step = 0.01, format = (v) => v.toFixed(2), vertical, disabled, onChange }: SliderProps) {
  return (
    <label className={vertical ? "slider slider-vertical" : "slider"}>
      <span className="slider-label">{label}</span>
      <input
        type="range"
        min={min}
        max={max}
        step={step}
        value={value}
        disabled={disabled}
        aria-valuetext={format(value)}
        style={{ "--fill": `${((value - min) / (max - min || 1)) * 100}%` } as React.CSSProperties}
        onChange={(e) => onChange(Number(e.target.value))}
      />
      <output>{format(value)}</output>
    </label>
  );
}

export function Toggle({ pressed, onChange, children, ...rest }: { pressed: boolean; onChange: (v: boolean) => void; children: ReactNode; title?: string; "aria-label"?: string }) {
  return (
    <button type="button" className="btn toggle" aria-pressed={pressed} onClick={() => onChange(!pressed)} {...rest}>
      <span className="led" aria-hidden="true" />
      {children}
    </button>
  );
}

export function Panel({ title, aside, className = "", children }: { title: string; aside?: ReactNode; className?: string; children: ReactNode }) {
  return (
    <section className={`panel ${className}`}>
      <header className="panel-head">
        <h2>{title}</h2>
        {aside}
      </header>
      {children}
    </section>
  );
}

export const pct = (v: number) => `${Math.round(v * 100)}%`;
export const secs = (v: number) => (v < 1 ? `${Math.round(v * 1000)} ms` : `${v.toFixed(2)} s`);
