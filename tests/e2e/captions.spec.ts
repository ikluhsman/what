import { PHONE, expect, test } from './fixtures'

const isSave = (r: { url: () => string, request: () => { method: () => string } }) => r.url().includes('/segments') && r.request().method() === 'POST'

test('a visitor is sent to sign in, and a wrong password is explained', async ({ app, browser }) => {
  const context = await browser.newContext({ baseURL: app.browserUrl, viewport: PHONE })
  const page = await context.newPage()
  await page.goto('/history')
  await expect(page).toHaveURL(/\/login$/)
  await page.getByLabel('Username').fill('admin')
  await page.getByLabel('Password').fill('not-the-password')
  await page.getByRole('button', { name: 'Sign in' }).click()
  await expect(page.getByText('Wrong username or password.')).toBeVisible()
  await expect(page).toHaveURL(/\/login$/)
  await context.close()
})

test('captions appear as words are heard and are saved to history', async ({ signIn, stt }) => {
  const page = await signIn()
  const saved = page.waitForResponse(isSave)
  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  await expect.poll(() => speech.bytes, { message: 'microphone audio reaches the speech service' }).toBeGreaterThan(16_000)
  await expect(page.getByText('Listening', { exact: true })).toBeVisible()

  speech.interim('Good morn')
  await expect(page.locator('.caption-interim')).toHaveText('Good morn')
  speech.final('Good morning everyone.')
  await expect(page.getByText('Good morning everyone.')).toBeVisible()
  await expect(page.locator('.caption-interim')).toHaveCount(0)

  await page.getByRole('button', { name: 'Stop' }).click()
  await saved
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  await expect.poll(() => speech.open, { message: 'the speech connection is closed on Stop' }).toBe(false)

  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByText('Good morning everyone.')).toBeVisible()
})

test('nothing is saved with the Save switch off', async ({ signIn, stt, admin }) => {
  const page = await signIn()
  await page.getByRole('switch', { name: 'Save' }).click()
  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  speech.final('This stays off the record.')
  await expect(page.getByText('This stays off the record.')).toBeVisible()
  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByText('No saved conversations yet.')).toBeVisible()
  expect((await admin.get('/api/conversations')).data).toEqual([])
})

test('sounds are noted between the captions and kept in history', async ({ signIn, stt }) => {
  const page = await signIn()
  const saved = page.waitForResponse(isSave)
  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  expect(speech.params.get('sounds')).toBe('1')

  speech.final('I think someone is coming.')
  speech.sound('dog', 'Dog barking')
  speech.sound('doorbell', 'Doorbell', true)
  speech.final('I will get it.')
  await expect(page.getByText('I will get it.')).toBeVisible()

  // Sounds are their own lines, in order, and do not swallow the speech around them.
  await expect(page.locator('[data-sound]')).toHaveText(['Dog barking', 'Doorbell'])
  await expect(page.getByRole('alert').filter({ hasText: 'Doorbell' })).toBeVisible()
  await expect(page.getByRole('alert').filter({ hasText: 'Dog barking' })).toHaveCount(0)
  const order = await page.locator('main p').allTextContents()
  expect(order.map(t => t.trim())).toEqual(['I think someone is coming.', 'Dog barking', 'Doorbell', 'I will get it.'])

  await page.getByRole('button', { name: 'Stop' }).click()
  await saved
  await page.getByRole('link', { name: 'History' }).click()
  await page.getByText('I think someone is coming.').click()
  await expect(page.getByText('[Dog barking]', { exact: true })).toBeVisible()
  await expect(page.getByText('[Doorbell]', { exact: true })).toBeVisible()
})

test('sounds can be switched off in Settings', async ({ signIn, stt }) => {
  const page = await signIn()
  await page.getByRole('link', { name: 'Settings' }).click()
  const toggle = page.getByRole('switch', { name: 'Show sounds' })
  await expect(toggle).toHaveAttribute('aria-checked', 'true')
  await toggle.click()
  await expect(page.getByText('Sounds will no longer be shown.', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'Captions' }).click()
  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  expect(speech.params.get('sounds')).toBeNull()
})

