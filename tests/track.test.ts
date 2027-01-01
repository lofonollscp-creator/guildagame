import { describe, expect, it } from 'vitest'
import { buildTrack, pointAt, TrackIndex, SPEED_HUMP, flatAreaDistance } from '../src/world/track'

const t = buildTrack()
const n = t.points.length

describe('pista', () => {
  it('cierra sin salto', () => {
    const a = t.points[n - 1], b = t.points[0]
    expect(Math.hypot(a.x - b.x, a.z - b.z)).toBeLessThan(t.step * 1.5)
    expect(Math.abs(a.y - b.y)).toBeLessThan(0.02)
    expect(Math.cos(a.heading - b.heading)).toBeGreaterThan(0.9999)
    console.log(`longitud: ${t.length.toFixed(0)} m`)
  })
  it('la longitud del eje coincide con la distancia medida sobre el terreno', () => {
    let d = 0
    for (let i = 0; i < n; i++) {
      const a = t.points[i], b = t.points[(i + 1) % n]
      d += Math.hypot(a.x - b.x, a.z - b.z)
    }
    expect(Math.abs(d / t.length - 1)).toBeLessThan(0.001)
  })
  it('la recta es recta, llana y de más de 1 km, con carriles de 3,5 m', () => {
    for (let s = 50; s < 1500; s += 10) {
      const p = pointAt(t, s)
      expect(Math.abs(p.z)).toBeLessThan(1e-6)
      expect(Math.abs(p.grade)).toBeLessThan(0.001)
      expect(p.width / 2).toBeCloseTo(3.5, 5)
    }
  })
  it('tiene al menos 180 m seguidos al 8 % de subida y de bajada', () => {
    const run = (sign: number) =>
      t.points.filter((p) => Math.abs(p.grade * sign - 0.08) < 0.0005).length * t.step
    expect(run(1)).toBeGreaterThan(180)
    expect(run(-1)).toBeGreaterThan(180)
    expect(Math.max(...t.points.filter((p) => Math.abs(p.s - t.hump) > 5 && Math.abs(p.s - t.dip) > 10).map((p) => Math.abs(p.grade)))).toBeLessThan(0.0815)
  })
  it('la calle del pueblo es estrecha y el badén mide lo que debe', () => {
    expect(pointAt(t, t.marks.calle + 20).width).toBeCloseTo(5, 1)
    const base = (pointAt(t, t.hump - 3).y + pointAt(t, t.hump + 3).y) / 2
    expect(pointAt(t, t.hump).y - base).toBeCloseTo(SPEED_HUMP.height, 2)
  })
  it('no se cruza ni se acerca a sí misma', () => {
    for (let i = 0; i < n; i += 20) for (let j = i + 320; j < n; j += 20) {
      if (n - j + i < 320) continue
      const a = t.points[i], b = t.points[j]
      expect(Math.hypot(a.x - b.x, a.z - b.z), `${a.s.toFixed(0)} y ${b.s.toFixed(0)}`).toBeGreaterThan(24)
    }
    for (const p of t.points) {
      if (Math.abs(p.s - t.roundabout.s) > 100) expect(flatAreaDistance(t, p.x, p.z)).toBeGreaterThan(20)
    }
  })
  it('encuentra el punto más cercano', () => {
    const idx = new TrackIndex(t)
    const r = idx.nearest(500, 12)!
    expect(r.distance).toBeCloseTo(12, 1)
    expect(r.point.s).toBeCloseTo(500, 0)
    expect(idx.nearest(500, 300, 60)).toBeNull()
  })
})
