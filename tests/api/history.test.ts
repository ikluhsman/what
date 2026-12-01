import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApp, type App } from '../helpers/app'
import { type Client, addPerson, signInAdmin } from '../helpers/http'

let app: App
let admin: Client
beforeAll(async () => {
  app = await startApp()
  admin = await signInAdmin(app)
})
afterAll(() => app?.stop())

const HOUR = 3_600_000

async function conversation(client: Client, lines: (string | Record<string, unknown>)[]) {
  const { data } = await client.post('/api/conversations')
  const segments = lines.map(l => (typeof l === 'string' ? { text: l, at: Date.now() } : { at: Date.now(), ...l }))
  const saved = await client.post(`/api/conversations/${data.id}/segments`, { segments })
  return { id: data.id as number, saved: saved.data.saved as number }
}

describe('history', () => {
  it('saves caption lines and returns them in order', async () => {
    const { client } = await addPerson(app, admin, 'reader')
    const now = Date.now()
    const { id, saved } = await conversation(client, [
      { text: '  Dinner is at six.  ', speaker: 0, at: now - 2000 },
      { text: 'I will bring bread.', speakerName: 'john', speaker: 3, at: now - 1000 },
      { text: '   ', at: now },
      { text: 'See you then.', at: now }
    ])
    expect(saved).toBe(3) // the blank line is skipped

    const { data } = await client.get(`/api/conversations/${id}`)
    expect(data.segments.map((s: any) => [s.text, s.speaker, s.speakerName])).toEqual([
      ['Dinner is at six.', 0, null],
      ['I will bring bread.', null, 'john'], // a name replaces the number
      ['See you then.', null, null]
    ])
    expect(data.segments[0].at).toBe(now - 2000)
  })

  it('lists conversations with a preview, newest first, and only those with lines', async () => {
    const { client } = await addPerson(app, admin, 'lister')
    await client.post('/api/conversations') // empty: never listed
    const first = await conversation(client, ['The first chat.', 'Second line.', 'Third line.', 'Fourth line.'])
    const second = await conversation(client, ['The second chat.'])
    const { data } = await client.get('/api/conversations')
    expect(data.map((c: any) => c.id)).toEqual([second.id, first.id])
    expect(data[1]).toMatchObject({ segmentCount: 4, preview: 'The first chat. Second line. Third line.' })
  })

  it('searches what was said, treating % and _ as ordinary characters', async () => {
    const { client } = await addPerson(app, admin, 'searcher')
    const cat = await conversation(client, ['The cat is on the roof.'])
    await conversation(client, ['Rates went up 5% this year.'])
    const find = async (q: string) => (await client.get(`/api/conversations?q=${encodeURIComponent(q)}`)).data.map((c: any) => c.id)
    expect(await find('ROOF')).toEqual([cat.id])
    expect(await find('giraffe')).toEqual([])
    expect(await find('%')).toHaveLength(1)
    expect(await find('_')).toEqual([])
    expect(await find('')).toHaveLength(2)
  })

  it('keeps each person\'s history to themselves', async () => {
    const { client: owner } = await addPerson(app, admin, 'owner')
    const { client: other } = await addPerson(app, admin, 'other')
    const { id } = await conversation(owner, ['A private remark.'])

    expect((await other.get(`/api/conversations/${id}`)).status).toBe(404)
    expect((await other.post(`/api/conversations/${id}/segments`, { segments: [{ text: 'Injected.', at: Date.now() }] })).status).toBe(404)
    expect((await other.delete(`/api/conversations/${id}`)).status).toBe(404)
    expect((await other.get('/api/conversations')).data).toEqual([])
    expect((await other.get('/api/conversations?q=private')).data).toEqual([])
    expect((await other.delete('/api/conversations')).data).toEqual({ deleted: 0 })
    // An admin is no exception.
    expect((await admin.get(`/api/conversations/${id}`)).status).toBe(404)

    const mine = await owner.get(`/api/conversations/${id}`)
    expect(mine.data.segments.map((s: any) => s.text)).toEqual(['A private remark.'])
  })

  it('deletes one conversation or all of them', async () => {
    const { client } = await addPerson(app, admin, 'tidy')
    const a = await conversation(client, ['One.'])
    await conversation(client, ['Two.'])
    await conversation(client, ['Three.'])
    expect((await client.delete(`/api/conversations/${a.id}`)).status).toBe(200)
    expect((await client.delete(`/api/conversations/${a.id}`)).status).toBe(404)
    expect((await client.delete('/api/conversations')).data).toEqual({ deleted: 2 })
    expect((await client.get('/api/conversations')).data).toEqual([])
  })

  it('does not trust a device clock that is days off', async () => {
    const { client } = await addPerson(app, admin, 'clock')
    const before = Date.now()
    const { id } = await conversation(client, [{ text: 'From a phone with a wrong clock.', at: before - 72 * HOUR }])
    const at = (await client.get(`/api/conversations/${id}`)).data.segments[0].at
    expect(at).toBeGreaterThanOrEqual(before)
  })

  it('rejects ids that are not numbers', async () => {
    expect((await admin.get('/api/conversations/abc')).status).toBe(400)
    expect((await admin.get('/api/conversations/-1')).status).toBe(400)
  })
})

