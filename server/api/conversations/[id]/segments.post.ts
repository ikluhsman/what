import type { SegmentInput } from '#shared/types'

// Append finished caption lines to a conversation the signed-in user owns.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const id = parseId(getRouterParam(event, 'id'))
  const db = useDb()
  const owned = db.prepare('SELECT 1 FROM conversations WHERE id = ? AND user_id = ?').get(id, user.id)
  if (!owned) throw createError({ statusCode: 404, statusMessage: 'Conversation not found.' })

  const body = await readBody<{ segments?: SegmentInput[] }>(event)
  const input = Array.isArray(body?.segments) ? body!.segments.slice(0, 200) : []
  const now = Date.now()
  const insert = db.prepare('INSERT INTO segments (conversation_id, user_id, text, speaker, speaker_name, created_at) VALUES (?, ?, ?, ?, ?, ?)')

  let saved = 0
  db.exec('BEGIN')
  try {
    for (const seg of input) {
      const text = String(seg?.text ?? '').trim().slice(0, 4000)
      if (!text) continue
      const speakerName = typeof seg?.speakerName === 'string' && seg.speakerName.trim() ? seg.speakerName.trim().slice(0, 40) : null
      const speaker = !speakerName && Number.isInteger(seg?.speaker) ? Number(seg.speaker) : null
      // Trust the client clock only within a day of the server's.
      const at = Number(seg?.at)
      const createdAt = Number.isFinite(at) && Math.abs(at - now) < 86400000 ? Math.round(at) : now
      insert.run(id, user.id, text, speaker, speakerName, createdAt)
      saved++
    }
    db.exec('COMMIT')
  }
  catch (err) {
    db.exec('ROLLBACK')
    throw err
  }
  return { saved }
})
