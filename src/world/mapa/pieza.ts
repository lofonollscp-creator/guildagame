import type { Table, Tables } from './format'

/** Lado de una pieza y de un bloque de suelo físico, en metros. */
export const LADO = 512
export const BLOQUE = 128
const N = LADO / BLOQUE

export interface Malla { pos: Float32Array; nor: Int8Array; idx: Uint32Array | Uint16Array; corte: number }
export type Firme = 'asphalt' | 'gravel' | 'grass'
/** Triángulos que pisa el coche en un cuadro de 128 m, por firme. Coordenadas de la pieza. */
export type Suelos = Partial<Record<Firme, { pos: Float32Array; idx: Uint32Array }>>
export interface Arboles { pos: Float32Array; datos: Uint8Array; rgb: Uint8Array }
/** Eje de una carretera dentro de la pieza, muestras cada 4 m: x, y, z, medio ancho. */
export interface Eje { pos: Float32Array; rango: number; aran: boolean; sentido: number; ref: number; nombre: number; limite: number; clase: number; tramo: number }

/** Una pieza lista para dibujar y pisar, sin gráficos: la prepara el hilo de carga. */
export interface Pieza {
  i: number
  j: number
  suelo: Malla & { via: Uint8Array }
  marca?: Malla
  acera?: Malla
  tablero?: Malla & { mat: Uint8Array }
  tubo?: Malla & { mat: Uint8Array }
  arboles?: Arboles
  ejes: Eje[]
  cierres: Float32Array
  bloques: Suelos[]
  foto: Uint8Array
  mascara: Uint8Array
  /** Lo que dibujan los demás módulos: `edif/…`, `sen/…`, `obj/…`. */
  resto: Tables
}

const metros = (t: Table) => {
  const a = new Float32Array(t.length)
  for (let i = 0; i < a.length; i++) a[i] = t[i] / 1000
  return a
}
const corto = (idx: Table, n: number) => (n < 65536 ? Uint16Array.from(idx) : Uint32Array.from(idx))

