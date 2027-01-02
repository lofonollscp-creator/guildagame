/**
 * Forma de los edificios a partir de las tablas `edif/…` (`tools/mapa/edificios.py`). Sin gráficos: sirve en un `Worker` y en las pruebas.
 *
 * Cada cuerpo es un contorno con un byte por arista. El tejado es el mínimo de los planos que suben desde las aristas de alero.
 */
import type { Tables } from './format'

/** Capas de `edificios.webp`, en el orden de `tools/mapa/edificios_texturas.py`. */
export const CAPAS = [
  'enlucido', 'enlucido_viejo', 'piedra_clara', 'piedra_oscura', 'canto', 'silleria', 'ladrillo', 'tabla_oscura', 'tabla_clara', 'tabla_gris',
  'chapa', 'hormigon', 'pizarra', 'teja_curva', 'teja_plana', 'chapa_cubierta', 'grava',
  'lamas_abierta', 'lamas_cerrada', 'tablas_abierta', 'tablas_cerrada', 'aran_madera', 'aran_contra', 'aran_cerrada', 'balconera', 'puerta',
  'puerta_pintada', 'porton', 'garaje', 'escaparate', 'escaparate_puerta', 'moderna', 'apartamento', 'corredera', 'epoca', 'epoca_balcon',
  'saetera', 'campanario', 'bifora', 'portada', 'pajar', 'nave', 'persiana', 'ventanuco', 'oculo', 'reja', 'balaustre', 'flores',
] as const
type Capa = (typeof CAPAS)[number]
const L = Object.fromEntries(CAPAS.map((n, i) => [n, i])) as Record<Capa, number>
const NADA = 255

/** Banderas de una cara, para el sombreador. */
export const ESQUINAS = 1, BANDAS = 2, HASTIAL_MADERA = 4, TONO_DOBLE = 8, RECORTE = 16, GARAJE_CLARO = 32, BALCON_IMPAR = 64, BALCON_TODOS = 128

const ALERO = 1, FALDON = 2
const MEDIANERA = 1, INTERIOR = 2, PRINCIPAL = 3

type Peso<T> = [T, number][]
type RGB = [number, number, number]

interface Estilo {
  pared: Peso<Capa>
  tonos: RGB[]
  /** Colores de contraventanas y puertas. */
  maderas: RGB[]
  zocalo: Peso<Capa | null>
  baja: Peso<Capa | null>
  piso: Peso<Capa | null>
  otra: Capa | null
  puerta: Peso<Capa | null>
  /** Ancho de vano, proporción de vanos con hueco en la calle y en el resto. */
  vano: number
  densidad: [number, number]
  alero: number
  hastial: number
  banderas: number
  cochera: number
  buhardillas: number
  chimeneas: number
  balcon: [number, Capa, Capa] | null
}

const ENLUCIDO_FR: RGB[] = [[226, 214, 190], [214, 200, 174], [232, 224, 206], [206, 190, 164], [222, 202, 172], [212, 206, 194], [196, 184, 164], [226, 208, 184]]
const ENLUCIDO_ES: RGB[] = [[224, 212, 186], [232, 226, 212], [218, 186, 152], [208, 196, 172], [226, 200, 160], [214, 206, 192], [200, 178, 148]]
const CLAROS: RGB[] = [[236, 230, 216], [230, 222, 206], [224, 214, 194], [238, 234, 226], [222, 210, 196]]
const LUCHON: RGB[] = [...CLAROS, [228, 208, 168], [226, 200, 178], [212, 206, 196], [218, 212, 180]]
const BLANCO: RGB[] = [[255, 255, 255], [240, 236, 228], [228, 224, 218], [246, 240, 228]]
const POSTIGOS: RGB[] = [[120, 72, 48], [150, 142, 130], [92, 116, 104], [104, 124, 140], [122, 48, 42], [206, 202, 192], [88, 100, 74], [140, 104, 70], [170, 180, 178], [64, 84, 98]]
const MADERA: RGB[] = [[150, 110, 78], [126, 88, 60], [112, 80, 58], [166, 122, 82]]

const base: Estilo = {
  pared: [['enlucido', 1]], tonos: ENLUCIDO_FR, maderas: POSTIGOS, zocalo: [[null, 1]], baja: [['lamas_abierta', 1]], piso: [['lamas_abierta', 1]],
  otra: null, puerta: [['puerta', 1]], vano: 2.9, densidad: [1, 0.5], alero: 0.45, hastial: 0.2, banderas: 0, cochera: 0.3, buhardillas: 0, chimeneas: 1, balcon: null,
}
const de = (o: Partial<Estilo>, b: Estilo = base): Estilo => ({ ...b, ...o })

const aranes = de({
  pared: [['piedra_clara', 5], ['piedra_oscura', 4]], tonos: BLANCO, maderas: MADERA, baja: [['aran_madera', 3], ['aran_contra', 2]],
  piso: [['aran_madera', 3], ['aran_contra', 3]], otra: 'aran_cerrada', puerta: [['puerta', 3], ['porton', 1]], vano: 2.75, densidad: [0.95, 0.4],
  alero: 0.6, hastial: 0.35, cochera: 0.3, buhardillas: 0.55, chimeneas: 1.3, balcon: [0.42, 'balaustre', 'balconera'],
})
const frances = de({
  pared: [['enlucido', 3], ['enlucido_viejo', 4]], piso: [['lamas_abierta', 3], ['tablas_abierta', 3]], baja: [['lamas_abierta', 2], ['tablas_abierta', 3]],
  otra: 'tablas_cerrada', puerta: [['puerta', 2], ['puerta_pintada', 3]], zocalo: [[null, 3], ['hormigon', 2]], banderas: ESQUINAS, buhardillas: 0.12,
  balcon: [0.14, 'reja', 'epoca_balcon'],
})

