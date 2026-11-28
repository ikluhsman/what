import { afterAll, beforeAll, expect, it } from 'vitest'
import { ADMIN, startApp, type App } from '../helpers/app'
import { Client } from '../helpers/http'

// Its own server: once this test has run, sign-in from this address is blocked for 15 minutes.
let app: App
beforeAll(async () => { app = await startApp() })
afterAll(() => app?.stop())

it('blocks sign-in after eight wrong attempts, even with the right password', async () => {
  for (let i = 1; i <= 8; i++) {
    expect((await new Client(app.url).login(ADMIN.username, `wrong-guess-number-${i}`)).status, `attempt ${i}`).toBe(401)
  }
  const blocked = await new Client(app.url).login(ADMIN.username, ADMIN.password)
  expect(blocked.status).toBe(429)
  expect(blocked.data.statusMessage).toBe('Too many attempts. Try again in a few minutes.')
})
