// A WebSocket client for tests that records what it receives.
import WebSocket from 'ws'

export class Refused extends Error {
  constructor(readonly status: number) { super(`The server refused the WebSocket with HTTP ${status}`) }
}

export interface Socket {
  /** Messages received, parsed, in order. */
  messages: any[]
  /** The same messages exactly as they crossed the wire. */
  raw: string[]
  send: (data: Uint8Array) => void
  /** Resolves with the first message (past or future) that matches. */
  waitFor: (match: (m: any) => boolean, ms?: number) => Promise<any>
  /** Resolves with the close code once the connection has ended. */
  closed: Promise<number>
  close: () => void
}

export const sleep = (ms: number) => new Promise(r => setTimeout(r, ms))

export function connect(url: string): Promise<Socket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const messages: any[] = []
    const raw: string[] = []
    const closed = new Promise<number>((done) => { ws.on('close', code => done(code)) })
    ws.on('message', (data, isBinary) => {
      if (isBinary) return
      const text = data.toString()
      raw.push(text)
      try { messages.push(JSON.parse(text)) }
      catch { messages.push(text) }
    })
    ws.on('unexpected-response', (req, res) => {
      req.destroy()
      reject(new Refused(res.statusCode ?? 0))
    })
    ws.on('error', reject)
    ws.on('open', () => resolve({
      messages,
      raw,
      closed,
      send: data => ws.send(data),
      close: () => ws.close(),
      async waitFor(match, ms = 3000) {
        const deadline = Date.now() + ms
        for (;;) {
          const found = messages.find(match)
          if (found !== undefined) return found
          if (Date.now() > deadline) throw new Error(`No matching message within ${ms} ms. Received: ${JSON.stringify(messages)}`)
          await sleep(10)
        }
      }
    }))
  })
}

/** Resolves to the HTTP status a WebSocket was refused with, or fails if it was accepted. */
export async function refusal(url: string): Promise<number> {
  try {
    const socket = await connect(url)
    socket.close()
  }
  catch (err) {
    if (err instanceof Refused) return err.status
    throw err
  }
  throw new Error('The WebSocket was accepted, but it should have been refused.')
}
