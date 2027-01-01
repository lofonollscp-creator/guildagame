import { approach, GRAVITY } from '../core/math'
import type { VehicleSpec } from './spec'

/** Ángulo máximo útil según la velocidad: a más velocidad, volante más corto. */
export function maxSteerAngle(spec: VehicleSpec, speed: number): number {
  const full = (spec.steering.maxAngleDeg * Math.PI) / 180
  const v2 = Math.max(speed * speed, 0.01)
  return Math.min(full, Math.atan((spec.wheelbase * spec.steering.lateralLimit) / v2) + 0.035)
}

/** Giro del volante entre -1 (derecha) y 1 (izquierda), con entrada progresiva y retorno al centro. */
export function smoothSteer(current: number, target: number, dt: number, spec: VehicleSpec): number {
  const returning = Math.abs(target) < Math.abs(current) || target * current < 0
  const rate = returning ? spec.steering.returnRate : spec.steering.inRate
  return approach(current, target, rate * dt)
}

/** Geometría de Ackermann: la rueda interior gira más. */
export function ackermann(spec: VehicleSpec, angle: number): [left: number, right: number] {
  if (Math.abs(angle) < 1e-5) return [angle, angle]
  const radius = spec.wheelbase / Math.tan(angle)
  return [
    Math.atan(spec.wheelbase / (radius - spec.track / 2)),
    Math.atan(spec.wheelbase / (radius + spec.track / 2)),
  ]
}

/** Guiñada que el conductor está pidiendo, limitada por el agarre. */
export function targetYawRate(spec: VehicleSpec, speed: number, angle: number, mu: number): number {
  const ideal = (speed * angle) / (spec.wheelbase + 0.0028 * speed * speed)
  const limit = (mu * GRAVITY) / Math.max(Math.abs(speed), 1)
  return Math.max(-limit, Math.min(limit, ideal))
}
