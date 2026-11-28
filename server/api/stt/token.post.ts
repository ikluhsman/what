// Hands the browser a short-lived token plus the streaming URL for whichever
// speech service is configured. With Deepgram the long-lived API key never
// leaves the server and audio goes straight from the browser to Deepgram.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  const cfg = appConfig()

  // Local speech: the browser streams audio to this server, which relays it
  // to the speech container on the private network. Nothing leaves the host.
  if (cfg.sttProvider === 'local') {
    return {
      provider: 'local' as const,
      token: signSttToken(user.id),
      url: '/api/stt/stream',
      remainingSeconds: null
    }
  }

  if (!cfg.deepgramApiKey) {
    throw createError({ statusCode: 503, statusMessage: 'The server has no speech service key configured.' })
  }
  const remaining = remainingSeconds(user.id)
  if (remaining !== null && remaining <= 0) {
    throw createError({ statusCode: 429, statusMessage: 'Daily captioning limit reached. It resets at midnight UTC.' })
  }

  let grant: { access_token: string, expires_in?: number }
  try {
    grant = await $fetch('https://api.deepgram.com/v1/auth/grant', {
      method: 'POST',
      headers: { Authorization: `Token ${cfg.deepgramApiKey}` },
      body: { ttl_seconds: 60 }
    })
  }
  catch (err: any) {
    console.error('[what] Deepgram token grant failed:', err?.statusCode || err?.message)
    throw createError({ statusCode: 502, statusMessage: 'Could not reach the speech service.' })
  }

  const params = new URLSearchParams({
    model: cfg.deepgramModel,
    language: cfg.deepgramLanguage,
    interim_results: 'true',
    smart_format: 'true',
    punctuate: 'true',
    diarize: 'true',
    endpointing: '300',
    utterance_end_ms: '1000',
    vad_events: 'true'
  })
  for (const term of user.keyterms.split('\n').filter(Boolean)) params.append('keyterm', term)

  return {
    provider: 'deepgram' as const,
    token: grant.access_token,
    url: `wss://api.deepgram.com/v1/listen?${params.toString()}`,
    remainingSeconds: remaining
  }
})
