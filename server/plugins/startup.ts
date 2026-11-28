// Runs once when the server starts: opens the database, creates the first
// admin account from .env if there are no users yet, and schedules cleanup.
export default defineNitroPlugin(async () => {
  const cfg = appConfig()
  const db = useDb()

  if ((process.env.NUXT_APP_SECRET || '').length < 32) {
    console.error('[what] NUXT_APP_SECRET must be set to at least 32 characters. Sign-in will fail until it is.')
  }
  if (cfg.sttProvider === 'local') {
    console.log(`[what] Speech: local service at ${cfg.sttUrl}. Audio stays on this host.`)
  }
  else if (!cfg.deepgramApiKey) {
    console.warn('[what] DEEPGRAM_API_KEY is not set. Captioning will not start until it is.')
  }

  const { n } = db.prepare('SELECT COUNT(*) AS n FROM users').get() as { n: number }
  if (n === 0) {
    if (cfg.adminUsername && cfg.adminPassword.length >= 10) {
      const hash = await hashPassword(cfg.adminPassword)
      db.prepare('INSERT INTO users (username, password_hash, is_admin, created_at) VALUES (?, ?, 1, ?)')
        .run(cfg.adminUsername, hash, Date.now())
      console.log(`[what] Created admin account "${cfg.adminUsername}".`)
    }
    else {
      console.warn('[what] No users exist. Set ADMIN_USERNAME and ADMIN_PASSWORD (10+ characters) and restart to create the first account.')
    }
  }

  const sweep = () => {
    try {
      const r = purgeExpired()
      if (r.segments || r.conversations) console.log(`[what] Retention cleanup removed ${r.segments} lines, ${r.conversations} conversations.`)
    }
    catch (err) {
      console.error('[what] Retention cleanup failed:', err)
    }
  }
  sweep()
  setInterval(sweep, 15 * 60 * 1000).unref()
})
