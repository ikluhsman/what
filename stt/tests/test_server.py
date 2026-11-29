"""Tests for the speech server's own logic: cutting audio into utterances,
what is sent for each one, and voice fingerprints.

They need no GPU and never load the speech-recognition model. Run them inside
the image, where the dependencies and the small voice model already are:

    npm run test:stt
"""
import asyncio
import json
import os
import unittest
from http import HTTPStatus
from unittest import mock

import numpy as np

import server

FRAME_BYTES = server.FRAME * 2
SPEECH, QUIET, UNSURE = 0.9, 0.05, 0.4


class FakeSocket:
    def __init__(self):
        self.sent = []

    async def send(self, data):
        self.sent.append(json.loads(data))


def make_stream(**kwargs):
    """A stream whose voice-activity detector says whatever the test scripts."""
    stream = server.Stream(FakeSocket(), **kwargs)
    stream.script = []
    stream.vad.prob = lambda frame: stream.script.pop(0)
    return stream


def hear(stream, *runs):
    """Feed frames of audio. Each run is (speech probability, number of frames)."""
    for prob, count in runs:
        stream.script.extend([prob] * count)
        stream.feed(np.zeros(server.FRAME * count, dtype="<i2").tobytes())


def jobs(stream):
    out = []
    while not stream.jobs.empty():
        out.append(stream.jobs.get_nowait())
    return out


class CuttingUtterances(unittest.TestCase):
    def test_an_utterance_ends_after_a_pause_and_keeps_a_little_lead_in(self):
        s = make_stream()
        hear(s, (QUIET, 30), (SPEECH, 30), (QUIET, 18))
        self.assertTrue(s.in_speech, "600 ms of silence has not passed yet")
        self.assertEqual(jobs(s), [])
        hear(s, (QUIET, 1))
        self.assertFalse(s.in_speech)
        (kind, utterance, audio, voiced), = jobs(s)
        self.assertEqual((kind, utterance), ("final", 0))
        self.assertAlmostEqual(voiced, 30 * 0.032, places=3)
        # 9 quiet frames of lead-in + 30 of speech + 19 of trailing silence
        self.assertEqual(len(audio), (9 + 30 + 19) * server.FRAME)
        self.assertEqual(audio.dtype, np.float32)

    def test_a_click_is_reported_as_nothing(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 2), (QUIET, 19))
        (kind, _, audio, voiced), = jobs(s)
        self.assertEqual(kind, "final")
        self.assertIsNone(audio)
        self.assertEqual(voiced, 0.0)

    def test_three_frames_of_speech_are_enough(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 3), (QUIET, 19))
        (_, _, audio, _), = jobs(s)
        self.assertIsNotNone(audio)

    def test_a_short_pause_does_not_end_a_normal_utterance(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 30), (QUIET, 10), (SPEECH, 30))
        self.assertTrue(s.in_speech)
        self.assertEqual(jobs(s), [])
        hear(s, (QUIET, 19))
        (_, _, audio, voiced), = jobs(s)
        self.assertAlmostEqual(voiced, 60 * 0.032, places=3)
        self.assertEqual(len(audio), (9 + 30 + 10 + 30 + 19) * server.FRAME)

    def test_uncertain_sound_keeps_an_utterance_open_without_counting_as_speech(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 10), (UNSURE, 40))
        self.assertTrue(s.in_speech)
        self.assertAlmostEqual(s.voiced_ms, 10 * 32.0, places=3)
        # Uncertain sound alone never starts one.
        t = make_stream()
        hear(t, (UNSURE, 50))
        self.assertFalse(t.in_speech)

    def test_a_long_utterance_ends_at_the_first_short_pause(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 320), (QUIET, 7))
        self.assertTrue(s.in_speech)
        hear(s, (QUIET, 1))  # 256 ms of silence, past ten seconds
        self.assertFalse(s.in_speech)
        self.assertEqual(len(jobs(s)), 1)

    def test_nonstop_speech_is_cut_at_twenty_seconds_and_carries_on(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 700))
        (kind, utterance, audio, _), = jobs(s)
        self.assertEqual((kind, utterance), ("final", 0))
        self.assertEqual(len(audio) / server.SAMPLE_RATE, 20.0)
        self.assertTrue(s.in_speech, "the rest becomes the next utterance")
        self.assertEqual(s.utterance, 1)

    def test_tv_profile_cuts_sooner(self):
        normal, tv = make_stream(), make_stream(profile="tv")
        for s in (normal, tv):
            hear(s, (QUIET, 12), (SPEECH, 30), (QUIET, 13))  # 416 ms of silence
        self.assertTrue(normal.in_speech)
        self.assertFalse(tv.in_speech)

        nonstop = make_stream(profile="tv")
        hear(nonstop, (QUIET, 12), (SPEECH, 400))
        (_, _, audio, _), = jobs(nonstop)
        self.assertEqual(len(audio) / server.SAMPLE_RATE, 12.0)

    def test_an_unknown_profile_means_the_normal_one(self):
        s = make_stream(profile="nonsense")
        self.assertEqual((s.end_silence_ms, s.max_utterance_s), (server.END_SILENCE_MS, server.MAX_UTTERANCE_S))

    def test_audio_may_arrive_in_pieces_of_any_size(self):
        whole, pieces = make_stream(), make_stream()
        rng = np.random.default_rng(1)
        pcm = (rng.standard_normal(server.FRAME * 61) * 3000).astype("<i2").tobytes()
        script = [QUIET] * 12 + [SPEECH] * 30 + [QUIET] * 19
        whole.script, pieces.script = list(script), list(script)
        whole.feed(pcm)
        for start in range(0, len(pcm), 701):  # an odd size on purpose
            pieces.feed(pcm[start:start + 701])
        (_, _, a, _), = jobs(whole)
        (_, _, b, _), = jobs(pieces)
        np.testing.assert_array_equal(a, b)
        self.assertLessEqual(float(np.abs(a).max()), 1.0)

    def test_half_a_sample_waits_for_its_other_half(self):
        s = make_stream()
        s.feed(b"\x00")
        self.assertEqual(s.pending.size, 0)
        s.feed(b"\x40")  # together: 0x4000, half of full scale
        self.assertEqual(s.pending.tolist(), [0.5])


