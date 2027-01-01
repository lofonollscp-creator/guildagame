import RAPIER from '@dimforge/rapier3d-compat'
import { GRAVITY } from './math'
import { Driver, idleInput, type DriverInput } from '../vehicle/driver'
import type { VehicleSpec } from '../vehicle/spec'
import type { Surface } from '../vehicle/tyre'
import { Vehicle, type Pose } from '../vehicle/vehicle'

/** Paso fijo del juego. */
export const TICK = 1 / 60
/** Subpasos de Rapier por cada paso: los neumáticos necesitan más resolución que 60 Hz. */
export const SUBSTEPS = 4

/** Mundo físico sin gráficos: el mismo en el navegador y en las pruebas. */
export class Simulation {
  readonly world: RAPIER.World
  readonly car: Vehicle
  readonly driver: Driver
  readonly input: DriverInput = idleInput()
  time = 0

  /** Hay que llamar antes a `RAPIER.init()`. */
  constructor(spec: VehicleSpec, pose: Pose, build: (world: RAPIER.World, surfaces: Map<number, Surface>) => void) {
    this.world = new RAPIER.World({ x: 0, y: -GRAVITY, z: 0 })
    this.world.timestep = TICK / SUBSTEPS
    const surfaces = new Map<number, Surface>()
    build(this.world, surfaces)
    this.world.step()
    this.car = new Vehicle(RAPIER, this.world, spec, pose, (h) => surfaces.get(h) ?? 'asphalt')
    this.driver = new Driver(this.car)
  }

  tick(): void {
    this.driver.update(TICK, this.input)
    for (let i = 0; i < SUBSTEPS; i++) {
      this.car.step(TICK / SUBSTEPS)
      this.world.step()
    }
    this.time += TICK
    if (!Number.isFinite(this.car.speed)) throw new Error('La física ha producido un valor no numérico')
  }

  run(seconds: number, each?: () => void): void {
    for (let i = Math.round(seconds / TICK); i > 0; i--) {
      this.tick()
      each?.()
    }
  }
}
