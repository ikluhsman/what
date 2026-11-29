import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { startApp, type App } from '../helpers/app'
import { startFakeStt, type FakeStt } from '../helpers/fake-stt'
import { type Client, addPerson, signInAdmin } from '../helpers/http'
import { connect, refusal, sleep } from '../helpers/socket'
import { openStream, teachVoice, watchUrl } from '../helpers/speech'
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

const share = (owner: Client, viewerId: number, on: boolean) => owner.put('/api/live/share', { userId: viewerId, on })
const person = async (client: Client, id: number) => (await client.get('/api/live')).data.people.find((p: any) => p.id === id)

describe('choosing who may read along', () => {
  it('lists the other people, never yourself', async () => {
    const { id: aId, client: a } = await addPerson(app, admin, 'list-a')
    const { id: bId } = await addPerson(app, admin, 'list-b')
    const { data } = await a.get('/api/live')
    expect(data.available).toBe(true)
    expect(data.people.map((p: any) => p.id)).toContain(bId)
    expect(data.people.map((p: any) => p.id)).not.toContain(aId)
    expect(await person(a, bId)).toEqual({ id: bId, username: 'list-b', iShareWith: false, sharesWithMe: false, live: false, watchingMe: false })
  })

  it('records a share in one direction only', async () => {
    const { id: aId, client: a } = await addPerson(app, admin, 'dir-a')
    const { id: bId, client: b } = await addPerson(app, admin, 'dir-b')
    expect((await share(a, bId, true)).status).toBe(200)
    expect((await share(a, bId, true)).status).toBe(200) // twice is harmless
    expect(await person(a, bId)).toMatchObject({ iShareWith: true, sharesWithMe: false })
    expect(await person(b, aId)).toMatchObject({ iShareWith: false, sharesWithMe: true })
    expect((await share(a, bId, false)).status).toBe(200)
    expect(await person(b, aId)).toMatchObject({ sharesWithMe: false })
  })

  it('refuses to share with yourself or with nobody', async () => {
    const { id, client } = await addPerson(app, admin, 'self-share')
    expect((await share(client, id, true)).status).toBe(404)
    expect((await share(client, 999999, true)).status).toBe(404)
    expect((await client.put('/api/live/share', { on: true })).status).toBe(400)
  })
})

