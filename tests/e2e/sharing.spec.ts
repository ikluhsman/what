import { PASSWORD } from '../helpers/app'
import { addPerson, signIn as apiSignIn } from '../helpers/http'
import { expect, test } from './fixtures'

test('one phone listens while another shows the same captions', async ({ signIn, admin, app, stt }) => {
  await addPerson(app, admin, 'dad')
  const mine = await signIn()
  const dads = await signIn('dad', PASSWORD)

  await mine.getByRole('button', { name: 'Share captions live' }).click()
  await mine.getByRole('switch', { name: 'dad' }).click()
  await expect(mine.getByText('dad can now read your captions while you are captioning.', { exact: true })).toBeVisible()
  await mine.keyboard.press('Escape')

  // Dad touches nothing: his screen starts showing them by itself.
  await mine.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  await expect(dads.getByText('Showing admin\'s captions', { exact: true })).toBeVisible({ timeout: 15_000 })
  await expect(mine.getByText('Also showing for dad')).toBeVisible({ timeout: 15_000 })

  speech.interim('Dinner is')
  await expect(dads.locator('.caption-interim')).toHaveText('Dinner is')
  speech.final('Dinner is at six.')
  await expect(mine.getByText('Dinner is at six.')).toBeVisible()
  await expect(dads.getByText('Dinner is at six.')).toBeVisible()
  // Dad's device is only a screen: there is still just the one microphone session.
  expect(stt.connections).toHaveLength(1)

  // When the microphone stops, dad's screen waits, and his own history keeps what he read.
  await mine.getByRole('button', { name: 'Stop' }).click()
  await expect(dads.getByText('Waiting for admin to start')).toBeVisible()
  const dadApi = await apiSignIn(app, 'dad', PASSWORD)
  await expect.poll(async () => (await dadApi.get('/api/conversations')).data.map((c: any) => c.preview), { timeout: 15_000 })
    .toEqual(['Dinner is at six.'])

  // It picks up again without dad touching anything.
  await mine.getByRole('button', { name: 'Start' }).click()
  const second = await stt.next()
  second.final('Back in the kitchen.')
  await expect(dads.getByText('Back in the kitchen.')).toBeVisible()

  // Switching dad off removes him at once.
  await mine.getByRole('button', { name: 'Share captions live' }).click()
  await mine.getByRole('switch', { name: 'dad' }).click()
  await expect(dads.getByText('admin is not sharing captions with you at the moment.')).toBeVisible()
  second.final('Said after sharing ended.')
  await expect(mine.getByText('Said after sharing ended.')).toBeVisible()
  await expect(dads.getByText('Said after sharing ended.')).toHaveCount(0)
})

test('captions the reader stopped stay stopped until asked for again', async ({ signIn, admin, app, stt }) => {
  const { id: dadId } = await addPerson(app, admin, 'dad')
  await admin.put('/api/live/share', { userId: dadId, on: true })
  const mine = await signIn()
  const dads = await signIn('dad', PASSWORD)

  await mine.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  await expect(dads.getByText('Showing admin\'s captions', { exact: true })).toBeVisible({ timeout: 15_000 })

  speech.final('Read before the break.')
  await expect(dads.getByText('Read before the break.')).toBeVisible()

  // Dad has had enough. It does not come back by itself while admin carries on...
  await dads.getByRole('button', { name: 'Stop' }).click()
  await expect(dads.getByText('admin is sharing captions with you.', { exact: true })).toBeVisible({ timeout: 15_000 })
  await dads.waitForTimeout(8000) // longer than the six seconds between checks
  await expect(dads.getByText('Stopped', { exact: true })).toBeVisible()
  speech.final('Dad is not reading this.')
  await expect(mine.getByText('Dad is not reading this.')).toBeVisible()

  // ...but one press brings it back, with the lines he missed.
  await dads.getByRole('button', { name: 'Show them here' }).click()
  await expect(dads.getByText('Showing admin\'s captions', { exact: true })).toBeVisible()
  await expect(dads.getByText('Dad is not reading this.')).toBeVisible()
  // What he had already read is not written out a second time.
  await expect(dads.getByText('Read before the break.')).toHaveCount(1)
  const dadApi = await apiSignIn(app, 'dad', PASSWORD)
  await expect.poll(async () => (await dadApi.get('/api/conversations')).data.map((c: any) => c.preview).join(' | '), { timeout: 15_000 })
    .toContain('Dad is not reading this.')
  const saved = (await dadApi.get('/api/conversations')).data
  const texts = (await Promise.all(saved.map((c: any) => dadApi.get(`/api/conversations/${c.id}`)))).flatMap((r: any) => r.data.segments.map((x: any) => x.text))
  expect(texts.filter((t: string) => t === 'Read before the break.')).toHaveLength(1)
})

test('a screen that started by itself goes back to rest when the other person stops, and starts again with them', async ({ signIn, admin, app, stt }) => {
  test.slow() // waits out the pause that allows for a dropped connection
  const { id: dadId } = await addPerson(app, admin, 'dad')
  await admin.put('/api/live/share', { userId: dadId, on: true })
  const mine = await signIn()
  const dads = await signIn('dad', PASSWORD)

  await mine.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  speech.final('First visit.')
  await expect(dads.getByText('First visit.')).toBeVisible({ timeout: 15_000 })

  await mine.getByRole('button', { name: 'Stop' }).click()
  await expect(dads.getByText('Waiting for admin to start')).toBeVisible()
  await expect(dads.getByText('Stopped', { exact: true })).toBeVisible({ timeout: 30_000 })
  // What he read is still on the screen.
  await expect(dads.getByText('First visit.')).toBeVisible()

  await mine.getByRole('button', { name: 'Start' }).click()
  const second = await stt.next()
  await expect(dads.getByText('Showing admin\'s captions', { exact: true })).toBeVisible({ timeout: 15_000 })
  second.final('Second visit.')
  await expect(dads.getByText('Second visit.')).toBeVisible()
})
