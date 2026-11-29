# Handoff

Status as of 2026-11-28. Built in a cloud workspace without Docker, without a Deepgram key, and without GitHub write access, so some steps remain.

## Done and checked

- Production build succeeds (`npm run build`) on Node 22.23.
- API exercised with curl against the built server: sign-in and failed sign-in, admin-only routes, user creation and password rules, per-user isolation (a second account gets 404 reading, writing or deleting another's conversation and sees an empty list), history search, retention validation, immediate purge when retention is shortened (an 8-hour-old line was removed at 6h, a fresh one kept), usage cap arithmetic, session revocation after an admin password reset, cascade delete of a user's data.
- Interface driven in headless Chromium with a fake microphone and a local stand-in for Deepgram's WebSocket: sign-in, Start, interim and final rendering, speaker labels, Stop, lines saved to History, retention dropdown options and confirmation, People screen, phone and desktop widths. The browser sent the `bearer` subprotocol and WebM audio starting with a valid header on each connection.

## Local speech (added 2026-11-28)

The owner does not want conversations leaving the network, so local speech is now the intended setup and Deepgram is an untested alternative.

- `stt/` container: NVIDIA Parakeet TDT 0.6b v2 through `onnx-asr` 0.12 and `onnxruntime-gpu` 1.32 (CUDA 13 libraries from pip), Silero VAD v5 for utterance boundaries. Checked on an RTX 4060 Ti 8 GB under Docker Desktop (WSL2): loads on the GPU, uses about 3.5 GB of GPU memory, text about 0.5 s behind speech.
- Checked with a public sample recording streamed in real time: directly to the container, through the app's WebSocket relay (a bad ticket is refused with 401), and in headless Chromium with the recording as a fake microphone at 412 px. Lines appeared and were saved to History.
- Not yet checked: a real microphone and real conversation; the `cpu` profile; Safari on iPhone/iPad (AudioWorklet at 16 kHz); behaviour behind an HTTPS reverse proxy.
- Tuning to try with a real microphone: `STT_END_SILENCE_MS` (pause that ends an utterance, 600), the 2-second gap that starts a new line (`LOCAL_LINE_GAP_MS` in `useCaptions.ts`), and whether the browser's noise suppression helps or hurts recognition. In one headless run a two-word utterance ("Ask not") was dropped after browser audio processing; streamed directly it was recognised.
- NVIDIA's newer true-streaming model (`nvidia/nemotron-speech-streaming-en-0.6b`) has no ONNX export in `onnx-asr` or sherpa-onnx yet; it would need a PyTorch/NeMo image. Revisit if interim text needs to be steadier.

### Voice labels (built 2026-11-28, owner's design)

- Registered people teach What? their voice in Settings (wizard: read aloud about 25 seconds, clips that are too short, too quiet or a different voice are rejected, then a "say anything" check). Their lines are labelled with their username. Unknown voices are Speaker 1, 2, 3 per session; nothing is stored about them. Per-user switch "Show who is speaking" (default on). Per-user opt-in "Recognise my voice on other people's devices" (default off).
- Checked with recordings of three different speakers: enrollment accepted about 25 s; an unseen clip of the enrolled speaker verified, a different speaker did not; in a mixed recording the enrolled speaker was named both times and the two others were consistently Speaker 1 and Speaker 2. The wizard was driven in headless Chromium at 412 px from Settings through to "Recognised", and live captions then showed the name. No voiceprint appeared in any message to the browser.
- Not yet checked: real people on a real microphone, in a room, at a distance. The thresholds in `server/utils/voice.ts` come from clean recordings and will probably need adjusting. Also unchecked: two accounts with the sharing switch on.
- Known limits: utterances with under a second of speech get no label and join the line in progress, so a quick "yes" from someone else can appear under the previous speaker. A new voice needs one utterance of two seconds before it gets a number. Overlapping speech gets one label. The label is the username; there is no separate display name yet.
- In local mode the "Names and words to get right" setting is hidden because it has no effect there.

### Live sharing (built 2026-11-28, owner's request)

- One device listens; people the owner switches on in the cast menu read the same captions on their own devices ("Show them here" banner, or the cast menu). Readers use no microphone. Each reader's device saves to the reader's own history.
- Checked with three accounts in two headless browsers: the reader saw the same lines and interim text as the source and they were saved to the reader's history; an account not shared with saw no banner and its WebSocket was refused (403); when the source stopped the reader showed "Waiting"; when sharing was switched off the reader was disconnected with a notice.
- Not yet checked: two real phones; a reader on a poor connection; the reader's screen staying awake for a long conversation.
- Limits: local speech only (the Deepgram path does not pass through the server). Every account can see the usernames of the others in the cast menu. The caption screen polls `/api/live` every 6 seconds, so the banner can take that long to appear. No "always show X's captions automatically" option yet, which might suit the father better than a banner.

### Listening modes and install (built 2026-11-28)

- Three-way switch next to Start: Everyone, Known voices, TV. Checked with a recording of three speakers, one of them enrolled: Known voices passed only the enrolled speaker's two sentences (11 interim messages against 66); TV passed everything in shorter pieces with no labels. No voiceprint reached the client in any mode. The switch was checked at 412 px.
- Not yet checked: a real television in a real room, especially speech over music; whether the 1.5-second delay before words appear in Known voices mode is acceptable; a known person talking over the television (one mixed voiceprint, likely dropped).
- Decided against detecting a television automatically: playback cannot be told from a live voice reliably by sound, and a wrong guess would hide real people. A music detector and a "sounds like the TV is on, switch?" hint are possible later.
- Install: the manifest is now linked from the page, and a banner offers installation (system dialog on Android/desktop Chrome, instructions on iPhone Safari). The owner confirmed installation on a real phone. The service worker is deliberately not registered.
- Reached over HTTPS at the owner's domain through nginx on another host (`HOST` in `.env`); captions, the voice wizard and voice labels were confirmed there on a real phone with a real voice.

### Test suite (built 2026-11-28)

- 160 tests after sound labels were added: 36 unit, 58 API, 18 browser, 48 for the speech container, plus 4 optional ones against the running container with a real recording. Commands and what each layer covers are in the README under Tests.
- Checked: all pass; the browser tests passed three times in a row; six rules were deliberately broken one at a time (voice match threshold, a voiceprint leaking to the browser, history readable by another account, live captions readable without a share, changing your own permission, unknown voices passing in Known voices mode) and each was caught.
- Writing the tests found three faults, all fixed:
  1. When the speech container could not be reached, the relay never closed the browser's connection, so the screen said "Listening" indefinitely. Node's WebSocket raises only `error`, not `close`, for a connection that never opens. The screen now says "Reconnecting" and retries.
  2. Messages (toasts) appeared at the bottom of the screen and covered Start and Stop on a phone for five seconds, for instance right after choosing a listening mode. They now appear just below the header.
  3. The speech container corrupted audio sent in pieces with an odd number of bytes. The app's own browser code never does that, so only other programs using the container were affected.
- Not covered: Safari and Firefox (Chromium only); the Deepgram path beyond what the app decides before contacting Deepgram; the `cpu` profile; real microphones, rooms and phones; the nginx/HTTPS setup; CI.

### Sound labels (built 2026-11-28, owner's request)

- The speech container reports everyday sounds; the app shows them between the captions (alerts in a stronger colour, with a vibration), saves them to history in square brackets, shows only alerts in Known voices mode, and has a per-person switch in Settings. The list is in `stt/sounds.py`.
- Model: Zipformer audio tagging, small, from the k2 project (Apache 2.0, 27 MB, about 0.1 s of one CPU core per second of audio). The first choice, CED, recognised the samples well but its code repository says GPL-3.0 while its model page says Apache-2.0, so it was dropped. The owner asked whether the project could simply change licence: it could, but the Apache model also did better on the same clips (69 against 47 of 90 before tuning), so there was no reason to.
- Measured with `stt/sounds.py` as committed, playing each clip through the same once-a-second, four-second window the server uses: 162 clips of 27 kinds from the ESC-50 research set (not in the repository: its licence is non-commercial) and five recordings of speech. 89 of 96 expected sounds were announced. Misses: alarm clock 3 of 6, car horn, thunder, sneezing and breaking glass 1 of 6 each. Wrong alerts: 2 (alarm clock announced as phone and as smoke alarm). Other wrong labels on 12 kinds of non-target noise (72 clips): thunder for rain and for wind, music for church bells, dog and whistling for a creaking door. Speech only: nothing announced.
- Checked live against the running container: a dog bark was announced 0.9 s in, a smoke alarm 0.9 s in as an alert, laughter among speech at 1.9 s, and plain speech produced no sounds. The screen was checked at 412 px.
- Not yet checked: a real doorbell and a real phone ringing (no recordings were available, so those two thresholds are untested); real rooms; whether vibration works on the owner's phones; how often labels are wrong over an evening of ordinary use.
- Open question for the owner: captions pause themselves after ten minutes without speech (a sound now also counts). That was to protect cloud credit. With local speech and sound alerts it may be better to keep listening, at the cost of battery and about 115 MB an hour of data.
- To re-measure after changing thresholds: fetch ESC-50 (`github.com/karolpiczak/ESC-50`, `meta/esc50.csv` and `audio/`), and for each clip feed one-second steps of a four-second window to `sounds.Tagger(...).scores()` and `SoundTracker.update()`, as `stt/tests/test_sounds.py` does for the example recordings in the image.

### On the back burner: second-microphone merge (owner's idea)

Let a reader's device listen as well, and merge the two transcripts so that each sentence comes from whichever microphone heard it better. Sketch: both streams reach the same server, so sentences share a clock; match sentences that overlap in time, keep the louder (or more confident) one, keep sentences only one microphone caught, and take the speaker label from the better copy. Show the fastest version live and write the merged version to history. Risks: sentence boundaries differ between microphones, and a failed match shows a line twice. Needs real two-phone recordings to tune, so do it after simple sharing has been tried on two phones.

### Considered and dropped: Android Auto (2026-11-28)

The owner asked whether the app could run on an Android Auto screen. It cannot: Android Auto only runs native Android apps in fixed categories (navigation, media, messaging, points of interest, smart home, weather), there is no category a caption app fits, and a web app cannot be shown there even when wrapped as an Android app. Google's driving rules also rule out free-flowing text to read while the car is moving. Parked-only browsers exist in beta on cars with Google built-in and were still "coming soon" for phone-projected Android Auto in late October 2026. Decision: not pursuing it. A passenger can already read captions on a phone, with live sharing if someone else's phone is the microphone; that has not been tried in a moving car.

## Not yet checked

1. **Real Deepgram end to end** (only if Deepgram is used). The token grant call and the live message shapes are written from the current docs but have not run against the real service. Check: token minting with a real key, interim/final behaviour, `diarize`, `keyterm`, `utterance_end_ms`, and reconnection after a network drop.
2. **Docker `https` profile.** Checked on 2026-11-28 under Docker Desktop (WSL2): the image builds, the container runs as `node` (uid 1000) and writes `/data`, the healthcheck reports healthy, sign-in and history work, and data survives a container restart. Still unchecked: the `https` profile obtaining a certificate with a real `DOMAIN`.
3. **iPhone/iPad Safari.** Safari records MP4/AAC, not WebM. Deepgram should detect the container, but confirm on a real device. Also confirm the screen stays awake and the app installs to the home screen.
4. **Android Chrome** on the father's actual phone, including install to home screen and behaviour when the screen locks.
5. The confirmation dialog and the dropdown were screenshotted mid-animation; confirm they look right at rest.

## Next steps, in order

1. Try live sharing on two real phones, and decide whether a reader's device should show a named person's captions automatically instead of offering a banner.
2. Test on the father's phone in a real conversation; tune text size defaults and line-breaking from what he finds readable.
3. Create his account and have the family teach their voices.
4. Tag a first release (`git tag v0.2.0 && git push origin v0.2.0`) once the above has settled; that publishes `:0.2.0` and `:latest`.

## Decisions already made (and why)

- One Nuxt app with Nitro API, not separate services: one container, no CORS.
- Deepgram first: largest no-card credit (about $200, no expiry at the time of writing). Token minting instead of relaying audio: less code, lower latency.
- Username/password with admin-created accounts: no public sign-up because every account spends the owner's speech credit.
- SQLite via `node:sqlite`: no native module to compile in the image.
- Retention options fixed at 6h, 12h, 1d, 7d, 30d; default 7d; chosen per user in Settings.
- Captions auto-pause after 10 minutes without speech, to avoid draining credit if left running.

## Known gaps and ideas

- **Provider adapter.** The plan was to compare Deepgram with AssemblyAI Universal-Streaming and Soniox on real conversations. Deepgram specifics currently live in `server/api/stt/token.post.ts` and `onMessage()` in `useCaptions.ts`; extract an interface before adding a second provider.
- Unsaved lines are queued in memory only; a page reload while offline loses them. Consider persisting the queue.
- **Mobile data.** The phone sends raw audio the whole time it is listening, silence included: 32 kB a second, about 115 MB an hour. That is nothing on home Wi-Fi and a real cost on a phone plan. Two ways to cut it, which can be combined: run the speech detector on the phone and send audio only while someone is talking (what Google's Live Transcribe did to save data; helps most in quiet rooms and costs some battery), or compress the audio before sending (roughly ten times smaller all the time; needs a browser audio encoder, whose support on iPhone Safari has not been checked, and decoding on the server). The owner wants this on the list; worth doing once the app is used away from home.
- No linter or type checker.
- CI and publishing (2026-11-28): `.github/workflows/ci.yml` passed on its first run (tests 74 s, app image 54 s, speech image 230 s) and published `ghcr.io/ikluhsman/what:main` and `ghcr.io/ikluhsman/what-stt:main`, both pullable without signing in. Images are 64-bit Intel/AMD only. A failed step's log text can only be read when signed in to GitHub (`gh auth login` is still not done on the owner's machine); the step name is visible without.
- The daily cap trusts the browser's heartbeats. Server-side metering would need the audio relayed through the backend.
- No export of a conversation (copy or share) yet.
- A screen that shows only the latest sentence in very large type might suit a phone held at arm's length.
