// Voice labels: telling registered people apart by a "voiceprint", a list of
// numbers the speech container computes for each utterance. Voiceprints are
// biometric data. They are stored only for people who enrolled themselves,
// are never sent to any browser, and are deleted with the account.

export const VOICE_DIM = 256
/** Similarity needed to call an utterance a known person. Measured: same voice 0.5–0.9, different voices below 0.4. */
const KNOWN_MATCH = 0.45
const KNOWN_MATCH_SHORT = 0.52 // utterances under 2 seconds are less reliable
// Below this, a few seconds of sound are taken to be somebody else entirely.
// Measured on three-second clips of 24 speakers: a different voice scored under
// 0.25 in 92% of clips; the right voice with another one 5 dB quieter underneath, in 2%.
const KNOWN_GONE = 0.25
// A voice somewhat like the known one (another man, say) never scores that low.
// It still shows as a fall: while a person speaks, their last three seconds
// score within about 0.1 of the utterance as a whole; once someone else has
// taken over, far below it.
const KNOWN_FADED = 0.4
const KNOWN_FADED_DROP = 0.25
const CLUSTER_MATCH = 0.4
const NEW_SPEAKER_MIN_VOICED = 2
const MAX_UNKNOWN_SPEAKERS = 8

export const ENROLL_MIN_CLIP_SECONDS = 2
export const ENROLL_MIN_LEVEL_DB = -45
export const ENROLL_SAME_VOICE = 0.35
export const ENROLL_REQUIRED_SECONDS = 15
export const ENROLL_TARGET_SECONDS = 25

export function toVector(raw: unknown): Float32Array | null {
  if (!Array.isArray(raw) || raw.length !== VOICE_DIM) return null
  const v = Float32Array.from(raw as number[])
  return v.every(Number.isFinite) ? normalize(v) : null
}

export function normalize(v: Float32Array): Float32Array {
  let sum = 0
  for (const x of v) sum += x * x
  const norm = Math.sqrt(sum) || 1
  return v.map(x => x / norm)
}

export function cosine(a: Float32Array, b: Float32Array): number {
  let dot = 0
  for (let i = 0; i < a.length; i++) dot += a[i]! * b[i]!
  return dot
}

export function meanVector(vectors: Float32Array[], weights?: number[]): Float32Array {
  const out = new Float32Array(VOICE_DIM)
  vectors.forEach((v, n) => {
    const w = weights?.[n] ?? 1
    for (let i = 0; i < VOICE_DIM; i++) out[i]! += v[i]! * w
  })
  return normalize(out)
}

// --- storage -----------------------------------------------------------

export interface VoiceprintInfo {
  enrolled: boolean
  seconds: number
  shared: boolean
  createdAt: number | null
}

interface VoiceprintRow { user_id: number, embedding: Uint8Array, seconds: number, shared: number, created_at: number }

function decode(blob: Uint8Array): Float32Array {
  return new Float32Array(blob.buffer.slice(blob.byteOffset, blob.byteOffset + blob.byteLength))
}

export function voiceprintInfo(userId: number): VoiceprintInfo {
  const row = useDb().prepare('SELECT seconds, shared, created_at FROM voiceprints WHERE user_id = ?')
    .get(userId) as Pick<VoiceprintRow, 'seconds' | 'shared' | 'created_at'> | undefined
  return { enrolled: !!row, seconds: row?.seconds ?? 0, shared: !!row?.shared, createdAt: row?.created_at ?? null }
}

export function ownVoiceprint(userId: number): Float32Array | null {
  const row = useDb().prepare('SELECT embedding FROM voiceprints WHERE user_id = ?').get(userId) as Pick<VoiceprintRow, 'embedding'> | undefined
  return row ? decode(row.embedding) : null
}

export function saveVoiceprint(userId: number, vector: Float32Array, seconds: number, shared: boolean) {
  useDb().prepare(`
    INSERT INTO voiceprints (user_id, embedding, seconds, shared, created_at) VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(user_id) DO UPDATE SET embedding = excluded.embedding, seconds = excluded.seconds,
      shared = excluded.shared, created_at = excluded.created_at`)
    .run(userId, new Uint8Array(vector.buffer, vector.byteOffset, vector.byteLength), seconds, shared ? 1 : 0, Date.now())
}

/** The voices a person's captions may name: their own, and those other people chose to share. */
export function knownVoicesFor(userId: number): { name: string, vector: Float32Array }[] {
  const rows = useDb().prepare(`
    SELECT u.username AS name, v.embedding FROM voiceprints v JOIN users u ON u.id = v.user_id
    WHERE v.user_id = ? OR v.shared = 1`).all(userId) as unknown as { name: string, embedding: Uint8Array }[]
  return rows.map(r => ({ name: r.name, vector: decode(r.embedding) }))
}

// --- live labelling ----------------------------------------------------

export type SpeakerLabel = { name: string } | { index: number }

