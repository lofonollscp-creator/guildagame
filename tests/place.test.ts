import RAPIER from '@dimforge/rapier3d-compat'
import { readFile } from 'node:fs/promises'
import { beforeAll, describe, expect, it } from 'vitest'
import { KMH } from '../src/core/math'
import { Simulation } from '../src/core/simulation'
import { loadSpec } from '../src/vehicle/spec'
import { maxSteerAngle } from '../src/vehicle/steering'
import { buildPlaceColliders, lanePose, loadPlace, startPose, type Place } from '../src/world/place'
import { offsetPoint, pointAt } from '../src/world/track'

let place: Place
beforeAll(async () => {
  await RAPIER.init()
  place = await loadPlace(async (name) => new Uint8Array(await readFile(`public/mundo/pont-de-rei/${name}`)).buffer)
})
const build = (w: RAPIER.World, m: Parameters<typeof buildPlaceColliders>[2]) => buildPlaceColliders(w, place, m)

/** Altura del suelo con el que choca el coche. */
function probe(S: Simulation, x: number, z: number, from: number) {
  const cast = (d: number) => S.world.castRay(new RAPIER.Ray({ x: x + d, y: from, z: z + d }, { x: 0, y: -1, z: 0 }), 60, true, undefined, undefined, undefined, S.car.body)
  // Un rayo justo sobre una arista puede no contar: un hueco de verdad seguiría a 1 mm.
  const hit = cast(0) ?? cast(0.001)
  return hit ? from - hit.timeOfImpact : NaN
}

