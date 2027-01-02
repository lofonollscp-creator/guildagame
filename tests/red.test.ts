// Conduce todas las carreteras y calles del mapa, en los dos sentidos. Tarda media hora: solo con RED=archivo de
// `tools/mapa/tramos.py`. SALIDA=archivo recoge un informe por línea; PARTE y PARTES lo reparten entre procesos.
import RAPIER from '@dimforge/rapier3d-compat'
import { appendFileSync, readFileSync } from 'node:fs'
import { it } from 'vitest'
import { conducir, type Punto } from './conductor'

interface Tramo { k: number; rango: number; nombre: string; sentido: number[]; p: number[] }

it.skipIf(!process.env.RED)('todas las carreteras', async () => {
  await RAPIER.init()
  const tramos = JSON.parse(readFileSync(process.env.RED!, 'utf8')) as Tramo[]
  for (let i = Number(process.env.PARTE ?? 0); i < tramos.length; i += Number(process.env.PARTES ?? 1)) for (const vuelta of [false, true]) {
    const t = tramos[i], r: Punto[] = []
    if (t.sentido.includes(vuelta ? 1 : -1)) continue
    for (let k = 0; k < t.p.length; k += 4) r.push({ x: t.p[k], y: t.p[k + 1], z: t.p[k + 2], medio: t.p[k + 3], s: 0, unico: t.sentido[k / 4] !== 0, rotonda: false })
    if (vuelta) r.reverse()
    for (let k = 1; k < r.length; k++) r[k].s = r[k - 1].s + Math.hypot(r[k].x - r[k - 1].x, r[k].z - r[k - 1].z)
    appendFileSync(process.env.SALIDA ?? 'red.txt', JSON.stringify({ k: t.k, r: t.rango, n: t.nombre, inv: vuelta, ...conducir(r, 0, Infinity, 5) }) + '\n')
  }
}, 7_200_000)
