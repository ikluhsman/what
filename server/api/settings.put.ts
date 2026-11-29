import { RETENTION_HOURS } from '#shared/retention'

export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ retentionHours?: number, keyterms?: string, voiceLabels?: boolean, soundLabels?: boolean }>(event)
  const db = useDb()

  if (body?.retentionHours !== undefined) {
    const hours = Number(body.retentionHours)
    if (!RETENTION_HOURS.includes(hours)) {
      throw createError({ statusCode: 400, statusMessage: 'Unsupported retention period.' })
    }
    db.prepare('UPDATE users SET retention_hours = ? WHERE id = ?').run(hours, user.id)
    // A shorter period takes effect straight away rather than at the next sweep.
    if (hours < user.retention_hours) purgeExpired()
  }

  if (body?.keyterms !== undefined) {
    const terms = String(body.keyterms).split(/[\n,]/).map(t => t.trim()).filter(Boolean)
      .map(t => t.slice(0, 60)).slice(0, 50)
    db.prepare('UPDATE users SET keyterms = ? WHERE id = ?').run(terms.join('\n'), user.id)
  }

  if (body?.voiceLabels !== undefined) {
    db.prepare('UPDATE users SET voice_labels = ? WHERE id = ?').run(body.voiceLabels ? 1 : 0, user.id)
  }

  if (body?.soundLabels !== undefined) {
    db.prepare('UPDATE users SET sound_labels = ? WHERE id = ?').run(body.soundLabels ? 1 : 0, user.id)
  }

  const fresh = findUserById(user.id)!
  return { retentionHours: fresh.retention_hours, keyterms: fresh.keyterms, voiceLabels: !!fresh.voice_labels, soundLabels: !!fresh.sound_labels }
})
