// Start or stop letting one person read my captions live.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ userId?: number, on?: boolean }>(event)
  const viewerId = parseId(String(body?.userId))
  if (viewerId === user.id || !findUserById(viewerId)) {
    throw createError({ statusCode: 404, statusMessage: 'That person was not found.' })
  }
  const db = useDb()
  if (body?.on) {
    db.prepare('INSERT OR IGNORE INTO live_shares (owner_id, viewer_id, created_at) VALUES (?, ?, ?)').run(user.id, viewerId, Date.now())
  }
  else {
    db.prepare('DELETE FROM live_shares WHERE owner_id = ? AND viewer_id = ?').run(user.id, viewerId)
    kickWatcher(user.id, viewerId)
  }
  return { ok: true }
})