/** Mismo orden que `STYLES` en `tools/mapa/edificios.py`. */
export const ESTILOS: Estilo[] = [
  aranes,
  de({ pared: [['enlucido', 3], ['enlucido_viejo', 2]], tonos: ENLUCIDO_ES, zocalo: [['piedra_oscura', 4], ['piedra_clara', 3], [null, 1]], banderas: HASTIAL_MADERA }, aranes),
  de({
    pared: [['piedra_oscura', 3], ['enlucido', 3], ['piedra_clara', 2]], tonos: ENLUCIDO_ES, baja: [['apartamento', 1]], piso: [['apartamento', 2], ['aran_contra', 1]], otra: 'corredera',
    zocalo: [['piedra_oscura', 1]], banderas: HASTIAL_MADERA, vano: 3.1, densidad: [1, 0.75], buhardillas: 0.9, chimeneas: 2, cochera: 0.5, balcon: [0.9, 'balaustre', 'corredera'],
  }, aranes),
  frances,
  de({ pared: [['canto', 5], ['piedra_clara', 2]], tonos: BLANCO, piso: [['tablas_abierta', 3], ['lamas_abierta', 2]], zocalo: [[null, 1]] }, frances),
  de({
    pared: [['enlucido', 5], ['silleria', 1]], tonos: LUCHON, baja: [['epoca', 1]], piso: [['epoca', 1]], otra: 'lamas_cerrada', puerta: [['puerta_pintada', 1], ['puerta', 1]],
    zocalo: [['silleria', 3], [null, 1]], banderas: ESQUINAS | BANDAS, vano: 2.85, densidad: [1, 0.55], alero: 0.5, buhardillas: 0.6, chimeneas: 2, balcon: [0.6, 'reja', 'epoca_balcon'],
  }),
  de({
    tonos: CLAROS, baja: [['moderna', 1]], piso: [['moderna', 1]], otra: 'corredera', puerta: [['escaparate_puerta', 1]], vano: 3.2, densidad: [1, 0.8], banderas: GARAJE_CLARO,
    balcon: [0.85, 'reja', 'corredera'], chimeneas: 1, zocalo: [['hormigon', 1]],
  }),
  de({
    pared: [['enlucido', 1]], baja: [['moderna', 2], ['lamas_abierta', 3]], piso: [['moderna', 1], ['lamas_abierta', 2]], otra: 'moderna', puerta: [['puerta_pintada', 1]],
    vano: 3.5, densidad: [0.85, 0.65], banderas: GARAJE_CLARO, cochera: 0.75, zocalo: [[null, 3], ['hormigon', 1], ['canto', 1]],
  }),
  de({ pared: [['piedra_clara', 3], ['piedra_oscura', 2]], baja: [['ventanuco', 1]], piso: [['pajar', 2], ['ventanuco', 2]], otra: null, puerta: [['porton', 1]], vano: 3.2, densidad: [0.55, 0.15], cochera: 0, buhardillas: 0, chimeneas: 0.2, balcon: null, banderas: HASTIAL_MADERA }, aranes),
  de({
    pared: [['canto', 4], ['tabla_gris', 2], ['enlucido_viejo', 2], ['hormigon', 1]], tonos: BLANCO, maderas: MADERA, baja: [['ventanuco', 1]], piso: [['pajar', 2], ['ventanuco', 1]],
    puerta: [['porton', 1]], vano: 3.6, densidad: [0.5, 0.15], cochera: 0.6, chimeneas: 0, alero: 0.5,
  }),
  de({
    pared: [['chapa', 4], ['hormigon', 2], ['enlucido', 2]], tonos: [[214, 210, 200], [188, 196, 198], [170, 178, 164], [222, 216, 200], [150, 160, 170]], maderas: [[150, 156, 160], [96, 116, 132], [190, 188, 180]],
    baja: [['nave', 1]], piso: [['nave', 1]], puerta: [['persiana', 1]], vano: 4.6, densidad: [0.55, 0.3], alero: 0.25, hastial: 0.15, chimeneas: 0, cochera: 1, banderas: 0,
  }),
  de({
    pared: [['enlucido', 3], ['silleria', 1]], tonos: CLAROS, maderas: [[70, 74, 78], [150, 150, 148], [110, 84, 62], [52, 70, 64]], baja: [['escaparate', 1]], piso: [['moderna', 1]], puerta: [['escaparate_puerta', 1]],
    vano: 2.9, densidad: [1, 0.3], alero: 0.35, chimeneas: 0, cochera: 0, banderas: 0,
  }),
  de({
    pared: [['enlucido_viejo', 3], ['hormigon', 2], ['canto', 2], ['tabla_gris', 2]], baja: [['ventanuco', 1]], piso: [['ventanuco', 1]], puerta: [['garaje', 3], ['porton', 2], ['puerta_pintada', 1]],
    vano: 2.6, densidad: [0.5, 0.2], alero: 0.2, hastial: 0.12, chimeneas: 0, cochera: 0, banderas: GARAJE_CLARO,
  }),
  de({ pared: [['canto', 3], ['enlucido_viejo', 3]], tonos: [[214, 202, 178], [226, 216, 196]], maderas: MADERA, baja: [['saetera', 1]], piso: [['saetera', 1]], puerta: [[null, 1]], vano: 4.2, densidad: [1, 0.9], alero: 0.35, hastial: 0.1, chimeneas: 0, cochera: 0, banderas: ESQUINAS }),
  de({ pared: [['canto', 2], ['silleria', 2], ['enlucido_viejo', 1]], tonos: [[214, 202, 178]], maderas: MADERA, baja: [['campanario', 1]], piso: [['campanario', 1]], puerta: [[null, 1]], vano: 3, densidad: [1, 1], alero: 0.3, hastial: 0.3, chimeneas: 0, cochera: 0, banderas: ESQUINAS }),
  de({ tonos: CLAROS, baja: [['epoca', 1], ['moderna', 1]], piso: [['epoca', 1], ['moderna', 1]], puerta: [['escaparate_puerta', 1], ['puerta', 1]], vano: 3, densidad: [1, 0.8], banderas: ESQUINAS | BANDAS, zocalo: [['silleria', 2], ['hormigon', 1]], chimeneas: 1, cochera: 0 }),
  de({ pared: [['tabla_clara', 1]], maderas: MADERA, chimeneas: 0 }),
]
const IGLESIA = 13, TORRE = 14, MARQUESINA = 16, TERMAL = 5, ANEXO = 12

/** Tejado: alero, pendiente y aristas de las que sube. */
interface Plano { nx: number; nz: number; d: number; s: number; base: number }

export interface Cuerpo {
  /** Contorno en metros dentro de la pieza, con el interior a la izquierda en (x, z). */
  x: number[]; z: number[]; aristas: number[]; suelo: number[]
  y: number; alero: number; bajo: number
  estilo: number; cubierta: number; pendiente: number; primero: boolean; aran: boolean; tienda: boolean; moderno: boolean
  semilla: number; centro: number; tono: RGB; calle: number
}

export function leerEdificios(t: Tables): Cuerpo[] {
  const num = t['edif/n']
  if (!num) return []
  const v = t['edif/v'], e = t['edif/e'], s = t['edif/s'], y = t['edif/y'], d = t['edif/d']
  const out: Cuerpo[] = []
  for (let k = 0, at = 0; k < num.length; k++) {
    const n = num[k], q = k * 10, x: number[] = [], z: number[] = [], a: number[] = [], g: number[] = []
    for (let i = at; i < at + n; i++) { x.push(v[i * 2] / 50); z.push(v[i * 2 + 1] / 50); a.push(e[i]); g.push(s[i] / 10) }
    at += n
    out.push({
      x, z, aristas: a, suelo: g, y: y[k * 3] / 100, alero: y[k * 3 + 1] / 100, bajo: y[k * 3 + 2] / 100,
      estilo: d[q], cubierta: d[q + 1], pendiente: d[q + 2] / 40, primero: !!(d[q + 3] & 1), aran: !!(d[q + 3] & 2), tienda: !!(d[q + 3] & 4), moderno: !!(d[q + 3] & 8),
      semilla: d[q + 4], centro: d[q + 5] / 255, tono: [d[q + 6], d[q + 7], d[q + 8]], calle: d[q + 9],
    })
  }
  return out
}

// --- choques -------------------------------------------------------------------------------------

/** Caja vertical orientada: `x`, `z` en la pieza y `y` en la base; `ancho` va a lo largo de `rumbo` y `fondo` de través. */
export interface Caja { x: number; z: number; y: number; alto: number; ancho: number; fondo: number; rumbo: number }

