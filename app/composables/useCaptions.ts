import type { SegmentInput } from '#shared/types'

export interface CaptionLine {
  id: number
  speaker: number | null
  /** Name of a recognised registered person (local speech with voice labels). */
  speakerName: string | null
  text: string
  at: number
  open: boolean
  /** Set when this is a sound such as a doorbell rather than speech; `text` then describes it. */
  sound: string | null
  /** A sound worth interrupting for. */
  alert: boolean
}

/** What the captions pay attention to. 'known' and 'tv' need the local speech service. */
export type ListenMode = 'everyone' | 'known' | 'tv'

type Status = 'idle' | 'connecting' | 'listening' | 'reconnecting' | 'watching'

const HEARTBEAT_SECONDS = 30
const SILENCE_PAUSE_MS = 10 * 60 * 1000
const MAX_LINE_CHARS = 420
const MAX_LINES_ON_SCREEN = 400
// A screen that began showing someone's captions by itself goes back to rest this long after they stop.
const AUTO_WATCH_END_MS = 15 * 1000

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
const listenMode = ref<ListenMode>((['everyone', 'known', 'tv'] as const).find(m => m === pref('what:listen', '')) ?? 'everyone')
const fontSize = ref(Number(pref('what:font', '34')) || 34)
const remainingSeconds = ref<number | null>(null)
const unsaved = ref(0)
// Set while this device is showing someone else's live captions instead of
// using its own microphone. `live` is whether that person is captioning now;
// `auto` is whether it began by itself, without anyone on this device asking.
const watching = ref<{ id: number, username: string, live: boolean, auto: boolean } | null>(null)
// People whose captions were stopped on this device while they were still
// captioning. They are not shown again by themselves until they stop and
// start again, or until someone here asks for them.
const declinedLive = ref<number[]>([])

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
let autoEndTimer: ReturnType<typeof setTimeout> | null = null
// The number of the last line read from each person whose captions were shown
// here. When the connection returns, the server repeats the recent lines; the
// ones up to this number are already on the screen and in history.
const lastLineRead = new Map<number, number>()
let flushing = false

watch(deviceId, v => setPref('what:mic', v))
watch(saveEnabled, v => setPref('what:save', v ? '1' : '0'))
watch(listenMode, v => setPref('what:listen', v))
watch(fontSize, v => setPref('what:font', String(v)))

function currentLine(): CaptionLine | undefined {
  const last = lines.value[lines.value.length - 1]
  return last?.open ? last : undefined
}

/** Whether what is on screen now goes to history. */
function keeping(): boolean {
  // Television is never kept in history. A device that is only reading someone
  // else's captions follows its own Save switch, whatever its own mode says.
  return saveEnabled.value && (watching.value ? true : listenMode.value !== 'tv')
}

function closeLine() {
  const line = currentLine()
  if (!line) return
  line.open = false
  if (keeping() && line.text.trim()) {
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
    lines.value.push({ id: nextLineId++, speaker, speakerName, text, at: Date.now(), open: true, sound: null, alert: false })
    if (lines.value.length > MAX_LINES_ON_SCREEN) lines.value.splice(0, lines.value.length - MAX_LINES_ON_SCREEN)
  }
}

// A sound that is not speech (a doorbell, laughter, a dog), shown between the
// captions the way television captions show [music]. It ends the line in
// progress, and is kept in history as its description in square brackets.
const SOUND_REPEAT_MS = 15_000

