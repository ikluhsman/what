// A measurement, not a pass-or-fail test: how much of what a known person says
// is shown in Known voices mode when they talk over a television that never
// pauses. It plays prepared sound in real time through a RUNNING speech
// container and this app's relay, so it takes a minute and a half per scene.
//
// It is skipped unless SCENE_DIR names a folder made by measure/make_scene.py
// (which needs recordings that are not in this repository; see that file):
//
//   SCENE_DIR=/path/to/scene npx vitest run tests/speech/over-tv.test.ts
//
// Results are appended to SCENE_DIR/result.txt. SCENES picks the loudness
// differences to play (default "20,15,10,5,0,-5": the known voice that many
// decibels louder than the television). The numbers move by several words from
// one run to the next, because interim results depend on timing.
import { appendFileSync, readFileSync } from 'node:fs'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApp, type App } from '../helpers/app'
import { signInAdmin, type Client } from '../helpers/http'
import { connect, sleep } from '../helpers/socket'
import { streamUrl } from '../helpers/speech'

const DIR = process.env.SCENE_DIR
const STT = process.env.STT_TEST_URL || 'ws://127.0.0.1:8000/ws'
const SCENES = (process.env.SCENES || '20,15,10,5,0,-5').split(',')
const say = (line: string) => appendFileSync(`${DIR}/result.txt`, line + '\n')

const words = (s: string) => s.toLowerCase().replace(/[^a-z' ]/g, ' ').split(/\s+/).filter(Boolean)
/** How many of the `said` words appear in `shown`, in the same order. */
function inOrder(said: string[], shown: string[]): number {
  const row = new Array(shown.length + 1).fill(0)
  for (const word of said) {
    let diagonal = 0
    for (let j = 1; j <= shown.length; j++) {
      const above = row[j]
      row[j] = word === shown[j - 1] ? diagonal + 1 : Math.max(row[j], row[j - 1])
      diagonal = above
    }
  }
  return row[shown.length]
}

describe.skipIf(!DIR)('measurement: a known voice over a television', () => {
  let app: App
  let person: Client

  beforeAll(async () => {
    app = await startApp({ STT_URL: STT })
    person = await signInAdmin(app)
    // Teach the app the known voice from its own recordings.
    const lesson = await connect(await streamUrl(app, person, { mode: 'enroll' }))
    await lesson.waitFor(m => m.type === 'ready', 20_000)
    const pcm = readFileSync(`${DIR}/enrol.pcm`)
    for (let i = 0; i < pcm.length; i += 3200) { lesson.send(pcm.subarray(i, i + 3200)); await sleep(5) }
    lesson.send(new Uint8Array(64000))
    await lesson.waitFor(m => m.enroll?.accepted && m.enroll.seconds >= 25, 60_000)
    lesson.close()
    await lesson.closed
    expect((await person.post('/api/voice', { shared: false })).status).toBe(200)
    say(`--- ${new Date().toISOString()}`)
  }, 120_000)
  afterAll(async () => { await app?.stop() })

  for (const louder of SCENES) {
    it(`known voice ${louder} dB louder than the television`, async () => {
      const note = JSON.parse(readFileSync(`${DIR}/scene_${louder}.json`, 'utf8'))
      const pcm = readFileSync(`${DIR}/scene_${louder}.pcm`)
      const socket = await connect(await streamUrl(app, person, { listen: 'known' }))
      await socket.waitFor(m => m.type === 'ready', 20_000)
      // At the speed it was spoken: interim results, and so the cuts, depend on it.
      const began = Date.now()
      for (let i = 0; i < pcm.length; i += 3200) {
        socket.send(pcm.subarray(i, i + 3200))
        const due = began + (i / 3200 + 1) * 100
        if (due > Date.now()) await sleep(due - Date.now())
      }
      await sleep(4000)
      const finals = socket.messages.filter(m => m.type === 'final' && m.text)
      const shown = words(finals.map(m => m.text).join(' '))
      const said: string[] = note.known.map((k: { text: string }) => k.text)
      const kept = inOrder(words(said.join(' ')), shown)
      const wanted = words(said.join(' ')).length
      say(`${louder} dB: ${kept} of ${wanted} of the known person's words shown (per sentence: ${said.map(k => `${inOrder(words(k), shown)}/${words(k).length}`).join(', ')}); ${shown.length - kept} other words shown; ${finals.length} sentences shown`)
      for (const f of finals) say(`   [${f.speaker?.name ?? '-'}] ${f.text}`)
      socket.close()
    }, 150_000)
  }
})
