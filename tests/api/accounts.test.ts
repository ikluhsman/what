import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { ADMIN, PASSWORD, startApp, type App } from '../helpers/app'
import { Client, addPerson, signIn, signInAdmin } from '../helpers/http'

let app: App
let admin: Client
beforeAll(async () => {
  app = await startApp()
  admin = await signInAdmin(app)
})
afterAll(() => app?.stop())

describe('signing in', () => {
  it('reports that the server is up', async () => {
    expect(await new Client(app.url).get('/api/health')).toEqual({ status: 200, data: { ok: true } })
  })

  it('turns away anyone who is not signed in', async () => {
    const stranger = new Client(app.url)
    for (const path of ['/api/settings', '/api/conversations', '/api/admin/users', '/api/voice', '/api/live']) {
      expect((await stranger.get(path)).status, path).toBe(401)
    }
    expect((await stranger.post('/api/stt/token')).status).toBe(401)
    expect((await stranger.post('/api/live/ticket')).status).toBe(401)
    expect((await stranger.post('/api/conversations')).status).toBe(401)
  })

  it('rejects a wrong password with a readable message', async () => {
    const r = await new Client(app.url).login(ADMIN.username, 'not-the-password')
    expect(r.status).toBe(401)
    expect(r.data.statusMessage).toBe('Wrong username or password.')
    expect((await new Client(app.url).login('nobody-here', PASSWORD)).status).toBe(401)
  })

  it('signs in, ignoring the case of the username', async () => {
    const client = new Client(app.url)
    expect((await client.login('  ADMIN ', ADMIN.password)).status).toBe(200)
    const session = await client.get('/api/_auth/session')
    expect(session.data.user).toMatchObject({ username: 'admin', isAdmin: true })
  })

  it('signs out', async () => {
    const client = await signInAdmin(app)
    expect((await client.get('/api/settings')).status).toBe(200)
    await client.post('/api/auth/logout')
    expect((await client.get('/api/settings')).status).toBe(401)
  })
})

describe('accounts', () => {
  it('lets only people with the permission see and add accounts', async () => {
    const { client: jane } = await addPerson(app, admin, 'jane')
    expect((await jane.get('/api/admin/users')).status).toBe(403)
    expect((await jane.post('/api/admin/users', { username: 'sneaky', password: PASSWORD })).status).toBe(403)
    expect((await jane.delete('/api/admin/users/1')).status).toBe(403)
    expect((await jane.post('/api/admin/users/1/password', { password: PASSWORD })).status).toBe(403)
  })

  it('lists accounts without passwords or transcripts', async () => {
    const list = (await admin.get('/api/admin/users')).data
    expect(list.map((u: any) => u.username)).toContain('admin')
    for (const u of list) expect(Object.keys(u).sort()).toEqual(['createdAt', 'id', 'isAdmin', 'username'])
  })

  it('checks usernames and passwords when adding someone', async () => {
    const add = (username: string, password = PASSWORD) => admin.post('/api/admin/users', { username, password })
    for (const bad of ['a', 'has space', '-dash', 'x'.repeat(33), '']) expect((await add(bad)).status, `"${bad}"`).toBe(400)
    expect((await add('shortpw', 'too-short')).status).toBe(400)
    expect((await add('Mary.Ann')).data.username).toBe('mary.ann')
    const again = await add('mary.ann')
    expect(again.status).toBe(409)
    expect(again.data.statusMessage).toBe('That username is taken.')
  })

  it('changing your own password signs out your other devices', async () => {
    await addPerson(app, admin, 'pat')
    const phone = await signIn(app, 'pat', PASSWORD)
    const tablet = await signIn(app, 'pat', PASSWORD)

    expect((await phone.post('/api/auth/password', { current: 'wrong-current-password', next: 'brand-new-password' })).status).toBe(400)
    expect((await phone.post('/api/auth/password', { current: PASSWORD, next: 'short' })).status).toBe(400)
    expect((await phone.post('/api/auth/password', { current: PASSWORD, next: 'brand-new-password' })).status).toBe(200)

    expect((await phone.get('/api/settings')).status).toBe(200)
    expect((await tablet.get('/api/settings')).status).toBe(401)
    expect((await new Client(app.url).login('pat', PASSWORD)).status).toBe(401)
    expect((await new Client(app.url).login('pat', 'brand-new-password')).status).toBe(200)
  })

  it('a password reset by an admin signs the person out everywhere', async () => {
    const { id, client: sam } = await addPerson(app, admin, 'sam')
    expect((await admin.post(`/api/admin/users/${id}/password`, { password: 'short' })).status).toBe(400)
    expect((await admin.post('/api/admin/users/999999/password', { password: 'reset-by-the-admin' })).status).toBe(404)
    expect((await admin.post(`/api/admin/users/${id}/password`, { password: 'reset-by-the-admin' })).status).toBe(200)
    expect((await sam.get('/api/settings')).status).toBe(401)
    expect((await new Client(app.url).login('sam', 'reset-by-the-admin')).status).toBe(200)
  })

  it('deleting an account ends its session and its sign-in', async () => {
    const { id, client: gone } = await addPerson(app, admin, 'gone')
    await gone.post('/api/conversations')
    const me = (await admin.get('/api/_auth/session')).data.user.id
    expect((await admin.delete(`/api/admin/users/${me}`)).status).toBe(400)
    expect((await admin.delete('/api/admin/users/999999')).status).toBe(404)
    expect((await admin.delete('/api/admin/users/not-a-number')).status).toBe(400)
    expect((await admin.delete(`/api/admin/users/${id}`)).status).toBe(200)
    expect((await gone.get('/api/settings')).status).toBe(401)
    expect((await new Client(app.url).login('gone', PASSWORD)).status).toBe(401)
  })
})

