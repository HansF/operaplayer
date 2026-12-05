"""Extract VocalSet 1.1 and build its streaming catalog. Uses only the standard library."""
from collections import Counter, defaultdict
from contextlib import contextmanager
import csv
from datetime import datetime, timezone
import fcntl
import io
import json
import math
import os
from pathlib import Path
import re
import shutil
from statistics import mean, median
import tempfile
import wave
from zipfile import ZipFile

ROOT = Path(__file__).resolve().parents[1]
EXTENDED = "Annotated VocalSet/extended 1/"
CATEGORIES = {"arpeggios", "excerpts", "long_tones", "scales"}
SONGS = {"caro": "Caro Mio Ben", "dona": "Dona Nobis Pacem", "row": "Row, Row, Row Your Boat"}
TECHNIQUES = {"messa": "messa_di_voce", "vibrado": "vibrato"}
VOWELS = list("aeiou")
TYPES = {"sound": "S", "rest": "R", "transition": "T"}


def require(ok, message):
    if not ok:
        raise ValueError(message)


def stem(name):
    name = Path(name.strip()).name.casefold()
    name = re.sub(r"\.(wav|csv|mp3)$", "", name)
    return re.sub(r"[^a-z0-9]+", "_", name).strip("_")


def join_key(name):
    # A directory of male8 WAVs spells 'slow' as 'sow' in the basename.
    return stem(name).replace("_sow_forte_", "_slow_forte_")


@contextmanager
def atomic_file(path):
    path.parent.mkdir(parents=True, exist_ok=True)
    with tempfile.NamedTemporaryFile(dir=path.parent, prefix=path.name + ".", suffix=".tmp",
                                     delete=False) as handle:
        temp = Path(handle.name)
        try:
            yield handle
            handle.flush()
            os.fsync(handle.fileno())
            os.fchmod(handle.fileno(), 0o644)
            handle.close()
            os.replace(temp, path)
        finally:
            temp.unlink(missing_ok=True)


def write_json(path, obj):
    with atomic_file(path) as output:
        output.write(json.dumps(obj, ensure_ascii=False, allow_nan=False,
                                separators=(",", ":")).encode("utf-8"))


def profiles(archive):
    readme, = [p for p in archive.namelist() if Path(p).name == "readme-anon.txt"
               and "__MACOSX" not in p]
    singers = {}
    for letter, index, voice in re.findall(r"(?m)^([fm])(\d+)\s*-\s*([a-z-]+)",
                                            archive.read(readme).decode().lower()):
        gender = {"f": "female", "m": "male"}[letter]
        sid = gender + index
        voice = voice.title()
        singers[sid] = dict(id=sid, short_id=letter+index, gender=gender, voice_type=voice,
                            label=f"{gender.title()} {index} · {voice}")
    require(len(singers) == 20, "expected 20 source singer profiles")
    return singers


def wav_info(path):
    with wave.open(str(path)) as wav:
        rate = wav.getframerate()
        return dict(duration_s=wav.getnframes()/rate, sample_rate=rate, bytes=path.stat().st_size)


def extract(archive, entry, dest):
    if dest.is_file() and dest.stat().st_size == entry.file_size:
        return False
    with archive.open(entry) as source, atomic_file(dest) as out:
        shutil.copyfileobj(source, out, length=1024**2)
        require(out.tell() == entry.file_size, f"incomplete extraction: {entry.filename}")
    return True


def fallbacks(manifest):
    urls = {}
    # An excerpt is a longer preview when a WAV also supplied isolated notes.
    for row in [*manifest["excerpts"], *manifest["notes"]]:
        urls.setdefault((row["singer_id"], stem(row["source_file"])), row["url"])
    return urls


def load_tracks(archive, directory, singers, urls):
    entries = [e for e in archive.infolist() if e.filename.lower().endswith(".wav")
               and "__MACOSX" not in Path(e.filename).parts]
    require(len(entries) == 3613, "expected 3,613 VocalSet WAVs")
    stems = Counter(stem(e.filename) for e in entries)
    tracks = []
    written = 0
    for entry in sorted(entries, key=lambda e: e.filename):
        rel = entry.filename
        root, sid, category, technique, filename = rel.split("/")
        require(root == "FULL" and sid in singers and category in CATEGORIES
                and technique not in (".", "..", ""), f"invalid WAV path {rel}")
        path = directory / rel
        written += extract(archive, entry, path)
        metadata = wav_info(path)
        key = stem(filename)
        ident = key
        short = singers[sid]["short_id"]
        if stems[key] > 1 and not key.startswith(short+"_"):
            ident = short + "_" + key
        song = next((title for token, title in SONGS.items() if token in key.split("_")), None)
        vowel = re.search(r"_([aeiou])(?:_\d+)?$", key)
        tracks.append(dict(id=ident, singer_id=sid, voice_type=singers[sid]["voice_type"],
                           category=category, technique=TECHNIQUES.get(technique, technique),
                           vowel=vowel[1] if vowel else None, song=song, rel_path=rel,
                           full_url="/full-samples/"+rel, fallback_url=urls.get((sid,key)), **metadata))
    require(len({t["id"] for t in tracks}) == len(entries), "duplicate catalog id")
    return tracks, written


