// Finishes the "teach my voice" wizard: stores a voiceprint made from the
// clips collected over the enrollment stream (server/routes/api/stt/stream.ts).
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ shared?: boolean }>(event)
  const seconds = finishEnrollment(user.id, !!body?.shared)
  if (seconds === null) {
    throw createError({ statusCode: 400, statusMessage: 'Not enough clear speech was recorded. Please read the passages again.' })
  }
  return voiceprintInfo(user.id)
})
