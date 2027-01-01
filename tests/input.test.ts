import { describe, expect, it } from 'vitest'
import { stickCurve, TapOrHold } from '../src/core/input'
import keymap from '../src/core/keymap.json'
import { loadSpec } from '../src/vehicle/spec'
import { ackermann, maxSteerAngle, smoothSteer } from '../src/vehicle/steering'
import { gripCurve, PEAK_SLIP } from '../src/vehicle/tyre'

describe('entrada', () => {
  it('el joystick tiene zona muerta y llega al tope', () => {
    expect(stickCurve(0.05)).toBe(0)
    expect(stickCurve(1)).toBeCloseTo(1)
    expect(stickCurve(-1)).toBeCloseTo(-1)
    expect(stickCurve(0.5)).toBeLessThan(0.5)
  })
  it('distingue tocar de mantener', () => {
    const b = new TapOrHold(0.5)
    expect([b.update(true, 0), b.update(true, 0.2), b.update(false, 0.3)]).toEqual([null, null, 'tap'])
    expect([b.update(true, 1), b.update(true, 1.6), b.update(true, 2), b.update(false, 2.1)]).toEqual([null, 'hold', null, null])
  })
  it('ninguna tecla hace dos cosas, y ninguna es Ctrl, Mayús o Alt', () => {
    const codes = Object.values(keymap).flat()
    expect(new Set(codes).size).toBe(codes.length)
    for (const c of codes) expect(c).not.toMatch(/Control|Shift|Alt|Meta/)
  })
})

describe('dirección y neumático', () => {
  const spec = loadSpec()
  it('el giro máximo baja con la velocidad', () => {
    expect(maxSteerAngle(spec, 2)).toBeCloseTo((35 * Math.PI) / 180)
    expect(maxSteerAngle(spec, 30)).toBeLessThan(0.07)
  })
  it('el volante vuelve al centro más deprisa de lo que entra', () => {
    expect(1 - smoothSteer(1, 0, 0.1, spec)).toBeGreaterThan(smoothSteer(0, 1, 0.1, spec))
  })
  it('la rueda interior gira más', () => {
    const [l, r] = ackermann(spec, 0.3)
    expect(l).toBeGreaterThan(r)
    const [l2, r2] = ackermann(spec, -0.3)
    expect(Math.abs(r2)).toBeGreaterThan(Math.abs(l2))
  })
  it('el agarre toca su máximo y luego cae poco a poco, sin desplomarse', () => {
    expect(gripCurve(PEAK_SLIP)).toBeCloseTo(1)
    expect(gripCurve(PEAK_SLIP * 2)).toBeLessThan(1)
    expect(gripCurve(20)).toBeGreaterThan(0.75)
  })
})