describe('retention', () => {
  it('defaults to seven days and accepts only the offered periods', async () => {
    const { client } = await addPerson(app, admin, 'keeper')
    expect((await client.get('/api/settings')).data.retentionHours).toBe(168)
    for (const bad of [0, 1, 7, 100000, 'forever']) {
      expect((await client.put('/api/settings', { retentionHours: bad })).status, String(bad)).toBe(400)
    }
    for (const ok of [6, 12, 24, 168, 720]) {
      expect((await client.put('/api/settings', { retentionHours: ok })).data.retentionHours).toBe(ok)
    }
  })

  it('deletes older lines at once when the period is shortened, for that person only', async () => {
    const { client: shortener } = await addPerson(app, admin, 'shortener')
    const { client: bystander } = await addPerson(app, admin, 'bystander')
    const old = { text: 'Said eight hours ago.', at: Date.now() - 8 * HOUR }
    const recent = { text: 'Said just now.', at: Date.now() }
    const mixed = await conversation(shortener, [old, recent])
    const allOld = await conversation(shortener, [old])
    const theirs = await conversation(bystander, [old])

    await shortener.put('/api/settings', { retentionHours: 6 })

    const kept = (await shortener.get(`/api/conversations/${mixed.id}`)).data.segments.map((s: any) => s.text)
    expect(kept).toEqual(['Said just now.'])
    expect((await shortener.get('/api/conversations')).data.map((c: any) => c.id)).toEqual([mixed.id])
    expect(allOld.id).not.toBe(mixed.id)
    // The other person still has seven days.
    expect((await bystander.get(`/api/conversations/${theirs.id}`)).data.segments).toHaveLength(1)
  })
})

describe('settings', () => {
  it('remembers the voice-label switch per person', async () => {
    const { client: a } = await addPerson(app, admin, 'switch-a')
    const { client: b } = await addPerson(app, admin, 'switch-b')
    expect((await a.get('/api/settings')).data).toMatchObject({ voiceLabels: true, soundLabels: true, localSpeech: true, dailyMinutes: null })
    expect((await a.put('/api/settings', { voiceLabels: false })).data.voiceLabels).toBe(false)
    expect((await a.get('/api/settings')).data.voiceLabels).toBe(false)
    expect((await b.get('/api/settings')).data.voiceLabels).toBe(true)
    // The sounds switch is separate and untouched.
    expect((await a.get('/api/settings')).data.soundLabels).toBe(true)
    expect((await a.put('/api/settings', { soundLabels: false })).data).toMatchObject({ soundLabels: false, voiceLabels: false })
    expect((await b.get('/api/settings')).data.soundLabels).toBe(true)
  })

  it('tidies the list of names and words', async () => {
    const { client } = await addPerson(app, admin, 'words')
    const many = Array.from({ length: 60 }, (_, i) => `word${i}`).join('\n')
    const saved = (await client.put('/api/settings', { keyterms: `  Smithson , ${'x'.repeat(80)}\n\n${many}` })).data.keyterms.split('\n')
    expect(saved).toHaveLength(50)
    expect(saved[0]).toBe('Smithson')
    expect(saved[1]).toHaveLength(60)
  })
})
