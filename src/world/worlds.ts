import type RAPIER from '@dimforge/rapier3d-compat'
import type * as THREE from 'three'
import type { Surface } from '../vehicle/tyre'
import type { Pose } from '../vehicle/vehicle'
import { buildColliders } from './colliders'
import { buildWorldData } from './geometry'
import { buildScenery } from './scenery'
import { laneOffset, offsetPoint, pointAt, yawOf, type TrackPoint } from './track'

/** Un sitio donde conducir: la pista de pruebas o el mapa real. */
export interface World {
  id: string
  real: boolean
  start: Pose
  /** Carril derecho en la carretera más cercana, hacia donde mira el coche (`rumbo`: 0 = este, positivo hacia el norte). */
  recolocate(x: number, z: number, rumbo: number): Pose | null
  /** Posición a lo largo del trazado, en la pista; 0 en el mapa. */
  along(x: number, z: number): number
  colliders(w: RAPIER.World, surfaces: Map<number, Surface>): RAPIER.RigidBody[]
  /** Dibuja el mundo. `cones` son las piezas que mueve la física. */
  scenery(scene: THREE.Scene): Promise<{ cones?: THREE.InstancedMesh; time?: { value: number } }>
  /** Por debajo del suelo: hay que volver a la carretera. */
  lost(x: number, y: number, z: number): boolean
  /** Solo en el mapa. */
  map?: {
    /** Carga lo que se acerca y quita lo que queda lejos. Devuelve el cambio de origen, si lo hay. */
    follow(p: THREE.Vector3, vx: number, vz: number): { x: number; z: number } | null
    travel(x: number, z: number, rumbo: number, progress?: (done: number, total: number) => void): Promise<Pose>
    /** De coordenadas del juego a metros del mapa. */
    absolute(x: number, z: number): { x: number; z: number }
    stats(): { loaded: number; failed: number }
  }
}

function testTrack(): World {
  const data = buildWorldData()
  const pose = (p: TrackPoint): Pose => ({ ...offsetPoint(p, laneOffset(data.track, p)), yaw: yawOf(p.heading), pitch: Math.atan(p.grade) })
  const back = (p: TrackPoint): Pose => ({ ...offsetPoint(p, -(p.line ?? p.width / 2) / 2), yaw: yawOf(p.heading) + Math.PI, pitch: -Math.atan(p.grade) })
  return {
    id: 'pista', real: false,
    start: { ...data.start, yaw: yawOf(data.start.heading) },
    recolocate: (x, z, rumbo) => {
      const p = data.index.nearest(x, z, 400)?.point ?? pointAt(data.track, 0)
      return Math.cos(rumbo - p.heading) < 0 && Math.abs(p.s - data.track.roundabout.s) > 20 ? back(p) : pose(p)
    },
    along: (x, z) => data.index.nearest(x, z, 400)?.point.s ?? 0,
    colliders: (w, s) => buildColliders(w, data, s),
    scenery: async (scene) => buildScenery(scene, data),
    lost: (_x, y) => y < -40,
  }
}

export const loadWorld = async (q: URLSearchParams, progress: (done: number, total: number) => void): Promise<World> =>
  q.get('mundo') === 'pista' ? testTrack() : (await import('./mapa/mundo')).mapaReal(q, progress)
