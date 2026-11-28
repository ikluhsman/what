function today(): string {
  return new Date().toISOString().slice(0, 10)
}

export function usedSeconds(userId: number): number {
  const row = useDb().prepare('SELECT seconds FROM usage WHERE user_id = ? AND day = ?').get(userId, today()) as { seconds: number } | undefined
  return row?.seconds ?? 0
}

export function addUsage(userId: number, seconds: number): number {
  useDb().prepare(`
    INSERT INTO usage (user_id, day, seconds) VALUES (?, ?, ?)
    ON CONFLICT(user_id, day) DO UPDATE SET seconds = seconds + excluded.seconds`).run(userId, today(), seconds)
  return usedSeconds(userId)
}

/** Seconds left today for this user, or null when no cap is configured. */
export function remainingSeconds(userId: number): number | null {
  // The cap protects a paid speech balance; local speech costs nothing.
  if (appConfig().sttProvider === 'local') return null
  const cap = appConfig().dailyMinutesPerUser * 60
  if (!cap) return null
  return Math.max(0, cap - usedSeconds(userId))
}