/** Cajas para la física. Un cuerpo casi rectangular es una caja; los demás, un muro de 40 cm por arista. */
export function choquesEdificios(t: Tables): Caja[] {
  const out: Caja[] = []
  for (const c of leerEdificios(t)) {
    if (c.estilo === MARQUESINA) continue
    const n = c.x.length, y = c.y + c.bajo, alto = c.alero - c.bajo
    let best = 0, L2 = 0, area = 0
    for (let i = 0; i < n; i++) {
      const j = (i + 1) % n, l = (c.x[j] - c.x[i]) ** 2 + (c.z[j] - c.z[i]) ** 2
      area += (c.x[i] * c.z[j] - c.x[j] * c.z[i]) / 2
      if (l > L2) { L2 = l; best = i }
    }
    const j = (best + 1) % n, ux = (c.x[j] - c.x[best]) / Math.sqrt(L2), uz = (c.z[j] - c.z[best]) / Math.sqrt(L2)
    const a = c.x.map((x, i) => x * ux + c.z[i] * uz), b = c.x.map((x, i) => -x * uz + c.z[i] * ux)
    const a0 = Math.min(...a), a1 = Math.max(...a), b0 = Math.min(...b), b1 = Math.max(...b)
    if (area > 0.985 * (a1 - a0) * (b1 - b0)) {
      const p = (a0 + a1) / 2, q = (b0 + b1) / 2
      out.push({ x: p * ux - q * uz, z: p * uz + q * ux, y, alto, ancho: a1 - a0, fondo: b1 - b0, rumbo: Math.atan2(-uz, ux) })
      continue
    }
    for (let i = 0; i < n; i++) {
      if ((c.aristas[i] >> 2 & 3) === INTERIOR) continue
      const k = (i + 1) % n, dx = c.x[k] - c.x[i], dz = c.z[k] - c.z[i], l = Math.hypot(dx, dz)
      if (l < 0.3) continue
      // El interior queda a la izquierda de la arista: (-dz, dx).
      out.push({ x: (c.x[i] + c.x[k]) / 2 - dz / l * 0.2, z: (c.z[i] + c.z[k]) / 2 + dx / l * 0.2, y, alto, ancho: l, fondo: 0.4, rumbo: Math.atan2(-dz, dx) })
    }
  }
  return out
}

// --- malla ---------------------------------------------------------------------------------------

export interface MallaEdificios {
  posicion: Float32Array; normal: Int8Array; uv: Float32Array; datos: Uint8Array; indices: Uint32Array
  /** Centro y radio. */
  esfera: [number, number, number, number]
  edificios: number; triangulos: number
}
/** Octetos por vértice en `datos`: seis grupos de cuatro (`aCapa`, `aVano`, `aRitmo`, `aRitmo2`, `aTinte`, `aTinte2`). */
export const OCTETOS = 24

/** Lo que comparten los vértices de una cara. */
interface Cara {
  capa: number; banderas: number; semilla: number; zocalo: number
  baja: number; piso: number; otra: number; puerta: number
  ancho: number; alto: number; vanos: number; plantas: number
  fila0: number; puertas: number; hastial: number; alero: number
  tono: RGB; densidad: number; madera: RGB; altoZocalo: number
}

class Malla {
  p = new Float32Array(3 * 4096); n = new Int8Array(4 * 4096); u = new Float32Array(2 * 4096); d = new Uint8Array(OCTETOS * 4096)
  i = new Uint32Array(3 * 4096)
  nv = 0; ni = 0
  private nx = 0; private ny = 0; private nz = 0; private q = new Uint8Array(OCTETOS)

  cara(c: Cara, nx: number, ny: number, nz: number) {
    const l = Math.hypot(nx, ny, nz) || 1
    this.nx = Math.round(nx / l * 127); this.ny = Math.round(ny / l * 127); this.nz = Math.round(nz / l * 127)
    const b = (v: number) => Math.max(0, Math.min(255, Math.round(v)))
    this.q.set([
      c.capa, c.banderas, c.semilla, c.zocalo, c.baja, c.piso, c.otra, c.puerta, b(c.ancho * 40), b(c.alto * 40), b(c.vanos), b(c.plantas),
      b(c.fila0 + 128), c.puertas, b(c.hastial * 10), b(c.alero * 4), c.tono[0], c.tono[1], c.tono[2], b(c.densidad * 255), c.madera[0], c.madera[1], c.madera[2], b(c.altoZocalo * 100),
    ])
  }

  v(x: number, y: number, z: number, u: number, w: number): number {
    const k = this.nv++
    if (k * 3 >= this.p.length) {
      const grow = <T extends Float32Array | Int8Array | Uint8Array>(a: T) => { const b = new (a.constructor as new (n: number) => T)(a.length * 2); b.set(a); return b }
      this.p = grow(this.p); this.n = grow(this.n); this.u = grow(this.u); this.d = grow(this.d)
    }
    this.p[k * 3] = x; this.p[k * 3 + 1] = y; this.p[k * 3 + 2] = z
    this.n[k * 4] = this.nx; this.n[k * 4 + 1] = this.ny; this.n[k * 4 + 2] = this.nz
    this.u[k * 2] = u; this.u[k * 2 + 1] = w
    this.d.set(this.q, k * OCTETOS)
    return k
  }

  t(a: number, b: number, c: number) {
    if (this.ni + 3 > this.i.length) { const q = new Uint32Array(this.i.length * 2); q.set(this.i); this.i = q }
    this.i[this.ni++] = a; this.i[this.ni++] = b; this.i[this.ni++] = c
  }

  /** Cuatro puntos en orden contrario a las agujas vistos desde fuera: abajo izquierda, abajo derecha, arriba derecha, arriba izquierda. */
  cuad(a: number[], b: number[], c: number[], d: number[], u0 = 0, v0 = 0, u1 = 1, v1 = 1) {
    const i = this.v(a[0], a[1], a[2], u0, v0), j = this.v(b[0], b[1], b[2], u1, v0), k = this.v(c[0], c[1], c[2], u1, v1), l = this.v(d[0], d[1], d[2], u0, v1)
    this.t(i, j, k); this.t(i, k, l)
  }
}

const TAPA: Cara = {
  capa: 0, banderas: 0, semilla: 0, zocalo: NADA, baja: NADA, piso: NADA, otra: NADA, puerta: NADA, ancho: 1, alto: 1, vanos: 0, plantas: 0,
  fila0: 0, puertas: 255, hastial: 0, alero: 60, tono: [255, 255, 255], densidad: 1, madera: [255, 255, 255], altoZocalo: 0,
}

function azar(semilla: number) {
  let a = (semilla * 2654435761) >>> 0
  return () => {
    a = (a + 0x6d2b79f5) >>> 0
    let t = Math.imul(a ^ (a >>> 15), 1 | a)
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296
  }
}
function elige<T>(r: number, p: Peso<T>): T {
  let s = 0
  for (const [, w] of p) s += w
  r *= s
  for (const [v, w] of p) { r -= w; if (r < 0) return v }
  return p[p.length - 1][0]
}

type P2 = [number, number]

function corta(poly: P2[], f: (p: P2) => number): P2[] {
  const out: P2[] = []
  for (let i = 0; i < poly.length; i++) {
    const a = poly[i], b = poly[(i + 1) % poly.length], fa = f(a), fb = f(b)
    if (fa >= -1e-6) out.push(a)
    if ((fa > 1e-6 && fb < -1e-6) || (fa < -1e-6 && fb > 1e-6)) { const t = fa / (fa - fb); out.push([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t]) }
  }
  return out
}

