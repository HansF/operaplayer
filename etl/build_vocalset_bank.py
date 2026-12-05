"""Build the playable bank from the two local VocalSet releases."""
from collections import defaultdict
from concurrent.futures import ThreadPoolExecutor
from dataclasses import dataclass
from datetime import datetime, timezone
import fcntl
import hashlib
import io
import json
import math
import os
from pathlib import Path
import re
import subprocess
import tempfile
import time
import wave
from zipfile import ZipFile

import numpy as np
import pandas as pd
import soundfile as sf

if __package__:
    from .verify_bank import CORE, PUBLIC, VOICES, VOWELS, verify
else:
    from verify_bank import CORE, PUBLIC, VOICES, VOWELS, verify

ROOT = PUBLIC.parent
EXTRA = ["messa_di_voce", "vocal_fry", "trillo"]
SONGS = {"caro": "Caro Mio Ben", "dona": "Dona Nobis Pacem", "row": "Row Your Boat"}


@dataclass(frozen=True)
class Note:
    source: str
    start: float
    end: float
    hz: float
    std: float
    annotated_midi: float

    @property
    def midi(self):
        return 69 + 12 * math.log2(self.hz / 440)

    @property
    def length(self):
        return self.end - self.start


def annotations(data):
    frame = pd.read_csv(io.BytesIO(data), skipinitialspace=True, usecols=lambda c: c.strip() in {
        "Type", "Start time", "End time", "Duration", "Median F0", "STD", "Midi pitch",
        "Standard deviation F0", "Estimated MIDI code"}, index_col=False)
    frame.columns = [c.strip() for c in frame.columns]
    frame = frame.rename(columns={"Standard deviation F0": "STD", "Estimated MIDI code": "Midi pitch"})
    fields = ["Start time", "End time", "Duration", "Median F0", "STD", "Midi pitch"]
    values = frame.loc[frame["Type"].astype("string").str.strip().str.lower() == "sound", fields].apply(pd.to_numeric, errors="coerce")
    for start, end, duration, hz, std, midi in values.itertuples(index=False, name=None):
        if (all(map(math.isfinite, (start, end, duration, hz, std, midi))) and
                0 <= start < end and duration > 0.4 and hz > 0 and std >= 0):
            yield start, end, hz, std, midi


def choose_pitches(options):
    # Prefer stable, long annotations whose measured F0 agrees with the labeled note.
    ranked = sorted(options, key=lambda n: (
        abs(n.midi - n.annotated_midi) > 1, n.length < 1.35,
        n.std / n.hz, -n.length, n.source, n.start))
    chosen = []
    for _ in range(3):
        if not ranked:
            break
        if chosen:
            ranked.sort(key=lambda n: -min(12, min(abs(n.midi - c.midi) for c in chosen)))
        note = ranked[0]
        chosen.append(note)
        ranked = [n for n in ranked if abs(n.midi - note.midi) >= 2.5]
    return chosen