class InterimRequests(unittest.TestCase):
    def test_asks_for_interim_text_only_when_there_is_new_speech(self):
        s = make_stream()
        s.request_interim()
        self.assertEqual(jobs(s), [], "nothing while silent")

        hear(s, (QUIET, 12), (SPEECH, 2))
        s.request_interim()
        self.assertEqual(jobs(s), [], "not for a possible click")

        hear(s, (SPEECH, 10))
        s.request_interim()
        (kind, utterance, audio, voiced), = jobs(s)
        self.assertEqual((kind, utterance), ("interim", 0))
        self.assertEqual(len(audio), (9 + 12) * server.FRAME)
        self.assertAlmostEqual(voiced, 12 * 0.032, places=3)

        s.request_interim()
        self.assertEqual(jobs(s), [], "nothing new since the last one")
        hear(s, (SPEECH, 8))
        s.request_interim()
        self.assertEqual(len(jobs(s)), 1)

    def test_does_not_pile_up_behind_a_busy_recogniser(self):
        s = make_stream()
        hear(s, (QUIET, 12), (SPEECH, 12))
        s.request_interim()
        hear(s, (SPEECH, 12))
        s.request_interim()  # the first is still waiting
        self.assertEqual(len(jobs(s)), 1)


class FollowingAVoice(unittest.TestCase):
    """For callers that follow one voice through sound that never pauses (recent=1)."""

    def test_the_last_three_seconds_are_described_once_there_is_something_before_them(self):
        s = make_stream(speakers=True, recent=True)
        hear(s, (QUIET, 12), (SPEECH, 100))  # 9 frames of lead-in + 100 of speech: 3.5 s
        s.request_interim()
        (job,) = jobs(s)
        self.assertEqual(len(job), 4, "three seconds would be nearly all of it")

        hear(s, (SPEECH, 30))  # 4.4 s
        s.request_interim()
        (kind, utterance, audio, voiced, recent), = jobs(s)
        start, recent_voiced = recent
        self.assertEqual(len(audio) - start, 93 * server.FRAME, "the last three seconds, in whole frames")
        self.assertEqual(start, (9 + 130 - 93) * server.FRAME)
        self.assertAlmostEqual(recent_voiced, 93 * 0.032, places=3)

    def test_not_unless_asked_and_not_without_voiceprints(self):
        for kwargs in ({"speakers": True}, {"recent": True}, {}):
            s = make_stream(**kwargs)
            hear(s, (QUIET, 12), (SPEECH, 200))
            s.request_interim()
            (job,) = jobs(s)
            self.assertEqual(len(job), 4, kwargs)

    def test_not_when_the_last_three_seconds_hold_little_speech(self):
        s = make_stream(speakers=True, recent=True)
        hear(s, (QUIET, 12), (SPEECH, 100), (UNSURE, 60))  # the last 3 s: 33 frames of speech, about a second
        s.request_interim()
        (job,) = jobs(s)
        self.assertEqual(len(job), 4)

    def test_a_cut_ends_the_utterance_at_a_point_in_the_past_and_carries_on_from_there(self):
        s = make_stream(speakers=True, recent=True)
        hear(s, (QUIET, 12), (SPEECH, 200))  # 9 of lead-in + 200 of speech
        s.cut(0, 100 * server.FRAME / server.SAMPLE_RATE)
        (kind, utterance, audio, voiced), = jobs(s)
        self.assertEqual((kind, utterance), ("final", 0))
        self.assertEqual(len(audio), 100 * server.FRAME)
        self.assertAlmostEqual(voiced, 91 * 0.032, places=3)  # the lead-in was not speech

        self.assertTrue(s.in_speech)
        self.assertEqual(s.utterance, 1)
        self.assertAlmostEqual(s.voiced_ms, 109 * 32.0, places=3)
        s.request_interim()
        (kind, utterance, audio, _), = jobs(s)
        self.assertEqual((kind, utterance, len(audio)), ("interim", 1, 109 * server.FRAME))

        hear(s, (QUIET, 19))
        (kind, utterance, audio, voiced), = jobs(s)
        self.assertEqual((kind, utterance, len(audio)), ("final", 1, (109 + 19) * server.FRAME))
        self.assertAlmostEqual(voiced, 109 * 0.032, places=3)

    def test_a_cut_that_leaves_no_speech_behind_reports_nothing_for_that_part(self):
        s = make_stream(speakers=True, recent=True)
        hear(s, (QUIET, 12), (SPEECH, 100))
        s.cut(0, 9 * server.FRAME / server.SAMPLE_RATE)  # only the quiet lead-in comes before
        (kind, utterance, audio, voiced), = jobs(s)
        self.assertEqual((kind, utterance, audio, voiced), ("final", 0, None, 0.0))
        self.assertEqual(s.utterance, 1)

    def test_a_cut_that_makes_no_sense_is_ignored(self):
        s = make_stream(speakers=True, recent=True)
        s.cut(0, 1.0)  # nothing is being said
        hear(s, (QUIET, 12), (SPEECH, 100))
        s.cut(3, 1.0)       # some other utterance: this one ended and another began in the meantime
        s.cut(0, 0.0)       # nothing before the cut
        s.cut(0, 60.0)      # later than now
        s.cut(0, -2.0)
        self.assertEqual(jobs(s), [])
        self.assertEqual((s.utterance, len(s.frames)), (0, 109))

        plain = make_stream(speakers=True)  # did not ask to follow a voice
        hear(plain, (QUIET, 12), (SPEECH, 100))
        plain.cut(0, 1.0)
        self.assertEqual(jobs(plain), [])

    def test_requests_arrive_as_json_text_and_rubbish_is_ignored(self):
        s = make_stream(speakers=True, recent=True)
        hear(s, (QUIET, 12), (SPEECH, 100))
        for rubbish in ("", "not json", "[1, 2]", "7", '{"type": "cut"}', '{"type": "cut", "utterance": "x", "at": 1}',
                        '{"type": "cut", "utterance": 0, "at": null}', '{"type": "dance", "utterance": 0, "at": 1}'):
            s.command(rubbish)
        self.assertEqual(jobs(s), [], "none of those is a request")
        s.command('{"type": "cut", "utterance": 0, "at": 1.6}')
        (kind, utterance, audio, _), = jobs(s)
        self.assertEqual((kind, utterance, len(audio)), ("final", 0, 50 * server.FRAME))


