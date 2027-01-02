// Conduce el mapa sin navegador. Por defecto, un trozo difícil de cada ruta; con RUTA=todas, enteras y en los dos sentidos (unos 15 minutos).
// RUTA=n230 DESDE=5 KM=3 elige un trozo; INFORME=archivo sigue tras cada fallo y lo apunta todo.
import { appendFileSync } from 'node:fs'
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, describe, expect, it } from 'vitest'
import rutas from './rutas.json'
import { conducir, ruta } from './conductor'

beforeAll(() => RAPIER.init())
const { RUTA, DESDE = '0', KM, INFORME } = process.env
const TROZOS: [string, number, number][] = [['n125', 24, 27], ['n230', 9, 12], ['c28', 5, 8], ['luchon', 6, 9], ['n141', 8, 10]]
const elegidas: [string, number, number][] = RUTA
  ? Object.keys(rutas).filter((n) => RUTA === 'todas' || RUTA.split(',').includes(n)).map((n) => [n, Number(DESDE), KM ? Number(DESDE) + Number(KM) : Infinity])
  : TROZOS

describe('mapa completo', () => {
  it.each(elegidas)('se conduce %s por su carril, del km %d al %d', (nombre, de, a) => {
    const p = ruta(rutas[nombre as keyof typeof rutas]), fin = a * 1000
    let s = de * 1000
    const fallos: string[] = []
    for (let n = 0; n < 15; n++) {
      const r = conducir(p, s, fin)
      const linea = `${nombre} ${(s / 1000).toFixed(2)} + ${r.km.toFixed(2)} km en ${r.minutos.toFixed(1)} min; desvío ${r.desvio.toFixed(1)} m; golpes ${JSON.stringify(r.saltos.slice(0, 12))} ${r.donde} ${r.faltan.length ? 'faltan ' + r.faltan.join(' ') : ''}`
      if (INFORME) appendFileSync(INFORME, linea + '\n')
      if (r.donde) fallos.push(linea)
      if (r.llega || !INFORME || r.faltan.length) break
      s += r.km * 1000 + 50
    }
    expect(fallos).toEqual([])
  }, 900_000)
})
