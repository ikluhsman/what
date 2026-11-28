// Reset another user's password. Signs them out on every device.
export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const id = parseId(getRouterParam(event, 'id'))
  const body = await readBody<{ password?: string }>(event)
  const password = checkPassword(body?.password)
  const r = useDb().prepare('UPDATE users SET password_hash = ?, session_version = session_version + 1 WHERE id = ?')
    .run(await hashPassword(password), id)
  if (!r.changes) throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  return { ok: true }
})
