"""Audit the manifest and probe every referenced MP3. Run with the project venv."""
import argparse
from collections import Counter, defaultdict
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timedelta
import json
import math
from pathlib import Path, PurePosixPath
import subprocess

PUBLIC = Path(__file__).resolve().parents[1] / "public"
VOWELS = list("aeiou")
CORE = ["breathy", "straight", "vibrato", "belt", "trill"]
VOICES = ["Soprano", "Mezzo-Soprano", "Alto", "Tenor", "Baritone", "Bass"]


def require(condition, message):
    if not condition:
        raise ValueError(message)


def number(value):
    return type(value) in (float, int) and math.isfinite(value)


def probe(job):
    path, duration = job
    output = subprocess.check_output([
        "ffprobe", "-v", "error", "-show_entries",
        "stream=codec_name,channels,sample_rate,bit_rate,duration", "-of", "json", str(path)
    ])
    streams = json.loads(output)["streams"]
    require(len(streams) == 1, f"{path}: expected one stream")
    s = streams[0]
    require((s["codec_name"], s["channels"], int(s["sample_rate"]), int(s["bit_rate"]))
            == ("mp3", 1, 44100, 192000), f"{path}: incorrect audio format")
    require(abs(float(s["duration"]) - duration) < 0.06, f"{path}: duration mismatch")
    return path.stat().st_size


def verify(public=PUBLIC):
    bank = json.loads((public / "data/samples_manifest.json").read_text(encoding="utf-8"))
    require(type(bank["is_seed"]) is bool and isinstance(bank["version"], str) and bank["version"],
            "invalid manifest header")
    require(datetime.fromisoformat(bank["generated_at"]).utcoffset() == timedelta(0), "expected UTC")
    require(bank["vowels"] == VOWELS and bank["techniques"] == CORE, "invalid sampler axes")
    singers = {s["id"]: s for s in bank["singers"]}
    require(singers and len(singers) == len(bank["singers"]), "missing or duplicate singer")
    for s in singers.values():
        require(s["gender"] in ("male", "female") and s["voice_type"] in VOICES
                and s["label"] and len(s["range_midi"]) == 2 and all(map(number, s["range_midi"])),
                f"invalid singer {s['id']}")
    ids, urls, techniques = set(), set(), set()
    counts, cells = Counter(), defaultdict(list)
    jobs = []
    for group in ("notes", "excerpts"):
        require(bank[group], f"empty {group}")
        for row in bank[group]:
            ident, url = row["id"], row["url"]
            require(ident and ident not in ids and url not in urls, f"duplicate id or URL {ident}")
            ids.add(ident)
            urls.add(url)
            name = PurePosixPath(url).name
            require(url == f"/samples/{group}/{name}" and name.endswith(".mp3")
                    and not any(c in name for c in "%?#\\"), f"invalid URL {url}")
            singer = singers[row["singer_id"]]
            require(singer["voice_type"] == row["voice_type"] and row["source_file"]
                    and row["technique"], f"{ident}: invalid metadata")
            hz, duration = row["median_f0"], row["duration_s"]
            require(number(hz) and hz > 0 and number(duration) and duration > 0, f"{ident}: F0/duration")
            techniques.add(row["technique"])
            if group == "notes":
                midi = row["midi_pitch"]
                require(number(midi) and math.isclose(hz, 440 * 2 ** ((midi-69)/12), rel_tol=1e-5),
                        f"{ident}: MIDI and F0 disagree")
                require(row["vowel"] in VOWELS and number(row["std_f0"]) and row["std_f0"] >= 0
                        and singer["range_midi"][0] <= midi <= singer["range_midi"][1],
                        f"{ident}: invalid note metadata")
                counts[singer["id"]] += 1
                cells[(singer["id"], row["technique"], row["vowel"])].append(midi)
                if not bank["is_seed"]:
                    require(0.6 <= duration <= 2.2, f"{ident}: note length")
            else:
                require(row["title"], f"{ident}: missing title")
                if not bank["is_seed"]:
                    require(6 <= duration <= 10, f"{ident}: excerpt length")
            jobs.append((public / url[1:], duration))
    require(all(counts[k] == s["sample_count"] for k, s in singers.items()), "incorrect sample count")
    listed = set(bank["all_techniques"])
    note_techniques = {k[1] for k in cells}
    require(note_techniques <= listed <= techniques, "incorrect all_techniques")
    if not bank["is_seed"]:
        require(6 <= len(singers) <= 8 and 8 <= len(bank["excerpts"]) <= 12, "invalid bank coverage")
        require(set(VOICES) == {s["voice_type"] for s in singers.values()}, "missing voice type")
        require(set(CORE) <= note_techniques and set(VOWELS) == {k[2] for k in cells}, "missing axis")
        require(all(len(p) <= 3 and all(b-a >= 2 for a, b in zip(sorted(p), sorted(p)[1:]))
                    for p in cells.values()), "crowded pitches")
    with ThreadPoolExecutor(max_workers=4) as pool:
        size = sum(pool.map(probe, jobs))
    require(size < 15_000_000 and bank["total_bank_mb"] == round(size / 1024**2, 3), "bank size mismatch")
    return len(jobs), size


if __name__ == "__main__":
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--public", type=Path, default=PUBLIC)
    count, size = verify(parser.parse_args().public)
    print(f"Verified {count} MP3s, {size:,} bytes")