describe('reading someone else\'s captions', () => {
  it('is refused unless that person shares with you', async () => {
    const { id: ownerId, client: owner } = await addPerson(app, admin, 'guarded')
    const { id: friendId, client: friend } = await addPerson(app, admin, 'friend')
    const { client: stranger } = await addPerson(app, admin, 'stranger')
    await share(owner, friendId, true)

    expect(await refusal(await watchUrl(app, stranger, ownerId))).toBe(403)
    // Sharing is one-way: the owner cannot read the friend's captions.
    expect(await refusal(await watchUrl(app, owner, friendId))).toBe(403)
    const noTicket = new URL(await watchUrl(app, friend, ownerId))
    noTicket.searchParams.set('token', 'bogus')
    expect(await refusal(noTicket.toString())).toBe(401)

    const ok = await connect(await watchUrl(app, friend, ownerId))
    expect(await ok.waitFor(m => m.type === 'live')).toEqual({ type: 'live', on: false })
    ok.close()
  })

  it('shows the same captions as they happen, and says when the owner starts and stops', async () => {
    const { id: ownerId, client: owner } = await addPerson(app, admin, 'walker')
    const { id: dadId, client: dad } = await addPerson(app, admin, 'dad')
    await share(owner, dadId, true)

    const reader = await connect(await watchUrl(app, dad, ownerId))
    await reader.waitFor(m => m.type === 'live' && m.on === false)
    expect(await person(owner, dadId)).toMatchObject({ watchingMe: true })
    expect(await person(dad, ownerId)).toMatchObject({ sharesWithMe: true, live: false })

    const { socket, speech } = await openStream(app, stt, owner)
    await reader.waitFor(m => m.type === 'live' && m.on === true)
    expect(await person(dad, ownerId)).toMatchObject({ live: true })

    speech.interim('Dinner is')
    speech.final('Dinner is at six.', { voice: voice(7, 1) })
    speech.sound('doorbell', 'Doorbell', true)
    speech.final('') // a discarded noise
    await reader.waitFor(m => m.type === 'final' && m.text === '')
    expect(reader.messages).toEqual([
      { type: 'live', on: false },
      { type: 'live', on: true },
      { type: 'interim', text: 'Dinner is' },
      { type: 'final', text: 'Dinner is at six.', speaker: { index: 0 }, seq: expect.any(Number) },
      { type: 'sound', label: 'doorbell', text: 'Doorbell', alert: true },
      { type: 'final', text: '' }
    ])
    for (const message of reader.raw) expect(message).not.toMatch(/embedding|voiced|level|score/)

    socket.close()
    await reader.waitFor(m => m.type === 'live' && m.on === false && reader.messages.indexOf(m) > 1)
    expect(await person(dad, ownerId)).toMatchObject({ live: false })
    reader.close()
    await reader.closed
    for (let i = 0; i < 100 && (await person(owner, dadId)).watchingMe; i++) await sleep(10)
    expect(await person(owner, dadId)).toMatchObject({ watchingMe: false })
  })

  it('gives a late joiner the recent lines, and nothing from an earlier session', async () => {
    const { id: ownerId, client: owner } = await addPerson(app, admin, 'early')
    const { id: lateId, client: late } = await addPerson(app, admin, 'late')
    await share(owner, lateId, true)

    const first = await openStream(app, stt, owner)
    first.speech.final('Said before anyone joined.')
    first.speech.sound('dog', 'Dog barking') // a passing sound is not replayed to someone who joins later
    first.speech.interim('Half a sen')
    await first.socket.waitFor(m => m.type === 'interim')
    const reader = await connect(await watchUrl(app, late, ownerId))
    await reader.waitFor(m => m.type === 'final')
    expect(reader.messages).toEqual([{ type: 'live', on: true }, { type: 'final', text: 'Said before anyone joined.', seq: expect.any(Number) }])
    reader.close()
    await reader.closed

    // A reader whose connection drops and returns is sent the lines again, each with the
    // same number as before and a later line with a higher one, so it can skip what it has.
    first.speech.final('Said while the reader was away.')
    await first.socket.waitFor(m => m.text === 'Said while the reader was away.')
    const back = await connect(await watchUrl(app, late, ownerId))
    await back.waitFor(m => m.text === 'Said while the reader was away.')
    expect(back.messages.slice(1).map(m => m.text)).toEqual(['Said before anyone joined.', 'Said while the reader was away.'])
    expect(back.messages[1].seq).toBe(reader.messages[1].seq)
    expect(back.messages[2].seq).toBeGreaterThan(back.messages[1].seq)
    back.close()
    first.socket.close()
    await first.socket.closed

    const second = await openStream(app, stt, owner)
    const again = await connect(await watchUrl(app, late, ownerId))
    await again.waitFor(m => m.type === 'live')
    await sleep(150)
    expect(again.messages).toEqual([{ type: 'live', on: true }])
    again.close()
    second.socket.close()
  })

  it('disconnects a reader the moment sharing is switched off', async () => {
    const { id: ownerId, client: owner } = await addPerson(app, admin, 'private-now')
    const { id: readerId, client: readerClient } = await addPerson(app, admin, 'cut-off')
    await share(owner, readerId, true)
    const reader = await connect(await watchUrl(app, readerClient, ownerId))
    await reader.waitFor(m => m.type === 'live')
    const { socket, speech } = await openStream(app, stt, owner)

    await share(owner, readerId, false)
    expect(await reader.closed).toBe(1008)
    speech.final('Said after sharing ended.')
    await socket.waitFor(m => m.type === 'final')
    expect(reader.messages.some(m => m.type === 'final')).toBe(false)
    expect(await refusal(await watchUrl(app, readerClient, ownerId))).toBe(403)
    socket.close()
  })

  it('never shows a reader the voice lessons, and filters what the owner filters', async () => {
    const { id: ownerId, client: owner } = await addPerson(app, admin, 'teacher')
    const { id: readerId, client: readerClient } = await addPerson(app, admin, 'pupil')
    await share(owner, readerId, true)
    const reader = await connect(await watchUrl(app, readerClient, ownerId))
    await reader.waitFor(m => m.type === 'live')

    // Teaching a voice is not captioning: readers see nothing and it does not count as live.
    await teachVoice(app, stt, owner, 12)
    expect(reader.messages).toEqual([{ type: 'live', on: false }])

    // In known-voices mode readers get exactly what the owner's screen gets.
    const { socket, speech } = await openStream(app, stt, owner, { listen: 'known' })
    speech.final('The television says this.', { voice: voice(7, 1) })
    speech.final('The owner says this.', { voice: voice(12, 7) })
    await reader.waitFor(m => m.type === 'final')
    expect(reader.messages.slice(1)).toEqual([
      { type: 'live', on: true },
      { type: 'final', text: 'The owner says this.', speaker: { name: 'teacher' }, seq: expect.any(Number) }
    ])
    socket.close()
    reader.close()
  })
})
