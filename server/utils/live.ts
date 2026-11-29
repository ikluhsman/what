// Live sharing: one person's device is the microphone and the people they
// chose can read the same captions on their own devices as they happen.
//
// The speech relay publishes each caption message here; watchers receive the
// same messages. Recent lines are kept in memory only, so that someone who
// joins late sees the last part of the conversation, and are dropped when the
// person stops captioning.
interface Watcher { userId: number, send: (data: string) => void, close: () => void }
interface Channel { live: number, recent: string[], watchers: Map<string, Watcher> }

const channels = new Map<number, Channel>()
const RECENT_LINES = 40

function channel(ownerId: number): Channel {
  let c = channels.get(ownerId)
  if (!c) { c = { live: 0, recent: [], watchers: new Map() }; channels.set(ownerId, c) }
  return c
}

function tidy(ownerId: number) {
  const c = channels.get(ownerId)
  if (c && !c.live && !c.watchers.size) channels.delete(ownerId)
}

function tell(c: Channel, data: string) {
  for (const w of c.watchers.values()) {
    try { w.send(data) }
    catch { /* a closing connection; its close handler removes it */ }
  }
}

export function isLive(ownerId: number): boolean {
  return (channels.get(ownerId)?.live ?? 0) > 0
}

export function watcherIds(ownerId: number): number[] {
  return [...new Set([...(channels.get(ownerId)?.watchers.values() ?? [])].map(w => w.userId))]
}

/** The owner's device started or stopped captioning. */
export function setLive(ownerId: number, on: boolean) {
  const c = channel(ownerId)
  const was = c.live > 0
  c.live = Math.max(0, c.live + (on ? 1 : -1))
  const now = c.live > 0
  if (was !== now) {
    if (!now) c.recent = []
    tell(c, JSON.stringify({ type: 'live', on: now }))
  }
  tidy(ownerId)
}

// Each finished line is numbered for the readers. A reader whose connection
// drops and returns is sent the recent lines again, and uses the number to
// skip the ones already on its screen. Clock-based, so the numbers keep
// rising when the server restarts.
let lastNumber = 0

/** A caption message (interim or final) from the owner's device. */
export function publish(ownerId: number, data: string, isFinal: boolean) {
  const c = channels.get(ownerId)
  if (!c) return
  if (isFinal) {
    lastNumber = Math.max(Date.now(), lastNumber + 1)
    data = JSON.stringify({ ...JSON.parse(data), seq: lastNumber })
    c.recent.push(data)
    if (c.recent.length > RECENT_LINES) c.recent.shift()
  }
  if (c.watchers.size) tell(c, data)
}

export function addWatcher(ownerId: number, key: string, watcher: Watcher) {
  const c = channel(ownerId)
  c.watchers.set(key, watcher)
  watcher.send(JSON.stringify({ type: 'live', on: c.live > 0 }))
  for (const line of c.recent) watcher.send(line)
}

export function removeWatcher(ownerId: number, key: string) {
  channels.get(ownerId)?.watchers.delete(key)
  tidy(ownerId)
}

/** Disconnect a person from a channel, when the owner stops sharing with them. */
export function kickWatcher(ownerId: number, userId: number) {
  const c = channels.get(ownerId)
  if (!c) return
  for (const [key, w] of c.watchers) {
    if (w.userId !== userId) continue
    c.watchers.delete(key)
    try { w.close() }
    catch { /* already gone */ }
  }
  tidy(ownerId)
}

export function maySee(ownerId: number, viewerId: number): boolean {
  return !!useDb().prepare('SELECT 1 FROM live_shares WHERE owner_id = ? AND viewer_id = ?').get(ownerId, viewerId)
}
