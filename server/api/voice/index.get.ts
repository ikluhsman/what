// Whether the signed-in person has taught What? their voice. Never returns the voiceprint itself.
export default defineEventHandler(async (event) => {
  const user = await requireUser(event)
  return {
    available: appConfig().sttProvider === 'local',
    requiredSeconds: ENROLL_REQUIRED_SECONDS,
    targetSeconds: ENROLL_TARGET_SECONDS,
    ...voiceprintInfo(user.id)
  }
})
