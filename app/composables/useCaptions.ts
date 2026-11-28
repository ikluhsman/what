import type { SegmentInput } from '#shared/types'

export interface CaptionLine {
  id: number
  speaker: number | null
  /** Name of a recognised registered person (local speech with voice labels). */
  speakerName: string | null
  text: string
  at: number
  open: boolean
}

type Status = 'idle' | 'connecting' | 'listening' | 'reconnecting'

const HEARTBEAT_SECONDS = 30
const SILENCE_PAUSE_MS = 10 * 60 * 1000
const MAX_LINE_CHARS = 420
const MAX_LINES_ON_SCREEN = 400

function pref(key: string, fallback: string): string {
  try { return localStorage.getItem(key) ?? fallback }
  catch { return fallback }
}
function setPref(key: string, value: string) {
  try { localStorage.setItem(key, value) }
  catch { /* private mode: keep the value in memory only */ }
}

// State lives at module level so captions keep running while the person
// looks at History or Settings and comes back.
const status = ref<Status>('idle')
const notice = ref('')
const lines = ref<CaptionLine[]>([])
const interim = ref('')
const devices = ref<MediaDeviceInfo[]>([])
const deviceId = ref(pref('what:mic', ''))
const saveEnabled = ref(pref('what:save', '1') === '1')
const fontSize = ref(Number(pref('what:font', '34')) || 34)
const remainingSeconds = ref<number | null>(null)
const unsaved = ref(0)

let stream: MediaStream | null = null
let recorder: MediaRecorder | null = null
let socket: WebSocket | null = null
let provider: 'deepgram' | 'local' = 'deepgram'
let audioCtx: AudioContext | null = null
let wakeLock: any = null
let wantListening = false
let conversationId: number | null = null
let creatingConversation: Promise<number> | null = null
let saveQueue: SegmentInput[] = []
let nextLineId = 1
let lastSpeechAt = 0
let reconnectAttempts = 0
let timers: ReturnType<typeof setInterval>[] = []
let reconnectTimer: ReturnType<typeof setTimeout> | null = null
let flushing = false

watch(deviceId, v => setPref('what:mic', v))
watch(saveEnabled, v => setPref('what:save', v ? '1' : '0'))
watch(fontSize, v => setPref('what:font', String(v)))

function currentLine(): CaptionLine | undefined {
  const last = lines.value[lines.value.length - 1]
  return last?.open ? last : undefined
}

function closeLine() {
  const line = currentLine()
  if (!line) return
  line.open = false
  if (saveEnabled.value && line.text.trim()) {
    saveQueue.push({ text: line.text.trim(), speaker: line.speaker, speakerName: line.speakerName, at: line.at })
    unsaved.value = saveQueue.length
  }
}

function appendFinal(text: string, speaker: number | null, speakerName: string | null = null) {
  let line = currentLine()
  if (line && (line.speaker !== speaker || line.speakerName !== speakerName || line.text.length + text.length > MAX_LINE_CHARS)) {
    closeLine()
    line = undefined
  }
  if (line) {
    line.text = `${line.text} ${text}`
  }
  else {
    lines.value.push({ id: nextLineId++, speaker, speakerName, text, at: Date.now(), open: true })
    if (lines.value.length > MAX_LINES_ON_SCREEN) lines.value.splice(0, lines.value.length - MAX_LINES_ON_SCREEN)
  }
}

function dominantSpeaker(words: any[] | undefined): number | null {
  if (!words?.length) return null
  const counts = new Map<number, number>()
  for (const w of words) {
    if (Number.isInteger(w?.speaker)) counts.set(w.speaker, (counts.get(w.speaker) || 0) + 1)
  }
  let best: number | null = null
  let max = 0
  for (const [speaker, n] of counts) if (n > max) { best = speaker; max = n }
  return best
}

// Messages from the local speech service: interim text for the utterance
// being spoken, then its final text. Utterances separated by only a short
// pause stay on one line; a longer pause starts a new one.
const LOCAL_LINE_GAP_MS = 2000
let lineGapTimer: ReturnType<typeof setTimeout> | null = null

function clearLineGap() {
  if (lineGapTimer) { clearTimeout(lineGapTimer); lineGapTimer = null }
}

function onLocalMessage(msg: any) {
  const text = String(msg.text || '').trim()
  if (msg.type === 'interim') {
    if (!text) return
    clearLineGap()
    lastSpeechAt = Date.now()
    interim.value = text
  }
  else if (msg.type === 'final') {
    interim.value = ''
    if (!text) return
    clearLineGap()
    lastSpeechAt = Date.now()
    // No label means the voice was too short to tell: keep it with the line
    // in progress rather than starting an unlabelled one.
    const open = currentLine()
    let speaker = open?.speaker ?? null
    let speakerName = open?.speakerName ?? null
    if (msg.speaker) {
      speakerName = typeof msg.speaker.name === 'string' ? msg.speaker.name : null
      speaker = speakerName === null && Number.isInteger(msg.speaker.index) ? msg.speaker.index : null
    }
    appendFinal(text, speaker, speakerName)
    lineGapTimer = setTimeout(() => { lineGapTimer = null; closeLine() }, LOCAL_LINE_GAP_MS)
  }
}

