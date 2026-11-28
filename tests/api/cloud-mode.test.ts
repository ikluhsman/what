import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApp, type App } from '../helpers/app'
import { type Client, addPerson, signInAdmin } from '../helpers/http'
import { refusal } from '../helpers/socket'

// The Deepgram (cloud) configuration. These tests never contact Deepgram:
// they only cover what the app decides before it would.
describe('cloud speech without a key', () => {
  let app: App
  let admin: Client
  beforeAll(async () => {
    app = await startApp({ STT_PROVIDER: 'deepgram' })
    admin = await signInAdmin(app)
  })
  afterAll(() => app?.stop())

  it('says plainly that no key is configured', async () => {
    const r = await admin.post('/api/stt/token')
    expect(r.status).toBe(503)
    expect(r.data.statusMessage).toBe('The server has no speech service key configured.')
  })

  it('offers none of the local-only features', async () => {
    expect((await admin.get('/api/settings')).data).toMatchObject({ localSpeech: false, dailyMinutes: 240 })
    expect((await admin.get('/api/voice')).data.available).toBe(false)
    expect((await admin.get('/api/live')).data.available).toBe(false)
    const ticket = (await admin.post('/api/live/ticket')).data.token
    expect(await refusal(`${app.wsUrl}/api/stt/stream?token=${ticket}`)).toBe(401)
  })
})

describe('the daily cap on cloud speech', () => {
  let app: App
  let admin: Client
  beforeAll(async () => {
    app = await startApp({ STT_PROVIDER: 'deepgram', DEEPGRAM_API_KEY: 'not-a-real-key', DAILY_MINUTES_PER_USER: '2' })
    admin = await signInAdmin(app)
  })
  afterAll(() => app?.stop())

  it('counts each person\'s time and stops handing out tokens when it is used up', async () => {
    const { client: heavy } = await addPerson(app, admin, 'heavy')
    const { client: light } = await addPerson(app, admin, 'light')
    expect((await heavy.get('/api/settings')).data).toMatchObject({ dailyMinutes: 2, usedMinutesToday: 0 })

    expect((await heavy.post('/api/stt/heartbeat', { seconds: 30 })).data).toEqual({ remainingSeconds: 90 })
    // One report cannot add more than a minute, whatever it claims.
    expect((await heavy.post('/api/stt/heartbeat', { seconds: 5000 })).data).toEqual({ remainingSeconds: 30 })
    expect((await heavy.post('/api/stt/heartbeat', { seconds: -50 })).data).toEqual({ remainingSeconds: 30 })
    expect((await heavy.post('/api/stt/heartbeat', { seconds: 'lots' })).data).toEqual({ remainingSeconds: 30 })
    expect((await heavy.post('/api/stt/heartbeat', { seconds: 45 })).data).toEqual({ remainingSeconds: 0 })

    const refused = await heavy.post('/api/stt/token')
    expect(refused.status).toBe(429)
    expect(refused.data.statusMessage).toBe('Daily captioning limit reached. It resets at midnight UTC.')
    expect((await heavy.get('/api/settings')).data.usedMinutesToday).toBe(2)
    // Someone else's allowance is untouched.
    expect((await light.post('/api/stt/heartbeat', { seconds: 0 })).data).toEqual({ remainingSeconds: 120 })
  })
})
