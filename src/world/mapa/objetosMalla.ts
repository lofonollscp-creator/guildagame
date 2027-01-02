import * as THREE from 'three'

/** De qué es cada cara: va en el cuarto canal del color, de 30 en 30 para que no se confundan al redondear. */
export const MATE = 0, METAL = 30, PIEDRA = 60, MADERA = 90, MADERA_LISA = 120, SETO = 150, TINTE = 180, GRAVA = 210
/** Color que se cambia por la pintura de cada coche. */
export const PINTURA = -1
export type V3 = [number, number, number]
export interface Modelo { pos: Float32Array; nor: Float32Array; col: Uint8Array; pinta: Uint8Array }

/** Malla de caras planas que crece: triángulos sueltos con posición, normal y color. */
export class Malla {
  private pos = new Float32Array(3 * 1024)
  private nor = new Int8Array(4 * 1024)
  private col = new Uint8Array(4 * 1024)
  private pinta: number[] = []
  private n = 0

  get triangulos(): number { return this.n / 3 }

  private sitio(vertices: number) {
    if ((this.n + vertices) * 3 <= this.pos.length) return
    let cap = this.pos.length / 3
    while (cap < this.n + vertices) cap *= 2
    const grow = <T extends Float32Array | Int8Array | Uint8Array>(a: T, b: T) => { b.set(a); return b }
    this.pos = grow(this.pos, new Float32Array(cap * 3))
    this.nor = grow(this.nor, new Int8Array(cap * 4))
    this.col = grow(this.col, new Uint8Array(cap * 4))
  }

  tri(a: V3, b: V3, c: V3, color: number, mat = MATE): void {
    const ux = b[0] - a[0], uy = b[1] - a[1], uz = b[2] - a[2], vx = c[0] - a[0], vy = c[1] - a[1], vz = c[2] - a[2]
    const x = uy * vz - uz * vy, y = uz * vx - ux * vz, z = ux * vy - uy * vx, l = Math.hypot(x, y, z)
    if (l < 1e-9) return
    this.sitio(3)
    for (const p of [a, b, c]) {
      const i = this.n++
      this.pos[i * 3] = p[0]; this.pos[i * 3 + 1] = p[1]; this.pos[i * 3 + 2] = p[2]
      this.nor[i * 4] = (x / l) * 127; this.nor[i * 4 + 1] = (y / l) * 127; this.nor[i * 4 + 2] = (z / l) * 127
      const c0 = color === PINTURA ? 0xffffff : color
      this.col[i * 4] = c0 >> 16; this.col[i * 4 + 1] = (c0 >> 8) & 255; this.col[i * 4 + 2] = c0 & 255; this.col[i * 4 + 3] = mat
      if (color === PINTURA) this.pinta.push(i)
    }
  }
  quad(a: V3, b: V3, c: V3, d: V3, color: number, mat = MATE): void { this.tri(a, b, c, color, mat); this.tri(a, c, d, color, mat) }

  /** Caja de centro (x, y, z) y medidas (largo x, alto, ancho z). `sinBase` quita la cara de abajo. */
  caja(x: number, y: number, z: number, l: number, h: number, w: number, color: number, mat = MATE, yaw = 0, sinBase = false): void {
    const c = Math.cos(yaw), s = Math.sin(yaw)
    const p = (i: number, j: number, k: number): V3 => { const a = (i * l) / 2, b = (k * w) / 2; return [x + a * c + b * s, y + (j * h) / 2, z - a * s + b * c] }
    this.quad(p(-1, 1, -1), p(-1, 1, 1), p(1, 1, 1), p(1, 1, -1), color, mat)
    if (!sinBase) this.quad(p(-1, -1, -1), p(1, -1, -1), p(1, -1, 1), p(-1, -1, 1), color, mat)
    this.quad(p(1, -1, -1), p(1, 1, -1), p(1, 1, 1), p(1, -1, 1), color, mat)
    this.quad(p(-1, -1, 1), p(-1, 1, 1), p(-1, 1, -1), p(-1, -1, -1), color, mat)
    this.quad(p(-1, -1, 1), p(1, -1, 1), p(1, 1, 1), p(-1, 1, 1), color, mat)
    this.quad(p(1, -1, -1), p(-1, -1, -1), p(-1, 1, -1), p(1, 1, -1), color, mat)
  }

  /** Cilindro o cono vertical desde `y`. */
  cilindro(x: number, y: number, z: number, r0: number, r1: number, h: number, lados: number, color: number, mat = MATE, giro = 0, tapa = true): void {
    this.torno(x, y, z, [[r0, 0], [r1, h]], lados, color, mat, giro)
    if (tapa && r1 > 0.01) {
      const at = (i: number): V3 => { const a = giro + (i / lados) * Math.PI * 2; return [x + Math.cos(a) * r1, y + h, z - Math.sin(a) * r1] }
      for (let i = 1; i < lados - 1; i++) this.tri(at(0), at(i), at(i + 1), color, mat)
    }
  }