function onMessage(raw: string) {
  let msg: any
  try { msg = JSON.parse(raw) }
  catch { return }

  if (provider === 'local') {
    onLocalMessage(msg)
    return
  }

  if (msg.type === 'UtteranceEnd') {
    closeLine()
    return
  }
  if (msg.type !== 'Results') return

  const alt = msg.channel?.alternatives?.[0]
  const text = String(alt?.transcript || '').trim()
  if (text) lastSpeechAt = Date.now()

  if (msg.is_final) {
    interim.value = ''
    if (text) appendFinal(text, dominantSpeaker(alt.words))
    if (msg.speech_final) closeLine()
  }
  else if (text) {
    interim.value = text
  }
}

async function ensureConversation(): Promise<number> {
  if (conversationId) return conversationId
  creatingConversation ||= $fetch<{ id: number }>('/api/conversations', { method: 'POST' })
    .then((r) => { conversationId = r.id; return r.id })
    .finally(() => { creatingConversation = null })
  return creatingConversation
}

async function flushSaves() {
  if (flushing || !saveQueue.length) return
  flushing = true
  const batch = saveQueue.slice(0, 100)
  try {
    const id = await ensureConversation()
    await $fetch(`/api/conversations/${id}/segments`, { method: 'POST', body: { segments: batch } })
    saveQueue = saveQueue.slice(batch.length)
  }
  catch (err: any) {
    // Keep the lines queued and try again on the next tick, unless the
    // conversation itself is gone (deleted from History while running).
    if (err?.statusCode === 404) conversationId = null
    if (err?.statusCode === 401) notice.value = apiErrorMessage(err)
  }
  finally {
    unsaved.value = saveQueue.length
    flushing = false
  }
}

async function acquireWakeLock() {
  try {
    if ('wakeLock' in navigator && document.visibilityState === 'visible') {
      wakeLock = await (navigator as any).wakeLock.request('screen')
    }
  }
  catch { /* not supported or denied: the screen may dim, captions still run */ }
}

function onVisibility() {
  if (wantListening && document.visibilityState === 'visible') acquireWakeLock()
}

async function refreshDevices() {
  try {
    const all = await navigator.mediaDevices.enumerateDevices()
    devices.value = all.filter(d => d.kind === 'audioinput' && d.deviceId)
  }
  catch { devices.value = [] }
}

function pickMimeType(): string | undefined {
  const candidates = ['audio/webm;codecs=opus', 'audio/webm', 'audio/mp4', 'audio/ogg;codecs=opus']
  return candidates.find(t => typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(t))
}

function stopRecorder() {
  if (recorder && recorder.state !== 'inactive') {
    try { recorder.stop() }
    catch { /* already stopped */ }
  }
  recorder = null
  const ctx = audioCtx
  audioCtx = null
  if (ctx) ctx.close().catch(() => { /* already closed */ })
}

// Local speech takes raw 16 kHz PCM, which every browser can produce the
// same way; no container format to detect on the other end.
async function startPcm(ws: WebSocket, input: MediaStream) {
  const ctx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
  audioCtx = ctx
  await ctx.audioWorklet.addModule('/pcm-worklet.js')
  if (audioCtx !== ctx || socket !== ws) { ctx.close().catch(() => {}); return }
  const node = new AudioWorkletNode(ctx, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 })
  node.port.onmessage = (e) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(e.data)
  }
  ctx.createMediaStreamSource(input).connect(node)
  if (ctx.state === 'suspended') await ctx.resume()
}

function closeSocket() {
  const s = socket
  socket = null
  if (!s) return
  s.onclose = null
  s.onerror = null
  s.onmessage = null
  try {
    if (s.readyState === WebSocket.OPEN && provider === 'deepgram') s.send(JSON.stringify({ type: 'CloseStream' }))
    s.close()
  }
  catch { /* already closed */ }
}

function scheduleReconnect() {
  if (!wantListening || reconnectTimer) return
  stopRecorder()
  closeSocket()
  interim.value = ''
  status.value = 'reconnecting'
  const delay = Math.min(15000, 500 * 2 ** reconnectAttempts++)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    if (wantListening) connect()
  }, delay)
}

