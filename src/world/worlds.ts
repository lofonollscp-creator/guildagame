import type RAPIER from '@dimforge/rapier3d-compat'
import type * as THREE from 'three'
import type { Surface } from '../vehicle/tyre'
import type { Pose } from '../vehicle/vehicle'
import extents from './extents.json'
import { buildColliders } from './colliders'
import { buildWorldData } from './geometry'
import { buildPlaceColliders, lanePose, loadPlace, startPose } from './place'
import { buildPlaceScenery, type Extents } from './placeScenery'
import { buildScenery } from './scenery'
import { laneOffset, offsetPoint, yawOf, type Road, type TrackIndex, type TrackPoint } from './track'

/** Un sitio donde conducir: la pista de pruebas o un lugar real. */
export interface World {
  id: string
  road: Road
  index: TrackIndex
  start: Pose
  real: boolean
  /** Carril derecho en un punto; `reverse` es el sentido contrario al del eje. */
  lane(p: TrackPoint, reverse: boolean): Pose
  colliders(w: RAPIER.World, surfaces: Map<number, Surface>): RAPIER.RigidBody[]
  /** Dibuja el mundo. `cones` son las piezas que mueve la física. */
  scenery(scene: THREE.Scene): Promise<{ cones?: THREE.InstancedMesh; time?: { value: number } }>
}

function testTrack(): World {
  const data = buildWorldData()
  const pose = (p: TrackPoint): Pose => ({ ...offsetPoint(p, laneOffset(data.track, p)), yaw: yawOf(p.heading), pitch: Math.atan(p.grade) })
  return {
    id: 'pista', road: data.track, index: data.index, real: false,
    start: { ...data.start, yaw: yawOf(data.start.heading) },
    lane: (p, reverse) => (reverse && Math.abs(p.s - data.track.roundabout.s) > 20 ? lanePose(p, true) : pose(p)),
    colliders: (w, s) => buildColliders(w, data, s),
    scenery: async (scene) => buildScenery(scene, data),
  }
}

async function pontDeRei(toFrance: boolean): Promise<World> {
  const base = `${import.meta.env.BASE_URL}mundo/pont-de-rei/`
  const place = await loadPlace(async (name) => {
    const r = await fetch(base + name)
    if (!r.ok) throw new Error(`${name}: ${r.status}`)
    return r.arrayBuffer()
  })
  return {
    id: 'pont-de-rei', road: place.road, index: place.index, real: true, start: startPose(place, toFrance),
    lane: (p, reverse) => lanePose(p, reverse),
    colliders: (w, s) => buildPlaceColliders(w, place, s),
    scenery: (scene) => buildPlaceScenery(scene, place, base, extents as unknown as Extents),
  }
}

export const loadWorld = (q: URLSearchParams): Promise<World> =>
  q.get('mundo') === 'pista' ? Promise.resolve(testTrack()) : pontDeRei(q.get('sentido') === 'francia')
