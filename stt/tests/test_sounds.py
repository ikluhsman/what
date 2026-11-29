"""Tests for everyday-sound labels: which answers of the classifier are reported,
and when. The rules are tested with made-up scores; the classifier itself is
tested on the short example recordings that ship with it.

    npm run test:stt
"""
import asyncio
import csv
import glob
import json
import os
import unittest
import wave
from unittest import mock

import numpy as np

import server
import sounds
from sounds import ALERT_REPEAT_S, REARM_S, SoundTracker, score_labels

HAVE_MODEL = os.path.exists(server.SOUND_MODEL) and os.path.exists(server.SOUND_CLASSES)
EXAMPLES = os.path.join(os.path.dirname(server.SOUND_MODEL), "test_wavs")


def labels(fired):
    return [s.label for s in fired]


class TheList(unittest.TestCase):
    def test_every_sound_has_its_own_label_and_readable_text(self):
        ids = [s.label for s in sounds.SOUNDS]
        self.assertEqual(len(ids), len(set(ids)))
        for s in sounds.SOUNDS:
            self.assertRegex(s.label, r"^[a-z]+(-[a-z]+)*$")
            self.assertTrue(s.text[0].isupper() and len(s.text) < 30, s.text)
            self.assertTrue(0.3 <= s.threshold <= 0.9, s.label)
            self.assertGreaterEqual(s.hold, 1)

    def test_no_class_counts_for_two_sounds(self):
        seen = {}
        for s in sounds.SOUNDS:
            for name in s.classes:
                self.assertNotIn(name, seen, f"{name} is listed for both {seen.get(name)} and {s.label}")
                seen[name] = s.label

    def test_the_things_worth_interrupting_for_are_marked(self):
        alerts = {s.label for s in sounds.SOUNDS if s.alert}
        self.assertEqual(alerts, {"smoke-alarm", "alarm", "siren", "doorbell", "knock", "phone", "crying", "breaking", "car-horn"})

    @unittest.skipUnless(HAVE_MODEL, "the sound model is not in this image")
    def test_every_class_name_is_one_the_classifier_knows(self):
        with open(server.SOUND_CLASSES, newline="") as f:
            known = {row["display_name"] for row in csv.DictReader(f)}
        for s in sounds.SOUNDS:
            for name in s.classes:
                self.assertIn(name, known, f'"{name}" (for {s.label}) is not an AudioSet class name')


class Scores(unittest.TestCase):
    def test_takes_the_best_class_for_each_sound_and_ignores_the_rest(self):
        got = score_labels([("Speech", 0.9), ("Bark", 0.3), ("Bow-wow", 0.7), ("Dog", 0.5), ("Vehicle", 0.8), ("Knock", 0.2)])
        self.assertEqual(got, {"dog": 0.7, "knock": 0.2})

    def test_nothing_heard_is_nothing_scored(self):
        self.assertEqual(score_labels([]), {})


