// The browser reports captioning time in small increments so the daily cap
// can be enforced. Increments are clamped so one request cannot add much.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const body = await readBody<{ seconds?: number }>(event)
  const seconds = Math.min(60, Math.max(0, Math.round(Number(body?.seconds) || 0)))
  if (seconds) addUsage(user.id, seconds)
  return { remainingSeconds: remainingSeconds(user.id) }
})
