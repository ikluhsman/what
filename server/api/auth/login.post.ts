export default defineEventHandler(async (event) => {
  const body = await readBody<{ username?: string, password?: string }>(event)
  const username = String(body?.username ?? '').trim().toLowerCase()
  const password = String(body?.password ?? '')
  const ip = getRequestIP(event, { xForwardedFor: true }) || 'unknown'
  const keys = [`ip:${ip}`, `user:${username}`]

  if (keys.some(loginLimited)) {
    throw createError({ statusCode: 429, statusMessage: 'Too many attempts. Try again in a few minutes.' })
  }

  const user = username ? findUserByUsername(username) : undefined
  const ok = !!user && password.length > 0 && await verifyPassword(user.password_hash, password)
  if (!user || !ok) {
    keys.forEach(recordLoginFailure)
    throw createError({ statusCode: 401, statusMessage: 'Wrong username or password.' })
  }

  keys.forEach(clearLoginFailures)
  await setUserSession(event, {
    user: { id: user.id, username: user.username, isAdmin: !!user.is_admin, v: user.session_version }
  })
  return { ok: true }
})
