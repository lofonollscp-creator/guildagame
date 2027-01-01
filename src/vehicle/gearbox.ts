import { clamp, lerp, RPM } from '../core/math'
import type { VehicleSpec } from './spec'

/** -1 marcha atrás, 0 punto muerto, 1 a 6 marchas adelante. */
export type Gear = number

export function gearRatio(spec: VehicleSpec, gear: Gear): number {
  const g = spec.gearbox
  if (gear === 0) return 0
  return (gear < 0 ? -g.reverse : g.ratios[gear - 1]) * g.final
}

export const rpmAtSpeed = (spec: VehicleSpec, gear: Gear, speed: number) =>
  Math.abs((speed / spec.wheelRadius) * gearRatio(spec, gear) * RPM)

export class Gearbox {
  automatic = true
  gear: Gear = 1
  /** Segundos que faltan para terminar el cambio en curso. */
  shifting = 0
  private sinceShift = 10

  constructor(private spec: VehicleSpec) {}

  request(gear: Gear): boolean {
    const next = clamp(gear, -1, this.spec.gearbox.ratios.length)
    if (next === this.gear || this.shifting > 0) return false
    this.gear = next
    this.shifting = this.spec.gearbox.shiftTime
    this.sinceShift = 0
    return true
  }

  /** Cambio manual; no deja meter una marcha que pase el motor de vueltas ni invertir en marcha. */
  shift(dir: 1 | -1, speed: number): boolean {
    const next = this.gear + dir
    if (next < 0 && speed > 1) return false
    if (next > 0 && speed < -1) return false
    if (next > 0 && dir < 0 && rpmAtSpeed(this.spec, next, speed) > this.spec.engine.redlineRpm + 200) return false
    return this.request(next)
  }

  update(dt: number, speed: number, throttle: number, brake: number, slope: number): void {
    this.shifting = Math.max(0, this.shifting - dt)
    this.sinceShift += dt
    if (!this.automatic || this.gear < 1 || this.shifting > 0) return

    const e = this.spec.engine
    const rpm = rpmAtSpeed(this.spec, this.gear, speed)
    const load = clamp(throttle, 0, 1)
    let up = lerp(1900, e.redlineRpm - 450, load ** 1.6)
    let down = lerp(1150, 3100, load ** 2)
    // En subida estira; en bajada sin gas retiene, para que el motor frene.
    if (slope > 0.03) { up += 500 * load; down += 250 }
    if (slope < -0.03 && load < 0.05) { up = 3600; down = 1700 }
    if (brake > 0.3) { up = e.redlineRpm; down = 1700 }

    if (this.gear < this.spec.gearbox.ratios.length && rpm > up && this.sinceShift > 0.7) {
      // No sube si la marcha siguiente obligaría a reducir enseguida.
      if (rpmAtSpeed(this.spec, this.gear + 1, speed) > down * 1.08) this.request(this.gear + 1)
    } else if (this.gear > 1 && rpm < down && this.sinceShift > 0.5) {
      if (rpmAtSpeed(this.spec, this.gear - 1, speed) < Math.min(up * 0.95, e.redlineRpm - 500)) this.request(this.gear - 1)
    }
  }
}