function addSound(label: string, text: string, alert: boolean) {
  const now = Date.now()
  const last = lines.value[lines.value.length - 1]
  if (last?.sound === label && now - last.at < SOUND_REPEAT_MS) return
  clearLineGap()
  closeLine()
  lastSpeechAt = now // someone or something is there: do not pause for silence
  lines.value.push({ id: nextLineId++, speaker: null, speakerName: null, text, at: now, open: false, sound: label, alert })
  if (lines.value.length > MAX_LINES_ON_SCREEN) lines.value.splice(0, lines.value.length - MAX_LINES_ON_SCREEN)
  if (keeping()) {
    saveQueue.push({ text: `[${text}]`, speaker: null, speakerName: null, at: now })
    unsaved.value = saveQueue.length
  }
  if (alert) {
    // A buzz for people who will not hear the doorbell or the alarm itself. Not every device can.
    try { navigator.vibrate?.([250, 120, 250]) }
    catch { /* not allowed just now */ }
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

  if (msg.type === 'live' && watching.value) {
    watching.value = { ...watching.value, live: !!msg.on }
    if (autoEndTimer) { clearTimeout(autoEndTimer); autoEndTimer = null }
    if (!msg.on) {
      interim.value = ''
      clearLineGap()
      closeLine()
      // Nobody here asked for these captions, so do not keep the screen awake
      // waiting for more. The pause allows for a dropped connection on their side.
      if (watching.value.auto) {
        autoEndTimer = setTimeout(() => {
          autoEndTimer = null
          if (watching.value?.auto && !watching.value.live) stop()
        }, AUTO_WATCH_END_MS)
      }
    }
    return
  }
  if (msg.type === 'sound') {
    if (typeof msg.label === 'string' && typeof msg.text === 'string' && msg.text) addSound(msg.label, msg.text, msg.alert === true)
    return
  }
  if (watching.value && msg.type === 'final' && typeof msg.seq === 'number') {
    if (msg.seq <= (lastLineRead.get(watching.value.id) ?? 0)) return
    lastLineRead.set(watching.value.id, msg.seq)
  }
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
  if ((wantListening || watching.value) && document.visibilityState === 'visible') acquireWakeLock()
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
  if (watching.value) { scheduleWatchReconnect(); return }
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
    target.searchParams.set('listen', listenMode.value)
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

// --- watching someone else's captions ----------------------------------

function scheduleWatchReconnect() {
  if (!watching.value || reconnectTimer) return
  closeSocket()
  interim.value = ''
  const delay = Math.min(15000, 500 * 2 ** reconnectAttempts++)
  reconnectTimer = setTimeout(() => {
    reconnectTimer = null
    if (watching.value) connectWatch()
  }, delay)
}

async function connectWatch() {
  const target = watching.value
  if (!target) return
  let grant: { token: string, url: string }
  try {
    grant = await $fetch('/api/live/ticket', { method: 'POST' })
  }
  catch (err: any) {
    if (err?.statusCode === 401) { await stop(apiErrorMessage(err)); return }
    scheduleWatchReconnect()
    return
  }
  if (watching.value?.id !== target.id) return
  // A refused WebSocket looks the same as a dropped network, so ask first.
  try {
    const live = await $fetch<{ people: { id: number, sharesWithMe: boolean }[] }>('/api/live')
    if (!live.people.some(p => p.id === target.id && p.sharesWithMe)) {
      await stop(`${target.username} is not sharing captions with you at the moment.`)
      return
    }
  }
  catch { scheduleWatchReconnect(); return }
  if (watching.value?.id !== target.id) return
  const url = new URL(grant.url, location.href)
  url.protocol = url.protocol === 'https:' ? 'wss:' : 'ws:'
  url.searchParams.set('token', grant.token)
  url.searchParams.set('owner', String(target.id))
  provider = 'local'
  const ws = new WebSocket(url)
  socket = ws
  ws.onopen = () => { reconnectAttempts = 0 }
  ws.onmessage = e => typeof e.data === 'string' && onMessage(e.data)
  ws.onerror = () => { /* onclose follows */ }
  ws.onclose = (e) => {
    if (socket !== ws) return
    // Removed by the other person while connected.
    if (e.code === 1008) stop(`${target.username} is not sharing captions with you at the moment.`)
    else scheduleWatchReconnect()
  }
}

/** Show another person's live captions on this device. */
async function watch$(target: { id: number, username: string }, auto = false) {
  if (wantListening || watching.value) await stop()
  notice.value = ''
  declinedLive.value = declinedLive.value.filter(id => id !== target.id)
  watching.value = { id: target.id, username: target.username, live: false, auto }
  status.value = 'watching'
  reconnectAttempts = 0
  acquireWakeLock()
  document.addEventListener('visibilitychange', onVisibility)
  timers = [setInterval(flushSaves, 4000)]
  await connectWatch()
}

/**
 * Called with the people who share with this person and are captioning now.
 * If this device is at rest, the first of them is shown without being asked.
 */
function autoWatch(liveSharers: { id: number, username: string }[]) {
  // Someone who has stopped captioning may be shown by themselves next time.
  declinedLive.value = declinedLive.value.filter(id => liveSharers.some(p => p.id === id))
  if (status.value !== 'idle' || wantListening || watching.value) return
  const person = liveSharers.find(p => !declinedLive.value.includes(p.id))
  if (person) watch$(person, true)
}

async function start() {
  if (watching.value) await stop()
  if (wantListening) return
  notice.value = ''
  if (!navigator.mediaDevices?.getUserMedia || typeof MediaRecorder === 'undefined' || typeof AudioWorkletNode === 'undefined') {
    notice.value = 'This browser cannot use the microphone here. The page must be opened over HTTPS in a current browser.'
    return
  }
  status.value = 'connecting'
  wantListening = true
  try {
    const audio = micConstraints()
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
  // Stopped while they were still captioning: that is a "no" until they start afresh.
  if (watching.value?.live && !declinedLive.value.includes(watching.value.id)) declinedLive.value.push(watching.value.id)
  if (autoEndTimer) { clearTimeout(autoEndTimer); autoEndTimer = null }
  watching.value = null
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

/** Switch between everyone, known voices only, and television. Takes effect at once. */
function setListenMode(mode: ListenMode) {
  if (mode === listenMode.value) return
  clearLineGap()
  closeLine() // saved or not according to the mode it was spoken in
  listenMode.value = mode
  // The mode is part of the connection, so open a new one.
  if (wantListening && provider === 'local' && !reconnectTimer) {
    reconnectAttempts = 0
    scheduleReconnect()
  }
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
    watching: readonly(watching),
    listenMode: readonly(listenMode),
    setListenMode,
    watch: watch$,
    autoWatch,
    declinedLive: readonly(declinedLive),
    start,
    stop,
    changeDevice,
    clearScreen,
    refreshDevices
  }
}
