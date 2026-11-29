<img src="public/logo.svg" alt="" width="88">

# What?

Live captions for conversations, for people who are hard of hearing. Open it on a phone, tablet or computer, press **Start**, and read what people are saying. Words appear as they are spoken and are corrected as the sentence takes shape.

- Runs in the browser and installs to the home screen (PWA). No app store.
- Each person has their own account and sees only their own conversations.
- Saved history with search, kept for 6 hours, 12 hours, 1 day, 7 days or 30 days (each person chooses). Text only; audio is never stored.
- A "Save" switch on the caption screen for conversations that should not be kept.
- Shows who is speaking: people with an account can teach it their voice and are shown by name; other voices are Speaker 1, Speaker 2 and so on. Can be switched off.
- Notes everyday sounds between the captions, as television captions do: a doorbell, knocking, a phone ringing, a smoke alarm, laughter, music, a dog barking. The ones worth interrupting for also make a phone vibrate. (Local speech only; can be switched off.)
- Live sharing: one device listens while the people you choose read the same captions on their own phone or tablet, for example a relative carrying the phone around the room. (Local speech only.)
- A three-way switch for what to listen to: **Everyone**, **Known voices** (only people who have taught it their voice, so the TV, the radio and strangers are left out) or **TV** (captions for a programme, never saved). (Local speech only.)
- Adjustable text size and a microphone picker.
- Self-hosted with Docker Compose. Speech recognition runs **on your own machine** (NVIDIA Parakeet, no cloud service, no account), or through [Deepgram](https://deepgram.com) with your own API key if you prefer.

## How it works

There are two ways to turn speech into text. Choose one with `STT_PROVIDER` in `.env`.

**Local (default in `.env.example`).** Conversations never leave your machine.

```
browser ──(microphone audio)──▶ What? server ──▶ speech container (Parakeet) on the same machine
browser ◀──(text)────────────── What? server ◀──
browser ──(finished sentences)──▶ What? server ──▶ SQLite file
```

The speech container is not reachable from outside; the What? server relays audio to it for signed-in users only. Audio is held in memory for the sentence being recognised and is never written to disk. Text appears roughly half a second behind speech on a mid-range NVIDIA GPU. The default model understands English; `STT_MODEL=nemo-parakeet-tdt-0.6b-v3` covers 25 European languages. The "names and words to get right" list is not available in this mode yet.

**Who is speaking (local mode).** For each sentence the speech container also computes a voiceprint: 256 numbers describing the sound of the voice. The What? server compares it with the voiceprints of people who have taught it their voice (Settings → Who is speaking → Teach What? my voice, about a minute of reading aloud) and labels the line with their name. Voices it does not know are grouped as Speaker 1, 2, 3 for that session only and nothing about them is kept. A person's voiceprint is used for their own captions, and for other people's only if they turn on "Recognise my voice on other people's devices". Voiceprints are biometric data: they are stored in the database, never sent to a browser, and deleted with "Forget my voice" or with the account. Very short remarks ("yes", "what?") carry too little voice to label and are shown with the line in progress; two people talking at once get one label.

**Sounds (local mode).** Once a second the speech container also asks a small classifier what the last four seconds sounded like, and reports a sound when it starts: `Dog barking`, `Laughter`, `Music`, `Whistling`, `Birds`, `Applause`, `Coughing`, `Thunder`, and as alerts `Doorbell`, `Knocking`, `Phone ringing`, `Smoke alarm`, `Alarm`, `Siren`, `Crying`, `Something breaking`, `Car horn`. Alerts are shown in a stronger colour, make a phone vibrate where the browser allows it, and are repeated every 20 seconds while they last. In *Known voices* mode only the alerts are shown, so a television's music and laughter stay out. Sounds are saved to history in square brackets. Each person can switch them off in Settings.

What to expect: on 162 test clips of 27 kinds of sound, 87 of 96 sounds it should name were named (two of the misses were sneezes shown as coughing), 2 clips caused a wrong alert (an alarm clock taken for a phone and for a smoke alarm), about 1 clip in 13 of other noise got a wrong label (rain taken for thunder, church bells for music), and recordings of plain speech produced none. The doorbell and phone labels have not been checked against recordings; the owner tried them by hand on a phone: a doorbell and an old-style ring were named, and a ringtone that is a tune was named as music. It labels a sound; it does not remove it from the speech, so captions can still be worse while the dog barks. It only hears while captions are running, and captions pause themselves after ten minutes without speech or sound, so **it is not a substitute for a flashing doorbell or smoke alarm**.

**What to listen to (local mode).** The switch next to Start has three positions. *Everyone* captions all speech. *Known voices* shows a sentence only once its voice has been recognised as someone who taught What? their voice; words appear about a second and a half into each sentence instead of at once, a short reply ("yes") is kept only within four seconds of a recognised voice, and a guest without an account is not shown. *TV* captions everything in shorter pieces, without speaker labels, and never saves to history, whatever the Save switch says. What? cannot tell by sound whether a voice comes from a loudspeaker or a person; *Known voices* is the reliable way to keep the television out. A known person who starts talking while the television is in full flow is given a sentence of their own: the app also listens to the voice of just the last three seconds, and has the television's part cut off where the known voice begins and again where it stops. That needs the person to be the louder of the two at the microphone. Measured with recordings (one known voice saying four sentences over other voices that never pause): about four in five of the person's words were shown when they were 20 dB louder than the television, about half at 5 to 10 dB louder, and almost none at equal loudness or quieter; before this was added, none at any loudness. Some of the television's words come through with theirs, under their name, most of all when the two are nearly as loud as each other. Nothing here lifts a quiet voice out from under a louder one: have the microphone nearer the person than the television. Live sharing, below, lets the talker's own phone be the microphone. A television's own closed captions will be more accurate than any microphone when they are available.

**Live sharing (local mode).** On the caption screen, the cast button lists the other people on the server; switch on the ones who may read your captions. While you are captioning, their caption screen starts showing your captions by itself, within a few seconds, provided the app is open on that screen and not using its own microphone; it cannot wake a phone or open the app. If they press Stop, your captions stay off their screen until you stop and start again, or until they press "Show them here". A screen that started by itself goes back to rest 15 seconds after you stop. Their device shows your captions as they appear and uses no microphone of its own; only one microphone is ever involved. Each reader's device saves what it shows to that reader's own history, under their own Save switch and retention. The server keeps the last 40 lines in memory so that someone joining late has context, and drops them when you stop. Switching a person off disconnects them at once. Everyone with an account can see the usernames of the others in this list.

**Deepgram (cloud).** No GPU needed, but audio is sent to Deepgram. Speakers are numbered, not named.

```
browser ──(sign-in cookie)──▶ What? server ──(API key)──▶ Deepgram: "give me a 60-second token"
browser ──(60-second token, microphone audio)──────────▶ Deepgram: live transcription
```

The Deepgram API key stays on the server. Audio goes directly from the browser to Deepgram; the What? server never handles it.

## The two containers

| | `what` (the app) | `stt` (speech recognition) |
|---|---|---|
| What it does | Serves the interface, signs people in, stores history, and relays audio to `stt` | Turns a stream of audio into text. Knows nothing about users or history |
| Image | `ghcr.io/ikluhsman/what` | `ghcr.io/ikluhsman/what-stt` |
| Built from | [`Dockerfile`](Dockerfile) (Node 22, Nuxt) | [`stt/Dockerfile`](stt/Dockerfile) (Python 3.12, ONNX Runtime) |
| Needed | Always | Only with `STT_PROVIDER=local`. Started by the `gpu` or `cpu` Compose profile |
| Hardware | Any small machine | NVIDIA GPU recommended (about 3.5 GB of GPU memory); CPU works, more slowly |
| Port | 3000, published on `127.0.0.1` for your reverse proxy | 8000, on the private Compose network. Also published on `127.0.0.1` for development; never expose it |
| Stored data | `what-data` volume: the SQLite database (accounts, transcripts, voiceprints) | `stt-models` volume: the downloaded model. No audio, no text |
| Image size | About 0.3 GB | About 4.6 GB, plus about 2.5 GB of model |
| Runs as | `node` (uid 1000) | `stt` (uid 1000) |
| Health check | `GET /api/health` | `GET /health` (reports the model and whether the GPU is in use) |

Only `what` talks to `stt`. A browser never connects to `stt` directly: it opens a WebSocket to `what`, which checks the sign-in and passes the audio along.

### Using the speech container in another project

`stt` does not depend on the rest of What?. Any program that can open a WebSocket and send raw audio can use it for live transcription: another captioning front end, a voice-notes tool, a home-automation voice input.

```bash
docker run -d --gpus all -p 127.0.0.1:8000:8000 -v stt-models:/models ghcr.io/ikluhsman/what-stt:main
```

Leave out `--gpus all` to run it on the CPU. To build it yourself instead: `docker build -t what-stt ./stt`.

Connect to `ws://127.0.0.1:8000/ws` and:

- **Send** binary frames of 16 kHz, mono, signed 16-bit little-endian PCM, in pieces of any size (100 ms works well), at the speed it is spoken.
- **Receive** JSON text frames:
  - `{"type": "ready"}` once, when the connection opens
  - `{"type": "interim", "text": "..."}` the current sentence so far; each one replaces the last
  - `{"type": "final", "text": "...", "voiced": 2.4, "level": -27.1}` the finished sentence, sent after a pause in speech, with the seconds of speech in it and its loudness in dBFS. An empty `text` means a noise was heard and discarded: clear any interim text
- **Programme speech:** `/ws?profile=tv` cuts sentences shorter, for speech with few pauses.
- **Everyday sounds:** with `/ws?sounds=1` you also get `{"type": "sound", "label": "doorbell", "text": "Doorbell", "alert": true, "score": 0.83}` when a sound starts. The labels, thresholds and rules are in [`stt/sounds.py`](stt/sounds.py)
- **Telling voices apart:** connect to `/ws?speakers=1` and each `final` with at least one second of speech (and each `interim` from a second and a half) also has `"embedding"`: 256 numbers of unit length. Two embeddings from the same voice have a dot product of roughly 0.5 to 0.9, from different voices below 0.4. The container keeps none of them and does not know who anyone is; storing and matching is up to the caller ([`server/utils/voice.ts`](server/utils/voice.ts) shows how What? does it)
- **Following one voice through sound that does not pause:** with `/ws?speakers=1&recent=1`, once a sentence is more than four seconds long each `interim` also has `"utterance"` (its number), `"recent"` (an embedding of only its last three seconds), `"recent_voiced"` (seconds of speech in those three) and `"recent_from"` (where they begin, in seconds from the start of the sentence). Send the text frame `{"type": "cut", "utterance": 7, "at": 5.184}` to end that sentence at that point; it gets its `final` as usual, and what came after carries on as the next sentence. What? uses this to give a known person a sentence of their own when they talk over a television

```python
import asyncio, json, wave
from websockets.asyncio.client import connect

async def main():
    pcm = wave.open("speech-16k-mono.wav", "rb").readframes(10**9)
    async with connect("ws://127.0.0.1:8000/ws") as ws:
        async def send():
            for i in range(0, len(pcm), 3200):      # 100 ms pieces
                await ws.send(pcm[i:i + 3200])
                await asyncio.sleep(0.1)
        asyncio.create_task(send())
        async for message in ws:
            print(json.loads(message))

asyncio.run(main())
```

Things to know before building on it:

- **It has no sign-in and no encryption.** Anyone who can reach the port can use it. Keep it on a private network and put your own authenticated server in front, as What? does.
- It expects live speech. It is not a file-transcription service, and it has no timestamps.
- Voice embeddings identify people. Treat them as personal data and do not pass them to browsers.
- Recognition requests are handled one at a time, so several simultaneous streams share the GPU and each gets a little slower.
- Settings are environment variables: `STT_MODEL`, `STT_DEVICE` (`auto`, `cuda`, `cpu`), `STT_PORT`, `STT_END_SILENCE_MS` (pause that ends a sentence, default 600), `STT_MAX_UTTERANCE_S` (default 20), `STT_INTERIM_EVERY_S` (default 0.5), `STT_SPEAKERS` (`0` leaves the voice model unloaded), `STT_SOUNDS` (`0` leaves the sound model unloaded).
- The message format may still change while What? is below version 1.0.

## Run it

Requirements: Docker with Compose, and a hostname with HTTPS (browsers only allow microphone access over HTTPS or on `localhost`). For local speech, an NVIDIA GPU with about 4 GB of free memory and the [NVIDIA Container Toolkit](https://docs.nvidia.com/datacenter/cloud-native/container-toolkit/latest/install-guide.html) (Docker Desktop on Windows includes GPU support through WSL 2). The speech image uses CUDA 13, so the card must be an RTX 20-series, GTX 16-series or newer, with NVIDIA driver 580 or newer; older cards are not supported by CUDA 13. On Linux, `docker run --rm --gpus all ubuntu nvidia-smi` should list the card before you go further. Without a GPU it runs on the CPU (see below).

```bash
git clone https://github.com/ikluhsman/what.git && cd what
cp .env.example .env
# edit .env: NUXT_APP_SECRET, ADMIN_PASSWORD

# Either fetch the published images ...
docker compose --profile gpu pull
docker compose --profile gpu up -d
# ... or build them on this machine
docker compose --profile gpu up -d --build
```

Use `--profile cpu` instead of `--profile gpu` on a machine without an NVIDIA GPU. The first start downloads the speech model (about 2.5 GB; a smaller version of it for the CPU) into a Docker volume; `docker compose logs -f stt` (`stt-cpu` on the CPU) shows when it is ready.

How the CPU compares, measured on an 8-core desktop processor from 2018 (Intel i7-9700K) against an RTX 4060 Ti, one person captioning: in ordinary conversation the words arrived 0.6 seconds after they were spoken instead of 0.35, and the text on screen was refreshed as often. In 84 seconds of speech with no pauses, with voice labels and sounds on, the text was refreshed every 0.75 seconds as a rule and nine times in ten within 2.1 seconds, against 0.6 and 0.9 with the GPU. A slower processor, or several people captioning at once, will fall further behind; it costs nothing to try before buying a card. To change from one to the other, stop the first (`docker compose --profile cpu down`) before starting the second.

You do not need the whole repository on the machine that runs it. `docker-compose.yml` and `.env` in an empty folder are enough for the published images:

```bash
curl -fsSLO https://raw.githubusercontent.com/ikluhsman/what/main/docker-compose.yml
curl -fsSL -o .env https://raw.githubusercontent.com/ikluhsman/what/main/.env.example
# edit .env, then: docker compose --profile gpu pull && docker compose --profile gpu up -d
```

The published images are `ghcr.io/ikluhsman/what` (the app) and `ghcr.io/ikluhsman/what-stt` (the speech container), built for 64-bit Intel/AMD. `IMAGE_TAG` in `.env` chooses which: `main` is the newest build, a version number such as `0.2.0` stays where it is. To update: `docker compose --profile gpu pull && docker compose --profile gpu up -d`.

To use Deepgram instead, set `STT_PROVIDER=deepgram` and `DEEPGRAM_API_KEY` in `.env` and run `docker compose up -d --build`.

Then choose one way to serve it over HTTPS:

- **Your own reverse proxy:** forward your hostname to the app's port (`127.0.0.1:3000` by default; set `HOST` in `.env` if the proxy is on another machine). With local speech the proxy must pass WebSockets through for `/api/stt/stream` and `/api/live/watch`, and must not cut idle connections after a minute. For nginx:

  ```nginx
  server {
      listen 443 ssl;
      server_name captions.example.com;
      # ssl_certificate ...; ssl_certificate_key ...;

      location / {
          proxy_pass http://192.168.1.50:3000;   # the machine running What?
          proxy_http_version 1.1;
          proxy_set_header Host $host;
          proxy_set_header X-Forwarded-Proto $scheme;
          proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
          proxy_set_header Upgrade $http_upgrade;
          proxy_set_header Connection "upgrade";
          proxy_read_timeout 1h;
          proxy_send_timeout 1h;
      }
  }
  ```
- **Bundled proxy:** set `DOMAIN` in `.env`, point its DNS at the machine, open ports 80 and 443, and run `docker compose --profile https up -d --build`. Caddy obtains the certificate automatically.

Sign in with `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Add other people under **People**. To try it on the same machine without HTTPS, open `http://localhost:3000`.

## Configuration

Everything is set in `.env`. See [.env.example](.env.example) for the full list with explanations.

| Variable | Required | Purpose |
|---|---|---|
| `NUXT_APP_SECRET` | yes | Seals the sign-in cookie. 32+ characters (`openssl rand -base64 32`). |
| `STT_PROVIDER` | no | `local` or `deepgram`. Default `deepgram` when unset; `.env.example` sets `local`. |
| `STT_MODEL` | no | Local speech model. Default `nemo-parakeet-tdt-0.6b-v2` (English). |
| `STT_SOUNDS` | no | `0` leaves the everyday-sounds model unloaded. Default `1`. |
| `STT_URL` | no | Address of the local speech service. Default `ws://stt:8000/ws`. |
| `DEEPGRAM_API_KEY` | Deepgram only | Server-side key used to mint short-lived browser tokens. Needs the Member role or higher. |
| `ADMIN_USERNAME`, `ADMIN_PASSWORD` | first start | Creates the first account when the database is empty. Password 10+ characters. |
| `DAILY_MINUTES_PER_USER` | no | Per-person daily captioning cap, Deepgram only. Default 240, `0` for no cap. |
| `DEEPGRAM_MODEL`, `DEEPGRAM_LANGUAGE` | no | Default `nova-3`, `en`. |
| `HOST` | no | Address the app is published on. Default `127.0.0.1` (this machine only). Use `0.0.0.0` or a LAN address when the reverse proxy is on another machine. |
| `PORT` | no | Host port. Default 3000. |
| `DOMAIN` | bundled proxy only | Public hostname for Caddy. |

## Accounts and security

- People with the "Can add and remove people" permission (the first account has it) create accounts, reset passwords, delete accounts, and can give or take away that permission on any account but their own, so there is always at least one person who has it. A change takes effect at once on the server and shows in the other person's app the next time they open it.
- There is no public sign-up. Admins create accounts; anyone with an account uses your GPU or your Deepgram balance.
- Passwords are hashed with scrypt. Sessions are sealed, HTTP-only, secure cookies that last 90 days and renew on use.
- Changing or resetting a password signs that person out everywhere.
- Voiceprints are stored only for people who taught What? their own voice while signed in. No one can enroll someone else, and no endpoint returns a voiceprint.
- Live captions reach another account only while the owner has that person switched on in the sharing list; the check is made when they connect and they are disconnected when it is switched off.
- Every history query is scoped to the signed-in user. Admins cannot read other people's transcripts through the app. Anyone with access to the server's data volume can read the SQLite file, so protect the host.
- Sign-in attempts are rate limited (8 per 15 minutes per address and per username).
- The daily cap relies on the browser reporting its captioning time. It protects against a device left running, not against a determined account holder. Set a spending limit in the Deepgram console as well.

## Data and backups

All data is one SQLite file in the `what-data` volume (`/data/what.sqlite`). A cleanup job runs every 15 minutes and deletes transcript text older than each person's retention setting. Shortening the setting deletes older text immediately.

Back up:

```bash
docker compose exec what node -e "new (require('node:sqlite').DatabaseSync)('/data/what.sqlite').exec(\"VACUUM INTO '/data/backup.sqlite'\")"
docker compose cp what:/data/backup.sqlite ./backup.sqlite
```

Take the copy this way and not by copying `what.sqlite` out of the volume by hand: the newest data sits in a companion file beside it (`what.sqlite-wal`) until SQLite folds it in, and the command above reads both.

Restore, or move to another machine. On the new machine, in the folder with `docker-compose.yml` and `.env`, before the first start (or after `docker compose down`):

```bash
docker compose run --rm --no-deps --user root -v "$PWD/backup.sqlite:/backup.sqlite:ro" --entrypoint sh what \
  -c "cp /backup.sqlite /data/what.sqlite && chown node:node /data/what.sqlite && rm -f /data/what.sqlite-wal /data/what.sqlite-shm"
docker compose --profile gpu up -d
```

Bring the old `.env` along as well: with the same `NUXT_APP_SECRET` people stay signed in, and with a different one they only have to sign in again. Accounts, history, settings and voiceprints all travel in the one file. Stop the old installation once the new one is in use, so that the two do not each collect their own history. The speech model is not part of the backup; the new machine downloads it on first start.

## Privacy

Captions contain other people's words, and voice labels recognise people by their voice. In some places a voiceprint is legally protected biometric data that needs the person's consent; that is why each person enrolls themselves. Tell people when you are using it, use the Save switch for private conversations, and check the recording and consent rules where you live. With local speech, audio stays on your machine and is discarded as soon as it has been recognised. With Deepgram, audio is processed by Deepgram under your account and its data policy.

## Develop

```bash
npm install
cp .env.example .env   # fill in
npm run dev            # http://localhost:3000
npm run build && npm start
```

Requires Node 22.13 or newer (uses the built-in `node:sqlite`).

### Tests

```bash
npm test               # unit tests, then builds the app and runs the API tests (a few seconds)
npm run test:e2e       # browser tests in headless Chromium (first time: npx playwright install chromium)
npm run test:stt       # the speech container's own logic, run inside its image
npm run test:all       # all of the above
npm run test:speech    # optional: a RUNNING speech container against a real recording
```

None of them except `test:speech` needs a GPU, a speech model or a microphone, and none touches a running installation: each test file starts its own copy of the built app on a spare port with an empty database in a temporary folder.

| Folder | What it checks | How |
|---|---|---|
| `tests/unit` | Voice matching and enrollment rules, speech tickets, the live-sharing hub, speaker labels | The functions directly (Vitest) |
| `tests/api` | Sign-in, accounts and permissions, history privacy, retention, the speech relay, voice labels, listening modes, live sharing, the cloud-mode cap | Real HTTP and WebSocket calls to the built app, with a stand-in speech service (`tests/helpers/fake-stt.ts`) that says what each test tells it to |
| `tests/e2e` | The screens: captions, saving, the listening switch, the voice wizard, sharing between two devices, People, the install banner | Playwright at phone width, Chromium's fake microphone, the same stand-in speech service |
| `stt/tests` | Cutting audio into sentences, interim requests, what each message contains, voiceprints, which sounds are announced and when | Python `unittest` inside the `what-stt` image, with a scripted voice-activity detector; the recognition model is never loaded |
| `tests/speech` | That real speech comes back as the right words, and that one speaker's sentences have matching voiceprints | A public-domain recording played into the running container. `STT_TEST_EXPECT_DEVICE=cuda npm run test:speech` also fails if it has fallen back to the CPU |

`npm run test:stt` needs the speech image (`docker compose --profile gpu build stt`, or `pull`); it mounts the current `stt/server.py` over the one in the image.

`tests/speech/over-tv.test.ts` is a measurement and not a test: how much of what a known person says is shown when they talk over a television that never pauses. It is skipped unless `SCENE_DIR` points at sound made by `tests/speech/measure/make_scene.py`, which needs recordings that are not in this repository; both files explain.

### Continuous integration and releases

[`.github/workflows/ci.yml`](.github/workflows/ci.yml) runs the unit, API and browser tests on every push and pull request, runs the speech container's tests as a stage of its image build (`docker build --target test stt`), and builds both images. From `main` it publishes them as `:main` and `:sha-<commit>`. Pushing a tag such as `v0.2.0` publishes `:0.2.0`, `:0.2` and `:latest`:

```bash
git tag v0.2.0 && git push origin v0.2.0
```

- `app/` — the interface (Nuxt 4 single-page app, Nuxt UI). Live caption logic is in `app/composables/useCaptions.ts`.
- `server/api/` — the API. `server/utils/` — database, auth and usage helpers. `server/plugins/startup.ts` — first-run admin and cleanup job.
- `stt/` — the local speech container (Python, ONNX Runtime). For `npm run dev`, start it with `docker compose --profile gpu up -d stt` and set `STT_URL=ws://127.0.0.1:8000/ws`.
- `tests/` — see Tests above. `tests/helpers/` holds the pieces they share.
- `shared/` — types and retention options used by both sides.

## Models and their licences

The code in this repository is MIT. The speech container uses these models and libraries, each under its own licence:

| What | Used for | Licence | In the image? |
|---|---|---|---|
| NVIDIA Parakeet TDT 0.6b (ONNX export by the onnx-asr project) | Speech to text | CC BY 4.0 | No: downloaded on first start |
| Silero VAD | Finding speech | MIT | Yes |
| WeSpeaker ResNet34-LM (trained on VoxCeleb) | Voiceprints | CC BY 4.0 | Yes |
| Zipformer audio tagging, small (k2 / icefall, trained on AudioSet) | Everyday sounds | Apache 2.0 | Yes |
| onnx-asr, ONNX Runtime | Running the models | MIT | Yes |
| sherpa-onnx | Running the sound model | Apache 2.0 | Yes |
| NVIDIA CUDA and cuDNN libraries | GPU support | NVIDIA's own licence terms | Yes, as installed by `pip` |

These are the licences stated by each project when this was written (November 2026). Check them yourself before redistributing the image or building a product on it.

## License

MIT. See [LICENSE](LICENSE).
