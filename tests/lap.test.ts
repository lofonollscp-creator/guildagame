import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it } from 'vitest'
import { KMH } from '../src/core/math'
import { Simulation } from '../src/core/simulation'
import { loadSpec } from '../src/vehicle/spec'
import { maxSteerAngle } from '../src/vehicle/steering'
import { buildColliders } from '../src/world/colliders'
import { BOARD_START, buildWorldData, type WorldData } from '../src/world/geometry'
import { laneOffset, offsetPoint, pointAt, yawOf } from '../src/world/track'

let data: WorldData
beforeAll(async () => {
  await RAPIER.init()
  data = buildWorldData()
})

function sim(s: number, spec = loadSpec()) {
  const p = pointAt(data.track, s)
  const o = offsetPoint(p, laneOffset(data.track, p))
  return new Simulation(spec, { ...o, yaw: yawOf(p.heading), pitch: Math.atan(p.grade) }, (w, m) => { buildColliders(w, data, m) })
}

describe('vuelta completa', () => {
  it('un conductor tranquilo da la vuelta por su carril, sin volcar, hundirse ni salirse', () => {
    const S = sim(30), { car, input } = S
    input.analogPedals = input.analogSteer = true
    let s = 30, travelled = 0, maxRoll = 0, worst = 0, worstAt = 0, minGap = 1, maxGap = -1
    while (travelled < data.track.length && S.time < 700) {
      const pos = car.body.translation()
      const near = data.index.nearest(pos.x, pos.z, 40)!
      let ds = near.point.s - s
      if (ds < -data.track.length / 2) ds += data.track.length
      travelled += ds
      s = near.point.s
      // Persecución pura: apunta a un punto de su carril algo más adelante.
      const look = 5 + Math.max(0, car.speed) * 0.55
      const ahead = pointAt(data.track, s + look)
      const goal = offsetPoint(ahead, laneOffset(data.track, ahead))
      const q = car.body.rotation()
      const yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
      const dx = goal.x - pos.x, dz = goal.z - pos.z
      const left = -dx * Math.cos(yaw) + dz * Math.sin(yaw)
      input.steer = Math.atan((2 * car.spec.wheelbase * left) / (dx * dx + dz * dz)) / maxSteerAngle(car.spec, car.speed)
      // Velocidad según la curva más cerrada que viene; 20 km/h en la rotonda.
      let v = 90 / KMH
      for (let d = 0; d < 90; d += 3) {
        const p = pointAt(data.track, s + d)
        const inRing = Math.abs(p.s - data.track.roundabout.s) < 22
        const corner = inRing ? 5.5 : Math.min(25, Math.sqrt(3 / Math.max(Math.abs(p.curvature), 1e-4)))
        const limit = p.width < 6 ? Math.min(corner, 30 / KMH) : corner
        v = Math.min(v, Math.sqrt(limit * limit + 2 * 1.8 * d))
      }
      const err = v - car.speed
      input.gas = Math.max(0, Math.min(1, err * 0.4 + 0.12))
      input.brake = Math.max(0, Math.min(1, -err * 0.25 - 0.05))
      S.tick()

      if (Math.abs(near.point.s - data.track.roundabout.s) > 24) {
        const right = (pos.x - near.point.x) * Math.sin(near.point.heading) + (pos.z - near.point.z) * Math.cos(near.point.heading)
        const off = Math.abs(right - near.point.width / 4)
        if (off > worst) { worst = off; worstAt = s }
        const gap = pos.y - near.point.y - near.point.bank * right
        minGap = Math.min(minGap, gap); maxGap = Math.max(maxGap, gap)
      }
      maxRoll = Math.max(maxRoll, Math.abs(Math.asin(2 * (q.x * q.y + q.z * q.w))) * 57.3)
    }
    console.log(`vuelta: ${S.time.toFixed(0)} s, balanceo máx. ${maxRoll.toFixed(1)}°, desvío máx. ${worst.toFixed(2)} m en ${worstAt.toFixed(0)}, altura ${minGap.toFixed(3)}..${maxGap.toFixed(3)}`)
    expect(travelled).toBeGreaterThanOrEqual(data.track.length)
    expect(maxRoll).toBeLessThan(9)
    expect(worst).toBeLessThan(1.1)
    expect(minGap).toBeGreaterThan(-0.12)
    expect(maxGap).toBeLessThan(0.12)
  })

  it('a 100 km/h recorre 100 m en 3,6 s entre dos marcas de la recta', () => {
    const S = sim(60)
    S.car.setSpeed(100 / KMH)
    S.driver.toggleCruise()
    const x0 = data.track.points[0].x
    const times: number[] = []
    let next = BOARD_START + 500
    while (times.length < 4 && S.time < 60) {
      S.tick()
      const over = S.car.body.translation().x - x0 - next
      if (over >= 0) { times.push(S.time - over / S.car.speed); next += 100 }
    }
    const splits = times.slice(1).map((t, i) => t - times[i])
    console.log('100 m a 100 km/h:', splits.map((t) => t.toFixed(3)).join(' '), 's')
    for (const t of splits) expect(t).toBeCloseTo(3.6, 1)
  })

  it.each(['subida', 'bajada'])('se queda quieto en la cuesta real (%s) con el freno de mano', (mark) => {
    const spec = loadSpec()
    spec.aids.autoHold = false
    const S = sim(data.track.marks[mark] + 120, spec)
    S.input.handbrake = 1
    S.run(3)
    const a = { ...S.car.body.translation() }
    S.run(20)
    const b = S.car.body.translation()
    expect(Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z)).toBeLessThan(0.02)
  })

  it('arranca en subida sin irse atrás más de medio metro', () => {
    const S = sim(data.track.marks.subida + 120)
    S.run(2)
    const x = S.car.body.translation().x
    S.input.gas = 1
    let back = 0
    S.run(4, () => { back = Math.max(back, S.car.body.translation().x - x) })
    console.log(`retroceso en subida: ${(back * 100).toFixed(1)} cm`)
    expect(back).toBeLessThan(0.5)
    expect(S.car.speed).toBeGreaterThan(4)
  })

  it('pasa el badén a 30 km/h sin despegar más que un instante', () => {
    const S = sim(data.track.hump - 15)
    S.car.setSpeed(30 / KMH)
    let travel = 0
    S.run(3, () => { travel = Math.max(travel, ...S.car.wheels.map((w) => Math.abs(w.length - 0.153))) })
    expect(travel).toBeGreaterThan(0.01)
    expect(Math.abs(S.car.body.rotation().z)).toBeLessThan(0.05)
  })
})
