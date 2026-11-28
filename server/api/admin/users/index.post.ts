export default defineEventHandler(async (event) => {
  await requireAdmin(event)
  const body = await readBody<{ username?: string, password?: string, isAdmin?: boolean }>(event)
  const username = normalizeUsername(body?.username)
  const password = checkPassword(body?.password)
  if (findUserByUsername(username)) {
    throw createError({ statusCode: 409, statusMessage: 'That username is taken.' })
  }
  const r = useDb().prepare('INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, ?, ?)')
    .run(username, await hashPassword(password), body?.isAdmin ? 1 : 0, Date.now())
  return { id: Number(r.lastInsertRowid), username }
})
