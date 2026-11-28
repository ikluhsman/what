import { createHmac, timingSafeEqual } from 'node:crypto'

// Short-lived tickets that let a signed-in browser open the local speech
// WebSocket. Signed with a key derived from NUXT_APP_SECRET.
function key(): Buffer | null {
  const secret = process.env.NUXT_APP_SECRET || ''
  if (secret.length < 32) return null
  return createHmac('sha256', secret).update('what:stt-ticket:v1').digest()
}

function sign(body: string, k: Buffer): Buffer {
  return createHmac('sha256', k).update(body).digest()
}

export function signSttToken(userId: number, ttlSeconds = 60): string {
  const k = key()
  if (!k) throw createError({ statusCode: 503, statusMessage: 'The server is not fully set up yet.' })
  const body = `${userId}.${Date.now() + ttlSeconds * 1000}`
  return `${body}.${sign(body, k).toString('base64url')}`
}

/** Returns the user id when the ticket is genuine and unexpired, else null. */
export function verifySttToken(token: string | null | undefined): number | null {
  const k = key()
  const parts = String(token || '').split('.')
  if (!k || parts.length !== 3) return null
  const [id, exp, sig] = parts as [string, string, string]
  const given = Buffer.from(sig, 'base64url')
  const expected = sign(`${id}.${exp}`, k)
  if (given.length !== expected.length || !timingSafeEqual(given, expected)) return null
  const userId = Number(id)
  if (!Number.isInteger(userId) || !(Number(exp) > Date.now())) return null
  return userId
}