def trim(audio, rate, start, end, limit):
    lo = max(0, math.ceil(start * rate))
    hi = min(len(audio), math.floor(end * rate))
    length = min(hi - lo, round(limit * rate))
    lo += (hi - lo - length) // 2
    clip = audio[lo:lo + length]
    if length <= 0:
        raise ValueError("empty source interval")
    # Keep both cuts inside the annotation and close to a zero crossing.
    margin = min(round(rate * .008), length // 4)
    crossings = np.flatnonzero(np.signbit(clip[1:]) != np.signbit(clip[:-1])) + 1
    left = crossings[crossings <= margin]
    right = crossings[crossings >= length - margin]
    return clip[left[0] if left.size else 0:right[-1] if right.size else length]


def encode(path, audio, rate):
    peak = float(np.max(np.abs(audio)))
    if not math.isfinite(peak) or peak < 0.0001:
        raise ValueError(f"{path}: silent or invalid source")
    seconds = len(audio) / rate
    filters = (f"volume={10**(-1/20)/peak:.10f},afade=t=in:d=0.015,"
               f"afade=t=out:st={seconds-.015:.9f}:d=0.015")
    subprocess.run(["ffmpeg", "-nostdin", "-loglevel", "error", "-y", "-f", "f32le",
                    "-ac", "1", "-ar", str(rate), "-i", "pipe:0", "-af", filters,
                    "-ac", "1", "-ar", "44100", "-c:a", "libmp3lame", "-b:a", "192k",
                    str(path)], input=audio.astype("<f4").tobytes(), check=True)
    return seconds


def write_manifest(path, bank):
    tmp = path.with_suffix(".json.tmp")
    with tmp.open("w", encoding="utf-8") as handle:
        json.dump(bank, handle, indent=2, allow_nan=False)
        handle.write("\n")
        handle.flush()
        os.fsync(handle.fileno())
    os.replace(tmp, path)


def publish(stage, public):
    # Content-addressed filenames let old and new manifests coexist during a rebuild.
    verify(stage)
    bank = json.loads((stage / "data/samples_manifest.json").read_text())
    for row in bank["notes"] + bank["excerpts"]:
        rel = row["url"][1:]
        dest = public / rel
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest.exists():
            if dest.read_bytes() != (stage / rel).read_bytes():
                raise ValueError(f"content collision: {dest}")
        else:
            os.replace(stage / rel, dest)
    (public / "data").mkdir(exist_ok=True)
    write_manifest(public / "data/samples_manifest.json", bank)
    for group in ("notes", "excerpts"):
        for path in (public / "samples" / group).glob("seed_*.mp3"):
            path.unlink()


def wait_ready(raw, timeout=900):
    deadline = time.monotonic() + timeout
    while not (raw / ".vocalset_ready").is_file():
        remaining = deadline - time.monotonic()
        if remaining <= 0:
            raise TimeoutError("VocalSet readiness marker did not arrive within 15 minutes")
        time.sleep(min(10, remaining))


def singer_id(source):
    match = re.search(r"(?:^|/)(female|male)(\d+)(?:/|_)", source.lower())
    if not match:
        raise ValueError(f"unrecognized singer path: {source}")
    return "".join(match.groups())


def profiles(readme):
    result = {}
    for short, index, voice in re.findall(
            r"(?m)^([fm])(\d+)\s*-\s*([a-z-]+)", readme.lower()):
        gender = {"f": "female", "m": "male"}[short]
        result[gender + index] = voice.title()
    if len(result) != 20:
        raise ValueError(f"expected 20 source profiles, parsed {result}")
    return result


def technique_of(source):
    parts = source.lower().split("/")
    if "messa" in parts:
        return "messa_di_voce"
    if "vibrado" in parts:
        return "vibrato"
    for t in CORE + EXTRA:
        if t in parts:
            return t
    return None


def collect(wav, csv):
    waves = [p for p in wav.namelist() if p.lower().endswith(".wav") and "__MACOSX" not in p
             and not Path(p).name.startswith(".")]
    csvs = {Path(p).stem.lower(): p for p in csv.namelist()
            if "/extended 1/without file header/" in p and p.lower().endswith(".csv")}
    cells, songs, scales = defaultdict(list), defaultdict(list), {}
    # Some contours have doubled timestamps but correct frequencies. Compare each
    # recording to the annotation header before using it as a time coordinate.
    for source in sorted(waves):
        singer = singer_id(source)
        name = Path(source).stem.lower()
        song = next((key for key in SONGS if key in name), None)
        technique = technique_of(source)
        if not (song or technique or "/long_tones/" in source):
            continue
        if name in csvs:
            header = csvs[name].replace("/without file header/", "/with file header/")
            annotated_duration = float(csv.read(header).splitlines()[7].split(b",")[0])
            with wav.open(source) as handle, wave.open(handle) as recording:
                duration = recording.getnframes() / recording.getframerate()
            scale = min((.5, 1, 2), key=lambda x: abs(x * annotated_duration - duration))
            if abs(scale * annotated_duration - duration) > .06:
                continue
            scales[name] = scale
        if song and "spoken" not in source.lower() and "speak" not in source.lower():
            songs[song].append(source)
            continue
        vowel = re.search(r"_([aeiou])(?:_\d+)?$", name)
        if not (technique and vowel and name in csvs):
            continue
        for args in annotations(csv.read(csvs[name])):
            start, end, hz, std, midi = args
            note = Note(source, start * scale, end * scale, hz, std, midi)
            if note.length >= .68:
                cells[singer, technique, vowel[1]].append(note)
    return cells, songs, waves, scales


def select_singers(voices, cells):
    def score(s):
        return (sum((s,t,v) in cells for t in CORE for v in VOWELS),
                sum(min(3,len(cells.get((s,t,v), []))) for t in CORE for v in VOWELS))
    selected = [max((s for s in voices if voices[s] == voice), key=score) for voice in VOICES]
    extras = sorted((s for s in voices if s not in selected), key=score, reverse=True)
    return selected + extras[:2]


def estimate_hz(audio, rate):
    """Median voiced F0 using windowed normalized autocorrelation for song excerpts."""
    from scipy.signal import correlate, find_peaks, resample_poly
    signal = resample_poly(audio, 1, 4)
    sr = rate / 4
    estimates = []
    floor = np.max(np.abs(signal)) * .045
    for start in range(0, len(signal)-1024, 256):
        frame = signal[start:start+1024].astype(float)
        frame -= frame.mean()
        if np.sqrt(np.mean(frame**2)) < floor:
            continue
        corr = correlate(frame, frame, mode="full", method="fft")[1023:]
        energy = np.r_[0, np.cumsum(frame**2)]
        lags = np.arange(0, int(sr / 55) + 1)
        scores = corr[lags] / np.sqrt(np.maximum(1e-20, energy[1024-lags] * (energy[-1]-energy[lags])))
        peaks, _ = find_peaks(scores)
        peaks = peaks[(peaks >= sr/1200) & (scores[peaks] >= .75)]
        if len(peaks):
            lag = peaks[scores[peaks] >= .93 * max(scores[peaks])][0]
            estimates.append(sr / lag)
    if not estimates:
        raise ValueError("could not estimate voiced excerpt F0")
    return float(np.median(estimates))


def contour(archive, entry):
    frame = pd.read_csv(io.BytesIO(archive.read(entry)), skipinitialspace=True,
                        usecols=["Time (second)", "F0"])
    return frame.to_numpy(dtype=float).T


def sustained_window(times, hz, seconds=6.1):
    """Find a continuous note with a measurable 4–9 Hz vibrato."""
    if len(times) < 3:
        return None
    step = np.median(np.diff(times))
    length = round(seconds / step)
    best = None
    for i in range(0, len(hz)-length, max(1, round(.25/step))):
        window = hz[i:i+length]
        if np.any(~np.isfinite(window)) or np.any(window < 55):
            continue
        median = np.median(window)
        cents = 1200 * np.log2(window / median)
        if np.percentile(abs(cents), 98) > 125:
            continue
        power = np.abs(np.fft.rfft((cents - cents.mean()) * np.hanning(length)))**2
        freq = np.fft.rfftfreq(length, step)
        band = (freq >= 4) & (freq <= 9)
        fraction = power[band].sum() / max(power[1:].sum(), 1e-12)
        if fraction > .36 and np.std(cents) >= 9:
            candidate = (fraction, times[i], times[i+length], median)
            if best is None or candidate > best:
                best = candidate
    return best


def build(raw, stage):
    for subdir in ["data", "samples/notes", "samples/excerpts"]:
        (stage / subdir).mkdir(parents=True)
    with ZipFile(raw / "vocalset11.zip") as wav, ZipFile(raw / "annotated_vocalset.zip") as csv:
        readme = next(p for p in wav.namelist() if Path(p).name.lower() == "readme-anon.txt")
        original = profiles(wav.read(readme).decode("utf-8-sig", errors="replace"))
        # These are sampler ranges. Preserve the source's fach in the displayed label.
        voices = {s: {"Countertenor": "Alto", "Bass-Baritone": "Baritone"}.get(v, v)
                  for s, v in original.items()}
        cells, songs, waves, scales = collect(wav, csv)
        frames = {Path(p).stem.lower(): p for p in csv.namelist()
                  if "/raw 1/csv/" in p and p.endswith(".csv")}
        singers = select_singers(voices, cells)
        choices = {k: choose_pitches(opts) for k, opts in sorted(cells.items()) if k[0] in singers}
        jobs = []
        def add(group, source, start, end, limit, row):
            singer = singer_id(source)
            jobs.append((group, source, start, end, limit, dict(row, singer_id=singer,
                         voice_type=voices[singer], source_file=Path(source).name)))

        used = set()
        for song, title in SONGS.items():
            sources = [p for p in songs[song] if singer_id(p) in singers]
            for i in range(2):
                source = min(sources, key=lambda p: (singer_id(p) in used,
                             technique_of(p) != ("vibrato" if i == 0 else "straight"), p))
                sources = [p for p in sources if singer_id(p) != singer_id(source)]
                used.add(singer_id(source))
                add("excerpts", source, None, None, 8, dict(id=f"{song}_{i+1}", title=title,
                    technique=technique_of(source)))
        sustained = {}
        for source in waves:
            singer = singer_id(source)
            name = Path(source).stem.lower()
            if (singer not in singers or name not in frames or name not in scales or
                    not ("/long_tones/" in source or "/vibrato/" in source)):
                continue
            # A trill alternates notes. Limit searches to sustained phonation.
            if any(t in source for t in ("trill", "trillo", "inhaled")):
                continue
            times, hz = contour(csv, frames[name])
            times *= scales[name]
            if times[-1] < 6.2:
                continue
            for seconds in (6.1, 4.5, 3.0):
                window = sustained_window(times, hz, seconds)
                if window:
                    score, start, end, median = window
                    # Keep context around shorter sustained tones in the original exercise.
                    center = (start + end) / 2
                    left = max(0, min(times[-1] - 6.15, center - 3.075))
                    candidate = (seconds + score, left, left + 6.15, median)
                    if singer not in sustained or candidate > sustained[singer][0]:
                        sustained[singer] = candidate, source
                    break
        for singer, (window, source) in list(sorted(sustained.items(),
                key=lambda item: -item[1][0][0]))[:6]:
            _, start, end, hz = window
            add("excerpts", source, start, end, 8, dict(id=f"{singer}_vibrato_drone",
                title=f"{voices[singer]} sustained vibrato", technique="vibrato"))
        budget = 505 - sum(job[4] for job in jobs)  # About 12.5 MB including MP3 padding.
        for rank in range(3):
            for singer, t, v in sorted(choices, key=lambda k: (k[2], k[1], k[0])):
                options = choices[singer,t,v]
                if rank >= len(options):
                    continue
                n = options[rank]
                limit = min(1.65, n.length - .04)
                if rank and budget < limit:
                    continue
                add("notes", n.source, n.start+.02, n.end-.02, limit, dict(
                    id=f"{singer}_{t}_{v}_{rank+1}", technique=t, vowel=v, median_f0=n.hz,
                    std_f0=n.std, midi_pitch=n.midi))
                budget -= limit

        def render(job):
            group, source, start, end, limit, row = job
            audio, rate = sf.read(io.BytesIO(wav.read(source)), dtype="float32", always_2d=True)
            audio = audio.mean(axis=1)
            if start is None:
                # Take a continuous phrase near the beginning, after the leading silence.
                active = np.flatnonzero(abs(audio) > np.max(abs(audio)) * .04)
                start = min(active[0]/rate + .2, max(0, len(audio)/rate-limit))
                end = min(start + limit, len(audio)/rate)
            clip = trim(audio, rate, start, end, limit)
            if "median_f0" not in row:
                entry = frames.get(Path(source).stem.lower())
                pitched = []
                if entry and Path(source).stem.lower() in scales:
                    times, hz = contour(csv, entry)
                    times *= scales[Path(source).stem.lower()]
                    pitched = hz[(times >= start) & (times < end) & (hz > 0)]
                row["median_f0"] = float(np.median(pitched)) if len(pitched) else estimate_hz(clip, rate)
            path = stage / "samples" / group / (row["id"] + ".mp3")
            row["duration_s"] = encode(path, clip, rate)
            digest = hashlib.sha256(path.read_bytes()).hexdigest()[:16]
            path = path.rename(path.with_stem(f"{path.stem}_{digest}"))
            row["url"] = "/" + path.relative_to(stage).as_posix()
            return group, row

        with ThreadPoolExecutor(max_workers=4) as pool:
            rows = list(pool.map(render, jobs))
    notes = [r for g, r in rows if g == "notes"]
    excerpts = [r for g, r in rows if g == "excerpts"]
    profiles_out = []
    for singer in singers:
        pitches = [n["midi_pitch"] for n in notes if n["singer_id"] == singer]
        profiles_out.append(dict(id=singer, label=f"{original[singer]} ({singer})",
            gender="female" if singer.startswith("female") else "male", voice_type=voices[singer],
            range_midi=[math.floor(min(pitches)), math.ceil(max(pitches))], sample_count=len(pitches)))
    size = sum(p.stat().st_size for p in (stage/"samples").glob("*/*.mp3"))
    if not 8 <= size / 1024**2 <= 14:
        raise ValueError(f"curated bank outside target size: {size:,} bytes")
    bank = dict(version="1.1.0", generated_at=datetime.now(timezone.utc).isoformat(), is_seed=False,
                total_bank_mb=round(size/1024**2, 3), vowels=VOWELS, techniques=CORE,
                all_techniques=list(dict.fromkeys(CORE + [r["technique"] for _,r in rows])),
                singers=profiles_out, notes=notes, excerpts=excerpts)
    write_manifest(stage/"data/samples_manifest.json", bank)


def main():
    raw = ROOT / "data/raw"
    work = ROOT / "data/extracted"
    wait_ready(raw)
    work.mkdir(parents=True, exist_ok=True)
    with (work / ".bank.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX)
        with tempfile.TemporaryDirectory(dir=work) as folder:
            stage = Path(folder)
            build(raw, stage)
            publish(stage, PUBLIC)
        count, size = verify(PUBLIC)
        print(f"Published and verified {count} MP3s, {size:,} bytes")


if __name__ == "__main__":
    main()
