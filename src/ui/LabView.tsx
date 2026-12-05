import { memo, useState } from "react";
import { Cloud, Grid3x3, Piano, Scissors } from "lucide-react";
import type { Engine } from "../audio/engine";
import type { FullCatalog, FullTrackEntry } from "../types/catalog";
import type { SamplesManifest } from "../types/samples";
import { CloudView } from "./CloudView";
import { SamplerView } from "./SamplerView";
import { SequencerView } from "./SequencerView";
import { SlicerView } from "./SlicerView";
import { useTick } from "./hooks";

export const LAB_TABS = [
  { id: "slicer", label: "Note Slicer", icon: Scissors },
  { id: "matrix", label: "3D Vocal Matrix", icon: Piano },
  { id: "sequencer", label: "Syllable Sequencer", icon: Grid3x3 },
  { id: "cloud", label: "Diva Cloud", icon: Cloud },
] as const;
export type LabTab = (typeof LAB_TABS)[number]["id"];

interface Props {
  engine: Engine;
  catalog: FullCatalog;
  manifest: SamplesManifest;
  active: boolean;
  tab: LabTab;
  onTab: (tab: LabTab) => void;
  synthSend: number;
  onSynthSend: (v: number) => void;
  cloudSource: FullTrackEntry | null;
  onCloudSource: (t: FullTrackEntry) => void;
  onToast: (text: string) => void;
}

export const LabView = memo(function LabView({ engine, catalog, manifest, active, tab, onTab, synthSend, onSynthSend, cloudSource, onCloudSource, onToast }: Props) {
  // Engines mount the first time their tab is opened, then keep their state.
  const [opened, setOpened] = useState<Set<LabTab>>(() => new Set([tab]));
  if (!opened.has(tab)) setOpened(new Set([...opened, tab]));
  useTick(engine.bank.changed);
  const fullBank = engine.bank.fullSingers.size;

  return (
    <div className="lab">
      <nav className="lab-tabs" aria-label="Lab instruments">
        {LAB_TABS.map(({ id, label, icon: Icon }) => (
          <button key={id} type="button" className="tab" aria-current={tab === id ? "page" : undefined} onClick={() => onTab(id)}>
            <Icon size={15} aria-hidden="true" /> {label}
          </button>
        ))}
        <p className="readout lab-bank">
          {fullBank ? `Synth bank · ${fullBank} singers sliced from full recordings` : "Synth bank · fallback note samples"}
        </p>
      </nav>
      {opened.has("slicer") && (
        <div hidden={tab !== "slicer"}>
          <SlicerView engine={engine} catalog={catalog} active={active && tab === "slicer"} onToast={onToast} />
        </div>
      )}
      {opened.has("matrix") && (
        <div hidden={tab !== "matrix"}>
          <SamplerView engine={engine} manifest={manifest} active={active && tab === "matrix"} reverb={synthSend} onReverb={onSynthSend} />
        </div>
      )}
      {opened.has("sequencer") && (
        <div hidden={tab !== "sequencer"}>
          <SequencerView engine={engine} manifest={manifest} />
        </div>
      )}
      {opened.has("cloud") && (
        <div hidden={tab !== "cloud"}>
          <CloudView engine={engine} catalog={catalog} active={active && tab === "cloud"} source={cloudSource} onSource={onCloudSource} />
        </div>
      )}
    </div>
  );
});
