// Give or take away the "can add and remove people" permission on another
// person's account. Anyone who has the permission can change it for others.
// Nobody can change their own, which also means the last person holding it
// can never lose it.
export default defineEventHandler(async (event) => {
  const admin = await requireAdmin(event)
  const id = parseId(getRouterParam(event, 'id'))
  const body = await readBody<{ isAdmin?: boolean }>(event)
  if (typeof body?.isAdmin !== 'boolean') {
    throw createError({ statusCode: 400, statusMessage: 'Nothing to change.' })
  }
  if (id === admin.id) {
    throw createError({ statusCode: 400, statusMessage: 'You cannot change this for your own account. Someone else who can add and remove people has to do it.' })
  }
  const r = useDb().prepare('UPDATE users SET is_admin = ? WHERE id = ?').run(body.isAdmin ? 1 : 0, id)
  if (!r.changes) throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  return { id, isAdmin: body.isAdmin }
})
