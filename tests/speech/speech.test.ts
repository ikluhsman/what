// Checks a RUNNING speech container against a real recording. Unlike the other
// tests this needs the container (and so the model, and ideally the GPU):
//
//   npm run test:speech
//
// It is skipped unless STT_TEST_URL is set, which that command does.
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import WebSocket from 'ws'
import { describe, expect, it } from 'vitest'

const URL_ = process.env.STT_TEST_URL
const EXPECT_DEVICE = process.env.STT_TEST_EXPECT_DEVICE // e.g. "cuda": fail if the container fell back to the CPU

function pcmOf(wavPath: string): Buffer {
  const wav = readFileSync(wavPath)
  const data = wav.indexOf('data')
  return wav.subarray(data + 8, data + 8 + wav.readUInt32LE(data + 4))
}

interface Final { text: string, voiced?: number, level?: number, embedding?: number[] }
interface Heard { finals: Final[], interims: number, sounds: string[] }

/** Plays the recording into the container as fast as it will take it and collects the finished sentences. */
function transcribe(url: string): Promise<Heard> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url)
    const finals: Final[] = []
    const sounds: string[] = []
    let interims = 0
    const giveUp = setTimeout(() => { ws.close(); reject(new Error(`No complete transcript within 60 s. Got: ${JSON.stringify(finals.map(f => f.text))}`)) }, 60_000)
    ws.on('error', reject)
    ws.on('open', () => {
      const pcm = Buffer.concat([pcmOf(fileURLToPath(new URL('../fixtures/jfk.wav', import.meta.url))), Buffer.alloc(32000 * 2)])
      for (let i = 0; i < pcm.length; i += 3200) ws.send(pcm.subarray(i, i + 3200))
    })
    ws.on('message', (raw) => {
      const msg = JSON.parse(raw.toString())
      if (msg.type === 'interim') interims++
      if (msg.type === 'sound') sounds.push(msg.label)
      if (msg.type !== 'final') return
      finals.push(msg)
      if (finals.map(f => f.text).join(' ').toLowerCase().includes('for your country')) {
        clearTimeout(giveUp)
        ws.close()
        resolve({ finals, interims, sounds })
      }
    })
  })
}

const dot = (a: number[], b: number[]) => a.reduce((s, x, i) => s + x * b[i]!, 0)

describe.skipIf(!URL_)('the speech container, with real speech', () => {
  it('is ready and says what it is running on', async () => {
    const health = await (await fetch(URL_!.replace(/^ws/, 'http').replace(/\/ws.*$/, '/health'))).json()
    expect(health.ok).toBe(true)
    expect(health.speakers).toBe(true)
    expect(health.sounds).toBe(true)
    if (EXPECT_DEVICE) expect(health.device, 'the container is not on the expected device').toBe(EXPECT_DEVICE)
  })

  it('writes down what was said', async () => {
    const { finals } = await transcribe(URL_!)
    const text = finals.map(f => f.text).join(' ').toLowerCase().replace(/[^a-z ]/g, '')
    expect(text).toContain('my fellow americans')
    expect(text).toContain('what your country can do for you')
    expect(text).toContain('what you can do for your country')
    for (const f of finals) {
      expect(f.embedding, 'no voiceprints unless asked for').toBeUndefined()
      if (f.text) expect(f.level).toBeLessThan(0)
    }
  }, 90_000)

  it('gives each sentence a voiceprint when asked, and one speaker sounds like one speaker', async () => {
    const { finals } = await transcribe(`${URL_}?speakers=1`)
    const prints = finals.filter(f => f.embedding).map(f => f.embedding!)
    expect(prints.length).toBeGreaterThanOrEqual(2)
    for (const p of prints) {
      expect(p).toHaveLength(256)
      expect(dot(p, p)).toBeCloseTo(1, 2)
    }
    // The app treats 0.45 and above as the same person (server/utils/voice.ts).
    expect(dot(prints[0]!, prints.at(-1)!)).toBeGreaterThan(0.45)
    // Sentences with under a second of speech carry none.
    for (const f of finals) if ((f.voiced ?? 0) < 1) expect(f.embedding).toBeUndefined()
  }, 90_000)

  it('does not mistake a man speaking for any other sound', async () => {
    const { finals, sounds } = await transcribe(`${URL_}?sounds=1`)
    expect(finals.length).toBeGreaterThan(0)
    expect(sounds).toEqual([])
  }, 90_000)
})
