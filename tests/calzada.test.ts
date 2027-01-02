// Ningún obstáculo dentro de una calzada, en todas las piezas del mapa. INFORME=archivo lista los que haya.
import { existsSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import { gunzipSync } from 'node:zlib'
import { expect, it } from 'vitest'
import { choquesEdificios } from '../src/world/mapa/edificios-forma'
import { readTables } from '../src/world/mapa/format'
import { choques } from '../src/world/mapa/objetos'
import { LADO } from '../src/world/mapa/pieza'
import { postes } from '../src/world/mapa/senales'

const DIR = process.env.PIEZAS ?? 'public/mundo/mapa/p'
// En las calles menores, el final de un callejón se mete hasta metro y cuarto en la casa que lo cierra.
const margen = (rango: number) => (rango >= 4 ? 0.35 : 1.25)

it('no hay obstáculos en la calzada', () => {
  const ejes = new Map<string, number[][]>(), cosas: { q: string; x: number; z: number; y0: number; y1: number; hx: number; hz: number; yaw: number }[] = []
  const clave = (x: number, z: number) => `${Math.floor(x / 32)},${Math.floor(z / 32)}`
  for (const f of existsSync(DIR) ? readdirSync(DIR) : []) {
    const [i, j] = f.replace('.bin', '').split('_').map(Number), X = i * LADO, Z = j * LADO
    const t = readTables(new Uint8Array(gunzipSync(readFileSync(`${DIR}/${f}`))).buffer)
    const p = t['eje/pos'], e = t['eje/datos']
    if (p) for (let k = 0, at = 0; k < e.length; k += 9) {
      for (let n = 0; n < e[k] - 1; n++) {
        if (e[k + 1] < 2 || (e[k + 1] < 4 && (n === 0 || n === e[k] - 2))) continue   // ni la punta de un callejón
        const a = (at + n) * 4, v = [p[a] / 1000 + X, p[a + 1] / 1000, p[a + 2] / 1000 + Z, p[a + 3] / 1000, p[a + 4] / 1000 + X, p[a + 5] / 1000, p[a + 6] / 1000 + Z, e[k + 1], p[a + 7] / 1000]
        const c = clave((v[0] + v[4]) / 2, (v[2] + v[6]) / 2)
        ejes.get(c)?.push(v) ?? ejes.set(c, [v])
      }
      at += e[k]
    }
    for (const q of choquesEdificios(t)) cosas.push({ q: 'edificio', x: q.x + X, z: q.z + Z, y0: q.y, y1: q.y + q.alto, hx: q.ancho / 2, hz: q.fondo / 2, yaw: q.rumbo })
    for (const q of choques(t)) cosas.push({ q: q.forma === 'caja' ? 'objeto' : 'poste', x: q.x + X, z: q.z + Z, y0: q.y - q.hy, y1: q.y + q.hy, hx: q.hx, hz: q.forma === 'caja' ? q.hz : q.hx, yaw: q.yaw })
    if (t['sen/solidos']) for (const q of postes(t)) cosas.push({ q: 'señal', x: q.x + X, z: q.z + Z, y0: q.y, y1: q.y + 2, hx: 0.05, hz: 0.05, yaw: 0 })
  }
  const malas: string[] = []
  for (const c of cosas) {
    const r = Math.hypot(c.hx, c.hz), co = Math.cos(c.yaw), si = Math.sin(c.yaw)
    let hondo = 0, rango = 0
    for (let a = -1; a <= 1; a++) for (let b = -1; b <= 1; b++) for (const v of ejes.get(clave(c.x + a * 32, c.z + b * 32)) ?? []) {
      // Camino por el eje cada medio metro: lo que entra la caja en la calzada, medido en sus propios ejes.
      const L = Math.hypot(v[4] - v[0], v[6] - v[2])
      if (Math.hypot((v[0] + v[4]) / 2 - c.x, (v[2] + v[6]) / 2 - c.z) > r + Math.max(v[3], v[8]) + L) continue
      for (let u = 0; u <= 1; u += 0.5 / Math.max(L, 0.5)) {
        const y = v[1] + (v[5] - v[1]) * u
        if (c.y1 < y + 0.25 || c.y0 > y + 2.2) continue
        const dx = v[0] + (v[4] - v[0]) * u - c.x, dz = v[2] + (v[6] - v[2]) * u - c.z
        const px = dx * co - dz * si, pz = dx * si + dz * co
        const ex = Math.max(0, Math.abs(px) - c.hx), ez = Math.max(0, Math.abs(pz) - c.hz)
        // Solo cuenta lo que entra de lado: una casa al fondo de un callejón no estorba.
        const qx = -Math.sign(px) * ex, qz = -Math.sign(pz) * ez, wx = qx * co + qz * si, wz = -qx * si + qz * co
        if (Math.abs(wx * (v[4] - v[0]) + wz * (v[6] - v[2])) / Math.max(L, 0.01) > 0.3) continue
        const d = v[3] + (v[8] - v[3]) * u - Math.hypot(ex, ez)
        if (d > hondo) { hondo = d; rango = v[7] }
      }
    }
    if (hondo > margen(rango)) malas.push(`${c.q} ${hondo.toFixed(2)} m rango ${rango} en ${c.x.toFixed(1)},${c.z.toFixed(1)}`)
  }
  if (process.env.INFORME) writeFileSync(process.env.INFORME, malas.join('\n') + '\n')
  console.log(`${cosas.length} obstáculos, ${malas.length} en la calzada`)
  expect(malas.slice(0, 20)).toEqual([])
}, 300_000)

it('las piezas casan sin astillas', () => {
  // Un punto a milímetros de la línea común deja un triángulo de canto que frena al coche.
  const malas: string[] = []
  for (const f of existsSync(DIR) ? readdirSync(DIR) : []) {
    const p = readTables(new Uint8Array(gunzipSync(readFileSync(`${DIR}/${f}`))).buffer)['suelo/pos']
    for (let i = 0; p && i < p.length; i++) {
      if (i % 3 === 1) continue
      const d = Math.min(Math.abs(p[i]), Math.abs(p[i] - LADO * 1000))
      if (d > 0 && d < 200) { malas.push(f); break }
    }
  }
  expect(malas).toEqual([])
}, 300_000)
