import { PHONE, expect, test } from './fixtures'

const BANNER = 'Put What? on your home screen'

test('offers the system install dialog where the browser has one', async ({ app, browser }) => {
  const context = await browser.newContext({ baseURL: app.browserUrl, viewport: PHONE })
  const page = await context.newPage()
  await page.goto('/login')
  await expect(page.locator('link[rel="manifest"]')).toHaveAttribute('href', '/manifest.webmanifest')
  await expect(page.getByLabel('Username')).toBeVisible()
  await expect(page.getByText(BANNER)).toHaveCount(0)

  // What Chrome does when it decides the page can be installed.
  await page.evaluate(() => {
    const offer = new Event('beforeinstallprompt') as any
    offer.prompt = async () => { (window as any).promptShown = true }
    offer.userChoice = Promise.resolve({ outcome: 'accepted' })
    window.dispatchEvent(offer)
  })
  await expect(page.getByText(BANNER)).toBeVisible()
  await page.getByRole('button', { name: 'Install' }).click()
  await expect.poll(() => page.evaluate(() => (window as any).promptShown)).toBe(true)
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await context.close()
})

test('"Not now" keeps the banner away on later visits', async ({ app, browser }) => {
  const context = await browser.newContext({ baseURL: app.browserUrl, viewport: PHONE })
  const page = await context.newPage()
  const offer = () => page.evaluate(() => {
    const e = new Event('beforeinstallprompt') as any
    e.prompt = async () => {}
    e.userChoice = Promise.resolve({ outcome: 'dismissed' })
    window.dispatchEvent(e)
  })
  await page.goto('/login')
  await expect(page.getByLabel('Username')).toBeVisible()
  await offer()
  await page.getByRole('button', { name: 'Not now' }).click()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await page.reload()
  await expect(page.getByLabel('Username')).toBeVisible()
  await offer()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await context.close()
})

test('explains Add to Home Screen on an iPhone, which has no install dialog', async ({ app, browser }) => {
  const context = await browser.newContext({
    baseURL: app.browserUrl,
    viewport: { width: 390, height: 844 },
    hasTouch: true,
    userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Mobile/15E148 Safari/604.1'
  })
  const page = await context.newPage()
  await page.goto('/login')
  await expect(page.getByText(BANNER)).toBeVisible()
  await expect(page.getByText('Add to Home Screen')).toBeVisible()
  await expect(page.getByRole('button', { name: 'Install' })).toHaveCount(0)
  await page.getByRole('button', { name: 'Got it' }).click()
  await expect(page.getByText(BANNER)).toHaveCount(0)
  await context.close()
})
