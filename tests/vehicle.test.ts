import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it } from 'vitest'
import { Simulation, TICK } from '../src/core/simulation'
import { KMH } from '../src/core/math'
import { loadSpec } from '../src/vehicle/spec'

/** Plano infinito, con pendiente opcional (cuesta arriba hacia -Z). */
function plane(grade = 0, spec = loadSpec()) {
  const pitch = Math.atan(grade)
  return new Simulation(spec, { x: 0, y: 0, z: 0, yaw: 0, pitch }, (world) => {
    const q = { x: Math.sin(pitch / 2), y: 0, z: 0, w: Math.cos(pitch / 2) }
    const n = { y: Math.cos(pitch), z: Math.sin(pitch) }
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(3000, 1, 3000).setTranslation(0, -n.y, -n.z).setRotation(q),
    )
  })
}
const pos = (s: Simulation) => ({ ...s.car.body.translation() })
const dist = (a: { x: number; z: number }, b: { x: number; z: number }) => Math.hypot(a.x - b.x, a.z - b.z)
const roll = (s: Simulation) => {
  const q = s.car.body.rotation()
  return Math.asin(2 * (q.x * q.y + q.z * q.w)) * (180 / Math.PI)
}

beforeAll(() => RAPIER.init())

describe('coche parado', () => {
  it('se asienta a su altura, sin vibrar ni desplazarse', () => {
    const s = plane()
    s.run(3)
    const a = pos(s)
    expect(Math.abs(a.y)).toBeLessThan(0.02)
    let shake = 0, last = a
    s.run(20, () => {
      const p = pos(s)
      shake = Math.max(shake, Math.hypot(p.x - last.x, p.y - last.y, p.z - last.z))
      last = p
    })
    expect(shake).toBeLessThan(0.00005) // menos de 0,05 mm por fotograma
    expect(dist(a, pos(s))).toBeLessThan(0.002)
    expect(s.car.rpm).toBeGreaterThan(780)
    expect(s.car.rpm).toBeLessThan(930)
  })

  it('reparte el peso 60/40 y la suma es el peso del coche', () => {
    const s = plane()
    s.run(3)
    const [a, b, c, d] = s.car.wheels.map((w) => w.load)
    expect((a + b + c + d) / (1300 * 9.81)).toBeCloseTo(1, 1)
    expect((a + b) / (a + b + c + d)).toBeCloseTo(0.6, 1)
  })

  it.each([0.08, -0.08])('aguanta en una cuesta del %f solo con el freno de mano', (grade) => {
    const spec = loadSpec()
    spec.aids.autoHold = false
    const s = plane(grade, spec)
    s.input.handbrake = 1
    s.run(3)
    const a = pos(s)
    s.run(20)
    expect(dist(a, pos(s))).toBeLessThan(0.02)
  })

  it('sin freno ni retención, la cuesta lo mueve', () => {
    const spec = loadSpec()
    spec.aids.autoHold = false
    const s = plane(0.08, spec)
    const a = pos(s)
    s.run(5)
    expect(dist(a, pos(s))).toBeGreaterThan(3)
  })
})

function zeroTo100(s: Simulation) {
  s.run(2)
  s.input.gas = 1
  const t0 = s.time
  while (s.car.speed * KMH < 100 && s.time - t0 < 30) s.tick()
  return s.time - t0
}
function brakeFrom100(s: Simulation) {
  s.car.setSpeed(100 / KMH)
  s.run(0.3)
  s.car.setSpeed(100 / KMH)
  const a = pos(s), t0 = s.time
  s.input.brake = 1
  s.input.analogPedals = true
  while (s.car.speed > 0.1 && s.time - t0 < 15) s.tick()
  return { metres: dist(a, pos(s)), seconds: s.time - t0, drift: Math.abs(s.car.body.translation().x) }
}