describe('the "can add and remove people" permission', () => {
  const flag = async (client: Client) => (await client.get('/api/_auth/session')).data.user.isAdmin

  it('can be given and taken away by anyone who has it, but never for yourself', async () => {
    const { id: aId, client: a } = await addPerson(app, admin, 'perm-a')
    const { id: bId } = await addPerson(app, admin, 'perm-b')
    const me = (await admin.get('/api/_auth/session')).data.user.id

    // Without the permission you cannot give it to anyone, yourself included.
    expect((await a.patch(`/api/admin/users/${bId}`, { isAdmin: true })).status).toBe(403)
    expect((await a.patch(`/api/admin/users/${aId}`, { isAdmin: true })).status).toBe(403)
    expect(await flag(a)).toBe(false)

    // Given by an admin: it works at once, on the session the person already has.
    expect(await admin.patch(`/api/admin/users/${aId}`, { isAdmin: true })).toEqual({ status: 200, data: { id: aId, isAdmin: true } })
    expect(await flag(a)).toBe(true)
    expect((await a.get('/api/admin/users')).status).toBe(200)

    // The new holder can pass it on, but cannot change their own.
    expect((await a.patch(`/api/admin/users/${bId}`, { isAdmin: true })).status).toBe(200)
    const own = await a.patch(`/api/admin/users/${aId}`, { isAdmin: false })
    expect(own.status).toBe(400)
    expect(own.data.statusMessage).toContain('your own account')
    expect((await admin.patch(`/api/admin/users/${me}`, { isAdmin: false })).status).toBe(400)

    // Taken away: refused from the very next request.
    expect((await admin.patch(`/api/admin/users/${aId}`, { isAdmin: false })).status).toBe(200)
    expect((await a.get('/api/admin/users')).status).toBe(403)
    expect(await flag(a)).toBe(false)
    const listed = (await admin.get('/api/admin/users')).data
    expect(listed.find((u: any) => u.id === aId).isAdmin).toBe(false)
    expect(listed.find((u: any) => u.id === bId).isAdmin).toBe(true)
  })

  it('refuses requests that make no sense', async () => {
    const { id } = await addPerson(app, admin, 'perm-c')
    expect((await admin.patch('/api/admin/users/999999', { isAdmin: true })).status).toBe(404)
    expect((await admin.patch(`/api/admin/users/${id}`, { isAdmin: 'yes' })).status).toBe(400)
    expect((await admin.patch(`/api/admin/users/${id}`, {})).status).toBe(400)
    expect((await new Client(app.url).patch(`/api/admin/users/${id}`, { isAdmin: true })).status).toBe(401)
  })

  it('can be set when the account is created', async () => {
    const { client: boss } = await addPerson(app, admin, 'boss', true)
    expect(await flag(boss)).toBe(true)
    expect((await boss.get('/api/admin/users')).status).toBe(200)
  })
})
