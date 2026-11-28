import { test as base, expect, type BrowserContext, type Page } from '@playwright/test'
import { ADMIN, startApp, type App } from '../helpers/app'
import { startFakeStt, type FakeStt } from '../helpers/fake-stt'
import { type Client, signInAdmin } from '../helpers/http'

/** The width of a common Android phone: the size the app is designed for first. */
export const PHONE = { width: 412, height: 915 }

interface Fixtures {
  /** The stand-in speech service: tests tell it what was "heard". */
  stt: FakeStt
  /** A fresh copy of the app with an empty database. */
  app: App
  /** An API client signed in as the first account, for setting things up. */
  admin: Client
  /** Opens a browser as one person, signed in. Each call is a separate device. */
  signIn: (username?: string, password?: string) => Promise<Page>
}

export const test = base.extend<Fixtures>({
  stt: async ({}, use) => {
    const stt = await startFakeStt()
    await use(stt)
    await stt.close()
  },

  app: async ({ stt }, use) => {
    const app = await startApp({ STT_URL: stt.url })
    await use(app)
    await app.stop()
  },

  admin: async ({ app }, use) => {
    await use(await signInAdmin(app))
  },

  signIn: async ({ app, browser }, use) => {
    const contexts: BrowserContext[] = []
    const errors: string[] = []
    await use(async (username = ADMIN.username, password = ADMIN.password) => {
      const context = await browser.newContext({ baseURL: app.browserUrl, viewport: PHONE, permissions: ['microphone'] })
      contexts.push(context)
      // Keep the "install this app" banner out of the way; install.spec.ts tests it on its own.
      await context.addInitScript(() => localStorage.setItem('what:install-dismissed', String(Date.now())))
      const page = await context.newPage()
      page.on('pageerror', err => errors.push(`${username}: ${err.message}`))
      await page.goto('/login')
      await page.getByLabel('Username').fill(username)
      await page.getByLabel('Password').fill(password)
      await page.getByRole('button', { name: 'Sign in' }).click()
      await page.waitForURL(url => url.pathname === '/')
      return page
    })
    for (const context of contexts) await context.close()
    expect(errors, 'no script errors on any page').toEqual([])
  }
})

export { expect }