describe('prestaciones de un compacto real', () => {
  it('hace de 0 a 100 km/h en 10-12 s', () => {
    const t = zeroTo100(plane())
    console.log(`0-100 km/h: ${t.toFixed(2)} s`)
    expect(t).toBeGreaterThan(10)
    expect(t).toBeLessThan(12)
  })

  it('frena de 100 a 0 en 36-42 m, recto', () => {
    const b = brakeFrom100(plane())
    console.log(`100-0 km/h: ${b.metres.toFixed(1)} m en ${b.seconds.toFixed(2)} s`)
    expect(b.metres).toBeGreaterThan(36)
    expect(b.metres).toBeLessThan(42)
    expect(b.drift).toBeLessThan(0.3)
  })

  it('sin ABS bloquea y necesita más metros', () => {
    const spec = loadSpec()
    spec.aids.abs = false
    expect(brakeFrom100(plane(0, spec)).metres).toBeGreaterThan(brakeFrom100(plane()).metres + 1)
  })

  it('alcanza una punta creíble', () => {
    const s = plane()
    s.car.setSpeed(150 / KMH)
    s.input.gas = 1
    s.run(50)
    console.log(`punta: ${(s.car.speed * KMH).toFixed(0)} km/h en ${s.car.gearbox.gear}.ª`)
    expect(s.car.speed * KMH).toBeGreaterThan(170)
    expect(s.car.speed * KMH).toBeLessThan(205)
  })

  it('a 100 km/h de crucero recorre 100 m en 3,6 s', () => {
    const s = plane()
    s.car.setSpeed(100 / KMH)
    s.driver.toggleCruise()
    s.run(8)
    const a = pos(s), t0 = s.time
    while (dist(a, pos(s)) < 100) s.tick()
    expect(s.time - t0).toBeCloseTo(3.6, 1)
  })

  it('el freno motor retiene más en marchas cortas', () => {
    const loss = (gear: number) => {
      const s = plane()
      s.car.gearbox.automatic = false
      s.car.setSpeed(60 / KMH)
      s.car.gearbox.gear = gear
      s.run(4)
      return 60 - s.car.speed * KMH
    }
    expect(loss(2)).toBeGreaterThan(loss(5) + 4)
  })
})

describe('estabilidad', () => {
  it.each([[30, 1], [50, 1], [90, 1], [120, 1]])('a %i km/h con el volante a tope no vuelca', (kmh, steer) => {
    const s = plane()
    s.car.setSpeed(kmh / KMH)
    s.driver.toggleCruise()
    s.input.steer = steer
    let maxRoll = 0, maxLat = 0
    s.run(6, () => {
      maxRoll = Math.max(maxRoll, Math.abs(roll(s)))
      maxLat = Math.max(maxLat, Math.abs(s.car.accelLat))
    })
    console.log(`${kmh} km/h a tope: balanceo ${maxRoll.toFixed(1)}°, ${maxLat.toFixed(1)} m/s²`)
    expect(maxRoll).toBeLessThan(8)
    expect(s.car.body.translation().y).toBeLessThan(0.2)
  })

  it('gira hacia el lado que se pide', () => {
    const s = plane()
    s.car.setSpeed(10)
    s.input.steer = 1
    s.run(1.5)
    expect(s.car.body.translation().x).toBeLessThan(-1)
  })

  it('cabecea al frenar y se balancea en curva, sin exagerar', () => {
    const s = plane()
    s.run(1)
    s.car.setSpeed(20)
    s.input.brake = 0.6
    s.input.analogPedals = true
    s.run(1)
    const q = s.car.body.rotation()
    const pitch = Math.asin(2 * (q.w * q.x - q.z * q.y)) * (180 / Math.PI)
    console.log(`cabeceo ${pitch.toFixed(2)}°`)
    expect(pitch).toBeLessThan(-0.5)
    expect(pitch).toBeGreaterThan(-4)
  })
})

describe('cambio automático', () => {
  it('mete marcha atrás al volver a pisar el freno parado, y primera al acelerar', () => {
    const s = plane()
    s.run(1)
    s.input.brake = 1
    s.run(3)
    expect(s.car.speed).toBeLessThan(-1)
    s.input.brake = 0
    s.input.gas = 1
    s.run(4)
    expect(s.car.gearbox.gear).toBe(-1)
    expect(Math.abs(s.car.speed)).toBeLessThan(0.3)
    s.input.gas = 0
    s.run(0.2)
    s.input.gas = 1
    s.run(3)
    expect(s.car.speed).toBeGreaterThan(3)
  })

  it('no caza marchas al mantener la velocidad', () => {
    for (const kmh of [40, 50, 60, 80, 90, 120]) {
      const s = plane()
      s.car.setSpeed(kmh / KMH)
      s.driver.toggleCruise()
      s.run(15)
      let changes = 0, last = s.car.gearbox.gear
      s.run(20, () => {
        if (s.car.gearbox.gear !== last) { changes++; last = s.car.gearbox.gear }
      })
      expect(changes, `${kmh} km/h`).toBe(0)
      expect(s.car.speed * KMH).toBeCloseTo(kmh, 0)
    }
  })

  it('no deja reducir si el motor se pasaría de vueltas', () => {
    const s = plane()
    s.car.gearbox.automatic = false
    s.car.setSpeed(120 / KMH)
    s.car.gearbox.gear = 3
    expect(s.car.gearbox.shift(-1, s.car.speed)).toBe(false)
  })
})

it('usa paso fijo de 60 Hz', () => expect(TICK).toBeCloseTo(1 / 60))
