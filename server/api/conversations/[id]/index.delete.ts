export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const id = parseId(getRouterParam(event, 'id'))
  const r = useDb().prepare('DELETE FROM conversations WHERE id = ? AND user_id = ?').run(id, user.id)
  if (!r.changes) throw createError({ statusCode: 404, statusMessage: 'Conversation not found.' })
  return { ok: true }
})
