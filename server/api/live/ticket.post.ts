// A 60-second ticket for opening the live-watch WebSocket.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  return { token: signSttToken(user.id), url: '/api/live/watch' }
})