class SendingResults(unittest.IsolatedAsyncioTestCase):
    async def run_worker(self, stream, expected):
        task = asyncio.create_task(stream.worker())
        for _ in range(200):
            if len(stream.ws.sent) >= expected and stream.jobs.empty():
                break
            await asyncio.sleep(0.01)
        task.cancel()
        await asyncio.gather(task, return_exceptions=True)
        return stream.ws.sent

    async def test_sends_interim_then_final_and_skips_stale_interim(self):
        s = make_stream(speakers=True)
        audio = np.zeros(16000, dtype=np.float32)
        with mock.patch.object(server, "interim", lambda a, v, want: {"text": "hello th"}), \
             mock.patch.object(server, "finalize", lambda a, v, want: {"text": "Hello there.", "voiced": v, "level": -20.0, "embedding": [0.5] if want else None}):
            s.jobs.put_nowait(("interim", 0, audio, 0.5))
            s.jobs.put_nowait(("final", 0, audio, 2.0))
            s.utterance = 0
            sent = await self.run_worker(s, 2)
            self.assertEqual(sent[0], {"type": "interim", "text": "hello th"})
            self.assertEqual(sent[1], {"type": "final", "text": "Hello there.", "voiced": 2.0, "level": -20.0, "embedding": [0.5]})

            # An interim for an utterance that has already ended is dropped.
            s.ws.sent.clear()
            s.utterance = 1
            s.jobs.put_nowait(("interim", 0, audio, 0.5))
            s.jobs.put_nowait(("final", 0, None, 0.0))
            sent = await self.run_worker(s, 1)
            self.assertEqual(sent, [{"type": "final", "text": ""}])

    async def test_an_interim_says_which_utterance_it_is_when_a_voice_is_being_followed(self):
        s = make_stream(speakers=True, recent=True)
        audio = np.zeros(5 * 16000, dtype=np.float32)
        seen = []

        def interim(a, v, want, recent=None):
            seen.append(recent)
            return {"text": "so far"} if recent is None else {"text": "so far", "recent": [0.5], "recent_voiced": recent[1], "recent_from": 2.0}

        with mock.patch.object(server, "interim", interim):
            s.utterance = 6
            s.jobs.put_nowait(("interim", 6, audio, 0.5))
            s.jobs.put_nowait(("interim", 6, audio, 4.0, (32000, 2.5)))
            sent = await self.run_worker(s, 2)
        self.assertEqual(seen, [None, (32000, 2.5)])
        self.assertEqual(sent, [
            {"type": "interim", "text": "so far", "utterance": 6},
            {"type": "interim", "text": "so far", "recent": [0.5], "recent_voiced": 2.5, "recent_from": 2.0, "utterance": 6},
        ])

    async def test_an_interim_with_no_words_is_not_sent(self):
        s = make_stream()
        with mock.patch.object(server, "interim", lambda a, v, want: {"text": ""}), \
             mock.patch.object(server, "finalize", lambda a, v, want: {"text": "Done.", "voiced": v, "level": -20.0}):
            s.jobs.put_nowait(("interim", 0, np.zeros(8000, dtype=np.float32), 0.5))
            s.jobs.put_nowait(("final", 0, np.zeros(8000, dtype=np.float32), 0.5))
            sent = await self.run_worker(s, 1)
        self.assertEqual([m["type"] for m in sent], ["final"])


