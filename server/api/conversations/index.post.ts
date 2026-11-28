export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const r = useDb().prepare('INSERT INTO conversations (user_id, started_at) VALUES (?, ?)').run(user.id, Date.now())
  return { id: Number(r.lastInsertRowid) }
})
