import type { Segment } from '#shared/types'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const id = parseId(getRouterParam(event, 'id'))
  const db = useDb()
  const conv = db.prepare('SELECT id, started_at AS startedAt FROM conversations WHERE id = ? AND user_id = ?')
    .get(id, user.id) as { id: number, startedAt: number } | undefined
  if (!conv) throw createError({ statusCode: 404, statusMessage: 'Conversation not found.' })
  const segments = db.prepare(
    'SELECT id, text, speaker, speaker_name AS speakerName, created_at AS at FROM segments WHERE conversation_id = ? AND user_id = ? ORDER BY created_at, id'
  ).all(id, user.id) as unknown as Segment[]
  return { ...conv, segments }
})