/** Triángulos de un polígono simple de área positiva en (x, z). */
function orejas(p: P2[]): [number, number, number][] {
  const idx = p.map((_, i) => i), out: [number, number, number][] = []
  const cr = (a: P2, b: P2, c: P2) => (b[0] - a[0]) * (c[1] - a[1]) - (b[1] - a[1]) * (c[0] - a[0])
  let guard = 0
  while (idx.length > 3 && guard++ < 400) {
    let best = -1, flat = -1
    for (let i = 0; i < idx.length; i++) {
      const a = p[idx[(i + idx.length - 1) % idx.length]], b = p[idx[i]], c = p[idx[(i + 1) % idx.length]], s = cr(a, b, c)
      if (Math.abs(s) < 1e-5) { flat = i; break }
      if (s < 0) continue
      if (idx.some((k) => { const q = p[k]; return q !== a && q !== b && q !== c && cr(a, b, q) > 1e-7 && cr(b, c, q) > 1e-7 && cr(c, a, q) > 1e-7 })) continue
      best = i; break
    }
    if (flat >= 0) { idx.splice(flat, 1); continue }
    if (best < 0) break
    const m = idx.length
    out.push([idx[(best + m - 1) % m], idx[best], idx[(best + 1) % m]])
    idx.splice(best, 1)
  }
  if (idx.length === 3) out.push([idx[0], idx[1], idx[2]])
  return out
}

const GROSOR = 0.13

