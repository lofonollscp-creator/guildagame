import { clamp, lerp } from '../core/math'
import type { VehicleSpec } from './spec'

type EngineSpec = VehicleSpec['engine']

/** Par a plena carga (N·m), interpolado de la curva. */
export function fullLoadTorque(e: EngineSpec, rpm: number): number {
  const c = e.torqueCurve
  if (rpm <= c[0][0]) return c[0][1] * e.torqueScale
  for (let i = 1; i < c.length; i++) {
    if (rpm <= c[i][0]) {
      const t = (rpm - c[i - 1][0]) / (c[i][0] - c[i - 1][0])
      return lerp(c[i - 1][1], c[i][1], t) * e.torqueScale
    }
  }
  return 0
}

/** Par que absorbe el motor sin gas: es el freno motor. */
export const frictionTorque = (e: EngineSpec, rpm: number) =>
  e.frictionBase + (e.frictionPerKrpm * rpm) / 1000

/** Par neto en el cigüeñal, con ralentí y corte de inyección. */
export function engineTorque(e: EngineSpec, rpm: number, throttle: number, running: boolean): number {
  const friction = frictionTorque(e, rpm)
  if (!running) return rpm > 1 ? -friction - 25 : 0
  let gas = throttle
  if (rpm < e.idleRpm + 150) gas = Math.max(gas, clamp((e.idleRpm + 30 - rpm) / 180 + 0.14, 0, 1))
  if (rpm > e.redlineRpm) gas = 0
  return gas * (fullLoadTorque(e, rpm) + friction) - friction
}
