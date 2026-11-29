// A stand-in for the speech container. It speaks the same WebSocket protocol
// as stt/server.py but says only what a test tells it to, so the app's side
// can be tested without a GPU, a model or a microphone.
import type { AddressInfo } from 'node:net'
import { WebSocketServer } from 'ws'
import { sleep } from './socket'

export interface Utterance {
  /** A voiceprint (see voices.ts). Sent only when the app asked for voiceprints, as the real container does. */
  voice?: number[]
  /** Seconds of speech. */
  voiced?: number
  /** Loudness in dBFS. */
  level?: number
  /**
   * For interim results, and sent only when the app asked with recent=1, as the real
   * container does: which utterance this is, the voice of its last few seconds alone,
   * and where in the utterance those seconds begin.
   */
  utterance?: number
  recent?: number[]
  recentFrom?: number
}

export interface SttConnection {
  /** What the app asked for, e.g. speakers=1 or profile=tv. */
  params: URLSearchParams
  /** Audio bytes received so far. */
  bytes: number
  /** Requests the app has sent as text, e.g. { type: 'cut', utterance: 3, at: 5.2 }. */
  commands: any[]
  open: boolean
  interim: (text: string, utterance?: Utterance) => void
  final: (text: string, utterance?: Utterance) => void
  /** An everyday sound. Sent only when the app asked for sounds, as the real container does. */
  sound: (label: string, text: string, alert?: boolean) => void
}

export interface FakeStt {
  url: string
  connections: SttConnection[]
  /** The next connection the app opens (each is handed out once, in order). */
  next: (ms?: number) => Promise<SttConnection>
  /** Hang up on everyone, as the real container does when it restarts. It keeps accepting new connections. */
  dropAll: () => Promise<void>
  close: () => Promise<void>
}

export async function startFakeStt(): Promise<FakeStt> {
  const wss = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await new Promise<void>(resolve => wss.once('listening', () => resolve()))
  const connections: SttConnection[] = []
  let handedOut = 0

  wss.on('connection', (ws, req) => {
    const params = new URL(req.url ?? '/', 'http://x').searchParams
    const wantsVoices = params.get('speakers') === '1'
    const conn: SttConnection = {
      params,
      bytes: 0,
      commands: [],
      open: true,
      interim(text, u = {}) {
        const msg: Record<string, unknown> = { type: 'interim', text }
        if (wantsVoices && u.voice) { msg.embedding = u.voice; msg.voiced = u.voiced ?? 3 }
        if (wantsVoices && params.get('recent') === '1' && u.utterance !== undefined) {
          msg.utterance = u.utterance
          if (u.voice && u.recent) { msg.recent = u.recent; msg.recent_voiced = 2.6; msg.recent_from = u.recentFrom ?? 4 }
        }
        ws.send(JSON.stringify(msg))
      },
      final(text, u = {}) {
        const msg: Record<string, unknown> = { type: 'final', text, voiced: u.voiced ?? 3, level: u.level ?? -25 }
        if (wantsVoices && u.voice && text) msg.embedding = u.voice
        ws.send(JSON.stringify(msg))
      },
      sound(label, text, alert = false) {
        if (params.get('sounds') === '1') ws.send(JSON.stringify({ type: 'sound', label, text, alert, score: 0.87 }))
      }
    }
    ws.on('message', (data, isBinary) => {
      if (isBinary) conn.bytes += (data as Buffer).length
      else conn.commands.push(JSON.parse(data.toString()))
    })
    ws.on('close', () => { conn.open = false })
    ws.send(JSON.stringify({ type: 'ready' }))
    connections.push(conn)
  })

  return {
    url: `ws://127.0.0.1:${(wss.address() as AddressInfo).port}/ws`,
    connections,
    async next(ms = 5000) {
      const deadline = Date.now() + ms
      while (connections.length <= handedOut) {
        if (Date.now() > deadline) throw new Error('The app did not connect to the speech service.')
        await sleep(10)
      }
      return connections[handedOut++]!
    },
    async dropAll() {
      for (const client of wss.clients) client.terminate()
      while (connections.some(c => c.open)) await sleep(10)
    },
    async close() {
      for (const client of wss.clients) client.terminate()
      await new Promise<void>(resolve => wss.close(() => resolve()))
    }
  }
}
