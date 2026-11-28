// Stand-ins for voiceprints: 256 numbers of unit length, made from a seed so
// that every run uses the same ones. Different people are nearly unrelated
// (similarity about 0); two takes of the same person are close (about 0.7 to 0.9),
// which is how real voiceprints from the speech container behave.
export const DIM = 256

function random(seed: number) {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6D2B79F5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

function gaussianVector(seed: number): number[] {
  const r = random(seed)
  return Array.from({ length: DIM }, () => Math.sqrt(-2 * Math.log(r() + 1e-12)) * Math.cos(2 * Math.PI * r()))
}

function unit(v: number[]): number[] {
  const norm = Math.sqrt(v.reduce((s, x) => s + x * x, 0))
  return v.map(x => x / norm)
}

export function cosine(a: number[], b: number[]): number {
  return a.reduce((s, x, i) => s + x * b[i]!, 0)
}

/** The voice of pretend person number `person`. `take` 0 is the reference; other takes are that person on another occasion. */
export function voice(person: number, take = 0): number[] {
  const base = unit(gaussianVector(person * 7919 + 1))
  if (!take) return base
  const drift = unit(gaussianVector(person * 7919 + take * 104729 + 2))
  return unit(base.map((x, i) => x + 0.6 * drift[i]!))
}

/** A vector whose similarity to `base` is exactly `target`. */
export function withCosine(base: number[], target: number, seed = 1): number[] {
  const other = gaussianVector(seed + 500_000)
  const along = cosine(other, base)
  const orthogonal = unit(other.map((x, i) => x - along * base[i]!))
  return base.map((x, i) => target * x + Math.sqrt(1 - target * target) * orthogonal[i]!)
}