class Announcing(unittest.TestCase):
    def test_a_sound_is_announced_once_when_it_starts(self):
        t = SoundTracker()
        self.assertEqual(labels(t.update({"dog": 0.9}, 1)), ["dog"])
        for now in (2, 3, 4, 5):
            self.assertEqual(t.update({"dog": 0.9}, now), [], "still the same barking")

    def test_it_is_announced_again_only_after_it_has_been_gone_a_while(self):
        t = SoundTracker()
        t.update({"dog": 0.9}, 1)
        self.assertEqual(t.update({"dog": 0.9}, 1 + REARM_S - 1), [], "a short gap is the same dog")
        again = 1 + REARM_S - 1 + REARM_S
        self.assertEqual(labels(t.update({"dog": 0.9}, again)), ["dog"])

    def test_below_its_threshold_nothing_is_said(self):
        t = SoundTracker()
        self.assertEqual(t.update({"dog": 0.44, "knock": 0.49, "music": 0.5}, 1), [])
        self.assertEqual(labels(t.update({"dog": 0.45}, 2)), ["dog"])

    def test_knocking_needs_more_certainty_than_footsteps_or_a_creaking_door_reach(self):
        # Measured: those scored up to 0.76 as a knock; real knocks nearly all 0.86 or more.
        t = SoundTracker()
        self.assertEqual(t.update({"knock": 0.76}, 1), [])
        self.assertEqual(labels(t.update({"knock": 0.86}, 2)), ["knock"])

    def test_music_must_last_three_checks(self):
        t = SoundTracker()
        self.assertEqual(t.update({"music": 0.9}, 1), [])
        self.assertEqual(t.update({"music": 0.9}, 2), [])
        self.assertEqual(labels(t.update({"music": 0.9}, 3)), ["music"])
        # A jingle that stops and starts never gets there.
        u = SoundTracker()
        for now, score in enumerate([0.9, 0.9, 0.1, 0.9, 0.9, 0.1], start=1):
            self.assertEqual(u.update({"music": score}, now), [])

    def test_an_alert_that_keeps_going_is_repeated_and_other_sounds_are_not(self):
        t = SoundTracker()
        said = []
        for now in range(1, int(ALERT_REPEAT_S * 2) + 3):
            said += [(now, l) for l in labels(t.update({"smoke-alarm": 0.9, "music": 0.9}, now))]
        self.assertEqual([l for _, l in said].count("music"), 1)
        times = [now for now, l in said if l == "smoke-alarm"]
        self.assertEqual(times, [1, 1 + ALERT_REPEAT_S, 1 + 2 * ALERT_REPEAT_S])

    def test_of_similar_sounds_heard_together_only_the_likeliest_is_said(self):
        t = SoundTracker()
        self.assertEqual(labels(t.update({"smoke-alarm": 0.93, "alarm": 0.51, "dog": 0.8}, 1)), ["smoke-alarm", "dog"])
        # The plain "alarm" does not pop up a second later for the same noise.
        self.assertEqual(t.update({"smoke-alarm": 0.5, "alarm": 0.9}, 2), [])
        u = SoundTracker()
        self.assertEqual(labels(u.update({"sneeze": 0.9, "cough": 0.6}, 1)), ["sneeze"])

    def test_two_different_sounds_at_once_are_both_said(self):
        t = SoundTracker()
        self.assertEqual(set(labels(t.update({"doorbell": 0.8, "dog": 0.9}, 1))), {"doorbell", "dog"})

    def test_each_session_starts_fresh(self):
        a, b = SoundTracker(), SoundTracker()
        a.update({"dog": 0.9}, 1)
        self.assertEqual(labels(b.update({"dog": 0.9}, 1)), ["dog"])


class FakeSocket:
    def __init__(self):
        self.sent = []

    async def send(self, data):
        self.sent.append(json.loads(data))


def second(level=0.1, seed=0):
    rng = np.random.default_rng(seed)
    return (rng.standard_normal(server.SAMPLE_RATE) * level * 32767).clip(-32768, 32767).astype("<i2").tobytes()


class Checking(unittest.TestCase):
    def make(self, **kwargs):
        stream = server.Stream(FakeSocket(), **kwargs)
        stream.vad.prob = lambda frame: 0.0
        return stream

    def test_asks_for_a_check_once_a_second_over_the_last_four_seconds(self):
        s = self.make(sounds_wanted=True)
        s.feed(second()[:20000])
        self.assertTrue(s.sound_jobs.empty(), "not a full second yet")
        s.feed(second()[20000:])
        now, window = s.sound_jobs.get_nowait()
        self.assertEqual((now, len(window)), (1.0, server.SAMPLE_RATE))
        for _ in range(5):
            s.feed(second())
            now, window = s.sound_jobs.get_nowait()
        self.assertEqual(now, 6.0)
        self.assertEqual(len(window), 4 * server.SAMPLE_RATE)
        self.assertEqual(window.dtype, np.float32)

    def test_does_not_pile_up_when_the_classifier_is_busy(self):
        s = self.make(sounds_wanted=True)
        for _ in range(5):
            s.feed(second())
        self.assertEqual(s.sound_jobs.qsize(), 1)

    def test_does_nothing_unless_asked(self):
        s = self.make()
        for _ in range(3):
            s.feed(second())
        self.assertTrue(s.sound_jobs.empty())
        self.assertEqual(s.recent.size, 0)


