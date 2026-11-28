// Everything the caption screen needs about live sharing: the other people on
// this server, whom I share with, who shares with me and whether they are
// captioning right now, and who is reading my captions at the moment.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const rows = useDb().prepare(`
    SELECT u.id, u.username,
      EXISTS (SELECT 1 FROM live_shares s WHERE s.owner_id = ? AND s.viewer_id = u.id) AS mine,
      EXISTS (SELECT 1 FROM live_shares s WHERE s.owner_id = u.id AND s.viewer_id = ?) AS theirs
    FROM users u WHERE u.id != ? ORDER BY u.username`)
    .all(user.id, user.id, user.id) as { id: number, username: string, mine: number, theirs: number }[]
  const watching = new Set(watcherIds(user.id))
  return {
    available: appConfig().sttProvider === 'local',
    // How many voices this person's captions can name (their own and those shared with everyone).
    knownVoices: knownVoicesFor(user.id).length,
    people: rows.map(r => ({
      id: r.id,
      username: r.username,
      iShareWith: !!r.mine,
      sharesWithMe: !!r.theirs,
      live: !!r.theirs && isLive(r.id),
      watchingMe: watching.has(r.id)
    }))
  }
})
