import copy
import json
from pathlib import Path
import tempfile
import unittest
import io
from zipfile import ZipFile

import soundfile as sf

import numpy as np

from etl import build_vocalset_bank as build
from etl import verify_bank as audit


class BankTests(unittest.TestCase):
    def test_annotations(self):
        csv = b"Type,Start time,End time,Duration,Median F0,STD,Midi pitch\nsound,1,2,1,440,2,69\nrest,2,3,1,440,2,69\nsound,3,3.4,.4,440,2,69\nsound,3,4,1,nan,0,69\n"
        self.assertEqual(list(build.annotations(csv)), [(1, 2, 440, 2, 69)])

    def test_source_timebase(self):
        # A subset of the released CSVs span twice the duration of their matching WAV.
        audio, waves, csvs = io.BytesIO(), io.BytesIO(), io.BytesIO()
        sf.write(audio, np.ones(44100*2)*.1, 44100, format="WAV")
        with ZipFile(waves, "w") as wav, ZipFile(csvs, "w") as csv:
            wav.writestr("FULL/male9/long_tones/straight/m9_long_straight_a.wav", audio.getvalue())
            prefix = "Annotated VocalSet/extended 1/"
            tail = "/straight/m9_long_straight_a.csv"
            csv.writestr(prefix + "with file header" + tail, "\n"*7 + "4.0,,,,\n")
            csv.writestr(prefix + "without file header" + tail,
                         "Start time, End time, Duration, Type, Median F0, Standard deviation F0, Estimated MIDI code\n"
                         "1.0,3.8,2.8,Sound,440,2,69\n")
        with ZipFile(waves) as wav, ZipFile(csvs) as csv:
            cells, _, _, _ = build.collect(wav, csv)
        note, = cells["male9", "straight", "a"]
        self.assertEqual((note.start, note.end, note.hz), (.5, 1.9, 440))

    def test_vibrato_window(self):
        times = np.arange(0, 7, .01)
        self.assertIsNone(build.sustained_window(times, np.full_like(times, 220)))
        hz = 220 * 2**(.025*np.sin(2*np.pi*6*times))
        _, start, end, median = build.sustained_window(times, hz)
        self.assertGreater(end-start, 6)
        self.assertAlmostEqual(median, 220, delta=1)

    def test_choose_distinct_pitches(self):
        options = [build.Note("file.wav", 0, 2, hz, 1, 69+12*np.log2(hz/440))
                   for hz in (440, 441, 493.88, 523.25, 660, 880)]
        pitches = sorted(n.midi for n in build.choose_pitches(options))
        self.assertEqual(len(pitches), 3)
        self.assertTrue(all(b-a >= 2.5 for a,b in zip(pitches, pitches[1:])))

    def test_readiness(self):
        with tempfile.TemporaryDirectory() as folder:
            raw = Path(folder)
            with self.assertRaises(TimeoutError):
                build.wait_ready(raw, timeout=0)
            (raw / ".vocalset_ready").touch()
            build.wait_ready(raw, timeout=0)

    def test_probe_and_transaction(self):
        with tempfile.TemporaryDirectory() as folder:
            stage, live = (Path(folder)/d for d in ("stage", "public"))
            for base in (stage, live):
                for sub in ("data", "samples/notes", "samples/excerpts"):
                    (base/sub).mkdir(parents=True)
            samples = np.sin(np.arange(88200) * 2*np.pi*440/44100)
            clip = build.trim(samples, 44100, .1, 1.8, 1.3)
            self.assertAlmostEqual(len(clip)/44100, 1.3, delta=.01)
            self.assertAlmostEqual(build.estimate_hz(clip, 44100), 440, delta=3)
            notes = stage/"samples/notes/test.mp3"
            duration = build.encode(notes, clip, 44100)
            (stage/"samples/excerpts/test.mp3").write_bytes(notes.read_bytes())
            common = dict(singer_id="s", voice_type="Alto", technique="straight",
                          duration_s=duration, median_f0=440, source_file="source.wav")
            bank = dict(version="test", generated_at="2026-01-01T00:00:00Z", is_seed=True,
                        vowels=audit.VOWELS, techniques=audit.CORE, all_techniques=["straight"],
                        singers=[dict(id="s", gender="female", label="Test", voice_type="Alto",
                                      range_midi=[69,69], sample_count=1)],
                        notes=[dict(common, id="n", vowel="a", midi_pitch=69, std_f0=0,
                                    url="/samples/notes/test.mp3")],
                        excerpts=[dict(common, id="e", title="Test", url="/samples/excerpts/test.mp3")],
                        total_bank_mb=round(2*notes.stat().st_size/1024**2, 3))
            prior = live/"data/samples_manifest.json"
            prior.write_text("original")
            seed = live/"samples/notes/seed_old.mp3"
            seed.touch()
            bad = copy.deepcopy(bank)
            bad["notes"][0]["midi_pitch"] = 68
            build.write_manifest(stage/"data/samples_manifest.json", bad)
            with self.assertRaisesRegex(ValueError, "MIDI and F0"):
                build.publish(stage, live)
            self.assertEqual(prior.read_text(), "original")
            self.assertTrue(seed.exists())
            self.assertFalse((live/"samples/notes/test.mp3").exists())
            build.write_manifest(stage/"data/samples_manifest.json", bank)
            build.publish(stage, live)
            self.assertEqual(json.loads(prior.read_text()), bank)
            self.assertFalse(seed.exists())
            self.assertEqual(audit.verify(live)[0], 2)


if __name__ == "__main__":
    unittest.main()
