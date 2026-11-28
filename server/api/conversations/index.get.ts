import type { ConversationSummary } from '#shared/types'

export default defineEventHandler(async (event): Promise<ConversationSummary[]> => {
  const user = await requireUser(event)
  const q = String(getQuery(event).q ?? '').trim().slice(0, 100)
  const like = `%${q.replace(/[\\%_]/g, m => `\\${m}`)}%`
  const rows = useDb().prepare(`
    SELECT c.id, c.started_at AS startedAt,
      COUNT(s.id) AS segmentCount,
      COALESCE(MAX(s.created_at), c.started_at) AS lastAt,
      (SELECT group_concat(text, ' ') FROM (
        SELECT text FROM segments WHERE conversation_id = c.id ORDER BY created_at, id LIMIT 3
      )) AS preview
    FROM conversations c
    JOIN segments s ON s.conversation_id = c.id
    WHERE c.user_id = ?
      AND (? = '' OR EXISTS (
        SELECT 1 FROM segments m WHERE m.conversation_id = c.id AND m.text LIKE ? ESCAPE '\\'
      ))
    GROUP BY c.id
    ORDER BY c.started_at DESC
    LIMIT 500`).all(user.id, q, like) as unknown as ConversationSummary[]
  return rows.map(r => ({ ...r, preview: (r.preview || '').slice(0, 200) }))
})
