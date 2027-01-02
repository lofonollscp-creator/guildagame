import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { CAPAS, choquesEdificios, leerEdificios, mallaEdificios, OCTETOS } from '../src/world/mapa/edificios-forma'
import type { Tables } from '../src/world/mapa/format'

/** Un cuerpo de prueba: contorno en metros, aristas de alero (1) y altura del alero. */
function tablas(c: [number, number][], alero: number[], alto = 6, pendiente = 1, estilo = 0): Tables {
  return {
    'edif/n': new Uint8Array([c.length]),
    'edif/v': new Int16Array(c.flat().map((v) => v * 50)),
    'edif/e': new Uint8Array(alero.map((a, i) => a | (i === 0 ? 3 << 2 | 16 : 0))),
    'edif/s': new Int8Array(c.length),
    'edif/y': new Int32Array([10000, alto * 100, -60]),
    'edif/d': new Uint8Array([estilo, 0, pendiente * 40, 1, 7, 200, 128, 128, 128, 5]),
  }
}
const casa: [number, number][] = [[100, 100], [112, 100], [112, 108], [100, 108]]

/** Superficie en planta de las cubiertas: tiene que tapar la casa entera. */
function techo(t: Tables) {
  const m = mallaEdificios(t, false)!, p = m.posicion
  let s = 0
  for (let i = 0; i < m.indices.length; i += 3) {
    const [a, b, c] = [0, 1, 2].map((k) => m.indices[i + k])
    if (m.normal[a * 4 + 1] < 20 || m.datos[a * OCTETOS] < CAPAS.indexOf('pizarra')) continue
    s -= ((p[b * 3] - p[a * 3]) * (p[c * 3 + 2] - p[a * 3 + 2]) - (p[b * 3 + 2] - p[a * 3 + 2]) * (p[c * 3] - p[a * 3])) / 2
  }
  return s
}

describe('edificios del mapa', () => {
  it('pone la cumbrera donde toca, a dos y a cuatro aguas', () => {
    for (const a of [[1, 0, 1, 0], [1, 1, 1, 1]]) {
      const t = tablas(casa, a), m = mallaEdificios(t, false)!
      let top = -Infinity
      for (let i = 1; i < m.posicion.length; i += 3) top = Math.max(top, m.posicion[i])
      expect(top).toBeCloseTo(110.13, 1) // suelo 100 + alero 6 + 4 m de subida + grosor
      expect(techo(t)).toBeGreaterThan(96)
      expect(techo(t)).toBeLessThan(135)
    }
  })

  it('mira hacia fuera en todas las paredes', () => {
    const m = mallaEdificios(tablas(casa, [1, 0, 1, 0]), false)!, p = m.posicion
    for (let i = 0; i < m.indices.length; i += 3) {
      const [a, b, c] = [0, 1, 2].map((k) => m.indices[i + k] * 3)
      const u = [0, 1, 2].map((k) => p[b + k] - p[a + k]), v = [0, 1, 2].map((k) => p[c + k] - p[a + k])
      const n = [u[1] * v[2] - u[2] * v[1], u[2] * v[0] - u[0] * v[2], u[0] * v[1] - u[1] * v[0]]
      const q = m.indices[i] * 4
      if (Math.hypot(...n) > 1e-3) expect(n[0] * m.normal[q] + n[1] * m.normal[q + 1] + n[2] * m.normal[q + 2]).toBeGreaterThan(0)
    }
  })

  it('choca con una caja por casa rectangular y con muros en las irregulares', () => {
    const [c, ...rest] = choquesEdificios(tablas(casa, [1, 0, 1, 0]))
    expect(rest).toHaveLength(0)
    expect(c).toMatchObject({ x: 106, z: 104, ancho: 12, fondo: 8 })
    expect(c.alto).toBeCloseTo(6.6)
    const l: [number, number][] = [[0, 0], [20, 0], [20, 6], [8, 6], [8, 18], [0, 18]]
    const muros = choquesEdificios(tablas(l, [0, 0, 0, 0, 0, 0], 6, 0))
    expect(muros).toHaveLength(6)
    for (const m of muros) expect(m.x > -0.1 && m.x < 20.1 && m.z > -0.1 && m.z < 18.1).toBe(true)
  })

  it('no dibuja ni choca en una pieza vacía', () => {
    expect(mallaEdificios({})).toBeNull()
    expect(choquesEdificios({})).toEqual([])
    expect(leerEdificios({})).toEqual([])
  })

  it('tiene las mismas capas que la textura', () => {
    const j = JSON.parse(readFileSync('public/mundo/mapa/edificios.json', 'utf8')) as { capas: { nombre: string }[] }
    expect(j.capas.map((c) => c.nombre)).toEqual([...CAPAS])
  })
})
