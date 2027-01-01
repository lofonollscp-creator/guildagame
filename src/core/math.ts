export const clamp = (x: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, x))
export const lerp = (a: number, b: number, t: number) => a + (b - a) * t
export const smoothstep = (a: number, b: number, x: number) => {
  const t = clamp((x - a) / (b - a), 0, 1)
  return t * t * (3 - 2 * t)
}
/** Acerca `x` a `target` como mucho `step`. */
export const approach = (x: number, target: number, step: number) =>
  x < target ? Math.min(target, x + step) : Math.max(target, x - step)

export const KMH = 3.6
export const RPM = 60 / (2 * Math.PI)
export const GRAVITY = 9.81

/** Generador determinista: la pista sale idéntica en cada arranque. */
export function makeRandom(seed: number): () => number {
  let a = seed >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = a
    t = Math.imul(t ^ (t >>> 15), t | 1)
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61)
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}

const hash2 = (x: number, y: number) => {
  let h = Math.imul(x, 374761393) ^ Math.imul(y, 668265263)
  h = Math.imul(h ^ (h >>> 13), 1274126177)
  return ((h ^ (h >>> 16)) >>> 0) / 4294967296
}

/** Ruido de valor suave, entre -1 y 1. */
export function noise2(x: number, y: number): number {
  const ix = Math.floor(x), iy = Math.floor(y)
  const fx = x - ix, fy = y - iy
  const u = fx * fx * (3 - 2 * fx), v = fy * fy * (3 - 2 * fy)
  return (
    lerp(
      lerp(hash2(ix, iy), hash2(ix + 1, iy), u),
      lerp(hash2(ix, iy + 1), hash2(ix + 1, iy + 1), u), v,
    ) * 2 - 1
  )
}