class Results(unittest.TestCase):
    def setUp(self):
        self.embed = mock.patch.object(server, "embed", lambda audio: [1.0, 0.0]).start()
        self.session = mock.patch.object(server, "speaker_session", object()).start()
        self.addCleanup(mock.patch.stopall)

    def test_a_voiceprint_is_added_only_when_asked_for_and_there_is_enough_speech(self):
        tone = (0.5 * np.sin(np.arange(32000) * 0.1)).astype(np.float32)
        with mock.patch.object(server, "transcribe", lambda a: "Hello."):
            self.assertIn("embedding", server.finalize(tone, 1.0, True))
            self.assertNotIn("embedding", server.finalize(tone, 0.9, True))
            self.assertNotIn("embedding", server.finalize(tone, 5.0, False))
            self.assertIn("embedding", server.interim(tone, 1.5, True))
            self.assertNotIn("embedding", server.interim(tone, 1.4, True))
            self.assertNotIn("embedding", server.interim(tone, 5.0, False))
        with mock.patch.object(server, "transcribe", lambda a: ""):
            self.assertNotIn("embedding", server.finalize(tone, 5.0, True))

    def test_the_voice_of_the_last_few_seconds_is_added_to_an_interim_when_asked_for(self):
        heard = []
        five_seconds = np.arange(5 * 16000, dtype=np.float32)
        with mock.patch.object(server, "transcribe", lambda a: "Hello."), \
             mock.patch.object(server, "embed", lambda audio: heard.append(len(audio)) or [0.0, 1.0]):
            out = server.interim(five_seconds, 4.0, True, (2 * 16000, 2.5))
            self.assertEqual(heard, [5 * 16000, 3 * 16000], "the whole of it, then only the part from the given point")
            self.assertEqual((out["recent"], out["recent_voiced"], out["recent_from"]), ([0.0, 1.0], 2.5, 2.0))
            self.assertNotIn("recent", server.interim(five_seconds, 4.0, True))
            self.assertNotIn("recent", server.interim(five_seconds, 4.0, False, (2 * 16000, 2.5)))
            self.assertNotIn("recent", server.interim(five_seconds, 1.4, True, (2 * 16000, 1.4)))

    def test_nothing_is_added_when_the_voice_model_is_switched_off(self):
        with mock.patch.object(server, "speaker_session", None), mock.patch.object(server, "transcribe", lambda a: "Hello."):
            self.assertNotIn("embedding", server.finalize(np.zeros(32000, dtype=np.float32), 5.0, True))

    def test_reports_loudness(self):
        with mock.patch.object(server, "transcribe", lambda a: "Hello."):
            loud = server.finalize((0.5 * np.sin(np.arange(16000) * 0.1)).astype(np.float32), 1.0, False)
            silent = server.finalize(np.zeros(16000, dtype=np.float32), 1.0, False)
        self.assertAlmostEqual(loud["level"], -9.0, delta=0.2)  # a sine at half scale
        self.assertEqual(silent["level"], -120.0)
        self.assertEqual(loud["voiced"], 1.0)

    def test_a_failing_voice_model_does_not_lose_the_words(self):
        def broken(audio):
            raise RuntimeError("model fell over")
        with mock.patch.object(server, "embed", broken), mock.patch.object(server, "transcribe", lambda a: "Hello."):
            out = server.finalize(np.zeros(32000, dtype=np.float32), 5.0, True)
        self.assertEqual(out["text"], "Hello.")
        self.assertNotIn("embedding", out)


