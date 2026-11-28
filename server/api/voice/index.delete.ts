// Forget the signed-in person's voice.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  cancelEnrollment(user.id)
  useDb().prepare('DELETE FROM voiceprints WHERE user_id = ?').run(user.id)
  return voiceprintInfo(user.id)
})
