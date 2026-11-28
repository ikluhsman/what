// Change whether other people's captions may show this person's name.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ shared?: boolean }>(event)
  useDb().prepare('UPDATE voiceprints SET shared = ? WHERE user_id = ?').run(body?.shared ? 1 : 0, user.id)
  return voiceprintInfo(user.id)
})
