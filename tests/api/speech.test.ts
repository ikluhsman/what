import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApp, type App } from '../helpers/app'
import { startFakeStt, type FakeStt } from '../helpers/fake-stt'
import { type Client, addPerson, signInAdmin } from '../helpers/http'
import { connect, refusal, sleep } from '../helpers/socket'
import { audio, openStream, streamUrl, teachVoice } from '../helpers/speech'
import { voice } from '../helpers/voices'

let app: App
let stt: FakeStt
let admin: Client
beforeAll(async () => {
  stt = await startFakeStt()
  app = await startApp({ STT_URL: stt.url })
  admin = await signInAdmin(app)
})
afterAll(async () => {
  await app?.stop()
  await stt?.close()
})

/** Nothing that identifies a voice may ever reach a browser. */
function expectNoVoiceprints(raw: string[]) {
  for (const message of raw) {
    expect(message).not.toMatch(/embedding|voiced|level|score/)
    expect(message).not.toMatch(/\[\s*-?\d/) // no arrays of numbers
  }
}

describe('speech tickets and the relay', () => {
  it('hands a signed-in person a ticket for the local service', async () => {
    const grant = (await admin.post('/api/stt/token')).data
    expect(grant).toMatchObject({ provider: 'local', url: '/api/stt/stream', remainingSeconds: null })
    expect(grant.token).toMatch(/^\d+\.\d+\.[\w-]+$/)
  })

  it('refuses a connection without a good ticket', async () => {
    const good = new URL(await streamUrl(app, admin))
    const tampered = new URL(good)
    tampered.searchParams.set('token', good.searchParams.get('token')!.replace(/^\d+/, '999'))
    const none = new URL(good)
    none.searchParams.delete('token')
    expect(await refusal(tampered.toString())).toBe(401)
    expect(await refusal(none.toString())).toBe(401)
    expect(stt.connections.every(c => c.params !== undefined)).toBe(true)
  })

  it('refuses the ticket of an account that has since been deleted', async () => {
    const { id, client } = await addPerson(app, admin, 'leaver')
    const url = await streamUrl(app, client)
    await admin.delete(`/api/admin/users/${id}`)
    expect(await refusal(url)).toBe(401)
  })

  it('passes audio to the speech service and text back', async () => {
    const { client } = await addPerson(app, admin, 'talker')
    const { socket, speech } = await openStream(app, stt, client)
    for (let i = 0; i < 3; i++) socket.send(audio(3200))
    const deadline = Date.now() + 3000
    while (speech.bytes < 9600 && Date.now() < deadline) await sleep(10)
    expect(speech.bytes).toBe(9600)

    speech.interim('Good mor')
    speech.final('Good morning.')
    speech.final('') // a noise: tells the screen to drop any half-shown words
    await socket.waitFor(m => m.type === 'final' && m.text === '')
    expect(socket.messages).toEqual([
      { type: 'ready' },
      { type: 'interim', text: 'Good mor' },
      { type: 'final', text: 'Good morning.' },
      { type: 'final', text: '' }
    ])
    socket.close()
    await socket.closed
    for (let i = 0; i < 100 && speech.open; i++) await sleep(10)
    expect(speech.open).toBe(false) // the app hangs up on the speech service too
  })

  it('closes the connection when the speech service cannot be reached', async () => {
    const lonely = await startApp() // its speech address has nothing listening
    try {
      const client = await signInAdmin(lonely)
      const socket = await connect(await streamUrl(lonely, client))
      expect(await socket.closed).toBe(1013)
    }
    finally { await lonely.stop() }
  })
})

describe('who is speaking', () => {
  it('numbers unknown voices, names nobody, and never passes a voiceprint on', async () => {
    const { client } = await addPerson(app, admin, 'listener')
    const { socket, speech } = await openStream(app, stt, client)
    expect(speech.params.get('speakers')).toBe('1')
    expect(speech.params.get('profile')).toBeNull()

    speech.interim('Hello the', { voice: voice(7, 1) })
    speech.final('Hello there.', { voice: voice(7, 1) })
    speech.final('Hi, how are you?', { voice: voice(8, 1) })
    speech.final('Fine, thank you.', { voice: voice(7, 2) })
    speech.final('Yes.', { voiced: 0.4 }) // too short for a voiceprint
    await socket.waitFor(m => m.text === 'Yes.')

    expect(socket.messages.slice(1)).toEqual([
      { type: 'interim', text: 'Hello the' },
      { type: 'final', text: 'Hello there.', speaker: { index: 0 } },
      { type: 'final', text: 'Hi, how are you?', speaker: { index: 1 } },
      { type: 'final', text: 'Fine, thank you.', speaker: { index: 0 } },
      { type: 'final', text: 'Yes.' }
    ])
    expectNoVoiceprints(socket.raw)
    socket.close()
  })

  it('asks for no voiceprints when the person has switched labels off', async () => {
    const { client } = await addPerson(app, admin, 'plain')
    await client.put('/api/settings', { voiceLabels: false })
    const { socket, speech } = await openStream(app, stt, client)
    expect(speech.params.get('speakers')).toBeNull()
    speech.final('No labels here.', { voice: voice(7) })
    expect(await socket.waitFor(m => m.type === 'final')).toEqual({ type: 'final', text: 'No labels here.' })
    socket.close()
  })

  it('starts numbering again for each new session', async () => {
    const { client } = await addPerson(app, admin, 'again')
    const first = await openStream(app, stt, client)
    first.speech.final('First voice.', { voice: voice(7) })
    first.speech.final('Second voice.', { voice: voice(8) })
    await first.socket.waitFor(m => m.text === 'Second voice.')
    first.socket.close()
    const second = await openStream(app, stt, client)
    second.speech.final('The second voice speaks first this time.', { voice: voice(8, 1) })
    expect((await second.socket.waitFor(m => m.type === 'final')).speaker).toEqual({ index: 0 })
    second.socket.close()
  })
})

describe('teaching a voice', () => {
  it('collects clear clips, rejects poor ones, and saves only when there is enough', async () => {
    const { client } = await addPerson(app, admin, 'learner')
    expect((await client.get('/api/voice')).data).toMatchObject({ available: true, enrolled: false, shared: false, requiredSeconds: 15, targetSeconds: 25 })

    const { socket, speech } = await openStream(app, stt, client, { mode: 'enroll' })
    expect(speech.params.get('speakers')).toBe('1')
    const said = async (text: string, u: Parameters<typeof speech.final>[1]) => {
      speech.final(text, u)
      return (await socket.waitFor(m => m.text === text)).enroll
    }
    expect(await said('Too short.', { voice: voice(1, 1), voiced: 1.5 })).toMatchObject({ accepted: false, reason: 'short' })
    expect(await said('Mm.', { voiced: 0.5 })).toMatchObject({ accepted: false, reason: 'short' })
    expect(await said('Too quiet.', { voice: voice(1, 1), voiced: 5, level: -55 })).toMatchObject({ accepted: false, reason: 'quiet' })
    expect(await said('Clip one.', { voice: voice(1, 1), voiced: 5 })).toEqual({ accepted: true, seconds: 5 })
    expect(await said('Clip two.', { voice: voice(1, 2), voiced: 5 })).toEqual({ accepted: true, seconds: 10 })
    expect(await said('Someone else.', { voice: voice(2, 1), voiced: 5 })).toEqual({ accepted: false, reason: 'different', seconds: 10 })

    // Ten seconds is not enough.
    const early = await client.post('/api/voice', { shared: false })
    expect(early.status).toBe(400)
    expect((await client.get('/api/voice')).data.enrolled).toBe(false)

    expect(await said('Clip three.', { voice: voice(1, 3), voiced: 6 })).toEqual({ accepted: true, seconds: 16 })
    expectNoVoiceprints(socket.raw)
    socket.close()
    await socket.closed

    const saved = await client.post('/api/voice', { shared: false })
    expect(saved.status).toBe(200)
    expect(saved.data).toMatchObject({ enrolled: true, seconds: 16, shared: false })
    expect(Object.keys((await client.get('/api/voice')).data).sort()).toEqual(['available', 'createdAt', 'enrolled', 'requiredSeconds', 'seconds', 'shared', 'targetSeconds'])
    // The clips are used once.
    expect((await client.post('/api/voice', { shared: false })).status).toBe(400)
  })

  it('checks a voice against the stored one, and forgets it on request', async () => {
    const { client } = await addPerson(app, admin, 'checker')
    await teachVoice(app, stt, client, 3)

    const { socket, speech } = await openStream(app, stt, client, { mode: 'verify' })
    const check = async (text: string, u: Parameters<typeof speech.final>[1]) => {
      speech.final(text, u)
      return (await socket.waitFor(m => m.text === text)).verify
    }
    expect(await check('It is me.', { voice: voice(3, 9) })).toEqual({ match: true, heard: true })
    expect(await check('It is not me.', { voice: voice(4, 1) })).toEqual({ match: false, heard: true })
    expect(await check('Hm.', { voiced: 0.5 })).toEqual({ match: false, heard: false })
    expectNoVoiceprints(socket.raw)
    socket.close()

    expect((await client.delete('/api/voice')).data.enrolled).toBe(false)
    const after = await openStream(app, stt, client, { mode: 'verify' })
    after.speech.final('Me again.', { voice: voice(3, 9) })
    expect((await after.socket.waitFor(m => m.text === 'Me again.')).verify).toEqual({ match: false, heard: true })
    after.socket.close()
  })

  it('names a person on their own captions, and on other people\'s only if they agreed', async () => {
    const { client: ian } = await addPerson(app, admin, 'ian')
    const { client: dad } = await addPerson(app, admin, 'dad')
    await teachVoice(app, stt, ian, 5, false)

    const label = async (client: Client) => {
      const { socket, speech } = await openStream(app, stt, client)
      speech.final('Dinner is at six.', { voice: voice(5, 8) })
      const { speaker } = await socket.waitFor(m => m.type === 'final')
      expectNoVoiceprints(socket.raw)
      socket.close()
      await socket.closed
      return speaker
    }
    expect(await label(ian)).toEqual({ name: 'ian' })
    expect(await label(dad)).toEqual({ index: 0 }) // not shared: a stranger to dad's device

    expect((await ian.put('/api/voice', { shared: true })).data.shared).toBe(true)
    expect(await label(dad)).toEqual({ name: 'ian' })
    expect((await dad.get('/api/live')).data.knownVoices).toBe(1)

    await ian.put('/api/voice', { shared: false })
    expect(await label(dad)).toEqual({ index: 0 })
    expect((await dad.get('/api/live')).data.knownVoices).toBe(0)
  })

  it('goes with the account when the account is deleted', async () => {
    const { id, client: temp } = await addPerson(app, admin, 'temp')
    const { client: other } = await addPerson(app, admin, 'remains')
    await teachVoice(app, stt, temp, 6, true)
    expect((await other.get('/api/live')).data.knownVoices).toBeGreaterThanOrEqual(1)
    const before = (await other.get('/api/live')).data.knownVoices
    await admin.delete(`/api/admin/users/${id}`)
    expect((await other.get('/api/live')).data.knownVoices).toBe(before - 1)
  })
})

describe('everyday sounds', () => {
  it('are asked for by default and passed on without the classifier\'s score', async () => {
    const { client } = await addPerson(app, admin, 'hearer')
    const { socket, speech } = await openStream(app, stt, client)
    expect(speech.params.get('sounds')).toBe('1')
    speech.final('Hello.')
    speech.sound('dog', 'Dog barking')
    speech.sound('doorbell', 'Doorbell', true)
    await socket.waitFor(m => m.label === 'doorbell')
    expect(socket.messages.slice(1)).toEqual([
      { type: 'final', text: 'Hello.' },
      { type: 'sound', label: 'dog', text: 'Dog barking', alert: false },
      { type: 'sound', label: 'doorbell', text: 'Doorbell', alert: true }
    ])
    expectNoVoiceprints(socket.raw)
    socket.close()
  })

  it('are not asked for when the person has switched them off', async () => {
    const { client } = await addPerson(app, admin, 'no-sounds')
    expect((await client.get('/api/settings')).data.soundLabels).toBe(true)
    expect((await client.put('/api/settings', { soundLabels: false })).data.soundLabels).toBe(false)
    const { socket, speech } = await openStream(app, stt, client)
    expect(speech.params.get('sounds')).toBeNull()
    expect(speech.params.get('speakers')).toBe('1') // the two switches are separate
    socket.close()
  })

  it('are not asked for while teaching or checking a voice', async () => {
    const { client } = await addPerson(app, admin, 'lesson-sounds')
    for (const mode of ['enroll', 'verify'] as const) {
      const { socket, speech } = await openStream(app, stt, client, { mode })
      expect(speech.params.get('sounds'), mode).toBeNull()
      socket.close()
      await socket.closed
    }
  })

  it('in Known voices mode only the alerts get through', async () => {
    const { client } = await addPerson(app, admin, 'quiet-house')
    await teachVoice(app, stt, client, 20)
    const { socket, speech } = await openStream(app, stt, client, { listen: 'known' })
    speech.sound('music', 'Music') // the television
    speech.sound('laughter', 'Laughter')
    speech.sound('smoke-alarm', 'Smoke alarm', true)
    await socket.waitFor(m => m.type === 'sound')
    await sleep(100)
    expect(socket.messages.slice(1)).toEqual([{ type: 'sound', label: 'smoke-alarm', text: 'Smoke alarm', alert: true }])
    socket.close()
  })

  it('in TV mode they are shown like any other', async () => {
    const { client } = await addPerson(app, admin, 'tv-sounds')
    const { socket, speech } = await openStream(app, stt, client, { listen: 'tv' })
    expect(speech.params.get('sounds')).toBe('1')
    speech.sound('music', 'Music')
    expect(await socket.waitFor(m => m.type === 'sound')).toEqual({ type: 'sound', label: 'music', text: 'Music', alert: false })
    socket.close()
  })
})

describe('listening modes', () => {
  it('TV: shorter pieces, no voiceprints, no labels', async () => {
    const { client } = await addPerson(app, admin, 'viewer')
    const { socket, speech } = await openStream(app, stt, client, { listen: 'tv' })
    expect(speech.params.get('profile')).toBe('tv')
    expect(speech.params.get('speakers')).toBeNull()
    speech.interim('Tonight on the')
    speech.final('Tonight on the news.', { voice: voice(7) })
    await socket.waitFor(m => m.type === 'final')
    expect(socket.messages.slice(1)).toEqual([{ type: 'interim', text: 'Tonight on the' }, { type: 'final', text: 'Tonight on the news.' }])
    socket.close()
  })

  it('Known voices: shows only people it knows, and nothing of anyone else', async () => {
    const { client } = await addPerson(app, admin, 'family')
    await teachVoice(app, stt, client, 10)
    // Labels switched off does not stop this mode from working.
    await client.put('/api/settings', { voiceLabels: false })
    const { socket, speech } = await openStream(app, stt, client, { listen: 'known' })
    expect(speech.params.get('speakers')).toBe('1')

    // The television: neither its half-finished words nor its sentences appear.
    speech.interim('Breaking')
    speech.interim('Breaking news from', { voice: voice(7, 1) })
    speech.final('Breaking news from the capital.', { voice: voice(7, 1) })
    // A short remark with no known voice just before it is not shown either.
    speech.final('Yes.', { voiced: 0.4 })

    // The known person: held back until the voice is recognised, then shown live.
    speech.interim('Can you')
    speech.interim('Can you pass the', { voice: voice(10, 5) })
    speech.interim('Can you pass the salt')
    speech.final('Can you pass the salt?', { voice: voice(10, 5) })
    // A quick reply straight after a known voice is kept.
    speech.final('Thanks.', { voiced: 0.4 })
    // The television again.
    speech.final('And now the weather.', { voice: voice(7, 2) })
    speech.final('End of test.', { voice: voice(10, 6) })
    await socket.waitFor(m => m.text === 'End of test.')

    expect(socket.messages.slice(1)).toEqual([
      { type: 'interim', text: 'Can you pass the' },
      { type: 'interim', text: 'Can you pass the salt' },
      { type: 'final', text: 'Can you pass the salt?', speaker: { name: 'family' } },
      { type: 'final', text: 'Thanks.' },
      { type: 'final', text: 'End of test.', speaker: { name: 'family' } }
    ])
    expectNoVoiceprints(socket.raw)
    socket.close()
  })

  it('Known voices: takes back words that turn out not to be from a known voice', async () => {
    const { client } = await addPerson(app, admin, 'mixed')
    await teachVoice(app, stt, client, 11)
    const { socket, speech } = await openStream(app, stt, client, { listen: 'known' })
    // The start of the sentence sounds like the known person, the whole of it does not.
    speech.interim('Well I think', { voice: voice(11, 5) })
    speech.final('Well I think the forecast for tomorrow is rain.', { voice: voice(7, 1) })
    speech.final('Done.', { voice: voice(11, 6) })
    await socket.waitFor(m => m.text === 'Done.')
    expect(socket.messages.slice(1)).toEqual([
      { type: 'interim', text: 'Well I think' },
      { type: 'final', text: '' },
      { type: 'final', text: 'Done.', speaker: { name: 'mixed' } }
    ])
    socket.close()
  })

  it('Known voices with nobody enrolled shows nothing', async () => {
    const { client } = await addPerson(app, admin, 'nobody-known')
    const { socket, speech } = await openStream(app, stt, client, { listen: 'known' })
    speech.interim('Is anyone', { voice: voice(7, 1) })
    speech.final('Is anyone there?', { voice: voice(7, 1) })
    await sleep(300)
    expect(socket.messages).toEqual([{ type: 'ready' }])
    socket.close()
  })
})
