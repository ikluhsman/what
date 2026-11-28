// Relays microphone audio from a signed-in browser to the local speech
// container and passes the recognised text back. Audio is forwarded as it
// arrives and is never written to disk or logged.
//
// Modes (?mode=):
//   live     captions; adds a speaker label to each line when voice labels are on
//   enroll   the "teach my voice" wizard: collects voiceprint clips for POST /api/voice
//   verify   the wizard's final check: says whether each utterance matches the stored voice
//
// Voiceprints from the speech container stop here. They are never sent to the browser.
type Mode = 'live' | 'enroll' | 'verify'

interface Link {
  upstream: WebSocket
  backlog: Uint8Array[]
  userId: number
  mode: Mode
  speakers: SessionSpeakers | null
}

const links = new Map<string, Link>()
const MAX_BACKLOG = 200 // about 20 seconds of audio while the upstream connects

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
  return { user, mode: (mode === 'enroll' || mode === 'verify' ? mode : 'live') as Mode }
}

/** Rewrites one message from the speech container for the browser. */
function translate(link: Link, raw: string): { data: string, kind: string } {
  let msg: any
  try { msg = JSON.parse(raw) }
  catch { return { data: raw, kind: '' } }
  if (msg?.type !== 'final') return { data: raw, kind: String(msg?.type || '') }

  const vector = toVector(msg.embedding)
  const voiced = Number(msg.voiced) || 0
  const out: Record<string, unknown> = { type: 'final', text: String(msg.text || '') }

  if (link.mode === 'live') {
    if (vector && link.speakers) out.speaker = link.speakers.identify(vector, voiced)
  }
  else if (out.text) {
    if (link.mode === 'enroll') out.enroll = addEnrollmentClip(link.userId, vector, voiced, Number(msg.level))
    else out.verify = { match: !!vector && matchesOwnVoice(link.userId, vector), heard: !!vector }
  }
  return { data: JSON.stringify(out), kind: 'final' }
}

export default defineWebSocketHandler({
  upgrade(request) {
    if (!ticket(request.url).user) return new Response('Sign in required.', { status: 401 })
  },

  open(peer) {
    const { user, mode } = ticket(peer.request?.url)
    if (!user) { peer.close(1008, 'Sign in required'); return }

    const wantVoices = mode !== 'live' || !!user.voice_labels
    if (mode === 'enroll') beginEnrollment(user.id)

    const upstream = new WebSocket(appConfig().sttUrl + (wantVoices ? '?speakers=1' : ''))
    upstream.binaryType = 'arraybuffer'
    const link: Link = {
      upstream,
      backlog: [],
      userId: user.id,
      mode,
      speakers: mode === 'live' && wantVoices ? new SessionSpeakers(knownVoicesFor(user.id)) : null
    }
    links.set(peer.id, link)
    if (mode === 'live') setLive(user.id, true)

    upstream.onopen = () => {
      for (const chunk of link.backlog) upstream.send(chunk)
      link.backlog = []
    }
    upstream.onmessage = (e) => {
      if (typeof e.data !== 'string') return
      const { data, kind } = translate(link, e.data)
      peer.send(data)
      // People this person shares with read the same captions as they happen.
      if (link.mode === 'live' && (kind === 'interim' || kind === 'final')) publish(link.userId, data, kind === 'final')
    }
    upstream.onerror = () => { /* onclose follows */ }
    upstream.onclose = () => {
      if (links.get(peer.id) !== link) return
      links.delete(peer.id)
      if (link.mode === 'live') setLive(link.userId, false)
      console.error('[what] Local speech service closed the connection or could not be reached.')
      try { peer.close(1013, 'Speech service unavailable') }
      catch { /* peer already gone */ }
    }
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
