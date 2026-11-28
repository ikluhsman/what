// Change your own password. Signs out every other device.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ current?: string, next?: string }>(event)
  if (!await verifyPassword(user.password_hash, String(body?.current ?? ''))) {
    throw createError({ statusCode: 400, statusMessage: 'Current password is wrong.' })
  }
  const next = checkPassword(body?.next)
  const version = user.session_version + 1
  useDb().prepare('UPDATE users SET password_hash = ?, session_version = ? WHERE id = ?')
    .run(await hashPassword(next), version, user.id)
  await setUserSession(event, {
    user: { id: user.id, username: user.username, isAdmin: !!user.is_admin, v: version }
  })
  return { ok: true }
})