function cuerpo(m: Malla, c: Cuerpo, detalle: boolean) {
  const n = c.x.length, est = ESTILOS[c.estilo] ?? ESTILOS[3]
  const casa = azar(c.semilla + 1), propio = azar(c.semilla * 31 + Math.round(c.x[0] * 7) + 5)
  const r1 = casa(), r2 = casa(), r3 = casa(), r4 = casa(), r5 = casa(), r6 = casa(), r7 = casa(), r8 = casa()
  // Aristas: dirección, largo y normal hacia fuera.
  const ux: number[] = [], uz: number[] = [], L_: number[] = []
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, dx = c.x[j] - c.x[i], dz = c.z[j] - c.z[i], l = Math.max(Math.hypot(dx, dz), 1e-4)
    ux.push(dx / l); uz.push(dz / l); L_.push(l)
  }
  const pared = c.aristas.map((a) => a >> 2 & 3), tipo = c.aristas.map((a) => a & 3)
  const y0 = c.y, yAlero = c.y + c.alero

  const planos: Plano[] = []
  for (let i = 0; i < n; i++) if (tipo[i]) {
    const nx = -uz[i], nz = ux[i]
    planos.push({ nx, nz, d: -(c.x[i] * nx + c.z[i] * nz), s: c.pendiente, base: tipo[i] === FALDON ? 1.5 : 0 })
  }
  const altura = (p: P2) => {
    let h = Infinity
    for (const q of planos) h = Math.min(h, q.base + q.s * (p[0] * q.nx + p[1] * q.nz + q.d))
    return planos.length ? h : 0
  }
  /** Perfil del tejado de `a` a `b`: puntos (t, altura) con sus quiebros. */
  const perfil = (a: P2, b: P2): [number, number][] => {
    const f = planos.map((q) => [q.base + q.s * (a[0] * q.nx + a[1] * q.nz + q.d), q.s * ((b[0] - a[0]) * q.nx + (b[1] - a[1]) * q.nz)])
    const ts = [0, 1]
    for (let i = 0; i < f.length; i++) for (let j = i + 1; j < f.length; j++) {
      const k = f[i][1] - f[j][1]
      if (Math.abs(k) < 1e-6) continue
      const t = (f[j][0] - f[i][0]) / k
      if (t > 1e-3 && t < 1 - 1e-3 && f.every((g) => g[0] + g[1] * t >= f[i][0] + f[i][1] * t - 1e-4)) ts.push(t)
    }
    return ts.sort((p, q) => p - q).filter((t, i, v) => !i || t - v[i - 1] > 1e-3).map((t) => [t, altura([a[0] + (b[0] - a[0]) * t, a[1] + (b[1] - a[1]) * t])])
  }

  // --- paredes
  const marquesina = c.estilo === MARQUESINA, torre = c.estilo === TORRE, iglesia = c.estilo === IGLESIA
  let capa = L[elige(r1, est.pared)]
  if (c.aran && (iglesia || torre)) capa = torre || r1 < 0.85 ? L.piedra_clara : L.enlucido_viejo
  const pintada = capa === L.enlucido || capa === L.enlucido_viejo || capa === L.chapa
  let tono: RGB = pintada ? est.tonos[Math.floor(r2 * est.tonos.length)] : BLANCO[Math.floor(r2 * BLANCO.length)]
  const luz = 0.94 + 0.1 * r3
  tono = tono.map((v) => Math.min(255, Math.round(v * luz))) as RGB
  const madera = est.maderas[Math.floor(r4 * est.maderas.length)]
  const comercio = c.tienda && !iglesia && !torre && c.estilo !== ANEXO
  const zoc = elige(r5, est.zocalo)
  const plantas = Math.max(1, Math.round(c.alero / (c.estilo === 10 ? 4.5 : 2.85)))
  const alto = iglesia || torre ? 2.7 : Math.max(2.1, Math.min(6.2, c.alero / plantas))
  // En iglesias y torres las ventanas cuelgan del alero.
  const v0 = iglesia ? c.alero - 3.0 : torre ? c.alero - (c.alero > 11 ? 5.7 : 2.9) : 0
  const nf = iglesia ? 1 : torre ? (c.alero > 11 ? 2 : 1) : plantas
  const piso = elige(r6, est.piso), baja = elige(r7, est.baja)
  const conBalcon = detalle && est.balcon && plantas >= 2 && r8 < est.balcon[0] * (c.estilo === 3 ? 0.4 + c.centro : 1)
  const bloque = c.estilo === 2 || c.estilo === 6

  if (!marquesina) for (let i = 0; i < n; i++) {
    const w = pared[i]
    if (w === INTERIOR || L_[i] < 0.05) continue
    const j = (i + 1) % n, l = L_[i], calle = (c.aristas[i] & 16) !== 0 || w === PRINCIPAL
    const g1 = Math.max(c.suelo[i], c.suelo[j]), g0 = Math.min(c.suelo[i], c.suelo[j])
    const huecos = w !== MEDIANERA && l > 1.7 && c.alero > 1.95
    const vanos = huecos ? Math.max(1, Math.min(60, Math.round((l - 0.3) / (comercio && w === PRINCIPAL ? 2.9 : est.vano)))) : 0
    // Fila de la planta que asoma del terreno en esta pared.
    let fila0 = iglesia || torre ? 0 : Math.ceil((g1 - 1.1) / alto)
    if (fila0 < 0) fila0 = Math.ceil((g1 - 0.3) / alto)
    fila0 = Math.max(Math.min(fila0, nf), -3)
    let puerta = NADA, puertas = 255
    if (w === PRINCIPAL && vanos && fila0 <= 0 && c.primero) {
      const q = elige(propio(), est.puerta)
      if (comercio) {
        puerta = L.escaparate_puerta
        puertas = Math.floor(propio() * Math.min(vanos, 15)) | 0xf0
      } else if (q) {
        puerta = L[q]
        const a = Math.floor(propio() * Math.min(vanos, 15))
        let b = 15
        if (vanos > 1 && propio() < est.cochera) { b = propio() < 0.5 ? 0 : Math.min(vanos, 15) - 1; if (b === a) b = b ? b - 1 : 1 }
        puertas = a | b << 4
      }
    }
    const hastial = !tipo[i] && planos.length ? Math.max(...perfil([c.x[j], c.z[j]], [c.x[i], c.z[i]]).map((q) => q[1])) : 0
    const cara: Cara = {
      capa, semilla: (c.semilla + i * 37) & 255, zocalo: zoc && !(w === MEDIANERA) ? L[zoc] : NADA, altoZocalo: zoc ? (c.aran ? (plantas > 1 && r3 > 0.45 ? Math.min(2.5, alto - 0.05) : 1) : 0.55 + r3 * 0.5) : 0,
      banderas: (w === MEDIANERA ? est.banderas & HASTIAL_MADERA : est.banderas) | (conBalcon && calle && huecos ? (bloque ? BALCON_TODOS : BALCON_IMPAR) : 0),
      baja: comercio && w === PRINCIPAL ? L.escaparate : baja ? L[baja] : NADA, piso: piso ? L[piso] : NADA,
      otra: conBalcon && calle && est.balcon ? L[est.balcon[2]] : est.otra ? L[est.otra] : NADA, puerta,
      ancho: vanos ? l / vanos : 2.6, alto, vanos: huecos ? vanos : 0, plantas: nf, fila0, puertas, hastial: iglesia || torre ? 0 : hastial, alero: c.alero - v0,
      tono, densidad: torre ? 1 : calle ? est.densidad[0] : est.densidad[1], madera,
    }
    if (c.estilo === TERMAL && !calle) cara.banderas &= ~BANDAS
    if (!pintada) cara.banderas &= ~ESQUINAS
    if (torre && n > 5) cara.banderas &= ~ESQUINAS
    // De izquierda a derecha, vista desde fuera, la pared va de `j` a `i`.
    const nx = uz[i], nz = -ux[i], a: P2 = [c.x[j], c.z[j]], b: P2 = [c.x[i], c.z[i]]
    m.cara(cara, nx, 0, nz)
    const yb = y0 + Math.min(c.bajo, g0 - 0.5)
    const A = m.v(a[0], yb, a[1], 0, yb - y0 - v0), B = m.v(b[0], yb, b[1], l, yb - y0 - v0)
    let last = B
    const pf = perfil(a, b)
    for (let k = pf.length - 1; k >= 0; k--) {
      const [t, h] = pf[k], y = yAlero + h
      const q = m.v(a[0] + (b[0] - a[0]) * t, y, a[1] + (b[1] - a[1]) * t, l * t, y - y0 - v0)
      m.t(A, last, q)
      last = q
    }
    // Portada de la iglesia, sobre la pared.
    if (iglesia && w === PRINCIPAL && l > 3 && c.alero > 2.8) {
      const q = l / 2 - 1.3, X = (u: number) => a[0] + (b[0] - a[0]) * u / l + nx * 0.03, Z = (u: number) => a[1] + (b[1] - a[1]) * u / l + nz * 0.03
      m.cara({ ...TAPA, capa, tono, baja: L.portada, piso: L.portada, ancho: 2.6, alto: 2.7, vanos: 1, plantas: 1 }, nx, 0, nz)
      m.cuad([X(q), y0, Z(q)], [X(q + 2.6), y0, Z(q + 2.6)], [X(q + 2.6), y0 + 2.65, Z(q + 2.6)], [X(q), y0 + 2.65, Z(q)], 0, 0, 2.6, 2.65)
    }
    if (detalle && c.calle < 60 && huecos && calle) deCalle(m, c, a, b, l, cara, nx, nz, tipo[i] === ALERO, comercio && w === PRINCIPAL, est, propio)
    if (conBalcon && est.balcon && calle && huecos && l > 2.4 && g1 < 1.2) balcones(m, c, a, b, l, vanos, alto, nf, nx, nz, est.balcon[1], bloque, tono, propio)
  }

  // --- tejado
  const techo = [L.pizarra, c.aran ? L.teja_curva : r5 < 0.45 ? L.teja_curva : L.teja_plana, L.chapa_cubierta, L.grava][c.cubierta] ?? L.pizarra
  const cubierta: Cara = { ...TAPA, capa: techo, tono: c.tono, banderas: TONO_DOBLE, semilla: c.semilla }
  const plano = !planos.length, volado: number[] = []
  const metros = c.estilo === ANEXO && c.cubierta !== 0 ? 0.15 : est.alero
  for (let i = 0; i < n; i++) volado.push(pared[i] === INTERIOR || pared[i] === MEDIANERA ? 0 : plano ? 0.02 : tipo[i] ? metros : est.hastial)
  if (marquesina) volado.fill(0.1)
  // Contorno desplazado: cruce de las rectas vecinas.
  const ox: number[] = [], oz: number[] = []
  for (let i = 0; i < n; i++) {
    const h = (i + n - 1) % n, a = volado[h], b = volado[i]
    const n1x = uz[h], n1z = -ux[h], n2x = uz[i], n2z = -ux[i], det = n1x * n2z - n1z * n2x
    let dx: number, dz: number
    if (Math.abs(det) < 0.25) { const q = Math.max(a, b); dx = (n1x + n2x) / 2 * q; dz = (n1z + n2z) / 2 * q } else { dx = (a * n2z - b * n1z) / det; dz = (b * n1x - a * n2x) / det }
    const l = Math.hypot(dx, dz), lim = 2.2 * Math.max(a, b)
    if (l > lim && l > 0) { dx *= lim / l; dz *= lim / l }
    ox.push(c.x[i] + dx); oz.push(c.z[i] + dz)
  }
  const fuera: P2[] = ox.map((x, i) => [x, oz[i]]), sube = plano && !marquesina ? 0.02 : GROSOR
  m.cara(cubierta, 0, 1, 0)
  if (plano) {
    for (const [a, b, d] of orejas(fuera)) {
      const v = [a, d, b].map((k) => m.v(fuera[k][0], yAlero + sube, fuera[k][1], fuera[k][0], fuera[k][1]))
      m.t(v[0], v[1], v[2])
    }
  } else for (let k = 0; k < planos.length; k++) {
    const q = planos[k]
    let poly = fuera
    for (let j = 0; j < planos.length && poly.length > 2; j++) if (j !== k) {
      const o = planos[j]
      if (o.base === q.base && o.s === q.s && Math.abs(o.nx - q.nx) + Math.abs(o.nz - q.nz) < 1e-3 && Math.abs(o.d - q.d) < 1e-2) { if (j < k) poly = []; continue }
      poly = corta(poly, (p) => o.base - q.base + o.s * (p[0] * o.nx + p[1] * o.nz + o.d) - q.s * (p[0] * q.nx + p[1] * q.nz + q.d))
    }
    if (poly.length < 3) continue
    const s = Math.hypot(1, q.s)
    m.cara(cubierta, -q.nx * q.s, 1, -q.nz * q.s)
    const ids = poly.map((p) => { const d = p[0] * q.nx + p[1] * q.nz + q.d; return m.v(p[0], yAlero + q.base + q.s * d + sube, p[1], -(p[0] * q.nz - p[1] * q.nx), d * s) })
    for (const [a, b, d] of orejas(poly)) m.t(ids[a], ids[d], ids[b])
  }
  // Canto del tejado y cara de abajo del alero.
  if (!plano || marquesina) for (let i = 0; i < n; i++) {
    if (pared[i] === INTERIOR && !marquesina) continue
    const j = (i + 1) % n, a = fuera[j], b = fuera[i], pf = perfil(a, b), nx = uz[i], nz = -ux[i]
    m.cara({ ...TAPA, capa: tipo[i] || c.cubierta ? L.tabla_oscura : L.pizarra, tono: [225, 215, 205] }, nx, 0, nz)
    const P = (t: number, h: number): number[] => [a[0] + (b[0] - a[0]) * t, yAlero + h, a[1] + (b[1] - a[1]) * t]
    for (let k = 0; k < pf.length - 1; k++) {
      const [t0, h0] = pf[k], [t1, h1] = pf[k + 1]
      m.cuad(P(t0, h0 - 0.06), P(t1, h1 - 0.06), P(t1, h1 + sube), P(t0, h0 + sube), 0, 0, L_[i] * (t1 - t0), 0.2)
    }
    if (!detalle || volado[i] < 0.12 || marquesina) continue
    const wa: P2 = [c.x[j], c.z[j]], wb: P2 = [c.x[i], c.z[i]], pw = perfil(wa, wb)
    m.cara({ ...TAPA, capa: c.aran ? L.tabla_oscura : L.tabla_gris, tono: [200, 190, 180] }, nx * 0.2, -1, nz * 0.2)
    const same = pw.length === pf.length, m2 = same ? pf.length - 1 : 1
    for (let k = 0; k < m2; k++) {
      const o0 = same ? pf[k] : pf[0], o1 = same ? pf[k + 1] : pf[pf.length - 1], w0 = same ? pw[k] : pw[0], w1 = same ? pw[k + 1] : pw[pw.length - 1]
      const W = (t: number, h: number): number[] => [wa[0] + (wb[0] - wa[0]) * t, yAlero + h, wa[1] + (wb[1] - wa[1]) * t]
      m.cuad(W(w0[0], w0[1]), W(w1[0], w1[1]), P(o1[0], o1[1] - 0.05), P(o0[0], o0[1] - 0.05), 0, 0, L_[i], volado[i])
    }
  }
  if (marquesina) {
    m.cara({ ...TAPA, capa: L.hormigon }, 0, -1, 0)
    for (const [a, b, d] of orejas(fuera)) m.t(...[a, b, d].map((k) => m.v(fuera[k][0], yAlero + altura(fuera[k]) - 0.06, fuera[k][1], fuera[k][0], fuera[k][1])) as [number, number, number])
    for (let i = 0; i < n; i++) if (L_[i] > 1) caja(m, c.x[i] * 0.97 + c.x[(i + 2) % n] * 0.03, c.z[i] * 0.97 + c.z[(i + 2) % n] * 0.03, 1, 0, 0.09, 0.09, y0 + c.bajo, yAlero + altura([c.x[i], c.z[i]]), { ...TAPA, capa: L.hormigon })
    return
  }
  if (torre && c.pendiente > 0.8) {
    // Remate de hierro del chapitel.
    const cx = c.x.reduce((a, b) => a + b, 0) / n, cz = c.z.reduce((a, b) => a + b, 0) / n, top = yAlero + altura([cx, cz])
    caja(m, cx, cz, 1, 0, 0.04, 0.04, top, top + 1.5, { ...TAPA, capa: L.tabla_oscura, tono: [70, 70, 70] })
    caja(m, cx, cz, 1, 0, 0.35, 0.04, top + 0.95, top + 1.03, { ...TAPA, capa: L.tabla_oscura, tono: [70, 70, 70] })
  }
  if (!detalle || plano || iglesia || torre) return

  // --- buhardillas
  if (c.pendiente > 0.42 && r1 * 0.999 < est.buhardillas && plantas >= 1) for (let i = 0; i < n; i++) {
    const l = L_[i]
    if (tipo[i] !== ALERO || pared[i] === INTERIOR || pared[i] === MEDIANERA || l < 4 || (!(c.aristas[i] & 16) && pared[i] !== PRINCIPAL && r2 < 0.5)) continue
    const k = Math.max(1, Math.min(8, Math.floor(l / (3.6 + 2.5 * r6))))
    for (let q = 0; q < k; q++) buhardilla(m, c, c.x[i] + ux[i] * l * (q + 0.5) / k, c.z[i] + uz[i] * l * (q + 0.5) / k, uz[i], -ux[i], yAlero, cubierta, altura, tono, r7 < 0.5)
  }
  // --- chimeneas
  const cuantas = c.primero && c.alero > 3 ? Math.floor(est.chimeneas + propio() * 0.9) : 0
  for (let k = 0; k < cuantas; k++) {
    const i = Math.floor(propio() * n), a = 0.25 + 0.5 * propio(), b = 0.35 + 0.3 * propio()
    const mx = c.x.reduce((p, q) => p + q, 0) / n, mz = c.z.reduce((p, q) => p + q, 0) / n
    const ex = c.x[i] + (c.x[(i + 1) % n] - c.x[i]) * a, ez = c.z[i] + (c.z[(i + 1) % n] - c.z[i]) * a
    const x = ex + (mx - ex) * (0.3 + b), z = ez + (mz - ez) * (0.3 + b), h = altura([x, z])
    if (h < 0.4 || h > 9) continue
    const top = yAlero + h + 0.95, ladrillo = !c.aran && propio() < 0.45, ancho = 0.28 + 0.14 * propio()
    caja(m, x, z, ux[0], uz[0], ancho + 0.1, 0.27, yAlero + h - 0.6, top, { ...TAPA, capa: ladrillo ? L.ladrillo : c.aran ? L.piedra_oscura : L.enlucido_viejo, tono: ladrillo || c.aran ? [255, 255, 255] : tono })
    caja(m, x, z, ux[0], uz[0], ancho + 0.18, 0.35, top + (c.aran ? 0.16 : 0), top + (c.aran ? 0.22 : 0.08), { ...TAPA, capa: c.aran ? L.pizarra : L.hormigon })
    if (c.aran) caja(m, x, z, ux[0], uz[0], ancho * 0.7, 0.15, top, top + 0.17, { ...TAPA, capa: L.hormigon, tono: [90, 86, 80] })
  }
}

