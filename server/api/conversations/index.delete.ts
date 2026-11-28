// Delete all of the signed-in user's history.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const r = useDb().prepare('DELETE FROM conversations WHERE user_id = ?').run(user.id)
  return { deleted: Number(r.changes) }
})
