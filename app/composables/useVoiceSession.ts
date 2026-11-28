// A short microphone session with the local speech service, used by the
// "teach my voice" wizard. Separate from useCaptions so that nothing said
// while teaching is shown as a caption or saved to history.
export interface VoiceMessage {
  type: 'ready' | 'interim' | 'final'
  text?: string
  enroll?: { accepted: boolean, reason?: 'short' | 'quiet' | 'different', seconds: number }
  verify?: { match: boolean, heard: boolean }
}

export function useVoiceSession(onMessage: (msg: VoiceMessage) => void) {
  const active = ref(false)
  const error = ref('')
  let stream: MediaStream | null = null
  let ctx: AudioContext | null = null
  let socket: WebSocket | null = null

  function stop() {
    active.value = false
    const s = socket
    socket = null
    if (s) {
      s.onclose = s.onmessage = s.onerror = null
      try { s.close() }
      catch { /* already closed */ }
    }
    ctx?.close().catch(() => {})
    ctx = null
    stream?.getTracks().forEach(t => t.stop())
    stream = null
  }

  async function start(mode: 'enroll' | 'verify') {
    stop()
    error.value = ''
    try {
      let deviceId = ''
      try { deviceId = localStorage.getItem('what:mic') || '' }
      catch { /* private mode */ }
      const audio: MediaTrackConstraints = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
      try {
        stream = await navigator.mediaDevices.getUserMedia({ audio: deviceId ? { ...audio, deviceId: { exact: deviceId } } : audio })
      }
      catch (err: any) {
        if (!deviceId || err?.name === 'NotAllowedError') throw err
        stream = await navigator.mediaDevices.getUserMedia({ audio })
      }
    }
    catch (err: any) {
      error.value = err?.name === 'NotAllowedError'
        ? 'Microphone access was blocked. Allow it for this site in the browser settings, then try again.'
        : 'No microphone could be opened. Check that one is connected.'
      return
    }

    try {
      const grant = await $fetch<{ provider: string, token: string, url: string }>('/api/stt/token', { method: 'POST' })
      if (grant.provider !== 'local') throw new Error('not local')
      const target = new URL(grant.url, location.href)
      target.protocol = target.protocol === 'https:' ? 'wss:' : 'ws:'
      target.searchParams.set('token', grant.token)
      target.searchParams.set('mode', mode)
      const ws = new WebSocket(target)
      ws.binaryType = 'arraybuffer'
      socket = ws

      const audioCtx = new AudioContext({ sampleRate: 16000, latencyHint: 'interactive' })
      ctx = audioCtx
      await audioCtx.audioWorklet.addModule('/pcm-worklet.js')
      if (socket !== ws || !stream) { audioCtx.close().catch(() => {}); return }
      const node = new AudioWorkletNode(audioCtx, 'pcm-capture', { numberOfInputs: 1, numberOfOutputs: 0, channelCount: 1 })
      node.port.onmessage = (e) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(e.data)
      }
      audioCtx.createMediaStreamSource(stream).connect(node)
      if (audioCtx.state === 'suspended') await audioCtx.resume()

      ws.onmessage = (e) => {
        if (typeof e.data !== 'string') return
        try { onMessage(JSON.parse(e.data)) }
        catch { /* not for us */ }
      }
      ws.onclose = () => {
        if (socket !== ws) return
        stop()
        error.value = 'The connection to the speech service was lost. Please try again.'
      }
      active.value = true
    }
    catch (err) {
      stop()
      error.value = apiErrorMessage(err, 'The speech service could not be reached. Please try again.')
    }
  }

  onBeforeUnmount(stop)
  return { active: readonly(active), error, start, stop }
}