/** Caja vertical sin fondo: `ux`, `uz` dan la dirección de `a` (medio largo); `b` es el medio fondo. */
function caja(m: Malla, x: number, z: number, ux: number, uz: number, a: number, b: number, y0: number, y1: number, cara: Cara) {
  const P = (s: number, t: number, y: number): number[] => [x + ux * a * s - uz * b * t, y, z + uz * a * s + ux * b * t]
  const lado = (s0: number, t0: number, s1: number, t1: number, nx: number, nz: number, w: number) => {
    m.cara(cara, nx, 0, nz)
    m.cuad(P(s0, t0, y0), P(s1, t1, y0), P(s1, t1, y1), P(s0, t0, y1), 0, y0, w, y1)
  }
  lado(-1, 1, 1, 1, -uz, ux, 2 * a); lado(1, -1, -1, -1, uz, -ux, 2 * a)
  lado(1, 1, 1, -1, ux, uz, 2 * b); lado(-1, -1, -1, 1, -ux, -uz, 2 * b)
  m.cara(cara, 0, 1, 0)
  m.cuad(P(-1, 1, y1), P(1, 1, y1), P(1, -1, y1), P(-1, -1, y1), 0, 0, 2 * a, 2 * b)
}

function buhardilla(m: Malla, c: Cuerpo, ex: number, ez: number, nx: number, nz: number, yAlero: number, cubierta: Cara, altura: (p: P2) => number, tono: RGB, tablas: boolean) {
  const s = c.pendiente, d0 = 0.55, w = 0.62, h = 1.15, pico = 0.5
  // `d` metros hacia dentro desde el alero, `t` a la derecha vista desde la calle.
  const tx = nz, tz = -nx
  const at = (d: number, t: number): P2 => [ex - nx * d + tx * t, ez - nz * d + tz * t]
  const back = d0 + (h + pico) / s
  for (const t of [-w - 0.1, w + 0.1]) if (Math.abs(altura(at(d0 + h / s, t)) - s * (d0 + h / s)) > 0.05) return
  if (Math.abs(altura(at(back, 0)) - s * back) > 0.05) return
  const P = (d: number, t: number, y: number): number[] => { const q = at(d, t); return [q[0], yAlero + y, q[1]] }
  const b = s * d0 + 0.05, e = b + h
  m.cara({
    ...TAPA, capa: tablas ? L.tabla_oscura : c.aran ? L.tabla_clara : L.enlucido, tono: tablas || c.aran ? [255, 255, 255] : tono, baja: L.ventanuco, piso: L.ventanuco, ancho: 2 * w, alto: 2.6, vanos: 1, plantas: 1, alero: 30,
  }, nx, 0, nz)
  const f = [P(d0, -w, b), P(d0, w, b), P(d0, w, e), P(d0, 0, e + pico), P(d0, -w, e)].map((p, i) => m.v(p[0], p[1], p[2], [0, 2 * w, 2 * w, w, 0][i], 0.82 + [0, 0, h, h + pico, h][i]))
  m.t(f[0], f[1], f[2]); m.t(f[0], f[2], f[4]); m.t(f[4], f[2], f[3])
  for (const q of [-1, 1]) {
    m.cara(cubierta, tx * q, 0, tz * q)
    const a = P(d0, w * q, b), k = P(d0, w * q, e), r = P(d0 + h / s, w * q, e)
    const v = [a, k, r].map((p, i) => m.v(p[0], p[1], p[2], [0, 0, h / s][i], [0, h, h][i]))
    if (q > 0) m.t(v[0], v[2], v[1]); else m.t(v[0], v[1], v[2])
    // Agua: vuela 12 cm por delante y por el lado.
    const o = w + 0.12, oy = e - 0.12 * pico / w, dl = d0 + (oy - b) / s
    m.cara(cubierta, tx * q * pico, w, tz * q * pico)
    const A = P(d0 - 0.15, o * q, oy + 0.06), B = P(d0 - 0.15, 0, e + pico + 0.06), C = P(back, 0, e + pico + 0.06), D = P(dl, o * q, oy + 0.06)
    const l = Math.hypot(o, pico)
    if (q > 0) m.cuad(A, D, C, B, 0, 0, back - d0, l); else m.cuad(D, A, B, C, 0, 0, back - d0, l)
  }
}

