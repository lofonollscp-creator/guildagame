import { describe, expect, it } from 'vitest'
import * as THREE from 'three'
import { actualizar, choques, construir, liberar, LINEAS, TIPOS } from '../src/world/mapa/objetos'
import { MODELOS } from '../src/world/mapa/objetosModelos'

const tipo = (n: string) => TIPOS.indexOf(n)
const tablas = {
  'obj/p': new Int32Array([tipo('farolaPueblo'), 1000, 200, 1000, 0, 100, 0, tipo('banco'), 1500, 200, 1000, 1571, 100, 0, tipo('posteMadera'), 2000, 0, 3000, 0, 100, 0]),
  'obj/l': new Int32Array([0, 0, 0, 1000, 100, 0, 1000, 100, 1000]),
  'obj/lt': new Int32Array([LINEAS.indexOf('bionda'), 3, 73, 10, 0]),
  'obj/c': new Int32Array([0, tipo('posteMadera'), 0, 0, 0, 0, 100, tipo('posteMadera'), 4000, 0, 0, 0, 100]),
}
const mallas = (g: THREE.Object3D) => { const a: THREE.Object3D[] = []; g.traverseVisible((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) a.push(o) }); return a }

describe('objetos del mapa', () => {
  it('cada tipo tiene su modelo, de tamaño razonable y apoyado en el suelo', () => {
    for (const n of TIPOS) {
      const m = MODELOS[n]
      expect(m, n).toBeDefined()
      expect(m.pos.length / 9, n).toBeLessThan(1500)
      const ys = m.pos.filter((_, i) => i % 3 === 1), colgado = ['silla', 'cabina', 'percha'].includes(n)
      if (colgado) expect(Math.max(...ys), n).toBeLessThan(0.1)
      else expect(Math.min(...ys), n).toBeGreaterThan(-0.5)
      expect(m.pos.every(Number.isFinite), n).toBe(true)
    }
  })
  it('lo pequeño solo aparece cerca', () => {
    const g = construir(tablas)!
    actualizar(g, 2000, 2000)
    expect(mallas(g)).toHaveLength(2) // lo que se ve de lejos y los cables
    actualizar(g, 500, 10)
    expect(mallas(g)).toHaveLength(3) // y las farolas
    actualizar(g, 10, 10)
    expect(mallas(g)).toHaveLength(4)
    actualizar(g, 2000, 2000)
    expect(mallas(g)).toHaveLength(2)
    liberar(g)
  })
  it('una pieza sin objetos no da nada', () => {
    expect(construir({})).toBeNull()
    expect(choques({})).toEqual([])
  })
  it('da una caja por tramo de barrera, orientada y en pendiente', () => {
    const c = choques(tablas)
    expect(c).toHaveLength(5)
    const [a, b] = c.slice(3)
    expect(a.hx * 2).toBeCloseTo(Math.hypot(10, 1) + 0.05)
    expect(a.pitch).toBeCloseTo(Math.atan2(1, 10))
    expect(b.yaw).toBeCloseTo(-Math.PI / 2)
    expect(c[0]).toMatchObject({ forma: 'cilindro', x: 10, z: 10 })
  })
})
