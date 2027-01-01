import { clamp, lerp } from '../core/math'

/** Superficies de la pista: agarre relativo, resistencia añadida y rugosidad en metros. */
export const SURFACES = {
  asphalt: { grip: 1, rolling: 0, roughness: 0.0012 },
  gravel: { grip: 0.68, rolling: 0.025, roughness: 0.007 },
  grass: { grip: 0.52, rolling: 0.06, roughness: 0.012 },
  paving: { grip: 0.92, rolling: 0.002, roughness: 0.0028 },
} as const
export type Surface = keyof typeof SURFACES

const SHAPE = 1.45
const INITIAL_SLOPE = 1 / SHAPE
/** Deslizamiento normalizado en el que el agarre es máximo. */
export const PEAK_SLIP = Math.tan(Math.PI / 2 / SHAPE) / INITIAL_SLOPE

/** Fracción del agarre usada según el deslizamiento normalizado: sube, toca 1 y cae poco a poco. */
export const gripCurve = (x: number) => Math.sin(SHAPE * Math.atan(INITIAL_SLOPE * x))

/** Deformación del neumático; permite pararse en una cuesta sin que el coche resbale. */
export interface TyreState { slipX: number; slipY: number }
export interface TyreForce { fx: number; fy: number; usage: number; slip: number }

/**
 * Neumático con longitud de relajación y círculo de fricción.
 * `vsx`, `vsy`: velocidad con la que la huella resbala; `travel`: velocidad de rodadura.
 */
export function stepTyre(
  state: TyreState, out: TyreForce, dt: number, load: number, mu: number,
  cx: number, cy: number, vsx: number, vsy: number, travel: number,
): void {
  if (load <= 0) {
    state.slipX = state.slipY = out.fx = out.fy = out.usage = out.slip = 0
    return
  }
  const k = clamp(travel / 5, 0, 1)
  const sigmaX = lerp(0.08, 0.22, k)
  const sigmaY = lerp(0.1, 0.32, k)
  state.slipX = (state.slipX + (vsx * dt) / sigmaX) / (1 + (travel * dt) / sigmaX)
  state.slipY = (state.slipY + (vsy * dt) / sigmaY) / (1 + (travel * dt) / sigmaY)

  // Límite de deformación: sin él, el neumático guardaría energía al bloquearse.
  const maxX = lerp(PEAK_SLIP, 25, k)
  const raw = Math.hypot(cx * state.slipX, cy * state.slipY) / mu
  if (raw > maxX) {
    state.slipX *= maxX / raw
    state.slipY *= maxX / raw
  }
  // Casi parado, la huella es un muelle sin rodadura que lo frene: necesita amortiguación propia.
  const damping = 1.6 / (1 + 2 * travel)
  const nx = (cx * state.slipX + damping * vsx) / mu
  const ny = (cy * state.slipY + damping * vsy) / mu
  const x = Math.hypot(nx, ny)
  const f = x > 1e-9 ? (gripCurve(Math.min(x, 25)) * mu * load) / x : 0
  out.fx = -nx * f
  out.fy = -ny * f
  out.slip = x / PEAK_SLIP
  out.usage = Math.hypot(out.fx, out.fy) / (mu * load)
}