def csv_rows(handle):
    return csv.DictReader(handle, skipinitialspace=True)


def num(value):
    if not value or not value.strip():
        return None
    result = float(value)
    require(math.isfinite(result), f"nonfinite annotation value {value}")
    return result


def region(row):
    kind = TYPES[row["Type"].strip().lower()]
    gt = num(row["Ground Truth MIDI code"])
    midi = gt if gt and gt > 0 else num(row["Estimated MIDI code"])
    start, end = float(row["Start time"]), float(row["End time"])
    require(0 <= start <= end and math.isfinite(end), "invalid annotation interval")
    return dict(s=start, e=end, t=kind, m=round(midi, 2) if midi and midi > 0 else None,
                f0=0 if kind == "R" else round(float(row["Median F0"]), 2),
                std=round(float(row["Standard deviation F0"]), 2),
                n=row["Ground truth Note name"].strip() or None, l=row["Lyric"].strip() or None)


def timelines(archive):
    groups, durations = defaultdict(list), {}
    with archive.open(EXTENDED+"all files.csv") as data, io.TextIOWrapper(data, "utf-8-sig") as text:
        for row in csv_rows(text):
            key = join_key(row["File Name"])
            groups[key].append(region(row))
            durations[key] = float(row["Total Duration"])
    supplemented = 0
    # The header-bearing individual files contain both duration and the full event table.
    # Their companion headerless files contain identical events.
    for path in archive.namelist():
        if not path.startswith(EXTENDED+"with file header/") or not path.endswith(".csv"):
            continue
        key = join_key(path)
        if key in groups:
            continue
        lines = archive.read(path).decode("utf-8-sig").splitlines()
        durations[key] = float(lines[7].split(",")[0])
        header = next(i for i, line in enumerate(lines) if line.startswith("Sequence,"))
        groups[key] = [region(row) for row in csv_rows(lines[header:])]
        supplemented += 1
    individual = {join_key(p) for p in archive.namelist() if "/without file header/" in p
                  and p.endswith(".csv")}
    require(individual <= groups.keys(), f"unaccounted individual CSVs: {individual-groups.keys()}")
    return groups, durations, supplemented


def summary(events):
    sounds = [r for r in events if r["t"] == "S"]
    midi = [r["m"] for r in sounds if r["m"] is not None]
    hz = [r["f0"] for r in sounds if r["f0"] > 0]
    return dict(has_annotations=bool(events), note_count=len(sounds), min_midi=min(midi, default=None),
                max_midi=max(midi, default=None), median_f0=round(median(hz), 2) if hz else None,
                mean_std_f0=round(mean(r["std"] for r in sounds), 2) if sounds else None)


def align(tracks, groups, durations, singers):
    by_key = defaultdict(list)
    shards = {sid: {} for sid in singers}
    corrected = 0
    for track in tracks:
        by_key[join_key(track["rel_path"])].append(track)
        track.update(summary([]))
    for key, events in groups.items():
        matches = []
        for track in by_key[key]:
            # Some exported CSV timelines use a half-rate clock. Hz remains in real units.
            for scale in (1, .5, 2):
                if abs(track["duration_s"] - durations[key]*scale) <= .06:
                    matches.append((track, scale))
        require(len(matches) == 1, f"{key}: expected one duration-compatible WAV, found {len(matches)}")
        track, scale = matches[0]
        corrected += scale != 1
        limit = math.floor(track["duration_s"]*10000)/10000
        for r in events:
            for field in ("s", "e"):
                require(r[field]*scale <= track["duration_s"] + .06, f"{key}: region beyond WAV")
                r[field] = min(limit, round(r[field]*scale, 4))
        events.sort(key=lambda r: (r["s"], r["e"]))
        shards[track["singer_id"]][track["id"]] = events
        track.update(summary(events))
    return shards, corrected


def aggregate(tracks, singers):
    for singer in singers.values():
        rows = [t for t in tracks if t["singer_id"] == singer["id"]]
        lows = [t["min_midi"] for t in rows if t["min_midi"] is not None]
        highs = [t["max_midi"] for t in rows if t["max_midi"] is not None]
        singer.update(track_count=len(rows), total_duration_s=math.fsum(t["duration_s"] for t in rows),
                      range_midi=[min(lows), max(highs)] if lows else None)
    return dict(version="1.1.0", generated_at=datetime.now(timezone.utc).isoformat(),
                total_tracks=len(tracks), total_duration_s=math.fsum(t["duration_s"] for t in tracks),
                total_wav_bytes=sum(t["bytes"] for t in tracks), singers=list(singers.values()),
                categories=sorted({t["category"] for t in tracks}),
                techniques=sorted({t["technique"] for t in tracks}), vowels=VOWELS,
                songs=list(SONGS.values()), tracks=tracks)


