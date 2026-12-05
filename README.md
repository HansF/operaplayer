# operaplayer

A browser vocal instrument built on VocalSet: a vowel/technique morphing sampler, a 16-step
operatic syllable sequencer and a granular "Diva Cloud" pad. React, Vite, TypeScript and Tone.js.

**Play it:** https://hansf.github.io/operaplayer/

## Run locally

```bash
pnpm install
pnpm dev      # http://localhost:5391
pnpm build
```

The curated sample bank is committed under `public/`. `etl/` rebuilds it from the two source
archives placed in `data/raw/` (not committed). See `CONTRACT.md` for the bank format.

## Audio credits

The samples in `public/samples/` are derived from these datasets, both licensed under
[CC BY 4.0](https://creativecommons.org/licenses/by/4.0/):

- Julia Wilkins, Prem Seetharaman, Alison Wahl and Bryan Pardo, *VocalSet: A Singing Voice
  Dataset* (version 1.1), https://zenodo.org/records/1203819
- Behnam Faghih and Joseph Timoney, *Annotated-VocalSet: A Singing Voice Dataset*,
  https://zenodo.org/records/7061507

Changes made: selected recordings were trimmed to single notes and short excerpts, mixed to mono,
peak-normalised, faded and encoded as MP3. The authors do not endorse this project.