@unittest.skipUnless(os.path.exists(server.SPEAKER_PATH), "the voice model is not in this image")
class VoiceFingerprints(unittest.TestCase):
    @classmethod
    def setUpClass(cls):
        import onnxruntime as ort
        cls.patch = mock.patch.object(server, "speaker_session", ort.InferenceSession(server.SPEAKER_PATH, providers=["CPUExecutionProvider"]))
        cls.patch.start()

    @classmethod
    def tearDownClass(cls):
        cls.patch.stop()

    @staticmethod
    def sound(seed, seconds=3.0):
        """A made-up 'voice': a buzz with its own pitch and overtones, plus a little noise."""
        rng = np.random.default_rng(seed)
        t = np.arange(int(seconds * server.SAMPLE_RATE)) / server.SAMPLE_RATE
        pitch = 90 + 40 * seed
        wave = sum(np.sin(2 * np.pi * pitch * k * t) / k for k in range(1, 12))
        return (0.2 * wave / np.abs(wave).max() + 0.01 * rng.standard_normal(len(t))).astype(np.float32)

    def test_is_256_numbers_of_unit_length(self):
        vec = np.array(server.embed(self.sound(1)))
        self.assertEqual(vec.shape, (256,))
        self.assertAlmostEqual(float(np.linalg.norm(vec)), 1.0, places=3)

    def test_is_the_same_for_the_same_audio_and_different_for_different_audio(self):
        a, again, b = (np.array(server.embed(self.sound(s))) for s in (1, 1, 4))
        self.assertAlmostEqual(float(a @ again), 1.0, places=3)
        self.assertLess(float(a @ b), 0.9)

    def test_copes_with_a_very_long_and_a_very_short_utterance(self):
        self.assertEqual(len(server.embed(self.sound(2, seconds=25.0))), 256)
        self.assertEqual(len(server.embed(self.sound(2, seconds=1.0))), 256)


class HealthCheck(unittest.TestCase):
    class Connection:
        def respond(self, status, body):
            return status, body

    class Request:
        def __init__(self, path):
            self.path = path

    def test_says_loading_until_the_model_is_ready(self):
        with mock.patch.dict(server.state, {"ready": False}):
            status, _ = server.http(self.Connection(), self.Request("/health"))
        self.assertEqual(status, HTTPStatus.SERVICE_UNAVAILABLE)

    def test_reports_model_device_and_voice_support_when_ready(self):
        with mock.patch.dict(server.state, {"ready": True, "device": "cuda"}), mock.patch.object(server, "speaker_session", object()), \
             mock.patch.object(server, "sound_tagger", None):
            status, body = server.http(self.Connection(), self.Request("/health"))
        self.assertEqual(status, HTTPStatus.OK)
        self.assertEqual(json.loads(body), {"ok": True, "model": server.MODEL_NAME, "device": "cuda", "speakers": True, "sounds": False})

    def test_leaves_every_other_path_to_the_websocket(self):
        self.assertIsNone(server.http(self.Connection(), self.Request("/ws")))
        self.assertIsNone(server.http(self.Connection(), self.Request("/ws?speakers=1")))


if __name__ == "__main__":
    unittest.main()