def verify(catalog, shards, full_dir, public, urls):
    tracks = catalog["tracks"]
    singers = {s["id"]: s for s in catalog["singers"]}
    require(len(tracks) == catalog["total_tracks"] == len({t["id"] for t in tracks}) == 3613,
            "incorrect track count")
    require(len(singers) == len(catalog["singers"]) == 20 and singers.keys() == shards.keys(),
            "incorrect singer list")
    require(len({t["rel_path"] for t in tracks}) == len(tracks), "duplicate relative path")
    require(set(catalog["categories"]) == CATEGORIES and catalog["vowels"] == VOWELS
            and set(catalog["songs"]) == set(SONGS.values())
            and set(catalog["techniques"]) == {t["technique"] for t in tracks}, "incorrect axes")
    for t in tracks:
        sid, ident, rel = t["singer_id"], t["id"], t["rel_path"]
        require(set(t) == set("id singer_id voice_type category technique vowel song rel_path full_url "
                "fallback_url duration_s sample_rate bytes has_annotations note_count min_midi max_midi "
                "median_f0 mean_std_f0".split()), f"{ident}: track schema")
        require(t["voice_type"] == singers[sid]["voice_type"] and t["full_url"] == "/full-samples/"+rel
                and rel.startswith(f"FULL/{sid}/{t['category']}/") and t["category"] in CATEGORIES
                and t["vowel"] in [None, *VOWELS] and t["song"] in [None, *SONGS.values()],
                f"{ident}: track metadata")
        require(all(t[k] == v for k,v in wav_info(full_dir/rel).items()), f"{ident}: WAV header mismatch")
        url = t["fallback_url"]
        require(url == urls.get((sid, stem(rel))) and
                (url is None or (url.startswith("/samples/") and (public/url[1:]).is_file())),
                f"{ident}: incorrect fallback")
        events = shards[sid].get(ident, [])
        previous = -1
        for r in events:
            require(set(r) == {"s","e","t","m","f0","std","n","l"} and r["t"] in TYPES.values()
                    and previous <= r["s"] <= r["e"] <= t["duration_s"]
                    and r["f0"] >= 0 and r["std"] >= 0 and (r["t"] != "R" or r["f0"] == 0)
                    and (r["m"] is None or r["m"] > 0)
                    and all(r[k] is None or isinstance(r[k], str) for k in ("n", "l")),
                    f"{ident}: invalid annotation region {r}")
            previous = r["s"]
        require(all(t[k] == v for k,v in summary(events).items()), f"{ident}: annotation summary")
    for sid, singer in singers.items():
        subset = [t for t in tracks if t["singer_id"] == sid]
        require(shards[sid].keys() == {t["id"] for t in subset if t["has_annotations"]}
                and singer["track_count"] == len(subset)
                and singer["total_duration_s"] == math.fsum(t["duration_s"] for t in subset),
                f"{sid}: singer totals or shard mismatch")
    require(catalog["total_wav_bytes"] == sum(t["bytes"] for t in tracks)
            and catalog["total_duration_s"] == math.fsum(t["duration_s"] for t in tracks), "incorrect totals")


def build():
    raw, full_dir, public = ROOT/"data/raw", ROOT/"data/full_samples", ROOT/"public"
    output = public/"data"
    urls = fallbacks(json.loads((output/"samples_manifest.json").read_text()))
    with ZipFile(raw/"vocalset11.zip") as audio:
        singers = profiles(audio)
        tracks, written = load_tracks(audio, full_dir, singers, urls)
    with ZipFile(raw/"annotated_vocalset.zip") as annotations:
        groups, durations, supplemented = timelines(annotations)
    shards, corrected = align(tracks, groups, durations, singers)
    catalog = aggregate(tracks, singers)
    verify(catalog, shards, full_dir, public, urls)
    for sid, shard in shards.items():
        write_json(output/"annotations"/(sid+".json"), shard)
    path = output/"full_catalog.json"
    write_json(path, catalog)
    stored = {sid: json.loads((output/"annotations"/(sid+".json")).read_bytes()) for sid in singers}
    verify(json.loads(path.read_bytes()), stored, full_dir, public, urls)
    sizes = [(output/"annotations"/(sid+".json")).stat().st_size for sid in singers]
    print(f"Verified {len(tracks):,} WAVs ({written:,} extracted, {len(tracks)-written:,} reused), "
          f"{catalog['total_duration_s']/3600:.3f} hours, {catalog['total_wav_bytes']/1e9:.3f} GB.")
    print(f"{len(groups):,} annotated recordings, {sum(map(len,groups.values())):,} regions, "
          f"{corrected} time axes corrected, {supplemented} additional individual CSVs. "
          f"{sum(t['fallback_url'] is not None for t in tracks)} MP3 previews.")
    print(f"Catalog: {path.stat().st_size:,} bytes. {len(sizes)} shards: {sum(sizes):,} bytes "
          f"({min(sizes):,}–{max(sizes):,} bytes each).")


if __name__ == "__main__":
    # Serialize concurrent builds without adding a lock file to the catalog outputs.
    directory = ROOT/"data/full_samples"
    directory.mkdir(parents=True, exist_ok=True)
    fd = os.open(directory, os.O_RDONLY)
    try:
        fcntl.flock(fd, fcntl.LOCK_EX)
        build()
    finally:
        os.close(fd)
