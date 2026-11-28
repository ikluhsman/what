import type { H3Event } from 'h3'

const USERNAME_RE = /^[a-z0-9][a-z0-9._-]{1,31}$/

export function normalizeUsername(input: unknown): string {
  const name = String(input ?? '').trim().toLowerCase()
  if (!USERNAME_RE.test(name)) {
    throw createError({ statusCode: 400, statusMessage: 'Username must be 2–32 characters: letters, numbers, dot, dash or underscore.' })
  }
  return name
}

export function checkPassword(input: unknown): string {
  const pw = String(input ?? '')
  if (pw.length < 10 || pw.length > 200) {
    throw createError({ statusCode: 400, statusMessage: 'Password must be at least 10 characters.' })
  }
  return pw
}

/**
 * Resolve the signed-in user from the session cookie and confirm the account
 * still exists and the session has not been revoked (password change, delete).
 */
export async function requireUser(event: H3Event): Promise<UserRow> {
  const session = await getUserSession(event)
  const su = session.user
  const row = su ? findUserById(su.id) : undefined
  if (!su || !row || row.session_version !== su.v) {
    if (su) await clearUserSession(event)
    throw createError({ statusCode: 401, statusMessage: 'Sign in required.' })
  }
  return row
}

export async function requireAdmin(event: H3Event): Promise<UserRow> {
  const user = await requireUser(event)
  if (!user.is_admin) throw createError({ statusCode: 403, statusMessage: 'Admins only.' })
  return user
}

export function parseId(raw: string | undefined): number {
  const id = Number(raw)
  if (!Number.isInteger(id) || id <= 0) throw createError({ statusCode: 400, statusMessage: 'Bad id.' })
  return id
}

// Small in-memory limiter for sign-in attempts: 8 tries per 15 minutes per key.
const attempts = new Map<string, { count: number, resetAt: number }>()
const WINDOW_MS = 15 * 60 * 1000
const MAX_ATTEMPTS = 8

export function loginLimited(key: string): boolean {
  const entry = attempts.get(key)
  return !!entry && entry.resetAt > Date.now() && entry.count >= MAX_ATTEMPTS
}

export function recordLoginFailure(key: string) {
  const now = Date.now()
  const entry = attempts.get(key)
  if (!entry || entry.resetAt <= now) attempts.set(key, { count: 1, resetAt: now + WINDOW_MS })
  else entry.count++
  if (attempts.size > 5000) {
    for (const [k, v] of attempts) if (v.resetAt <= now) attempts.delete(k)
  }
}

export function clearLoginFailures(key: string) {
  attempts.delete(key)
}
