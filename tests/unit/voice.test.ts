import { beforeEach, describe, expect, it } from 'vitest'
import {
  ENROLL_REQUIRED_SECONDS,
  SessionSpeakers,
  addEnrollmentClip,
  beginEnrollment,
  cancelEnrollment,
  cosine,
  finishEnrollment,
  meanVector,
  normalize,
  toVector
} from '../../server/utils/voice'
import { cosine as cos, voice, withCosine } from '../helpers/voices'

const f32 = (v: number[]) => Float32Array.from(v)

describe('the test voices behave like real voiceprints', () => {
  it('keeps one person close and different people apart', () => {
    expect(cos(voice(1), voice(1, 1))).toBeGreaterThan(0.7)
    expect(cos(voice(1, 1), voice(1, 2))).toBeGreaterThan(0.6)
    for (const other of [2, 3, 4, 5]) expect(Math.abs(cos(voice(1), voice(other)))).toBeLessThan(0.3)
    expect(cos(voice(1), withCosine(voice(1), 0.48))).toBeCloseTo(0.48, 5)
  })
})

describe('toVector', () => {
  it('accepts 256 finite numbers and returns them at unit length', () => {
    const v = toVector(voice(1).map(x => x * 5))!
    expect(v).toBeInstanceOf(Float32Array)
    expect(cosine(v, v)).toBeCloseTo(1, 4)
  })

  it('rejects anything else', () => {
    expect(toVector(undefined)).toBeNull()
    expect(toVector('voice')).toBeNull()
    expect(toVector([1, 2, 3])).toBeNull()
    expect(toVector([...voice(1), 0])).toBeNull()
    expect(toVector(voice(1).map((x, i) => (i === 10 ? Number.NaN : x)))).toBeNull()
  })
})

describe('vector maths', () => {
  it('normalises and averages', () => {
    const n = normalize(Float32Array.from({ length: 256 }, () => 3))
    expect(cosine(n, n)).toBeCloseTo(1, 4)
    const mean = meanVector([f32(voice(1, 1)), f32(voice(1, 2)), f32(voice(1, 3))])
    expect(cosine(mean, mean)).toBeCloseTo(1, 4)
    // The average of several takes is closer to the person than a single take is.
    expect(cosine(mean, f32(voice(1)))).toBeGreaterThan(cos(voice(1, 1), voice(1)))
  })

  it('weights the average', () => {
    const heavy = meanVector([f32(voice(1)), f32(voice(2))], [10, 1])
    expect(cosine(heavy, f32(voice(1)))).toBeGreaterThan(cosine(heavy, f32(voice(2))))
  })
})

