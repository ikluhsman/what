// Relays microphone audio from a signed-in browser to the local speech
// container and passes the recognised text back. Audio is forwarded as it
// arrives and is never written to disk or logged.
//
// Modes (?mode=):
//   live     captions; adds a speaker label to each line when voice labels are on
//   enroll   the "teach my voice" wizard: collects voiceprint clips for POST /api/voice
//   verify   the wizard's final check: says whether each utterance matches the stored voice
//
// Live captions can be narrowed with ?listen=:
//   everyone (default)  everything that is heard
//   known               only people whose voice What? knows; a television, the radio and
//                       strangers are left out. A known voice that starts in the middle of
//                       unbroken sound (talking over the television) is followed by asking
//                       the speech container to begin a new sentence where that voice begins,
//                       and another where it stops.
//   tv                  everything, cut into shorter pieces for unbroken programme speech,
//                       without speaker labels
//
// When the person has sounds switched on, the speech container also reports
// everyday sounds (a doorbell, laughter, a dog). In known-voices mode only the
// ones marked as alerts are passed on, so a television's music stays out but a
// smoke alarm does not.
//
// Voiceprints from the speech container stop here. They are never sent to the browser.
type Mode = 'live' | 'enroll' | 'verify'
type Listen = 'everyone' | 'known' | 'tv'

interface Link {
  upstream: WebSocket
  backlog: Uint8Array[]
  userId: number
  mode: Mode
  listen: Listen
  labels: boolean
  sounds: boolean
  speakers: SessionSpeakers | null
  /** known-voices mode: the utterance in progress has been recognised as a known person */
  utteranceKnown: boolean
  lastKnownAt: number
  /** known-voices mode: how many times running the last few seconds of this utterance have sounded like someone else */
  gone: { utterance: number, checks: number } | null
}

const links = new Map<string, Link>()
const MAX_BACKLOG = 200 // about 20 seconds of audio while the upstream connects
/** A remark too short to recognise is kept in known-voices mode when it follows a known voice this closely. */
const SHORT_REPLY_WINDOW_MS = 4000

function drop(peerId: string) {
  const link = links.get(peerId)
  if (!link) return
  links.delete(peerId)
  if (link.mode === 'live') setLive(link.userId, false)
  try { link.upstream.close() }
  catch { /* already closed */ }
}

function ticket(url: string | undefined) {
  const params = new URL(url || '/', 'http://localhost').searchParams
  const userId = appConfig().sttProvider === 'local' ? verifySttToken(params.get('token')) : null
  const user = userId ? findUserById(userId) : undefined
  const mode = params.get('mode')
  const listen = params.get('listen')
  return {
    user,
    mode: (mode === 'enroll' || mode === 'verify' ? mode : 'live') as Mode,
    listen: (listen === 'known' || listen === 'tv' ? listen : 'everyone') as Listen
  }
}

const CLEAR = JSON.stringify({ type: 'final', text: '' }) // tells the browser to drop any interim text
/** How many interim results in a row must say "the known voice has gone" before the sentence is ended there. */
const GONE_CHECKS = 2

/** Asks the speech container to end the utterance in progress at a point in the past and start a new one there. */
function cut(link: Link, utterance: number, at: number) {
  if (link.upstream.readyState === WebSocket.OPEN) link.upstream.send(JSON.stringify({ type: 'cut', utterance, at }))
}

/**
 * Known-voices mode, for sound that does not pause (someone talking over a
 * television). The words of an utterance are judged by the voice at its start,
 * so a known voice that begins part-way through would be lost, and a television
 * that carries on after it would be shown. The speech container also describes
 * the voice of just the last few seconds; when that disagrees with the rest,
 * the utterance is cut at the point where those seconds begin.
 */
function followKnownVoice(link: Link, msg: any, whole: Float32Array | null, wholeIsKnown: boolean) {
  const recent = toVector(msg?.recent)
  const utterance = Number(msg?.utterance)
  const at = Number(msg?.recent_from)
  if (!recent || !link.speakers || !Number.isInteger(utterance) || !(at > 0)) { link.gone = null; return }

  if (!link.utteranceKnown) {
    link.gone = null
    // Not shown so far, and the whole of it is not a known voice, but its last seconds are.
    if (!wholeIsKnown && link.speakers.knownMatch(recent, Number(msg?.recent_voiced) || 0)) cut(link, utterance, at)
    return
  }
  // Shown so far. Have the last seconds stopped being anyone we know?
  if (!link.speakers.knownGone(recent, whole)) { link.gone = null; return }
  if (link.gone?.utterance !== utterance) link.gone = { utterance, checks: 0 }
  if (++link.gone.checks >= GONE_CHECKS) {
    // Cut where the seconds of this check begin, not the first one's. The first
    // doubt comes while the known voice is still in half of those seconds;
    // measured, cutting there lost the person's last word or two, and cutting
    // here lets in at most a word or two of what followed.
    cut(link, utterance, at)
    link.gone = null
  }
}

