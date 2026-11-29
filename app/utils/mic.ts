// What the app asks the browser for when it opens the microphone, for the
// captions and for the voice lesson alike, so a voice is learned as it will
// later be heard.
//
// Echo cancelling, noise suppression and gain control are the device's own
// clean-up of the sound, meant for phone calls. They stay on. Turning the first
// two off was tried on the owner's phone (2026-11-29) in the hope that sounds
// other than speech would be labelled better: a clap, named correctly with
// them on, was not noticed at all with them off. A simulation on recordings
// had predicted the opposite, so do not change these without trying real
// phones. HANDOFF.md has the details.
export function micConstraints(): MediaTrackConstraints {
  return { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true }
}
