// Helpers for tests that use the speech relay and live sharing.
import type { App } from './app'
import type { FakeStt, SttConnection } from './fake-stt'
import type { Client } from './http'
import { connect, type Socket } from './socket'
import { voice } from './voices'

export interface StreamOptions { mode?: 'live' | 'enroll' | 'verify', listen?: 'everyone' | 'known' | 'tv' }

export async function streamUrl(app: App, client: Client, options: StreamOptions = {}): Promise<string> {
  const grant = await client.post('/api/stt/token')
  if (grant.status !== 200) throw new Error(`No speech ticket: ${grant.status} ${JSON.stringify(grant.data)}`)
  const url = new URL(app.wsUrl + grant.data.url)
  url.searchParams.set('token', grant.data.token)
  if (options.mode) url.searchParams.set('mode', options.mode)
  if (options.listen) url.searchParams.set('listen', options.listen)
  return url.toString()
}

/** Opens the speech relay as `client`, as the browser does on Start, and returns both ends. */
export async function openStream(app: App, stt: FakeStt, client: Client, options: StreamOptions = {}): Promise<{ socket: Socket, speech: SttConnection }> {
  const socket = await connect(await streamUrl(app, client, options))
  const speech = await stt.next()
  await socket.waitFor(m => m.type === 'ready')
  return { socket, speech }
}

export async function watchUrl(app: App, client: Client, ownerId: number): Promise<string> {
  const grant = await client.post('/api/live/ticket')
  if (grant.status !== 200) throw new Error(`No watch ticket: ${grant.status} ${JSON.stringify(grant.data)}`)
  const url = new URL(app.wsUrl + grant.data.url)
  url.searchParams.set('token', grant.data.token)
  url.searchParams.set('owner', String(ownerId))
  return url.toString()
}

/** Runs the "teach my voice" flow for `client` with the voice of pretend person `person`. */
export async function teachVoice(app: App, stt: FakeStt, client: Client, person: number, shared = false) {
  const { socket, speech } = await openStream(app, stt, client, { mode: 'enroll' })
  for (let take = 1; take <= 4; take++) speech.final(`Reading passage ${take}.`, { voice: voice(person, take), voiced: 5 })
  await socket.waitFor(m => m.enroll?.accepted && m.enroll.seconds >= 20)
  socket.close()
  await socket.closed
  const saved = await client.post('/api/voice', { shared })
  if (saved.status !== 200) throw new Error(`Could not save the voice: ${saved.status} ${JSON.stringify(saved.data)}`)
  return saved.data
}

/** A little silence, as raw 16 kHz 16-bit audio. */
export const audio = (bytes = 3200) => new Uint8Array(bytes)
