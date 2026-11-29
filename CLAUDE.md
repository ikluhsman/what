# What? — project notes for Claude Code

Live-caption web app for a hard-of-hearing person (the owner's father is the first user). Self-hosted with Docker Compose; published as MIT so others can self-host. The displayed name is "What?"; the repo, package, image and cookie use `what`.

Read `README.md` for the user-facing description and `HANDOFF.md` for current status and next steps.

## Commands

- `npm install` — install (runs `nuxt prepare`)
- `npm run dev` — dev server on :3000, reads `.env`
- `npm run build` — production build to `.output/`
- `npm start` — run the build, reads `.env` if present
- CI (`.github/workflows/ci.yml`): tests on every push and pull request; images published to `ghcr.io/ikluhsman/what` and `ghcr.io/ikluhsman/what-stt` from `main` (`:main`) and from `v*` tags. `docker compose` uses those names, so `--build` tags a local build with them and `pull` fetches the published ones.
- `docker compose --profile gpu up -d --build` — the supported way to run it with local speech (`--profile cpu` without an NVIDIA GPU; no profile for Deepgram only)

- `npm test` — unit tests, then build, then API tests (seconds; run this after any server change)
- `npm run test:e2e` — browser tests (Playwright, headless Chromium, phone width)
- `npm run test:stt` — speech container logic, inside the `what-stt` image, against the working copy of `stt/server.py`
- `npm run test:all` — all of the above; `npm run test:speech` checks the running speech container with a real recording

Node 22.13+ is required (`node:sqlite`). There is no linter or type checker yet (`nuxt typecheck` needs `vue-tsc`, which is not installed).

## Tests

- Every test file starts its own app process (`tests/helpers/app.ts`: built `.output`, spare port, temporary `DATA_DIR`) and usually its own stand-in speech service (`tests/helpers/fake-stt.ts`). Tests must never point at the running compose stack or its volumes.
- API and browser tests run the **built** app, so rebuild after changing server or app code (`npm test` and `npm run test:e2e` do).
- The stand-in speech service mirrors `stt/server.py`'s messages. If the protocol changes, change both, and `tests/speech` is what proves the real container still agrees.
- Voiceprints in tests come from `tests/helpers/voices.ts`: `voice(person, take)` gives the same person on different occasions (similarity about 0.7 to 0.9) and unrelated vectors for different people.
- In browser tests, messages (toasts) appear twice in the page, once for screen readers: match them with `getByText(text, { exact: true })`. People rows are found inside `getByRole('main')` for the same reason.
- When a rule matters (privacy, permissions, what reaches the browser), check the test can fail: break the rule, see the test go red, restore. This was done for six rules when the suite was written.

## Architecture

- **One Nuxt 4 app, SPA mode (`ssr: false`).** Interface in `app/`, API in `server/api/` (Nitro). One container.
- **Speech, two providers (`STT_PROVIDER`):**
  - `local` (the owner's choice: conversations must not leave the network). `stt/` is a Python container: `stt/server.py` takes 16 kHz mono PCM over WebSocket, cuts it into utterances with Silero VAD, and recognises them with NVIDIA Parakeet through `onnx-asr` on the GPU (CPU fallback). It re-runs recognition on the growing utterance for interim text. The browser captures PCM with `public/pcm-worklet.js` and sends it to `server/routes/api/stt/stream.ts`, a Nitro WebSocket relay to `STT_URL`; the speech container is never exposed. `/api/stt/token` returns a 60-second HMAC ticket (`server/utils/sttToken.ts`) that the relay checks on upgrade. No keyterms and no daily cap in this mode.
  - **Voice labels (local only):** with `/ws?speakers=1` the speech container adds a 256-number voiceprint (WeSpeaker ResNet34, CPU) to each `final` with a second or more of speech. The relay strips it and turns it into `speaker: {name}` (a registered person's stored voiceprint matched, cosine 0.45 or more), `{index}` (an unknown voice, grouped per session in memory) or nothing (too short to tell). All of that is in `server/utils/voice.ts`: thresholds, `SessionSpeakers`, enrollment. The wizard (`app/components/VoiceWizard.vue`, `useVoiceSession.ts`) uses relay modes `enroll` and `verify`, then `POST /api/voice`. Table `voiceprints` (one row per user, `shared` flag); `users.voice_labels` is the per-user switch; `segments.speaker_name` keeps the name in history.
  - `deepgram` (cloud). `server/api/stt/token.post.ts` mints a 60-second JWT (`POST /v1/auth/grant`) and builds the `wss://api.deepgram.com/v1/listen?...` URL. The browser opens that WebSocket itself with subprotocols `['bearer', token]` and streams `MediaRecorder` chunks every 250 ms. In this mode the server never sees audio.
- **Captions:** `app/composables/useCaptions.ts` holds module-level state so captioning continues across page changes. Interim results show dimmed; `is_final` text is appended to the open line; a line closes on `speech_final`, `UtteranceEnd`, a speaker change or 420 characters. Closed lines are queued and posted to history every 4 seconds.
- **Auth:** `nuxt-auth-utils` sealed cookie sessions, secret from `NUXT_APP_SECRET`. `requireUser()` in `server/utils/auth.ts` re-checks the user row and `session_version` on every request, so password changes and deletions revoke sessions. No public sign-up; admins create users, and any admin can grant or revoke `is_admin` on another account (`PATCH /api/admin/users/:id`), never on their own. The cookie's `isAdmin` is only a display hint: `server/plugins/session.ts` refreshes it from the database on every session fetch, and `app/plugins/session-refresh.client.ts` re-fetches when the app returns to the foreground (without clearing the session if that request fails, unlike `useUserSession().fetch()`).
- **Data:** `node:sqlite`, file at `$DATA_DIR/what.sqlite`. Schema in `server/utils/db.ts`: `users`, `conversations`, `segments`, `usage`. Timestamps are epoch milliseconds.
- **Retention:** per-user `retention_hours`, allowed values in `shared/retention.ts`. `purgeExpired()` runs at startup, every 15 minutes, and immediately when a user shortens the setting.
- **Usage cap:** browser posts 30-second heartbeats to `/api/stt/heartbeat`; token minting refuses when the day's cap is used.

## Rules to keep

- Every query on `conversations` or `segments` must filter by the signed-in `user_id`. Admin endpoints must never return transcript text.
- **Sounds (local only):** `stt/sounds.py` holds the list of reported sounds (label, text, AudioSet classes, threshold, alert, group) and `SoundTracker`, which announces a sound once when it starts. `stt/server.py` keeps the last 4 s of audio and runs the classifier (Zipformer audio tagging through `sherpa-onnx`, CPU) once a second when asked with `?sounds=1`. The relay asks when `users.sound_labels` is set, passes `{type: 'sound', label, text, alert}` on (alerts only in `known` mode) and to live readers. `useCaptions.addSound()` makes it a line of its own (`CaptionLine.sound`), saved to history as `[Text]`; `SoundLine.vue` draws it and holds the icon list. Thresholds were measured, not guessed: change them only with the evaluation described in HANDOFF.md.
- When choosing a model, check the licence on both its code repository and its model page before using it; they have differed (CED: GPL-3.0 and Apache-2.0).
- **Listening modes (local only):** `listenMode` in `useCaptions.ts` (`everyone` | `known` | `tv`, stored in `localStorage`) is sent to the relay as `?listen=`; changing it reconnects. `known`: the relay holds interim text until an interim voiceprint matches a registered voice, and drops finals that do not match (short replies allowed within 4 s of a match). It also asks the speech container for `recent=1`: interims of a long utterance then carry a voiceprint of only its last 3 s, and `followKnownVoice()` sends `{type:'cut', utterance, at}` upstream when that disagrees with the rest (a known voice starting inside television sound, or television carrying on after a known voice), so the two parts become separate utterances and are judged separately. The speech container knows nothing of who is known; it only describes and cuts. `tv`: speech container profile `tv` (shorter utterances), no voiceprints, and the client never queues lines for history. All of the filtering is in `translate()` in `server/routes/api/stt/stream.ts`.
- The relay must rebuild every message it forwards (never pass the speech container's JSON through), because interim and final messages can carry voiceprints.
- **Live sharing (local only):** the relay publishes each interim/final message of a `live` session to `server/utils/live.ts`, an in-memory hub keyed by the owner's user id (last 40 finals kept for late joiners, cleared when the owner stops). Readers connect to `server/routes/api/live/watch.ts` with a ticket from `/api/live/ticket`; `live_shares(owner_id, viewer_id)` is the permission and is checked on upgrade. `useCaptions.watch()` puts a device in `watching` status: same line logic and history saving, no microphone. `/api/live` (polled by the caption screen every 6 s) lists people, shares and who is live. After each poll `useCaptions.autoWatch()` starts watching a live sharer by itself if the device is idle; `declinedLive` holds people whose captions were stopped here while still live (no auto-start until they stop and start again), and a watch that began by itself ends 15 s after the owner stops (`AUTO_WATCH_END_MS`).
- Voiceprints never leave the server: not to browsers, not in logs, not through admin endpoints. A person can only enroll their own voice. Other accounts' captions may use a voiceprint only when its `shared` flag is set.
- New columns on existing tables go in `ADDED_COLUMNS` in `server/utils/db.ts` (SQLite has no ADD COLUMN IF NOT EXISTS).
- Never send `DEEPGRAM_API_KEY` to the browser or log it. Never store audio: in local mode it passes through the relay and the speech container in memory only.
- Messages from the browser to the local relay are binary PCM only; control messages are not supported there.
- All configuration comes from environment variables read in `server/utils/config.ts`; document any new one in `.env.example` and the README table.
- Errors use h3 `createError({ statusCode, statusMessage })`; the client shows `statusMessage`, so write it as a sentence a non-technical person can read.
- The primary user is older and hard of hearing: large text, high contrast, few controls, plain words. Check new screens at 412 px wide and at desktop width.
- A new MediaRecorder must be created for each WebSocket connection, because only the first chunk of a WebM stream carries the header.

## Version notes (verified November 2026)

- `nuxt-auth-utils` 0.6 seals sessions from `NUXT_APP_SECRET`; `NUXT_SESSION_PASSWORD` is no longer read.
- `@vite-pwa/nuxt` 2.x uses the `generateSW` option; `workbox` is deprecated.
- `@vite-pwa/nuxt` builds `manifest.webmanifest` and `sw.js` but, in this SPA setup, neither links the manifest from the page nor registers the service worker. The manifest is linked by hand in `nuxt.config.ts` (`app.head.link`), which is all browsers need to offer installation. The service worker is deliberately left unregistered: the app cannot work offline anyway, and a cached shell would show stale versions after each deploy.
- Nitro 2.14 ships h3 1.15, where `createError` takes `statusCode`.
- Deepgram token grant accepts `ttl_seconds` from 1 to 3600 (default 30) and the API key needs the Member role or higher.
