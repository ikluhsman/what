import { voice } from '../helpers/voices'
import { expect, test } from './fixtures'

test('teaching a voice, then seeing your name on your own words', async ({ signIn, stt, admin }) => {
  const page = await signIn()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByText('What? does not know your voice yet.')).toBeVisible()
  await page.getByRole('button', { name: 'Teach What? my voice' }).click()
  await page.getByRole('button', { name: 'Begin' }).click()

  // Reading aloud: the speech service hears five clear clips of the same voice.
  const lesson = await stt.next()
  expect(lesson.params.get('speakers')).toBe('1')
  await expect(page.getByText('Listening. Start reading when you are ready.')).toBeVisible()
  lesson.final('Good morning.', { voice: voice(1, 1), voiced: 6 })
  await expect(page.getByText('Good. Keep going: 6 of 25 seconds.')).toBeVisible()
  lesson.final('Too quiet to use.', { voice: voice(1, 2), voiced: 6, level: -60 })
  await expect(page.getByText('That was too quiet.')).toBeVisible()
  for (let take = 2; take <= 5; take++) lesson.final(`Passage ${take}.`, { voice: voice(1, take), voiced: 6 })

  // Enough speech: it saves by itself and moves on to the check.
  const check = await stt.next()
  await expect(page.getByText('say anything')).toBeVisible()
  check.final('Somebody else talking.', { voice: voice(2, 1) })
  await expect(page.getByText('That was not recognised as you.')).toBeVisible()
  check.final('I had toast for breakfast.', { voice: voice(1, 9) })
  await expect(page.getByText('Recognised. Your name will now appear next to what you say.')).toBeVisible()
  await page.getByRole('button', { name: 'Done' }).click()
  await expect(page.getByText('What? knows your voice')).toBeVisible()
  expect((await admin.get('/api/voice')).data).toMatchObject({ enrolled: true, shared: false })

  // Nothing said during the lesson became a caption or history.
  expect((await admin.get('/api/conversations')).data).toEqual([])

  // Back on the caption screen, the person is named and a stranger is not.
  await page.getByRole('link', { name: 'Captions' }).click()
  await page.getByRole('button', { name: 'Start' }).click()
  const speech = await stt.next()
  speech.final('This is me talking.', { voice: voice(1, 8) })
  speech.final('And this is a visitor.', { voice: voice(3, 1) })
  await expect(page.getByText('This is me talking.')).toBeVisible()
  await expect(page.getByText('admin', { exact: true })).toBeVisible()
  await expect(page.getByText('Speaker 1', { exact: true })).toBeVisible()

  // Known voices can now be chosen, and leaves the visitor out.
  await page.getByRole('radio', { name: 'Known voices' }).click()
  await expect(page.getByRole('radio', { name: 'Known voices' })).toHaveAttribute('aria-checked', 'true')
  const known = await stt.next()
  known.final('The television is talking.', { voice: voice(3, 2) })
  known.final('Only I should be shown now.', { voice: voice(1, 7) })
  await expect(page.getByText('Only I should be shown now.')).toBeVisible()
  await expect(page.getByText('The television is talking.')).toHaveCount(0)
})

test('forgetting a voice', async ({ signIn, stt, admin, app }) => {
  const { teachVoice } = await import('../helpers/speech')
  await teachVoice(app, stt, admin, 1)
  const page = await signIn()
  await page.getByRole('link', { name: 'Settings' }).click()
  await expect(page.getByText('What? knows your voice')).toBeVisible()
  await page.getByRole('button', { name: 'Forget my voice' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Forget my voice' }).click()
  await expect(page.getByText('What? does not know your voice yet.')).toBeVisible()
  expect((await admin.get('/api/voice')).data.enrolled).toBe(false)
})