describe('SessionSpeakers', () => {
  const known = () => new SessionSpeakers([{ name: 'john', vector: f32(voice(1)) }, { name: 'jane', vector: f32(voice(2)) }])

  it('names a registered person', () => {
    const s = known()
    expect(s.identify(f32(voice(1, 1)), 3)).toEqual({ name: 'john' })
    expect(s.identify(f32(voice(2, 4)), 3)).toEqual({ name: 'jane' })
    expect(s.hasKnownVoices).toBe(true)
  })

  it('numbers unknown voices and keeps each number for the same voice', () => {
    const s = known()
    expect(s.identify(f32(voice(7, 1)), 3)).toEqual({ index: 0 })
    expect(s.identify(f32(voice(8, 1)), 3)).toEqual({ index: 1 })
    expect(s.identify(f32(voice(7, 2)), 3)).toEqual({ index: 0 })
    expect(s.identify(f32(voice(8, 2)), 1.2)).toEqual({ index: 1 })
    expect(s.identify(f32(voice(1, 2)), 3)).toEqual({ name: 'john' })
  })

  it('does not start a new speaker from under two seconds of speech', () => {
    const s = known()
    expect(s.identify(f32(voice(7, 1)), 1.5)).toBeNull()
    expect(s.identify(f32(voice(7, 2)), 2)).toEqual({ index: 0 })
  })

  it('needs a closer match from a short utterance', () => {
    const nearly = f32(withCosine(voice(1), 0.48))
    expect(known().identify(nearly, 3)).toEqual({ name: 'john' })
    expect(known().identify(nearly, 1.5)).toBeNull()
    expect(known().knownMatch(nearly, 3)).toBe('john')
    expect(known().knownMatch(nearly, 1.5)).toBeNull()
  })

  it('leaves a near miss unlabelled instead of inventing a stranger', () => {
    const s = known()
    expect(s.identify(f32(withCosine(voice(1), 0.42)), 5)).toBeNull()
    // The next real stranger is still Speaker 1.
    expect(s.identify(f32(voice(7)), 3)).toEqual({ index: 0 })
  })

  it('stops inventing speakers after eight', () => {
    const s = new SessionSpeakers([])
    expect(s.hasKnownVoices).toBe(false)
    for (let i = 0; i < 8; i++) expect(s.identify(f32(voice(20 + i)), 3)).toEqual({ index: i })
    expect(s.identify(f32(voice(40)), 3)).toBeNull()
    expect(s.identify(f32(voice(23, 1)), 3)).toEqual({ index: 3 })
  })

  it('tells when the last few seconds of a known person\'s sentence are no longer them', () => {
    const s = known()
    const whole = f32(voice(1, 1)) // the sentence as a whole: clearly the first person
    expect(s.knownGone(f32(voice(1, 2)), whole), 'still them').toBe(false)
    expect(s.knownGone(f32(voice(7)), whole), 'a stranger').toBe(true)
    expect(s.knownGone(f32(voice(7)), null), 'a stranger, with nothing to compare').toBe(true)
    const doubtful = f32(withCosine(voice(1), 0.33))
    expect(s.knownGone(doubtful, whole), 'doubtful, and far less like them than the whole').toBe(true)
    expect(s.knownGone(doubtful, null), 'doubtful, with nothing to compare').toBe(false)
    expect(s.knownGone(doubtful, f32(withCosine(voice(1), 0.5, 2))), 'doubtful, but the whole was never a strong match').toBe(false)
    expect(s.knownGone(f32(withCosine(voice(1), 0.5)), whole), 'lower, but plausibly still them').toBe(false)
  })

  it('checks for a known voice without remembering strangers', () => {
    const s = known()
    expect(s.knownMatch(f32(voice(7)), 3)).toBeNull()
    expect(s.knownMatch(f32(voice(2, 1)), 3)).toBe('jane')
    expect(s.identify(f32(voice(9)), 3)).toEqual({ index: 0 })
  })
})

describe('enrollment clips', () => {
  const USER = 4242
  beforeEach(() => beginEnrollment(USER))

  it('accepts clear clips and adds up the seconds', () => {
    expect(addEnrollmentClip(USER, f32(voice(1, 1)), 5, -25)).toEqual({ accepted: true, seconds: 5 })
    expect(addEnrollmentClip(USER, f32(voice(1, 2)), 4.5, -30)).toEqual({ accepted: true, seconds: 9.5 })
  })

  it('rejects clips that are too short, too quiet or missing a voiceprint', () => {
    expect(addEnrollmentClip(USER, f32(voice(1, 1)), 1.9, -25)).toMatchObject({ accepted: false, reason: 'short' })
    expect(addEnrollmentClip(USER, null, 5, -25)).toMatchObject({ accepted: false, reason: 'short' })
    expect(addEnrollmentClip(USER, f32(voice(1, 1)), 5, -50)).toMatchObject({ accepted: false, reason: 'quiet', seconds: 0 })
  })

  it('rejects a different voice once two clips agree', () => {
    addEnrollmentClip(USER, f32(voice(1, 1)), 5, -25)
    addEnrollmentClip(USER, f32(voice(1, 2)), 5, -25)
    expect(addEnrollmentClip(USER, f32(voice(2, 1)), 5, -25)).toEqual({ accepted: false, reason: 'different', seconds: 10 })
    expect(addEnrollmentClip(USER, f32(voice(1, 3)), 5, -25)).toEqual({ accepted: true, seconds: 15 })
  })

  it('needs an enrollment in progress', () => {
    cancelEnrollment(USER)
    expect(addEnrollmentClip(USER, f32(voice(1, 1)), 5, -25)).toMatchObject({ accepted: false })
    expect(finishEnrollment(USER, false)).toBeNull()
  })

  it('will not finish with too little speech', () => {
    addEnrollmentClip(USER, f32(voice(1, 1)), ENROLL_REQUIRED_SECONDS - 1, -25)
    expect(finishEnrollment(USER, false)).toBeNull()
  })

  it('starts again from nothing', () => {
    addEnrollmentClip(USER, f32(voice(1, 1)), 5, -25)
    beginEnrollment(USER)
    expect(addEnrollmentClip(USER, f32(voice(1, 2)), 3, -25)).toEqual({ accepted: true, seconds: 3 })
  })
})
