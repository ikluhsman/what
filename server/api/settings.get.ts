export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  // The daily cap only applies to the paid cloud service.
  const cap = appConfig().sttProvider === 'local' ? 0 : appConfig().dailyMinutesPerUser
  return {
    retentionHours: user.retention_hours,
    keyterms: user.keyterms,
    voiceLabels: !!user.voice_labels,
    soundLabels: !!user.sound_labels,
    // Voice labels and the word list depend on which speech service is in use.
    localSpeech: appConfig().sttProvider === 'local',
    dailyMinutes: cap || null,
    usedMinutesToday: Math.round(usedSeconds(user.id) / 60)
  }
})
