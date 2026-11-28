// How a caption line's speaker is shown. A line has either a recognised
// person's name, a session number for an unknown voice, or neither.
interface Spoken { speaker: number | null, speakerName?: string | null }

const SPEAKER_COLORS = ['border-sky-400', 'border-amber-400', 'border-emerald-400', 'border-fuchsia-400', 'border-rose-400', 'border-lime-400']
const NAME_COLORS = ['border-violet-400', 'border-teal-400', 'border-orange-400', 'border-pink-400', 'border-cyan-400', 'border-yellow-400']

export function hasSpeaker(s: Spoken): boolean {
  return !!s.speakerName || s.speaker !== null
}

export function speakerKey(s: Spoken): string {
  return s.speakerName ? `n:${s.speakerName}` : `s:${s.speaker}`
}

export function speakerLabel(s: Spoken): string {
  if (s.speakerName) return s.speakerName
  return s.speaker !== null ? `Speaker ${s.speaker + 1}` : ''
}

export function speakerColor(s: Spoken): string {
  if (s.speakerName) {
    let h = 0
    for (const ch of s.speakerName) h = (h * 31 + ch.charCodeAt(0)) >>> 0
    return NAME_COLORS[h % NAME_COLORS.length]!
  }
  return s.speaker === null ? 'border-transparent' : SPEAKER_COLORS[s.speaker % SPEAKER_COLORS.length]!
}