describe('Pont de Rei', () => {
  it('mide lo que mide: más de 1 km entre cierres, con la frontera dentro y en el puente', () => {
    const [a, b] = place.file.cierres
    expect(b - a).toBeGreaterThan(1000)
    expect(place.border).toBeGreaterThan(a + 400)
    expect(place.border).toBeLessThan(b - 400)
    expect(place.border).toBeGreaterThan(place.file.puente[0])
    expect(place.border).toBeLessThan(place.file.puente[1])
    // La suma de distancias entre puntos es la longitud declarada.
    let d = 0
    place.road.points.forEach((p, i, l) => { if (i) d += Math.hypot(p.x - l[i - 1].x, p.z - l[i - 1].z) })
    expect(Math.abs(d / place.road.length - 1)).toBeLessThan(0.001)
  })

  it('cambia el firme y las marcas al entrar en Aran', () => {
    expect(place.file.firme.map((q) => q.pais)).toEqual(['fr', 'es'])
    expect(Math.abs(place.file.firme[1].desde - place.border)).toBeLessThan(50)
    const shade = (s: number) => place.asphalt.colors[Math.round(s / place.road.step) * 15 * 3]
    expect(shade(600)).toBeGreaterThan(shade(760) * 1.25)
  })

  it('no hay escalón: el perfil es continuo en todo el tramo y en la frontera', () => {
    const pts = place.road.points
    let kink = 0, border = 0
    for (let i = 1; i < pts.length - 1; i++) {
      const k = Math.abs(pts[i + 1].y - 2 * pts[i].y + pts[i - 1].y)
      kink = Math.max(kink, k)
      if (Math.abs(pts[i].s - place.border) < 20) border = Math.max(border, k)
    }
    console.log(`quiebro máximo por metro: ${(kink * 1000).toFixed(1)} mm; en la frontera ${(border * 1000).toFixed(1)} mm`)
    expect(kink).toBeLessThan(0.01)
  })

  it('el suelo llega al asfalto sin rendijas ni resaltes, también en la física', () => {
    const S = new Simulation(loadSpec(), startPose(place, false), build)
    let worst = 0, holes = 0
    for (let s = 2; s < place.road.length - 2; s += 1.7) {
      const p = pointAt(place.road, s)
      for (const side of [-1, 1]) {
        let last = NaN
        for (const e of [-0.41, -0.22, -0.11, -0.005, 0.005, 0.11, 0.17]) {
          const o = offsetPoint(p, side * (p.width / 2 + e)), y = probe(S, o.x, o.z, p.y + 0.55)
          if (Number.isNaN(y)) holes++
          // Lo que sobresale más de 20 cm es una barrera, no el suelo.
          if (Math.abs(y - o.y) < 0.2 && Math.abs(last - o.y) < 0.2) worst = Math.max(worst, Math.abs(y - last))
          last = y
        }
      }
    }
    console.log(`resalte máximo en el borde de la calzada: ${(worst * 100).toFixed(1)} cm; huecos ${holes}`)
    expect(holes).toBe(0)
    expect(worst).toBeLessThan(0.08)
  })

  it.each([[false, 'hacia Aran'], [true, 'hacia Francia']])('se recorre entero por su carril (%s, %s) y la frontera no se nota', (toFrance) => {
    const S = new Simulation(loadSpec(), startPose(place, toFrance), build), { car, input } = S
    input.analogPedals = input.analogSteer = true
    const dir = toFrance ? -1 : 1, [a, b] = place.file.cierres
    const end = toFrance ? a + 40 : b - 40
    let s = place.index.nearest(car.body.translation().x, car.body.translation().z, 40)!.point.s
    const s0 = s
    let worst = 0, roll = 0, lo = 1, hi = -1, border = 0, rest = 0, vy = 0, crossed = NaN
    while (dir * (end - s) > 0 && S.time < 150) {
      const pos = car.body.translation(), near = place.index.nearest(pos.x, pos.z, 40)!
      s = near.point.s
      const goal = lanePose(pointAt(place.road, s + dir * (5 + Math.max(0, car.speed) * 0.55)), toFrance)
      const q = car.body.rotation(), yaw = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x))
      const dx = goal.x - pos.x, dz = goal.z - pos.z
      input.steer = Math.atan((2 * car.spec.wheelbase * (-dx * Math.cos(yaw) + dz * Math.sin(yaw))) / (dx * dx + dz * dz)) / maxSteerAngle(car.spec, car.speed)
      const err = 70 / KMH - car.speed
      input.gas = Math.max(0, Math.min(1, err * 0.4 + 0.12))
      input.brake = Math.max(0, Math.min(1, -err * 0.25 - 0.05))
      S.tick()
      const v = car.body.linvel().y, az = Math.abs(v - vy) * 60
      vy = v
      if (S.time > 2) {
        if (Math.abs(s - place.border) < 60) border = Math.max(border, az)
        else rest = Math.max(rest, az)
        const o = lanePose(near.point, toFrance)
        worst = Math.max(worst, Math.abs((pos.x - o.x) * Math.sin(near.point.heading) + (pos.z - o.z) * Math.cos(near.point.heading)))
        lo = Math.min(lo, pos.y - o.y); hi = Math.max(hi, pos.y - o.y)
        roll = Math.max(roll, Math.abs(Math.asin(2 * (q.x * q.y + q.z * q.w))) * 57.3)
      }
      if (Number.isNaN(crossed) && dir * (s - place.border) > 0) crossed = S.time
    }
    console.log(`${Math.abs(s - s0).toFixed(0)} m en ${S.time.toFixed(0)} s; frontera a los ${crossed.toFixed(1)} s; desvío ${worst.toFixed(2)} m; altura ${lo.toFixed(3)}..${hi.toFixed(3)}; ` +
      `aceleración vertical: ±60 m de la frontera ${border.toFixed(2)}, resto ${rest.toFixed(2)} m/s²; balanceo ${roll.toFixed(1)}°`)
    expect(dir * (s - end)).toBeGreaterThanOrEqual(0)
    expect(worst).toBeLessThan(0.8)
    expect(hi).toBeLessThan(0.12)
    expect(lo).toBeGreaterThan(-0.12)
    expect(border).toBeLessThan(1.5)
  })

  it('las señales están donde se sabe, fuera de la calzada y mirando a quien llega', () => {
    const { senales } = place.signFile
    expect(senales.find((q) => q.tipo === 'S-572')!.s).toBe(714)
    for (const [i, q] of senales.entries()) {
      const p = pointAt(place.road, q.s), g = place.signs[i]
      expect(Math.abs(q.d)).toBeGreaterThan(p.width / 2 + 0.5)
      const along = Math.sin(g.yaw) * Math.cos(p.heading) - Math.cos(g.yaw) * Math.sin(p.heading)
      if (q.mira === 'aran') expect(along).toBeCloseTo(-1)
      if (q.mira === 'francia') expect(along).toBeCloseTo(1)
    }
    // Cada país da la bienvenida a quien entra, a los dos lados de la frontera.
    const [fr, es] = ['E39', 'S-920'].map((k) => senales.find((q) => q.tipo === k)!)
    expect([fr.mira, fr.s < place.border, es.mira, es.s > place.border]).toEqual(['francia', true, 'aran', true])
  })

  it('los cierres, las biondas y los pretiles paran al coche', () => {
    const S = new Simulation(loadSpec(), startPose(place, true), build)
    // Media vuelta imposible: se lanza hacia el cierre sur y no lo atraviesa.
    S.car.reset(lanePose(pointAt(place.road, place.file.cierres[1] - 40), false))
    S.car.setSpeed(50 / KMH)
    S.run(6)
    const p = S.car.body.translation()
    expect(place.index.nearest(p.x, p.z, 60)!.point.s).toBeLessThan(place.file.cierres[1] + 1)
    // Contra el pretil del puente.
    const m = lanePose(pointAt(place.road, place.border), false)
    S.car.reset({ ...m, yaw: m.yaw - 0.5 })
    S.car.setSpeed(60 / KMH)
    S.run(5)
    expect(S.car.body.translation().y).toBeGreaterThan(-2)
  })
})