test('the microphone is opened the same way for captions and for the voice lesson', async ({ signIn, stt }) => {
  const page = await signIn()
  // Note what the page asks for each time it opens the microphone.
  await page.evaluate(() => {
    const real = navigator.mediaDevices.getUserMedia.bind(navigator.mediaDevices)
    const asks: unknown[] = []
    Object.assign(window, { micAsks: asks })
    navigator.mediaDevices.getUserMedia = (wanted) => {
      asks.push(wanted?.audio)
      return real(wanted)
    }
  })
  const asks = () => page.evaluate(() => (window as any).micAsks)
  // The device's own clean-up of the sound stays on: without it a real phone missed a clap (see app/utils/mic.ts).
  const cleanedUp = { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }

  await page.getByRole('button', { name: 'Start' }).click()
  await stt.next()
  expect(await asks()).toEqual([cleanedUp])
  await page.getByRole('button', { name: 'Stop' }).click()

  // A voice is learned through the same sound the captions will hear.
  await page.getByRole('link', { name: 'Settings' }).click()
  await page.getByRole('button', { name: 'Teach What? my voice' }).click()
  await page.getByRole('button', { name: 'Begin' }).click()
  await stt.next()
  expect(await asks()).toEqual([cleanedUp, cleanedUp])
})

test('TV mode shows a programme and never saves it', async ({ signIn, stt, admin }) => {
  const page = await signIn()
  await page.getByRole('radio', { name: 'TV' }).click()
  await expect(page.getByText('TV is not saved')).toBeVisible()
  await expect(page.getByRole('switch', { name: 'Save' })).toHaveCount(0)

  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  expect(speech.params.get('profile')).toBe('tv')
  expect(speech.params.get('speakers')).toBeNull()
  speech.final('Tonight on the evening news.')
  await expect(page.getByText('Tonight on the evening news.')).toBeVisible()

  await page.getByRole('button', { name: 'Stop' }).click()
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()
  await page.getByRole('link', { name: 'History' }).click()
  await expect(page.getByText('No saved conversations yet.')).toBeVisible()
  expect((await admin.get('/api/conversations')).data).toEqual([])
})

test('changing what to listen to takes effect while listening', async ({ signIn, stt }) => {
  const page = await signIn()
  await expect(page.getByRole('radio', { name: 'Everyone' })).toHaveAttribute('aria-checked', 'true')
  await page.getByRole('button', { name: 'Start' }).click()
  const everyone = await stt.next()
  expect(everyone.params.get('profile')).toBeNull()

  await page.getByRole('radio', { name: 'TV' }).click()
  const tv = await stt.next()
  expect(tv.params.get('profile')).toBe('tv')
  await expect.poll(() => everyone.open).toBe(false)
  await expect(page.getByText('Listening', { exact: true })).toBeVisible()
  tv.final('Still captioning after the switch.')
  await expect(page.getByText('Still captioning after the switch.')).toBeVisible()

  // The choice is remembered on this device.
  await page.getByRole('button', { name: 'Stop' }).click()
  await page.reload()
  await expect(page.getByRole('radio', { name: 'TV' })).toHaveAttribute('aria-checked', 'true')
})

test('a message on screen never blocks Start, Stop or the way to other screens', async ({ signIn, stt }) => {
  const page = await signIn()
  const message = page.getByText('Captions for a programme. Nothing is saved to history.', { exact: true })
  // Choosing a mode shows a message for a few seconds. Everything else must work straight away regardless.
  await page.getByRole('radio', { name: 'TV' }).click()
  await expect(message).toBeVisible()
  await page.getByRole('button', { name: 'Start' }).click({ timeout: 2000 })
  await stt.next()
  await page.getByRole('radio', { name: 'Everyone' }).click()
  await page.getByRole('button', { name: 'Stop' }).click({ timeout: 2000 })
  await expect(page.getByText('Stopped', { exact: true })).toBeVisible()

  // The earlier message may still be showing, so there can be two of them.
  await page.getByRole('radio', { name: 'TV' }).click()
  await expect(message.last()).toBeVisible()
  await page.getByRole('link', { name: 'Settings' }).click({ timeout: 2000 })
  await expect(page).toHaveURL(/\/settings$/)
})

test('Known voices cannot be chosen before a voice has been taught', async ({ signIn }) => {
  const page = await signIn()
  await page.getByRole('radio', { name: 'Known voices' }).click()
  await expect(page.getByText('What? does not know any voices yet.', { exact: true })).toBeVisible()
  await expect(page.getByRole('radio', { name: 'Everyone' })).toHaveAttribute('aria-checked', 'true')
})

test('says "Reconnecting" when the speech service goes away, and recovers', async ({ signIn, stt }) => {
  const page = await signIn()
  await page.getByRole('button', { name: 'Start' }).click()
  await stt.next()
  await expect(page.getByText('Listening', { exact: true })).toBeVisible()
  // The speech service drops every connection, as it would when restarting.
  const before = stt.connections.length
  await stt.dropAll()
  await expect(page.getByText('Reconnecting…')).toBeVisible()
  const again = await stt.next()
  expect(stt.connections.length).toBeGreaterThan(before)
  await expect(page.getByText('Listening', { exact: true })).toBeVisible()
  again.final('Back again.')
  await expect(page.getByText('Back again.')).toBeVisible()
})