  /** Superficie de revolución con perfil [radio, altura]. */
  torno(x: number, y: number, z: number, perfil: [number, number][], lados: number, color: number, mat = MATE, giro = 0): void {
    const at = (i: number, [r, h]: [number, number]): V3 => { const a = giro + (i / lados) * Math.PI * 2; return [x + Math.cos(a) * r, y + h, z - Math.sin(a) * r] }
    for (let j = 0; j < perfil.length - 1; j++) for (let i = 0; i < lados; i++) this.quad(at(i, perfil[j]), at(i + 1, perfil[j]), at(i + 1, perfil[j + 1]), at(i, perfil[j + 1]), color, mat)
  }

  /** Barra recta entre dos puntos, de `lados` caras. */
  barra(a: V3, b: V3, grueso: number, color: number, mat = METAL, lados = 4, punta = grueso): void {
    const d = [b[0] - a[0], b[1] - a[1], b[2] - a[2]], l = Math.hypot(...d)
    const e = d.map((v) => v / l), ref = Math.abs(e[1]) > 0.9 ? [1, 0, 0] : [0, 1, 0]
    const u = [e[1] * ref[2] - e[2] * ref[1], e[2] * ref[0] - e[0] * ref[2], e[0] * ref[1] - e[1] * ref[0]], k = Math.hypot(...u)
    for (let i = 0; i < 3; i++) u[i] /= k
    const v = [e[1] * u[2] - e[2] * u[1], e[2] * u[0] - e[0] * u[2], e[0] * u[1] - e[1] * u[0]]
    const at = (p: V3, i: number, r: number): V3 => {
      const t = ((i + 0.5) / lados) * Math.PI * 2, c = Math.cos(t) * r, s = Math.sin(t) * r
      return [p[0] + u[0] * c + v[0] * s, p[1] + u[1] * c + v[1] * s, p[2] + u[2] * c + v[2] * s]
    }
    const r0 = (grueso / 2) * (lados === 4 ? Math.SQRT2 : 1), r1 = (punta / 2) * (lados === 4 ? Math.SQRT2 : 1)
    for (let i = 0; i < lados; i++) this.quad(at(a, i, r0), at(a, i + 1, r0), at(b, i + 1, r1), at(b, i, r1), color, mat)
  }

  /** Polígono del plano (x, y) extruido a lo ancho (z), con las tapas. Convexo. */
  prisma(pts: [number, number][], z0: number, z1: number, color: number, mat = MATE, tapas = true): void {
    const n = pts.length
    for (let i = 0; i < n; i++) {
      const a = pts[i], b = pts[(i + 1) % n]
      this.quad([a[0], a[1], z0], [b[0], b[1], z0], [b[0], b[1], z1], [a[0], a[1], z1], color, mat)
    }
    if (tapas) for (let i = 1; i < n - 1; i++) {
      for (const z of [z0, z1]) this.tri([...pts[0], z], [...pts[i], z], [...pts[i + 1], z], color, mat)
    }
  }

  /** Copia un modelo girado y escalado. */
  modelo(m: Modelo, x: number, y: number, z: number, yaw: number, s: number, pintura: number): void {
    const k = m.pos.length / 3, c = Math.cos(yaw), n = Math.sin(yaw)
    this.sitio(k)
    for (let i = 0; i < k; i++) {
      const o = this.n + i, a = m.pos[i * 3] * s, b = m.pos[i * 3 + 2] * s, u = m.nor[i * 3], v = m.nor[i * 3 + 2]
      this.pos[o * 3] = x + a * c + b * n
      this.pos[o * 3 + 1] = y + m.pos[i * 3 + 1] * s
      this.pos[o * 3 + 2] = z - a * n + b * c
      this.nor[o * 4] = (u * c + v * n) * 127
      this.nor[o * 4 + 1] = m.nor[i * 3 + 1] * 127
      this.nor[o * 4 + 2] = (-u * n + v * c) * 127
    }
    this.col.set(m.col, this.n * 4)
    for (const i of m.pinta.length ? m.pinta.keys() : []) {
      if (!m.pinta[i]) continue
      const o = (this.n + i) * 4
      this.col[o] = pintura >> 16; this.col[o + 1] = (pintura >> 8) & 255; this.col[o + 2] = pintura & 255
    }
    this.n += k
  }

  /** Datos listos para copiarse muchas veces con `modelo`. */
  comoModelo(): Modelo {
    const n = this.n, pinta = new Uint8Array(this.pinta.length ? n : 0)
    for (const i of this.pinta) pinta[i] = 1
    const nor = new Float32Array(n * 3)
    for (let i = 0; i < n; i++) for (let k = 0; k < 3; k++) nor[i * 3 + k] = this.nor[i * 4 + k] / 127
    return { pos: this.pos.slice(0, n * 3), nor, col: this.col.slice(0, n * 4), pinta }
  }

  geometria(): THREE.BufferGeometry {
    const g = new THREE.BufferGeometry(), n = this.n
    g.setAttribute('position', new THREE.BufferAttribute(this.pos.slice(0, n * 3), 3))
    g.setAttribute('normal', new THREE.BufferAttribute(this.nor.slice(0, n * 4), 4, true))
    g.setAttribute('color', new THREE.BufferAttribute(this.col.slice(0, n * 4), 4, true))
    g.computeBoundingSphere()
    return g
  }
}