function normales(pos: Float32Array, idx: Table): Int8Array {
  const n = new Float32Array(pos.length), out = new Int8Array((pos.length / 3) * 4)
  for (let t = 0; t < idx.length; t += 3) {
    const a = idx[t] * 3, b = idx[t + 1] * 3, c = idx[t + 2] * 3
    const ux = pos[b] - pos[a], uy = pos[b + 1] - pos[a + 1], uz = pos[b + 2] - pos[a + 2]
    const vx = pos[c] - pos[a], vy = pos[c + 1] - pos[a + 1], vz = pos[c + 2] - pos[a + 2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx
    for (const k of [a, b, c]) { n[k] += x; n[k + 1] += y; n[k + 2] += z }
  }
  for (let i = 0, j = 0; i < n.length; i += 3, j += 4) {
    const l = Math.hypot(n[i], n[i + 1], n[i + 2]) || 1
    out[j] = (n[i] / l) * 127
    out[j + 1] = (n[i + 1] / l) * 127
    out[j + 2] = (n[i + 2] / l) * 127
  }
  return out
}

/** Faldón hacia abajo en los cuatro lados: tapa la rendija con el relieve lejano. */
function faldon(pos: Float32Array, nor: Int8Array, via: Uint8Array, idx: Table): { pos: Float32Array; nor: Int8Array; via: Uint8Array; idx: number[] } {
  const sides: [number, number, number][] = [[0, 0, 2], [0, LADO, 2], [2, 0, 0], [2, LADO, 0]]
  const p: number[] = [], n: number[] = [], v: number[] = [], t: number[] = []
  const used = new Uint8Array(pos.length / 3)
  for (const i of idx) used[i] = 1
  let base = pos.length / 3
  for (const [axis, at, other] of sides) {
    const rim: number[] = []
    for (let i = 0; i < used.length; i++) if (used[i] && pos[i * 3 + axis] === at) rim.push(i)
    rim.sort((a, b) => pos[a * 3 + other] - pos[b * 3 + other])
    rim.forEach((i, k) => {
      p.push(pos[i * 3], pos[i * 3 + 1] - 14, pos[i * 3 + 2])
      n.push(nor[i * 4], nor[i * 4 + 1], nor[i * 4 + 2], 0)
      v.push(via[i * 4], via[i * 4 + 1], via[i * 4 + 2], 0)
      if (k) {
        const a = rim[k - 1], b = i, c = base + k - 1, d = base + k
        // Cara hacia fuera.
        if ((at > 0) === (axis === 2)) t.push(a, c, b, b, c, d)
        else t.push(a, b, c, b, d, c)
      }
    })
    base += rim.length
  }
  const join = <A extends Float32Array | Int8Array | Uint8Array>(a: A, b: number[]): A => {
    const o = new (a.constructor as new (n: number) => A)(a.length + b.length)
    o.set(a)
    o.set(b, a.length)
    return o
  }
  return { pos: join(pos, p), nor: join(nor, n), via: join(via, v), idx: t }
}

/** Reparte triángulos en cuadros de 128 m, por firme, con solo los vértices que usan. */
class Reparto {
  private lists = new Map<string, number[]>()
  add(pos: Float32Array, a: number, b: number, c: number, firme: Firme) {
    const q = (k: number) => Math.max(0, Math.min(N - 1, Math.floor((pos[a * 3 + k] + pos[b * 3 + k] + pos[c * 3 + k]) / 3 / BLOQUE)))
    const key = `${q(2) * N + q(0)}|${firme}`
    let l = this.lists.get(key)
    if (!l) this.lists.set(key, (l = []))
    l.push(a, b, c)
  }
  flush(pos: Float32Array, out: Suelos[]) {
    for (const [key, l] of this.lists) {
      const [n, firme] = key.split('|') as [string, Firme]
      const old = out[+n][firme], map = new Map<number, number>()
      const p: number[] = old ? Array.from(old.pos) : [], base = p.length / 3
      const idx = l.map((i) => {
        let k = map.get(i)
        if (k === undefined) { k = base + map.size; map.set(i, k); p.push(pos[i * 3], pos[i * 3 + 1], pos[i * 3 + 2]) }
        return k
      })
      out[+n][firme] = { pos: new Float32Array(p), idx: new Uint32Array(old ? [...old.idx, ...idx] : idx) }
    }
    this.lists.clear()
  }
}

export function preparar(i: number, j: number, t: Tables): Pieza {
  const pos = metros(t['suelo/pos']), idx = t['suelo/tri'], corte = t['suelo/corte'][0] * 3
  const nv = pos.length / 3, nor = new Int8Array(nv * 4), via = new Uint8Array(nv * 4)
  for (let k = 0; k < nv; k++) {
    const x = t['suelo/nrm'][k * 2], z = t['suelo/nrm'][k * 2 + 1]
    nor[k * 4] = x
    nor[k * 4 + 1] = Math.sqrt(Math.max(0, 16129 - x * x - z * z))
    nor[k * 4 + 2] = z
  }
  const v = t['suelo/via']
  if (v) for (let k = 0; k < nv; k++) for (let c = 0; c < 3; c++) via[k * 4 + c] = v[k * 3 + c]

  // Suelo físico.
  const bloques: Suelos[] = Array.from({ length: N * N }, () => ({}))
  const r = new Reparto(), calzada = new Uint8Array(nv), piso = t.piso
  for (let k = corte; k < idx.length; k++) calzada[idx[k]] = 1
  for (let k = 0; k < idx.length; k += 3) {
    const [a, b, c] = [idx[k], idx[k + 1], idx[k + 2]]
    let f: Firme = 'grass'
    if (k >= corte) f = via[a * 4] === 3 ? 'gravel' : 'asphalt'
    else if (calzada[a] + calzada[b] + calzada[c] > 0) f = 'gravel'
    else if (piso) {
      const q = (n: number) => Math.max(0, Math.min(127, Math.floor((pos[a * 3 + n] + pos[b * 3 + n] + pos[c * 3 + n]) / 12)))
      const w = piso[q(2) * 128 + q(0)]
      f = w === 2 ? 'asphalt' : w ? 'gravel' : 'grass'
    }
    r.add(pos, a, b, c, f)
  }
  r.flush(pos, bloques)

  const malla = (name: string): Malla | undefined => {
    if (!t[`${name}/pos`]) return undefined
    const p = metros(t[`${name}/pos`]), q = t[`${name}/tri`]
    return { pos: p, nor: normales(p, q), idx: corto(q, p.length / 3), corte: (t[`${name}/corte`]?.[0] ?? 0) * 3 }
  }
  const acera = malla('acera'), tablero = malla('tablero'), tubo = malla('tubo')
  for (const [m, name] of [[acera, 'acera'], [tablero, 'tablero'], [tubo, 'tubo']] as const) {
    if (!m) continue
    const mat = t[`${name}/mat`]
    for (let k = 0; k < m.idx.length; k += 3) {
      const a = m.idx[k]
      // La bóveda no se pisa, pero sí para.
      r.add(m.pos, a, m.idx[k + 1], m.idx[k + 2], mat && mat[a] === 3 ? 'gravel' : 'asphalt')
    }
    r.flush(m.pos, bloques)
  }

  const f = faldon(pos, nor, via, idx)
  const all = new Uint32Array(idx.length + f.idx.length)
  // El faldón va con el terreno; la calzada, al final.
  all.set(idx.subarray(0, corte))
  all.set(f.idx, corte)
  all.set(idx.subarray(corte), corte + f.idx.length)

  const arbol = t['arbol/pos']
  let arboles: Arboles | undefined
  if (arbol) {
    const n = arbol.length / 3, p = new Float32Array(n * 3), d = new Uint8Array(n * 4), c = new Uint8Array(n * 4)
    for (let k = 0; k < n; k++) {
      p[k * 3] = arbol[k * 3] / 50
      p[k * 3 + 1] = arbol[k * 3 + 1] / 50
      p[k * 3 + 2] = arbol[k * 3 + 2] / 10
      const e = p[k * 3 + 1]
      p[k * 3 + 1] = p[k * 3 + 2]
      p[k * 3 + 2] = e
      const tipo = t['arbol/tipo'][k]
      d[k * 4] = t['arbol/alto'][k]
      // Aquí, 0 conífera, 1 frondosa, 2 matorral.
      d[k * 4 + 1] = [1, 0, 2, 2][tipo & 3]
      d[k * 4 + 2] = (k * 97) % 256
      d[k * 4 + 3] = tipo >> 2
      for (let q = 0; q < 3; q++) c[k * 4 + q] = t['arbol/rgb'][k * 3 + q]
    }
    arboles = { pos: p, datos: d, rgb: c }
  }

  const ejes: Eje[] = []
  const e = t['eje/datos']
  if (e) {
    const p = new Float32Array(t['eje/pos'].length)
    for (let k = 0; k < p.length; k++) p[k] = t['eje/pos'][k] / 1000
    for (let k = 0, at = 0; k < e.length; k += 9) {
      const n = e[k] * 4
      ejes.push({ pos: p.slice(at, at + n), rango: e[k + 1], aran: e[k + 2] === 1, sentido: e[k + 3], ref: e[k + 4], nombre: e[k + 5], limite: e[k + 6], clase: e[k + 7], tramo: e[k + 8] })
      at += n
    }
  }
  const resto: Tables = {}
  for (const k in t) if (/^(edif|sen|obj)\//.test(k)) resto[k] = t[k]
  const mat = (m: Malla | undefined, name: string) => m && { ...m, mat: Uint8Array.from(t[`${name}/mat`]) }
  return {
    i, j, ejes, bloques, arboles, resto, acera, marca: malla('marca'),
    suelo: { pos: f.pos, nor: f.nor, via: f.via, idx: corto(all, f.pos.length / 3), corte: corte + f.idx.length },
    tablero: mat(tablero, 'tablero'), tubo: mat(tubo, 'tubo'),
    cierres: t.cierre ? metros(t.cierre) : new Float32Array(0),
    foto: t.foto as Uint8Array, mascara: t.mascara as Uint8Array,
  }
}

/** Trozo de relieve lejano: cuadrícula de alturas con sus normales. */
export function cuadricula(alto: Table, cols: number, paso: number): { pos: Float32Array; nor: Int8Array; idx: Uint32Array } {
  const rows = alto.length / cols, pos = new Float32Array(alto.length * 3), nor = new Int8Array(alto.length * 4)
  const h = (r: number, c: number) => alto[Math.max(0, Math.min(rows - 1, r)) * cols + Math.max(0, Math.min(cols - 1, c))] / 10
  for (let r = 0, k = 0; r < rows; r++) for (let c = 0; c < cols; c++, k++) {
    pos[k * 3] = c * paso
    pos[k * 3 + 1] = h(r, c)
    pos[k * 3 + 2] = r * paso
    const side = (a: number, b: number, edge: boolean) => (b - a) / (edge ? paso : 2 * paso)
    const x = -side(h(r, c - 1), h(r, c + 1), c === 0 || c === cols - 1), z = -side(h(r - 1, c), h(r + 1, c), r === 0 || r === rows - 1)
    const l = Math.hypot(x, 1, z)
    nor[k * 4] = (x / l) * 127
    nor[k * 4 + 1] = 127 / l
    nor[k * 4 + 2] = (z / l) * 127
  }
  const idx = new Uint32Array((rows - 1) * (cols - 1) * 6)
  for (let r = 0, k = 0; r < rows - 1; r++) for (let c = 0; c < cols - 1; c++, k += 6) {
    const a = r * cols + c
    idx.set([a, a + cols, a + 1, a + 1, a + cols, a + cols + 1], k)
  }
  return { pos, nor, idx }
}

/** Memorias que se pueden ceder entre hilos sin copiarlas. */
export function memorias(o: unknown, out = new Set<ArrayBuffer>()): Set<ArrayBuffer> {
  if (ArrayBuffer.isView(o)) out.add(o.buffer as ArrayBuffer)
  else if (Array.isArray(o)) for (const x of o) memorias(x, out)
  else if (o && typeof o === 'object' && Object.getPrototypeOf(o) === Object.prototype) for (const x of Object.values(o)) memorias(x, out)
  return out
}
