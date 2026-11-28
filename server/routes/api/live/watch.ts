// A read-only WebSocket for following someone else's live captions.
// Allowed only when that person has chosen to share with the signed-in user.
function who(url: string | undefined) {
  const params = new URL(url || '/', 'http://localhost').searchParams
  const userId = verifySttToken(params.get('token'))
  const user = userId ? findUserById(userId) : undefined
  const ownerId = Number(params.get('owner'))
  const allowed = !!user && Number.isInteger(ownerId) && maySee(ownerId, user.id)
  return { user, ownerId, allowed }
}

const watching = new Map<string, number>() // peer id -> owner id

export default defineWebSocketHandler({
  upgrade(request) {
    const { user, allowed } = who(request.url)
    if (!user) return new Response('Sign in required.', { status: 401 })
    if (!allowed) return new Response('Not shared with you.', { status: 403 })
  },

  open(peer) {
    const { user, ownerId, allowed } = who(peer.request?.url)
    if (!user || !allowed) { peer.close(1008, 'Not allowed'); return }
    watching.set(peer.id, ownerId)
    addWatcher(ownerId, peer.id, {
      userId: user.id,
      send: data => peer.send(data),
      close: () => peer.close(1008, 'Sharing stopped')
    })
  },

  close(peer) {
    const ownerId = watching.get(peer.id)
    watching.delete(peer.id)
    if (ownerId !== undefined) removeWatcher(ownerId, peer.id)
  },

  error(peer) {
    const ownerId = watching.get(peer.id)
    watching.delete(peer.id)
    if (ownerId !== undefined) removeWatcher(ownerId, peer.id)
  }
})