/** Rewrites one message from the speech container for the browser. Null means: send nothing. */
function translate(link: Link, raw: string): { data: string, kind: string } | null {
  let msg: any
  try { msg = JSON.parse(raw) }
  catch { return null }
  const kind = String(msg?.type || '')
  const text = String(msg?.text || '')
  const vector = toVector(msg?.embedding)
  const voiced = Number(msg?.voiced) || 0

  if (kind === 'interim') {
    if (link.mode === 'live' && link.listen === 'known') {
      // Hold the words back until the voice has been recognised.
      const wholeIsKnown = !!vector && !!link.speakers?.knownMatch(vector, voiced)
      followKnownVoice(link, msg, vector, wholeIsKnown)
      if (wholeIsKnown) link.utteranceKnown = true
      if (!link.utteranceKnown) return null
    }
    return { data: JSON.stringify({ type: 'interim', text }), kind }
  }
  if (kind === 'sound') {
    if (link.mode !== 'live' || !link.sounds) return null
    const label = String(msg?.label || '').slice(0, 40)
    const described = text.slice(0, 60)
    const alert = msg?.alert === true
    if (!label || !described || (link.listen === 'known' && !alert)) return null
    return { data: JSON.stringify({ type: 'sound', label, text: described, alert }), kind }
  }
  if (kind !== 'final') return { data: JSON.stringify({ type: kind }), kind }

  const out: Record<string, unknown> = { type: 'final', text }
  if (link.mode === 'live') {
    const label = vector && link.speakers ? link.speakers.identify(vector, voiced) : null
    if (link.listen === 'known') {
      const shown = link.utteranceKnown
      link.utteranceKnown = false
      link.gone = null
      const known = !!label && 'name' in label
      // Too short to recognise: keep it only as a quick reply right after a known voice.
      const shortReply = !vector && !!text && Date.now() - link.lastKnownAt < SHORT_REPLY_WINDOW_MS
      if (!known && !shortReply) return shown ? { data: CLEAR, kind } : null
      if (known) link.lastKnownAt = Date.now()
    }
    if (label && link.labels) out.speaker = label
  }
  else if (text) {
    if (link.mode === 'enroll') out.enroll = addEnrollmentClip(link.userId, vector, voiced, Number(msg.level))
    else out.verify = { match: !!vector && matchesOwnVoice(link.userId, vector), heard: !!vector }
  }
  return { data: JSON.stringify(out), kind }
}

export default defineWebSocketHandler({
  upgrade(request) {
    if (!ticket(request.url).user) return new Response('Sign in required.', { status: 401 })
  },

  open(peer) {
    const { user, mode, listen } = ticket(peer.request?.url)
    if (!user) { peer.close(1008, 'Sign in required'); return }

    // Voiceprints are needed for the wizard, for labels, and to pick out known voices.
    const labels = mode === 'live' && listen !== 'tv' && (!!user.voice_labels || listen === 'known')
    const wantVoices = mode !== 'live' || labels
    if (mode === 'enroll') beginEnrollment(user.id)

    const sounds = mode === 'live' && !!user.sound_labels
    const query = [
      wantVoices ? 'speakers=1' : '',
      mode === 'live' && listen === 'known' ? 'recent=1' : '',
      mode === 'live' && listen === 'tv' ? 'profile=tv' : '',
      sounds ? 'sounds=1' : ''
    ].filter(Boolean).join('&')
    const upstream = new WebSocket(appConfig().sttUrl + (query ? `?${query}` : ''))
    upstream.binaryType = 'arraybuffer'
    const link: Link = {
      upstream,
      backlog: [],
      userId: user.id,
      mode,
      listen,
      labels,
      sounds,
      speakers: labels ? new SessionSpeakers(knownVoicesFor(user.id)) : null,
      utteranceKnown: false,
      lastKnownAt: 0,
      gone: null
    }
    links.set(peer.id, link)
    if (mode === 'live') setLive(user.id, true)

    upstream.onopen = () => {
      for (const chunk of link.backlog) upstream.send(chunk)
      link.backlog = []
    }
    upstream.onmessage = (e) => {
      if (typeof e.data !== 'string') return
      const out = translate(link, e.data)
      if (!out) return
      peer.send(out.data)
      // People this person shares with read the same captions as they happen.
      if (link.mode === 'live' && (out.kind === 'interim' || out.kind === 'final' || out.kind === 'sound')) publish(link.userId, out.data, out.kind === 'final' && out.data !== CLEAR)
    }
    // The speech service went away or was never there. A connection that fails
    // to open raises only "error" in Node's WebSocket; no "close" follows.
    const fail = () => {
      if (links.get(peer.id) !== link) return
      links.delete(peer.id)
      if (link.mode === 'live') setLive(link.userId, false)
      console.error('[what] Local speech service closed the connection or could not be reached.')
      try { upstream.close() }
      catch { /* never opened */ }
      // 1013 "try again later": the browser shows "Reconnecting" and retries.
      try { peer.close(1013, 'Speech service unavailable') }
      catch { /* peer already gone */ }
    }
    upstream.onerror = fail
    upstream.onclose = fail
  },

  message(peer, message) {
    const link = links.get(peer.id)
    if (!link) return
    const chunk = message.uint8Array()
    if (link.upstream.readyState === WebSocket.OPEN) link.upstream.send(chunk)
    else if (link.backlog.length < MAX_BACKLOG) link.backlog.push(chunk)
  },

  close(peer) { drop(peer.id) },
  error(peer) { drop(peer.id) }
})