/** Labels the utterances of one listening session. Unknown voices are grouped for the session only. */
export class SessionSpeakers {
  private unknown: { centroid: Float32Array, weight: number }[] = []
  constructor(private known: { name: string, vector: Float32Array }[]) {}

  get hasKnownVoices(): boolean {
    return this.known.length > 0
  }

  /** The registered person this is most like, and how like (1 is identical, about 0 a stranger). */
  private closest(vector: Float32Array): { name: string, score: number } {
    let name = ''
    let score = -1
    for (const k of this.known) {
      const s = cosine(vector, k.vector)
      if (s > score) { score = s; name = k.name }
    }
    return { name, score }
  }

  /** The registered person this sounds like, or null. Does not remember unknown voices. */
  knownMatch(vector: Float32Array, voicedSeconds: number): string | null {
    const { name, score } = this.closest(vector)
    return score >= (voicedSeconds < 2 ? KNOWN_MATCH_SHORT : KNOWN_MATCH) ? name : null
  }

  /**
   * Whether the last few seconds of an utterance that has been taken for a
   * registered person are no longer that person: either plainly somebody else,
   * or doubtful and much less like them than the utterance as a whole.
   */
  knownGone(recent: Float32Array, whole: Float32Array | null): boolean {
    const score = this.closest(recent).score
    if (score < KNOWN_GONE) return true
    return !!whole && score < KNOWN_FADED && score < this.closest(whole).score - KNOWN_FADED_DROP
  }

  identify(vector: Float32Array, voicedSeconds: number): SpeakerLabel | null {
    const { name: bestName, score: bestScore } = this.closest(vector)
    if (bestScore >= (voicedSeconds < 2 ? KNOWN_MATCH_SHORT : KNOWN_MATCH)) return { name: bestName }

    let index = -1
    let score = -1
    this.unknown.forEach((u, i) => {
      const c = cosine(vector, u.centroid)
      if (c > score) { score = c; index = i }
    })
    if (index >= 0 && score >= CLUSTER_MATCH) {
      const u = this.unknown[index]!
      u.centroid = meanVector([u.centroid, vector], [u.weight, voicedSeconds])
      u.weight = Math.min(60, u.weight + voicedSeconds)
      return { index }
    }
    // A voice that almost matched someone enrolled is more likely that person
    // on a bad day than a stranger: leave it unlabelled rather than invent one.
    if (bestScore >= CLUSTER_MATCH) return null
    if (voicedSeconds >= NEW_SPEAKER_MIN_VOICED && this.unknown.length < MAX_UNKNOWN_SPEAKERS) {
      this.unknown.push({ centroid: vector, weight: voicedSeconds })
      return { index: this.unknown.length - 1 }
    }
    return null
  }
}

// --- enrollment --------------------------------------------------------

interface Pending { vectors: Float32Array[], seconds: number[], startedAt: number }
const pending = new Map<number, Pending>()

export function beginEnrollment(userId: number) {
  pending.set(userId, { vectors: [], seconds: [], startedAt: Date.now() })
}

export type EnrollResult = { accepted: true, seconds: number } | { accepted: false, reason: 'short' | 'quiet' | 'different', seconds: number }

export function addEnrollmentClip(userId: number, vector: Float32Array | null, voicedSeconds: number, levelDb: number): EnrollResult {
  const p = pending.get(userId)
  const total = () => Math.round((p?.seconds.reduce((a, b) => a + b, 0) ?? 0) * 10) / 10
  if (!p || !vector || voicedSeconds < ENROLL_MIN_CLIP_SECONDS) return { accepted: false, reason: 'short', seconds: total() }
  if (levelDb < ENROLL_MIN_LEVEL_DB) return { accepted: false, reason: 'quiet', seconds: total() }
  if (p.vectors.length >= 2 && cosine(vector, meanVector(p.vectors, p.seconds)) < ENROLL_SAME_VOICE) {
    return { accepted: false, reason: 'different', seconds: total() }
  }
  p.vectors.push(vector)
  p.seconds.push(voicedSeconds)
  return { accepted: true, seconds: total() }
}

/** Turns the collected clips into a stored voiceprint. Returns the seconds used, or null when there is too little. */
export function finishEnrollment(userId: number, shared: boolean): number | null {
  const p = pending.get(userId)
  const seconds = p?.seconds.reduce((a, b) => a + b, 0) ?? 0
  if (!p || seconds < ENROLL_REQUIRED_SECONDS || Date.now() - p.startedAt > 30 * 60 * 1000) return null
  saveVoiceprint(userId, meanVector(p.vectors, p.seconds), seconds, shared)
  pending.delete(userId)
  return seconds
}

export function cancelEnrollment(userId: number) {
  pending.delete(userId)
}

/** Does this utterance sound like the person's stored voice? */
export function matchesOwnVoice(userId: number, vector: Float32Array): boolean {
  const own = ownVoiceprint(userId)
  return !!own && cosine(vector, own) >= KNOWN_MATCH
}
