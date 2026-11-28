// All configuration comes from environment variables (see .env.example).
function int(name: string, fallback: number): number {
  const raw = process.env[name]
  const n = raw ? Number.parseInt(raw, 10) : Number.NaN
  return Number.isFinite(n) && n >= 0 ? n : fallback
}

export function appConfig() {
  return {
    dataDir: process.env.DATA_DIR || './data',
    // 'local' sends audio to the bundled speech container; 'deepgram' uses the cloud service.
    sttProvider: (process.env.STT_PROVIDER || 'deepgram').trim().toLowerCase() === 'local' ? 'local' as const : 'deepgram' as const,
    sttUrl: process.env.STT_URL || 'ws://stt:8000/ws',
    deepgramApiKey: process.env.DEEPGRAM_API_KEY || '',
    deepgramModel: process.env.DEEPGRAM_MODEL || 'nova-3',
    deepgramLanguage: process.env.DEEPGRAM_LANGUAGE || 'en',
    // Per-user cap on captioning time per day, in minutes. 0 disables the cap.
    dailyMinutesPerUser: int('DAILY_MINUTES_PER_USER', 240),
    adminUsername: (process.env.ADMIN_USERNAME || '').trim().toLowerCase(),
    adminPassword: process.env.ADMIN_PASSWORD || ''
  }
}