class Reporting(unittest.IsolatedAsyncioTestCase):
    class Tagger:
        def __init__(self, answers):
            self.answers = list(answers)
            self.calls = 0

        def scores(self, window):
            self.calls += 1
            return self.answers.pop(0) if self.answers else {}

    async def run_checks(self, tagger, seconds):
        stream = server.Stream(FakeSocket(), sounds_wanted=True)
        stream.vad.prob = lambda frame: 0.0
        with mock.patch.object(server, "sound_tagger", tagger):
            task = asyncio.create_task(stream.sound_worker())
            for audio in seconds:
                stream.feed(audio)
                for _ in range(100):
                    if stream.sound_jobs.empty():
                        break
                    await asyncio.sleep(0.005)
                await asyncio.sleep(0.02)
            task.cancel()
            await asyncio.gather(task, return_exceptions=True)
        return stream.ws.sent

    async def test_sends_one_message_when_a_sound_starts(self):
        tagger = self.Tagger([{}, {"doorbell": 0.83}, {"doorbell": 0.9}, {"dog": 0.7, "doorbell": 0.9}])
        sent = await self.run_checks(tagger, [second(seed=i) for i in range(4)])
        self.assertEqual(sent, [
            {"type": "sound", "label": "doorbell", "text": "Doorbell", "alert": True, "score": 0.83},
            {"type": "sound", "label": "dog", "text": "Dog barking", "alert": False, "score": 0.7},
        ])

    async def test_silence_is_not_even_looked_at(self):
        tagger = self.Tagger([{"dog": 0.9}] * 3)
        quiet = np.zeros(server.SAMPLE_RATE, dtype="<i2").tobytes()
        sent = await self.run_checks(tagger, [quiet, quiet, quiet])
        self.assertEqual((sent, tagger.calls), ([], 0))


@unittest.skipUnless(HAVE_MODEL and os.path.isdir(EXAMPLES), "the sound model and its example recordings are not in this image")
class TheClassifier(unittest.TestCase):
    """The real model on the example recordings that come with it."""

    @classmethod
    def setUpClass(cls):
        cls.tagger = sounds.Tagger(server.SOUND_MODEL, server.SOUND_CLASSES)

    def play(self, name):
        """Everything announced while the recording plays, as it would be live."""
        with wave.open(os.path.join(EXAMPLES, name), "rb") as w:
            assert (w.getframerate(), w.getnchannels(), w.getsampwidth()) == (16000, 1, 2)
            audio = np.frombuffer(w.readframes(w.getnframes()), dtype="<i2").astype(np.float32) / 32768
        audio = np.concatenate((audio, np.zeros(2 * 16000, dtype=np.float32)))
        tracker, said = SoundTracker(), []
        for end in range(16000, len(audio) + 1, 16000):
            window = audio[max(0, end - int(sounds.WINDOW_S * 16000)):end]
            said += tracker.update(self.tagger.scores(window), end / 16000)
        return said

    def test_recognises_the_examples(self):
        for name, expected in (("12.wav", "dog"), ("11.wav", "cat"), ("2.wav", "whistling"), ("4.wav", "laughter"), ("6.wav", "crying"), ("9.wav", "siren")):
            with self.subTest(recording=name):
                self.assertIn(expected, labels(self.play(name)))

    def test_a_smoke_alarm_is_an_alert_and_is_said_once_not_also_as_an_alarm(self):
        said = self.play("7.wav")
        self.assertEqual(labels(said), ["smoke-alarm"])
        self.assertTrue(said[0].alert)

    def test_running_water_and_finger_snaps_are_not_reported(self):
        for name in ("10.wav", "5.wav"):
            with self.subTest(recording=name):
                self.assertEqual(labels(self.play(name)), [])

    def test_answers_are_class_names_with_probabilities(self):
        raw = self.tagger.raw(np.zeros(16000, dtype=np.float32) + 0.001)
        self.assertEqual(len(raw), sounds.TOP_K)
        for name, prob in raw:
            self.assertIsInstance(name, str)
            self.assertTrue(0.0 <= prob <= 1.0)


if __name__ == "__main__":
    unittest.main()