const TOLDOS: RGB[] = [[150, 44, 40], [60, 92, 70], [196, 182, 150], [52, 72, 104], [176, 120, 52], [120, 116, 108]]

/** Lo que solo se ve de cerca: canalón y bajante, canecillos, toldo y peldaño. */
function deCalle(m: Malla, c: Cuerpo, a: P2, b: P2, l: number, cara: Cara, nx: number, nz: number, alero: boolean, tienda: boolean, est: Estilo, r: () => number) {
  const P = (u: number, d: number, y: number): number[] => [a[0] + (b[0] - a[0]) * u / l + nx * d, c.y + y, a[1] + (b[1] - a[1]) * u / l + nz * d]
  const sx = (b[0] - a[0]) / l, sz = (b[1] - a[1]) / l, vuelo = est.alero, baja = c.pendiente * vuelo
  if (alero && c.alero > 2.4) {
    const zinc: Cara = { ...TAPA, capa: L.hormigon, tono: c.aran ? [122, 92, 74] : [190, 196, 200] }, y = c.alero - baja
    m.cara(zinc, nx, 0, nz); m.cuad(P(0, vuelo + 0.11, y - 0.08), P(l, vuelo + 0.11, y - 0.08), P(l, vuelo + 0.11, y + 0.05), P(0, vuelo + 0.11, y + 0.05), 0, 0, l, 0.13)
    m.cara(zinc, 0, -1, 0); m.cuad(P(0, vuelo, y - 0.08), P(l, vuelo, y - 0.08), P(l, vuelo + 0.11, y - 0.08), P(0, vuelo + 0.11, y - 0.08), 0, 0, l, 0.11)
    // Bajante: del canalón a la pared y por ella hasta el suelo.
    const u = r() < 0.5 ? 0.16 : l - 0.16, q = P(u, 0.07, 0), top = c.y + c.alero - baja - 0.35
    caja(m, q[0], q[2], sx, sz, 0.045, 0.045, c.y + Math.min(0, c.bajo), top, zinc)
    m.cara(zinc, nx, 0.6, nz)
    m.cuad(P(u - 0.045, 0.115, top - c.y), P(u + 0.045, 0.115, top - c.y), P(u + 0.045, vuelo + 0.1, y - 0.06), P(u - 0.045, vuelo + 0.1, y - 0.06), 0, 0, 0.09, 0.5)
    if (c.aran && vuelo > 0.3 && c.calle < 30) {
      // Canecillos de madera bajo el alero.
      const viga: Cara = { ...TAPA, capa: L.tabla_oscura, tono: [225, 205, 190] }, n = Math.min(40, Math.floor(l / 0.75))
      for (let k = 0; k < n; k++) {
        const t = l * (k + 0.5) / n, w = 0.055, y0 = c.alero - 0.17, y1 = c.alero - c.pendiente * (vuelo - 0.06) - 0.17
        m.cara(viga, nx, -0.6, nz); m.cuad(P(t - w, 0, y0), P(t + w, 0, y0), P(t + w, vuelo - 0.06, y1), P(t - w, vuelo - 0.06, y1), 0, 0, 0.11, vuelo)
        m.cara(viga, sx, 0, sz); m.cuad(P(t + w, vuelo - 0.06, y1), P(t + w, 0, y0), P(t + w, 0, y0 + 0.15), P(t + w, vuelo - 0.06, y1 + 0.15), 0, 0, vuelo, 0.15)
        m.cara(viga, -sx, 0, -sz); m.cuad(P(t - w, 0, y0), P(t - w, vuelo - 0.06, y1), P(t - w, vuelo - 0.06, y1 + 0.15), P(t - w, 0, y0 + 0.15), 0, 0, vuelo, 0.15)
      }
    }
  }
  if (tienda && cara.fila0 === 0 && cara.alto > 2.45 && r() < 0.5) {
    const tela: Cara = { ...TAPA, capa: L.enlucido, tono: TOLDOS[Math.floor(r() * TOLDOS.length)] }, d = 1.15, y1 = 2.62, y0 = 2.22
    const u0 = 0.15, u1 = l - 0.15
    m.cara(tela, nx * 0.35, 1, nz * 0.35); m.cuad(P(u0, d, y0), P(u1, d, y0), P(u1, 0.02, y1), P(u0, 0.02, y1), 0, 0, u1 - u0, d)
    m.cara(tela, -nx * 0.35, -1, -nz * 0.35); m.cuad(P(u0, 0.02, y1), P(u1, 0.02, y1), P(u1, d, y0), P(u0, d, y0), 0, 0, u1 - u0, d)
    m.cara(tela, nx, 0, nz); m.cuad(P(u0, d, y0 - 0.2), P(u1, d, y0 - 0.2), P(u1, d, y0), P(u0, d, y0), 0, 0, u1 - u0, 0.2)
  }
  const puerta = cara.puertas === 255 ? 15 : cara.puertas & 15
  if (puerta < 15 && !tienda && cara.fila0 === 0 && (cara.puerta === L.puerta || cara.puerta === L.puerta_pintada)) {
    const q = P((puerta + 0.5) * cara.ancho, 0.17, 0)
    caja(m, q[0], q[2], sx, sz, 0.72, 0.17, c.y + c.bajo, c.y + 0.05, { ...TAPA, capa: L.silleria })
  }
}

