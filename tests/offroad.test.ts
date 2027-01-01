import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, expect, it } from 'vitest'
import { Simulation } from '../src/core/simulation'
import { loadSpec } from '../src/vehicle/spec'
import { buildColliders } from '../src/world/colliders'
import { buildWorldData, type WorldData } from '../src/world/geometry'
import { pointAt, terrainHeight, yawOf } from '../src/world/track'

let data: WorldData
beforeAll(async () => {
  await RAPIER.init()
  data = buildWorldData()
})

it.each([[300, 1], [2250, -1], [2800, 1], [3760, -1], [3980, 0.4]])(
  'a fondo fuera de la carretera desde %i m, no atraviesa el suelo ni las casas', (s, steer) => {
    const p = pointAt(data.track, s)
    const S = new Simulation(loadSpec(), { x: p.x, y: p.y, z: p.z, yaw: yawOf(p.heading) + steer }, (w, m) => { buildColliders(w, data, m) })
    S.input.gas = 1
    let lowest = Infinity
    S.run(14, () => {
      S.input.steer = Math.sin(S.time * 0.8) * 0.5
      const t = S.car.body.translation()
      const near = data.index.nearest(t.x, t.z, 12)
      const floor = near ? Math.min(near.point.y - 1, terrainHeight(data.index, t.x, t.z)) : terrainHeight(data.index, t.x, t.z)
      lowest = Math.min(lowest, t.y - floor)
    })
    expect(lowest).toBeGreaterThan(-1)
  },
)
