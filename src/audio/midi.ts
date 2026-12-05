import { Emitter } from "./emitter";

export type MidiStatus =
  | { state: "idle" | "unsupported" | "denied" }
  | { state: "ready"; inputs: string[] };

export type MidiEvent =
  | { type: "on"; note: number; velocity: number; channel: number }
  | { type: "off"; note: number; channel: number }
  | { type: "bend"; semitones: number }
  | { type: "axis"; axis: "x" | "y"; value: number }
  | { type: "sustain"; down: boolean }
  | { type: "panic" };

const BEND_RANGE = 2;

export class MidiManager {
  readonly status = new Emitter<MidiStatus>();
  readonly events = new Emitter<MidiEvent>();
  current: MidiStatus = { state: "idle" };
  private requested = false;

  async connect() {
    if (this.requested) return;
    if (!navigator.requestMIDIAccess) return this.publish({ state: "unsupported" });
    this.requested = true;
    try {
      const access = await navigator.requestMIDIAccess();
      const bind = () => {
        const inputs = [...access.inputs.values()].filter((i) => i.state === "connected");
        inputs.forEach((i) => (i.onmidimessage = (e) => e.data && this.handle(e.data)));
        this.publish({ state: "ready", inputs: inputs.map((i) => i.name ?? "MIDI input") });
      };
      access.onstatechange = () => {
        this.events.emit({ type: "panic" });
        bind();
      };
      bind();
    } catch {
      this.requested = false;
      this.publish({ state: "denied" });
    }
  }

  private publish(status: MidiStatus) {
    this.current = status;
    this.status.emit(status);
  }

  private handle([status, a = 0, b = 0]: Uint8Array) {
    const kind = status & 0xf0;
    const channel = status & 0x0f;
    if (kind === 0x90 && b > 0) this.events.emit({ type: "on", note: a, velocity: b / 127, channel });
    else if (kind === 0x80 || kind === 0x90) this.events.emit({ type: "off", note: a, channel });
    else if (kind === 0xe0) this.events.emit({ type: "bend", semitones: ((((b << 7) | a) - 8192) / 8192) * BEND_RANGE });
    else if (kind === 0xb0) {
      if (a === 1) this.events.emit({ type: "axis", axis: "y", value: b / 127 });
      else if (a === 74) this.events.emit({ type: "axis", axis: "x", value: b / 127 });
      else if (a === 64) this.events.emit({ type: "sustain", down: b >= 64 });
      else if (a === 120 || a === 123) this.events.emit({ type: "panic" });
    }
  }
}
