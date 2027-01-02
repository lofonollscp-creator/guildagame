import { readFileSync, existsSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { plateArrays, postes, type SignFile } from '../src/world/mapa/senales'

const file: SignFile = { laminas: [{ archivo: 'a', ancho: 100, alto: 200, recuadros: [0, 0, 10, 20, 50, 100, 40, 50] }] }
// Una placa de 1 × 0,5 m a 2 m del suelo, con giro 0: mira al sur (+Z).
const plate = new Int32Array([1000, 200, -500, 0, 1000, 500, 0, 1, 45])

describe('señales del mapa', () => {
  it('pone la placa a escala, con la base a su altura y delante del poste', () => {
    const { position, normal } = plateArrays(plate, 0, file)
    expect([...position.slice(0, 3)]).toEqual([9.5, 2, expect.closeTo(-4.955, 4)])
    expect([...position.slice(9, 12)]).toEqual([10.5, 2.5, expect.closeTo(-4.955, 4)])
    expect([...normal.slice(0, 3)]).toEqual([0, 0, 1])
  })

  it('toma el recuadro de la lámina sin darle la vuelta', () => {
    const { uv } = plateArrays(plate, 0, file)
    // Abajo a la izquierda y arriba a la derecha.
    expect([...uv.slice(0, 2)]).toEqual([0.5, 0.25])
    expect(uv[6]).toBeCloseTo(0.9)
    expect(uv[7]).toBeCloseTo(0.5)
  })

  it('un giro de 90° mira al este y su izquierda queda al sur', () => {
    const { position, normal } = plateArrays(new Int32Array([0, 0, 0, 15708, 1000, 500, 0, 0, 0]), 0, file)
    expect(normal[0]).toBeCloseTo(1, 3)
    expect(position[2]).toBeCloseTo(0.5, 3)
  })

  it('da los postes en metros y nada si la pieza no tiene', () => {
    expect(postes({ 'sen/solidos': new Int32Array([150, -20, 300, 0, 0, 80, 40, 2500]) })).toEqual([{ x: 1.5, y: -0.2, z: 3 }])
    expect(postes({})).toEqual([])
  })

  const real = 'public/mundo/mapa/senales.json'
  it.skipIf(!existsSync(real))('las láminas publicadas caben en 4096 px y los recuadros en su lámina', () => {
    for (const { ancho, alto, recuadros: r } of (JSON.parse(readFileSync(real, 'utf8')) as SignFile).laminas) {
      expect(Math.max(ancho, alto)).toBeLessThanOrEqual(4096)
      for (let i = 0; i < r.length; i += 4) expect(r[i] + r[i + 2] <= ancho && r[i + 1] + r[i + 3] <= alto).toBe(true)
    }
  })
})
