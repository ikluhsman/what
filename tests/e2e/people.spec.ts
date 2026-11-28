import { PASSWORD } from '../helpers/app'
import { addPerson } from '../helpers/http'
import { expect, test } from './fixtures'

test('giving and taking away the permission to manage people', async ({ signIn, admin, app }) => {
  const { id } = await addPerson(app, admin, 'helper')
  const page = await signIn()
  const helpers = await signIn('helper', PASSWORD)
  await expect(helpers.getByRole('link', { name: 'People' })).toHaveCount(0)

  await page.getByRole('link', { name: 'People' }).click()
  const own = page.getByRole('main').getByRole('listitem').filter({ hasText: 'You' }).getByRole('switch')
  await expect(own).toBeDisabled()
  await expect(own).toHaveAttribute('aria-checked', 'true')

  const theirs = page.getByRole('main').getByRole('listitem').filter({ hasText: 'helper' }).getByRole('switch')
  await expect(theirs).toHaveAttribute('aria-checked', 'false')
  await theirs.click()
  await expect(page.getByText('helper can now add and remove people.', { exact: true })).toBeVisible()
  await expect(theirs).toHaveAttribute('aria-checked', 'true')
  expect((await admin.get('/api/admin/users')).data.find((u: any) => u.id === id).isAdmin).toBe(true)

  // The helper's app notices the next time it comes to the front: no signing out and in.
  await helpers.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await helpers.getByRole('link', { name: 'People' }).click()
  await expect(helpers.getByRole('heading', { name: 'Add a person' })).toBeVisible()

  // Taken away again: the helper is sent back to the captions.
  await theirs.click()
  await expect(page.getByText('helper can no longer add and remove people.', { exact: true })).toBeVisible()
  await helpers.evaluate(() => document.dispatchEvent(new Event('visibilitychange')))
  await expect(helpers).toHaveURL(url => url.pathname === '/')
  await expect(helpers.getByRole('link', { name: 'People' })).toHaveCount(0)
})

test('adding a person and deleting them again', async ({ signIn, app }) => {
  const page = await signIn()
  await page.getByRole('link', { name: 'People' }).click()
  await page.getByLabel('Username').fill('Grandma')
  await page.getByLabel('Password').fill(PASSWORD)
  await page.getByRole('button', { name: 'Add person' }).click()
  await expect(page.getByText('Added grandma.', { exact: true })).toBeVisible()
  const row = page.getByRole('main').getByRole('listitem').filter({ hasText: 'grandma' })
  await expect(row).toBeVisible()

  // The new account works.
  const signedIn = await fetch(`${app.url}/api/auth/login`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ username: 'grandma', password: PASSWORD }) })
  expect(signedIn.status).toBe(200)

  await row.getByRole('button', { name: 'Delete grandma' }).click()
  await page.getByRole('dialog').getByRole('button', { name: 'Delete' }).click()
  await expect(page.getByText('Deleted grandma.', { exact: true })).toBeVisible()
  await expect(row).toHaveCount(0)
})