async function connect() {
  if (!stream) return
  let grant: { provider: 'deepgram' | 'local', token: string, url: string, remainingSeconds: number | null }
  try {
    grant = await $fetch('/api/stt/token', { method: 'POST' })
  }
  catch (err: any) {
    const code = err?.statusCode
    // Limits, missing key and lost sessions will not fix themselves: stop.
    if (code === 401 || code === 429 || code === 503) {
      await stop(apiErrorMessage(err, 'Captions could not start.'))
      return
    }
    scheduleReconnect()
    return
  }
  if (!wantListening || !stream) return
  remainingSeconds.value = grant.remainingSeconds

  provider = grant.provider
  let ws: WebSocket
  if (provider === 'local') {
    const target = new URL(grant.url, location.href)
    target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
    target.searchParams.set('token', grant.token)
    ws = new WebSocket(target)
    ws.binaryType = 'arraybuffer'
  }
  else {
    ws = new WebSocket(grant.url, ['bearer', grant.token])
  }
  socket = ws

  ws.onopen = () => {
    if (socket !== ws || !stream) return
    reconnectAttempts = 0
    status.value = 'listening'
    notice.value = ''
    if (provider === 'local') {
      startPcm(ws, stream).catch(() => {
        if (socket === ws) stop('This browser could not start audio capture.')
      })
      return
    }
    // A fresh recorder per connection, so each stream starts with its header.
    const mimeType = pickMimeType()
    const rec = new MediaRecorder(stream, mimeType ? { mimeType, audioBitsPerSecond: 32000 } : undefined)
    recorder = rec
    rec.ondataavailable = (e) => {
      if (e.data.size && ws.readyState === WebSocket.OPEN) ws.send(e.data)
    }
    rec.start(250)
  }
  ws.onmessage = e => typeof e.data === 'string' && onMessage(e.data)
  ws.onerror = () => { /* onclose follows and handles it */ }
  ws.onclose = () => {
    if (socket === ws) scheduleReconnect()
  }
}

async function start() {
  if (wantListening) return
  notice.value = ''
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof AudioWorkletNode === 'undefined') {
    notice.value = 'This browser cannot use the microphone here. The page must be opened over HTTPS in a current browser.'
    return
  }
  status.value = 'connecting'
  wantListening = true
  try {
    const audio: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
    if (deviceId.value) audio.deviceId = { exact: deviceId.value }
    try {
      stream = await navigator.mediaDevices.getUserMedia({ audio })
    }
    catch (err: any) {
      // The remembered microphone may have been unplugged: fall back to default.
      if (deviceId.value && (err?.name === 'OverconstrainedError' || err?.name === 'NotFoundError')) {
        deviceId.value = ''
        delete audio.deviceId
        stream = await navigator.mediaDevices.getUserMedia({ audio })
      }
      else {
        throw err
      }
    }
  }
  catch (err: any) {
    wantListening = false
    status.value = 'idle'
    notice.value = err?.name === 'NotAllowedError'
      ? 'Microphone access was blocked. Allow it for this site in the browser settings, then try again.'
      : 'No microphone could be opened. Check that one is connected.'
    return
  }

  await refreshDevices()
  stream.getAudioTracks()[0]?.addEventListener('ended', () => {
    if (wantListening) stop('The microphone was disconnected.')
  })

  lastSpeechAt = Date.now()
  reconnectAttempts = 0
  acquireWakeLock()
  document.addEventListener('visibilitychange', onVisibility)

  timers = [
    setInterval(flushSaves, 4000),
    setInterval(() => {
      if (provider === 'deepgram' && socket?.readyState === WebSocket.OPEN) socket.send(JSON.stringify({ type: 'KeepAlive' }))
    }, 5000),
    setInterval(async () => {
      if (status.value !== 'listening') return
      try {
        const r = await $fetch<{ remainingSeconds: number | null }>('/api/stt/heartbeat', { method: 'POST', body: { seconds: HEARTBEAT_SECONDS } })
        remainingSeconds.value = r.remainingSeconds
        if (r.remainingSeconds !== null && r.remainingSeconds <= 0) stop('Daily captioning limit reached. It resets at midnight UTC.')
      }
      catch { /* a missed heartbeat is not worth interrupting captions for */ }
    }, HEARTBEAT_SECONDS * 1000),
    setInterval(() => {
      if (wantListening && Date.now() - lastSpeechAt > SILENCE_PAUSE_MS) {
        stop('Paused after 10 minutes without speech. Press Start to continue.')
      }
    }, 30000)
  ]

  await connect()
}

async function stop(message = '') {
  wantListening = false
  timers.forEach(clearInterval)
  timers = []
  if (reconnectTimer) { clearTimeout(reconnectTimer); reconnectTimer = null }
  document.removeEventListener('visibilitychange', onVisibility)
  stopRecorder()
  closeSocket()
  stream?.getTracks().forEach(t => t.stop())
  stream = null
  try { await wakeLock?.release() }
  catch { /* already released */ }
  wakeLock = null
  interim.value = ''
  clearLineGap()
  closeLine()
  status.value = 'idle'
  notice.value = message
  await flushSaves()
  // The next Start begins a new conversation in History.
  if (!saveQueue.length) conversationId = null
}

async function changeDevice(id: string) {
  deviceId.value = id
  if (wantListening) {
    await stop()
    await start()
  }
}

function clearScreen() {
  closeLine()
  lines.value = []
  interim.value = ''
}

export function useCaptions() {
  return {
    status: readonly(status),
    notice,
    lines,
    interim: readonly(interim),
    devices: readonly(devices),
    deviceId: readonly(deviceId),
    saveEnabled,
    fontSize,
    remainingSeconds: readonly(remainingSeconds),
    unsaved: readonly(unsaved),
    start,
    stop,
    changeDevice,
    clearScreen,
    refreshDevices
  }
}
