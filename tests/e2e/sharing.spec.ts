import { PASSWORD } from '../helpers/app'
import { addPerson, signIn as apiSignIn } from '../helpers/http'
import { expect, test } from './fixtures'

test('one phone listens while another shows the same captions', async ({ signIn, admin, app, stt }) => {
  await addPerson(app, admin, 'dad')
  const mine = await signIn()
  const dads = await signIn('dad', PASSWORD)

  // Nothing is offered to dad until he is switched on.
  await expect(dads.getByRole('button', { name: 'Show them here' })).toHaveCount(0)
  await mine.getByRole('button', { name: 'Share captions live' }).click()
  await mine.getByRole('switch', { name: 'dad' }).click()
  await expect(mine.getByText('dad can now read your captions while you are captioning.', { exact: true })).toBeVisible()
  await mine.keyboard.press('Escape')

  await mine.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  await dads.getByRole('button', { name: 'Show them here' }).click({ timeout: 15_000 })
  await expect(dads.getByText('Showing admin\'s captions', { exact: true })).toBeVisible()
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
