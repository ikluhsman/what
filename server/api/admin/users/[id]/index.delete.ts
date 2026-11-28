// Deleting a user also deletes their history and signs them out everywhere.
export default defineEventHandler(async (event) => {
  const admin = await requireAdmin(event)
  const id = parseId(getRouterParam(event, 'id'))
  if (id === admin.id) throw createError({ statusCode: 400, statusMessage: 'You cannot delete your own account.' })
  const r = useDb().prepare('DELETE FROM users WHERE id = ?').run(id)
  if (!r.changes) throw createError({ statusCode: 404, statusMessage: 'User not found.' })
  return { ok: true }
})
