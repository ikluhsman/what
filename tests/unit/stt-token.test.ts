import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { signSttToken, verifySttToken } from '../../server/utils/sttToken'

const SECRET = 'a-secret-that-is-at-least-32-characters-long'

beforeEach(() => {
  process.env.NUXT_APP_SECRET = SECRET
  // The app's error helper is provided by the server framework at run time.
  ;(globalThis as any).createError = (e: { statusCode: number, statusMessage: string }) => Object.assign(new Error(e.statusMessage), e)
})
afterEach(() => { delete (globalThis as any).createError })

describe('speech tickets', () => {
  it('round-trips the user id', () => {
    expect(verifySttToken(signSttToken(17))).toBe(17)
  })

  it('refuses a ticket that has expired', () => {
    expect(verifySttToken(signSttToken(17, -1))).toBeNull()
  })

  it('refuses a ticket changed to another user or a later expiry', () => {
    const [id, exp, sig] = signSttToken(17).split('.')
    expect(verifySttToken(`18.${exp}.${sig}`)).toBeNull()
    expect(verifySttToken(`${id}.${Number(exp) + 60_000}.${sig}`)).toBeNull()
    expect(verifySttToken(`${id}.${exp}.${sig!.slice(0, -2)}AA`)).toBeNull()
  })

  it('refuses rubbish', () => {
    for (const bad of [null, undefined, '', 'bogus', 'a.b', '1.2.3.4', '17..', `17.${Date.now() + 1000}.`]) {
      expect(verifySttToken(bad)).toBeNull()
    }
  })

  it('refuses a ticket signed with a different secret', () => {
    const ticket = signSttToken(17)
    process.env.NUXT_APP_SECRET = 'another-secret-that-is-also-32-characters-long'
    expect(verifySttToken(ticket)).toBeNull()
  })

  it('issues and accepts nothing when the server secret is missing or too short', () => {
    const ticket = signSttToken(17)
    process.env.NUXT_APP_SECRET = 'short'
    expect(verifySttToken(ticket)).toBeNull()
    expect(() => signSttToken(17)).toThrow('not fully set up')
    delete process.env.NUXT_APP_SECRET
    expect(verifySttToken(ticket)).toBeNull()
  })
})
