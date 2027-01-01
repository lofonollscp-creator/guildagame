import RAPIER from '@dimforge/rapier3d-compat'
import type { Surface } from '../vehicle/tyre'
import type { WorldData } from './geometry'
import { ROUNDABOUT } from './track'

const yaw = (a: number) => ({ x: 0, y: Math.sin(a / 2), z: 0, w: Math.cos(a / 2) })

/** Crea los choques del mundo y devuelve los conos, que son móviles. */
export function buildColliders(world: RAPIER.World, data: WorldData, surfaces: Map<number, Surface>): RAPIER.RigidBody[] {
  for (const m of data.ground) {
    const c = world.createCollider(
      RAPIER.ColliderDesc.trimesh(m.positions, m.indices, RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES).setFriction(0.6),
    )
    surfaces.set(c.handle, m.surface)
  }
  for (const h of data.houses) {
    const H = h.height + 1
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(h.front / 2, H / 2, h.depth / 2).setTranslation(h.x, h.y + H / 2 - 1, h.z).setRotation(yaw(h.heading)).setFriction(0.4),
    )
  }
  for (const r of data.rails) {
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(r.length / 2, 0.4, 0.06).setTranslation(r.x, r.y + 0.42, r.z).setRotation(yaw(r.heading)).setFriction(0.15),
    )
  }
  for (const t of data.trees) {
    if (t.solid) world.createCollider(RAPIER.ColliderDesc.cylinder(2, 0.2).setTranslation(t.x, t.y + 2, t.z))
  }
  const rb = data.track.roundabout
  const island = world.createCollider(
    RAPIER.ColliderDesc.cylinder(0.25, ROUNDABOUT.island).setTranslation(rb.x, rb.y - 0.11, rb.z).setFriction(0.6),
  )
  surfaces.set(island.handle, 'grass')

  return data.cones.map((c) => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(c.x, c.y + 0.01, c.z).setAngularDamping(0.6).setLinearDamping(0.2))
    world.createCollider(RAPIER.ColliderDesc.cuboid(0.18, 0.02, 0.18).setTranslation(0, 0.02, 0).setMass(1.6).setFriction(0.8), body)
    world.createCollider(RAPIER.ColliderDesc.cone(0.23, 0.13).setTranslation(0, 0.27, 0).setMass(0.5).setFriction(0.5), body)
    return body
  })
}
