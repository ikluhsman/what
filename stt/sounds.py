"""Everyday sounds for What?: a doorbell, a smoke alarm, laughter, a dog barking.

A small classifier (trained on AudioSet's 527 kinds of sound) listens to
the last few seconds once a second. This module decides which of its answers
are worth telling a person about, and when: a sound is announced once when it
starts, not once a second while it lasts.

The classifier labels sounds. It does not remove them from the speech.
"""
from dataclasses import dataclass, field

WINDOW_S = 4.0          # how much audio the classifier hears each time
EVERY_S = 1.0           # how often it is asked
TOP_K = 40              # how many of its answers are looked at
REARM_S = 10.0          # a sound must be gone this long before it is announced again
ALERT_REPEAT_S = 20.0   # an alert that keeps going is announced again this often
SILENCE_DB = -55.0      # quieter than this is not worth asking about


@dataclass(frozen=True)
class Sound:
    label: str              # stable id sent to clients
    text: str               # what a person reads
    classes: tuple          # AudioSet class names that count as this sound
    threshold: float        # how sure the classifier must be (0 to 1)
    alert: bool = False     # worth interrupting for; repeated while it lasts
    hold: int = 1           # how many checks in a row it must be heard
    group: str = ""         # of the sounds in one group heard at once, only the likeliest is announced


# Thresholds were set by playing 162 clips of 27 kinds of sound (the ESC-50 research set)
# and several recordings of speech through this code: see HANDOFF.md for the numbers.
# Doorbell and phone have not been checked against recordings.
# Knocking is held to a higher standard than the rest: footsteps and creaking doors
# scored up to 0.76 as a knock (7 of 80 clips over 0.5), while 38 of 40 real knocks
# scored 0.86 or more.
SOUNDS = (
    # Alerts: things a person who cannot hear them would want to know about at once.
    Sound("smoke-alarm", "Smoke alarm", ("Smoke detector, smoke alarm", "Fire alarm"), 0.40, alert=True, group="alarm"),
    Sound("alarm", "Alarm", ("Alarm", "Alarm clock", "Car alarm", "Buzzer"), 0.45, alert=True, group="alarm"),
    Sound("siren", "Siren", ("Siren", "Civil defense siren", "Police car (siren)", "Ambulance (siren)", "Fire engine, fire truck (siren)", "Emergency vehicle"), 0.50, alert=True, group="alarm"),
    Sound("doorbell", "Doorbell", ("Doorbell", "Ding-dong"), 0.40, alert=True),
    Sound("knock", "Knocking", ("Knock",), 0.80, alert=True),
    Sound("phone", "Phone ringing", ("Telephone bell ringing", "Ringtone"), 0.40, alert=True),
    Sound("crying", "Crying", ("Baby cry, infant cry", "Crying, sobbing"), 0.50, alert=True),
    Sound("breaking", "Something breaking", ("Shatter", "Breaking", "Smash, crash"), 0.50, alert=True),
    Sound("car-horn", "Car horn", ("Vehicle horn, car horn, honking", "Air horn, truck horn"), 0.50, alert=True),
    # Everything else: context for a conversation, and an explanation when captions go wrong.
    Sound("dog", "Dog barking", ("Dog", "Bark", "Bow-wow", "Yip", "Howl"), 0.45),
    Sound("cat", "Cat meowing", ("Cat", "Meow", "Caterwaul"), 0.50),
    Sound("bird", "Birds", ("Bird", "Bird vocalization, bird call, bird song", "Chirp, tweet", "Crow", "Caw", "Crowing, cock-a-doodle-doo"), 0.50),
    Sound("laughter", "Laughter", ("Laughter", "Giggle", "Snicker", "Belly laugh", "Chuckle, chortle", "Baby laughter"), 0.50),
    Sound("applause", "Applause", ("Applause", "Clapping", "Cheering"), 0.50),
    Sound("music", "Music", ("Music", "Singing", "A capella", "Vocal music"), 0.55, hold=3),
    Sound("whistling", "Whistling", ("Whistling", "Whistle"), 0.50),
    Sound("cough", "Coughing", ("Cough", "Throat clearing"), 0.50, group="cough"),
    Sound("sneeze", "Sneeze", ("Sneeze",), 0.50, group="cough"),
    Sound("thunder", "Thunder", ("Thunder", "Thunderstorm"), 0.50),
)

_CLASS_TO_LABEL = {name: s.label for s in SOUNDS for name in s.classes}


def score_labels(events) -> dict:
    """Turn the classifier's (class name, probability) answers into one score per sound we report."""
    scores: dict = {}
    for name, prob in events:
        label = _CLASS_TO_LABEL.get(name)
        if label is not None and prob > scores.get(label, 0.0):
            scores[label] = float(prob)
    return scores


@dataclass
class _State:
    streak: int = 0
    last_present: float | None = None
    last_announced: float = 0.0
    announced: bool = False


@dataclass
class SoundTracker:
    """Per listening session: decides which sounds to announce on each check."""
    states: dict = field(default_factory=dict)

    def update(self, scores: dict, now: float) -> list:
        candidates = []
        for sound in SOUNDS:
            st = self.states.setdefault(sound.label, _State())
            score = scores.get(sound.label, 0.0)
            if score < sound.threshold:
                st.streak = 0
                continue
            # Heard again after a long enough gap: this is a new occurrence.
            if st.last_present is not None and now - st.last_present >= REARM_S:
                st.announced = False
            st.streak += 1
            st.last_present = now
            if st.streak >= sound.hold:
                candidates.append((score, sound, st))

        # A smoke alarm also sounds like "an alarm": say only the likeliest of a group.
        best_in_group: dict = {}
        for score, sound, _ in candidates:
            if sound.group and score > best_in_group.get(sound.group, (0.0, None))[0]:
                best_in_group[sound.group] = (score, sound.label)

        fired = []
        for score, sound, st in candidates:
            if sound.group and best_in_group[sound.group][1] != sound.label:
                st.announced = True  # covered by the other announcement
                st.last_announced = now
                continue
            if not st.announced or (sound.alert and now - st.last_announced >= ALERT_REPEAT_S):
                st.announced = True
                st.last_announced = now
                fired.append(sound)
        return fired


class Tagger:
    """The classifier itself: a Zipformer trained on AudioSet by the k2 project
    (Apache 2.0), run with sherpa-onnx on the CPU in a few tens of milliseconds."""

    def __init__(self, model_path: str, labels_path: str, threads: int = 1):
        import sherpa_onnx  # imported here so the rest of this module needs nothing installed

        config = sherpa_onnx.AudioTaggingConfig(
            model=sherpa_onnx.AudioTaggingModelConfig(
                zipformer=sherpa_onnx.OfflineZipformerAudioTaggingModelConfig(model=model_path),
                num_threads=threads,
                provider="cpu",
            ),
            labels=labels_path,
            top_k=TOP_K,
        )
        self._tagger = sherpa_onnx.AudioTagging(config)

    def raw(self, audio, sample_rate: int = 16000) -> list:
        """The classifier's own answers: (AudioSet class name, probability), most likely first."""
        stream = self._tagger.create_stream()
        stream.accept_waveform(sample_rate=sample_rate, waveform=audio)
        return [(e.name, float(e.prob)) for e in self._tagger.compute(stream)]

    def scores(self, audio, sample_rate: int = 16000) -> dict:
        return score_labels(self.raw(audio, sample_rate))
