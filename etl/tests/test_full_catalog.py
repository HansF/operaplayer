import io
from pathlib import Path
import tempfile
import unittest
from zipfile import ZipFile

from etl import build_full_catalog as catalog


class FullCatalogTests(unittest.TestCase):
    def test_alignment_chooses_recording_by_clock_and_duration(self):
        tracks = [dict(id=sid, singer_id=sid, rel_path=f"FULL/{sid}/excerpts/vibrato/m9_caro_vibrato.wav",
                       duration_s=duration) for sid, duration in (("male8", 47.33), ("male9", 42.76))]
        events = [dict(s=40, e=60, t="S", f0=330, m=64, std=7, n="E4", l="a"),
                  dict(s=0, e=20, t="R", f0=0, m=None, std=0, n=None, l=None)]
        key = "m9_caro_vibrato"
        shards, corrected = catalog.align(tracks, {key: events}, {key: 94.66}, ["male8", "male9"])
        self.assertEqual(corrected, 1)
        self.assertEqual(shards["male8"]["male8"][1]["s"], 20)
        self.assertEqual(shards["male8"]["male8"][1]["f0"], 330)
        self.assertEqual(tracks[0]["note_count"], 1)
        self.assertFalse(tracks[1]["has_annotations"])

    def test_individual_csv_supplements_aggregate(self):
        header = ("Start time, End time, Type, Ground Truth MIDI code, Estimated MIDI code, Median F0, "
                  "Standard deviation F0, Ground truth Note name, Lyric")
        with ZipFile(io.BytesIO(), "w") as archive:
            archive.writestr(catalog.EXTENDED+"all files.csv", "File Name, Total Duration,"+header+"\n"
                             "first,1,0,1,Sound,69,68.9,440,2,A4,a\n")
            csv = "Sequence,"+header+"\n1,0,1,Sound,0,60.123,270,1.235,,e\n"
            archive.writestr(catalog.EXTENDED+"with file header/straight/second.csv", "\n"*7+"1\n"+csv)
            archive.writestr(catalog.EXTENDED+"without file header/straight/second.csv", csv)
            groups, durations, added = catalog.timelines(archive)
        self.assertEqual(added, 1)
        self.assertEqual(durations, {"first": 1, "second": 1})
        self.assertEqual(groups["first"][0]["m"], 69)
        self.assertEqual(groups["second"][0]["m"], 60.12)

    def test_atomic_output_and_idempotent_extraction(self):
        with tempfile.TemporaryDirectory() as folder, ZipFile(io.BytesIO(), "w") as archive:
            path = Path(folder)/"file.wav"
            archive.writestr("source", b"full data")
            entry = archive.getinfo("source")
            self.assertTrue(catalog.extract(archive, entry, path))
            before = path.stat()
            self.assertFalse(catalog.extract(archive, entry, path))
            self.assertEqual(before.st_mtime_ns, path.stat().st_mtime_ns)
            path.write_bytes(b"partial")
            self.assertTrue(catalog.extract(archive, entry, path))
            with self.assertRaises(RuntimeError), catalog.atomic_file(path) as output:
                output.write(b"incomplete")
                raise RuntimeError("interrupted")
            self.assertEqual(path.read_bytes(), b"full data")
            self.assertEqual(list(path.parent.glob("*.tmp")), [])


if __name__ == "__main__":
    unittest.main()