function balcones(m: Malla, c: Cuerpo, a: P2, b: P2, l: number, vanos: number, alto: number, nf: number, nx: number, nz: number, reja: Capa, todos: boolean, tono: RGB, r: () => number) {
  const fondo = reja === 'reja' && !todos ? 0.6 : 1, madera = reja === 'balaustre'
  const P = (u: number, d: number, y: number): number[] => [a[0] + (b[0] - a[0]) * u / l + nx * d, c.y + y, a[1] + (b[1] - a[1]) * u / l + nz * d]
  const w = l / vanos, corrido = todos || madera || r() < 0.3
  const tramos: [number, number][] = []
  if (corrido) tramos.push([Math.min(0.15, l * 0.05), l - Math.min(0.15, l * 0.05)])
  else for (let k = 0; k < Math.min(vanos, 6); k++) tramos.push([w * (k + 0.5) - 1.05, w * (k + 0.5) + 1.05])
  const losa: Cara = { ...TAPA, capa: madera ? L.tabla_oscura : L.enlucido, tono: madera ? [230, 220, 210] : tono }
  const hierro: Cara = { ...TAPA, capa: L[reja], banderas: RECORTE }
  for (let f = 1; f < nf; f += todos ? 1 : 2) {
    const y = f * alto
    for (const [u0, u1] of tramos) {
      const t = 0.16
      m.cara(losa, 0, 1, 0); m.cuad(P(u0, fondo, y), P(u1, fondo, y), P(u1, 0, y), P(u0, 0, y), 0, 0, u1 - u0, fondo)
      m.cara(losa, 0, -1, 0); m.cuad(P(u0, 0, y - t), P(u1, 0, y - t), P(u1, fondo, y - t), P(u0, fondo, y - t), 0, 0, u1 - u0, fondo)
      m.cara(losa, nx, 0, nz); m.cuad(P(u0, fondo, y - t), P(u1, fondo, y - t), P(u1, fondo, y), P(u0, fondo, y), 0, 0, u1 - u0, t)
      const sx = (b[0] - a[0]) / l, sz = (b[1] - a[1]) / l
      m.cara(losa, sx, 0, sz); m.cuad(P(u1, fondo, y - t), P(u1, 0, y - t), P(u1, 0, y), P(u1, fondo, y), 0, 0, fondo, t)
      m.cara(losa, -sx, 0, -sz); m.cuad(P(u0, 0, y - t), P(u0, fondo, y - t), P(u0, fondo, y), P(u0, 0, y), 0, 0, fondo, t)
      // Barandilla por las dos caras: el material es de una sola.
      const e = fondo - 0.05, H = 1.02
      m.cara(hierro, nx, 0, nz)
      m.cuad(P(u0, e, y), P(u1, e, y), P(u1, e, y + H), P(u0, e, y + H), 0, 0, u1 - u0, H); m.cuad(P(u1, e, y), P(u0, e, y), P(u0, e, y + H), P(u1, e, y + H), u1 - u0, 0, 0, H)
      if (c.calle < 60 && r() < 0.55) {
        const g = e + 0.13
        m.cara({ ...hierro, capa: L.flores }, nx, 0, nz)
        m.cuad(P(u0 + 0.1, g, y + 0.72), P(u1 - 0.1, g, y + 0.72), P(u1 - 0.1, g, y + 1.17), P(u0 + 0.1, g, y + 1.17), u0, 0, u1 - 0.2, 0.45)
        m.cara({ ...hierro, capa: L.flores }, 0, 1, 0)
        m.cuad(P(u0 + 0.1, g, y + 1.02), P(u1 - 0.1, g, y + 1.02), P(u1 - 0.1, e - 0.1, y + 1.02), P(u0 + 0.1, e - 0.1, y + 1.02), u0, 0.12, u1 - 0.2, 0.34)
      }
      for (const [u, q] of [[u0 + 0.03, -1], [u1 - 0.03, 1]]) {
        m.cara(hierro, sx * q, 0, sz * q)
        m.cuad(P(u, 0, y), P(u, e, y), P(u, e, y + H), P(u, 0, y + H), 0, 0, e, H); m.cuad(P(u, e, y), P(u, 0, y), P(u, 0, y + H), P(u, e, y + H), e, 0, 0, H)
      }
    }
  }
}

/** Malla de una pieza. Sin `detalle` no lleva balcones, buhardillas, chimeneas ni bajos de alero: la mitad de triángulos, para lejos. */
export function mallaEdificios(t: Tables, detalle = true): MallaEdificios | null {
  const list = leerEdificios(t)
  if (!list.length) return null
  const m = new Malla()
  for (const c of list) cuerpo(m, c, detalle)
  const posicion = m.p.slice(0, m.nv * 3)
  const lo = [Infinity, Infinity, Infinity], hi = [-Infinity, -Infinity, -Infinity]
  for (let i = 0; i < posicion.length; i++) { const k = i % 3, v = posicion[i]; if (v < lo[k]) lo[k] = v; if (v > hi[k]) hi[k] = v }
  return {
    posicion, normal: m.n.slice(0, m.nv * 4), uv: m.u.slice(0, m.nv * 2), datos: m.d.slice(0, m.nv * OCTETOS), indices: m.i.slice(0, m.ni),
    esfera: [(lo[0] + hi[0]) / 2, (lo[1] + hi[1]) / 2, (lo[2] + hi[2]) / 2, Math.hypot(hi[0] - lo[0], hi[1] - lo[1], hi[2] - lo[2]) / 2],
    edificios: list.filter((c) => c.primero).length, triangulos: m.ni / 3,
  }
}
