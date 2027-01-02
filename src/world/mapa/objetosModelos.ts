import { Malla, MADERA, MADERA_LISA, MATE, METAL, PIEDRA, PINTURA, TINTE, type Modelo, type V3 } from './objetosMalla'

/**
 * Modelos hechos por código, sin marcas. El frente mira a +X (la calzada, en lo que va junto a ella), el origen está en el
 * suelo y las medidas son las reales habituales.
 */
/** Pintura de coches y color de contenedores según la variante. */
export const PINTURAS = [0xd9dadb, 0x8f9498, 0x3a3f44, 0x1f2326, 0x7c2622, 0x27476b, 0xb9b4a6, 0x4b5b4a, 0x3c6b41, 0xc9a63a, 0x2f5f9a, 0x6e5a48]

const GALVA = 0xa2a8ab, NEGRO = 0x23272a, HIERRO = 0x33383b, VERDE = 0x2f4a3a, HORMIGON = 0xa8a59b, GRANITO = 0x96928a, MADERA_V = 0x7d6a52, TABLA = 0x8a6a48, ROJO = 0xb3261e, BLANCO = 0xe6e6e1, CRISTAL = 0x1b2429, LUZ = 0xf3eeda

const hacer = (f: (m: Malla) => void): Modelo => { const m = new Malla(); f(m); return m.comoModelo() }
/** Arco de barras entre dos puntos pasando cerca de `c` (Bézier). */
const curva = (m: Malla, a: V3, c: V3, b: V3, grueso: number, color: number, n = 4, lados = 5) => {
  const at = (u: number): V3 => [0, 1, 2].map((k) => a[k] * (1 - u) ** 2 + 2 * c[k] * u * (1 - u) + b[k] * u * u) as V3
  for (let i = 0; i < n; i++) m.barra(at(i / n), at((i + 1) / n), grueso, color, METAL, lados)
}
/** Disco de cara a +X. */
const disco = (m: Malla, x: number, y: number, r: number, color: number, mat: number, n = 12) => {
  const at = (i: number): V3 => [x, y + Math.sin((i / n) * Math.PI * 2) * r, Math.cos((i / n) * Math.PI * 2) * r]
  for (let i = 1; i < n - 1; i++) m.tri(at(0), at(i), at(i + 1), color, mat)
}

/** Apoyo de celosía de base cuadrada: montantes y aspas por tramos. `w(y)`: medio lado. */
function celosia(m: Malla, alturas: number[], w: (y: number) => number, montante: number, aspa: number, color: number) {
  const e = (k: number, y: number): V3 => { const r = w(y); return [[r, -r, -r, r][k & 3], y, [r, r, -r, -r][k & 3]] }
  for (let i = 0; i < alturas.length - 1; i++) {
    const a = alturas[i], b = alturas[i + 1]
    for (let k = 0; k < 4; k++) {
      m.barra(e(k, a), e(k, b), montante, color, METAL, 3)
      m.barra(e(k, a), e(k + 1, b), aspa, color, METAL, 3)
      m.barra(e(k + 1, a), e(k, b), aspa, color, METAL, 3)
    }
  }
}
const aislador = (m: Malla, x: number, y: number, z: number, h: number, r = 0.07) => m.torno(x, y, z, [[r * 0.4, 0], [r, h * 0.3], [r * 0.5, h * 0.5], [r, h * 0.8], [r * 0.3, h]], 5, 0x6b4a3a, TINTE)

function torre(niveles: [number, number][], alto: number): Modelo {
  return hacer((m) => {
    const c = 0x8f9698, cuello = niveles[0][1] - 1.2
    const w = (y: number) => (y < cuello ? 2.05 - 1.43 * (y / cuello) : 0.62 - 0.42 * ((y - cuello) / (alto - cuello)))
    const ys = [0]
    while (ys[ys.length - 1] < alto - 1.5) { const y = ys[ys.length - 1]; ys.push(Math.min(alto, y + Math.max(1.5, w(y) * 2.1))) }
    ys[ys.length - 1] = alto
    celosia(m, ys, w, 0.15, 0.07, c)
    for (const [z, y] of niveles) {
      // Cruceta: dos cordones que se juntan en la punta, con la cadena de aisladores colgando.
      const s = Math.sign(z), r = w(y + 0.9), punta: V3 = [0, y + 0.75, z]
      for (const x of [-r, r]) {
        m.barra([x, y + 0.75, s * r], punta, 0.1, c, METAL, 3)
        m.barra([x * 0.9, y + 1.75, s * r * 0.9], punta, 0.08, c, METAL, 3)
      }
      aislador(m, 0, y, z, 0.75, 0.13)
    }
    for (const [x, z] of [[1, 1], [1, -1], [-1, 1], [-1, -1]]) m.caja(x * 2.05, 0.1, z * 2.05, 0.7, 0.6, 0.7, HORMIGON)
  })
}

/** Coche genérico: costado de un perfil y cabina más estrecha que los bajos. Morro hacia +X; `cabina`, en partes del largo. */
function coche(largo: number, ancho: number, alto: number, cintura: number, cabina: [number, number, number, number], cofre: number): Modelo {
  return hacer((m) => {
    const L = largo / 2, W = ancho / 2, R = alto > 1.55 ? 0.34 : 0.31, [a, b, c, d] = cabina.map((v) => v * largo - L)
    const perfil: [number, number][] = [[-L, 0.42], [-L + 0.02, cintura - 0.12], [-L + 0.14, cintura], [c, cintura], [d, cintura], [L - 0.35, cofre], [L - 0.06, cofre - 0.18], [L, 0.45], [L - 0.06, 0.22], [-L + 0.1, 0.22]]
    const zDe = (y: number) => (y > cofre - 0.05 || y < 0.3 ? W - 0.07 : W)
    for (let i = 0; i < perfil.length; i++) {
      const p = perfil[i], q = perfil[(i + 1) % perfil.length], zp = zDe(p[1]), zq = zDe(q[1])
      m.quad([p[0], p[1], -zp], [q[0], q[1], -zq], [q[0], q[1], zq], [p[0], p[1], zp], i === perfil.length - 2 ? NEGRO : PINTURA, TINTE)
      for (const k of [-1, 1]) m.tri([0, 0.62, k * W], [p[0], p[1], k * zp], [q[0], q[1], k * zq], PINTURA, TINTE)
    }
    // Cabina: lunas oscuras, techo y montantes de la pintura.
    const wb = W - 0.09, wt = W - 0.25, y0 = cintura - 0.01, y1 = alto
    m.quad([b, y1, -wt], [c, y1, -wt], [c, y1, wt], [b, y1, wt], PINTURA, TINTE)
    m.quad([c, y1, -wt], [d, y0, -wb], [d, y0, wb], [c, y1, wt], CRISTAL, TINTE)
    m.quad([a, y0, -wb], [b, y1, -wt], [b, y1, wt], [a, y0, wb], CRISTAL, TINTE)
    for (const k of [-1, 1]) {
      m.quad([a, y0, k * wb], [d, y0, k * wb], [c, y1, k * wt], [b, y1, k * wt], CRISTAL, TINTE)
      const e = 0.012 * k
      const montante = (x: number, t: number, g: number) => m.quad([x, y0, k * wb + e], [x + g, y0, k * wb + e], [t + g * 0.7, y1, k * wt + e], [t, y1, k * wt + e], PINTURA, TINTE)
      montante(a, b, 0.14)
      montante((a + d) / 2 + 0.05, (b + c) / 2 + 0.05, 0.08)
      montante(d - 0.1, c - 0.06, 0.1)
      m.quad([b - 0.03, y1 - 0.07, k * (wt + 0.02) + e], [c + 0.06, y1 - 0.07, k * (wt + 0.02) + e], [c, y1 + 0.005, k * wt], [b, y1 + 0.005, k * wt], PINTURA, TINTE)
      m.caja(d - 0.12, y0 + 0.1, k * (W + 0.04), 0.12, 0.13, 0.16, NEGRO, TINTE)
      for (const x of [-L + largo * 0.19, L - largo * 0.18]) {
        const rueda = (z: number, r: number, color: number, mat: number) => {
          const at = (i: number): V3 => [x + Math.cos((i / 12) * Math.PI * 2) * r, Math.max(0, R + Math.sin((i / 12) * Math.PI * 2) * r), k * z]
          for (let i = 1; i < 11; i++) m.tri(at(0), at(i), at(i + 1), color, mat)
        }
        rueda(W + 0.003, R + 0.055, 0x0d0f10, MATE)
        rueda(W + 0.015, R, 0x1b1d1f, MATE)
        rueda(W + 0.022, R * 0.64, 0x9a9ea1, METAL)
        rueda(W + 0.026, R * 0.2, 0x3a3e41, METAL)
      }
      m.caja(L - 0.1, cofre - 0.2, k * (W - 0.3), 0.18, 0.13, 0.36, 0xdfe5e8, TINTE)
      m.caja(-L + 0.05, cintura - 0.22, k * (W - 0.2), 0.12, 0.2, 0.26, 0x8e1b18, TINTE)
    }
    m.caja(L - 0.01, 0.36, 0, 0.06, 0.18, ancho * 0.62, NEGRO)
    m.caja(-L + 0.01, 0.34, 0, 0.06, 0.14, ancho * 0.8, NEGRO)
  })
}

function verja(madera: boolean): Modelo {
  return hacer((m) => {
    const c = madera ? MADERA_V : 0x6d7477, mat = madera ? MADERA : METAL, g = madera ? 0.1 : 0.05
    for (const z of [-2, 2]) m.caja(0, 0.65, z, g * 1.6, 1.3, g * 1.6, c, mat)
    for (const y of [0.25, 0.5, 0.78, 1.1]) m.barra([0, y, -1.95], [0, y, 1.95], g, c, mat)
    m.barra([0, 0.25, -1.95], [0, 1.1, 1.95], g, c, mat)
  })
}

/** Apoyo tubular de remonte con sus balancines de poleas. */
function pilona(alto: number, vuelo: number, r: number, poleas: number): Modelo {
  return hacer((m) => {
    m.cilindro(0, 0, 0, r * 1.25, r * 0.8, alto, 10, 0x7f8a8c, METAL)
    m.caja(0, 0.15, 0, r * 5, 0.5, r * 5, HORMIGON)
    m.caja(0, alto - 0.15, 0, 0.35, 0.3, vuelo * 2, 0x7f8a8c, METAL)
    for (const s of [-1, 1]) {
      m.barra([0, alto - 1.2, 0], [0, alto - 0.3, s * vuelo * 0.6], 0.12, 0x7f8a8c)
      m.caja(0, alto - 0.38, s * vuelo, poleas * 0.45, 0.16, 0.1, 0x5c6568, METAL)
      for (let i = 0; i < poleas; i++) m.caja((i - (poleas - 1) / 2) * 0.45, alto - 0.42, s * vuelo, 0.3, 0.3, 0.07, NEGRO)
    }
    for (const z of [-0.2, 0.2]) m.barra([-r - 0.18, 1.5, z], [-r * 0.85 - 0.18, alto, z], 0.04, GALVA, METAL, 3)
    for (let y = 2; y < alto; y += 0.8) m.barra([-r - 0.17, y, -0.2], [-r - 0.17, y, 0.2], 0.035, GALVA, METAL, 3)
  })
}

/** Farol de cuatro caras con sombrero. */
const farol = (m: Malla, x: number, y: number, z: number) => {
  m.torno(x, y, z, [[0.09, 0], [0.19, 0.42]], 4, LUZ, TINTE, Math.PI / 4)
  for (let i = 0; i < 4; i++) { const a = Math.PI / 4 + (i * Math.PI) / 2, c = Math.cos(a), s = Math.sin(a); m.barra([x + c * 0.09, y, z + s * 0.09], [x + c * 0.195, y + 0.42, z + s * 0.195], 0.025, NEGRO, METAL, 3) }
  m.torno(x, y + 0.42, z, [[0.24, 0], [0.2, 0.05], [0.07, 0.2], [0.03, 0.3]], 4, NEGRO, METAL, Math.PI / 4)
  m.caja(x, y - 0.02, z, 0.16, 0.05, 0.16, NEGRO, METAL)
}

/** Tejadillo a dos aguas de pizarra; la cumbrera va a lo largo de z. */
const tejado = (m: Malla, x0: number, x1: number, z0: number, z1: number, y: number, h: number) => {
  const c = (x0 + x1) / 2
  for (const x of [x0, x1]) {
    m.quad([x, y, z0], [c, y + h, z0], [c, y + h, z1], [x, y, z1], 0x4a5056, TINTE)
    m.quad([x, y - 0.07, z0], [c, y + h - 0.07, z0], [c, y + h - 0.07, z1], [x, y - 0.07, z1], TABLA, MADERA)
  }
  for (const z of [z0 + 0.25, z1 - 0.25]) m.tri([x0 + 0.2, y, z], [x1 - 0.2, y, z], [c, y + h - 0.08, z], TABLA, MADERA)
}

export const MODELOS: Record<string, Modelo> = {
  farolaBrazo: hacer((m) => {
    m.cilindro(0, 0, 0, 0.1, 0.05, 7.6, 8, GALVA, METAL)
    m.cilindro(0, 0, 0, 0.16, 0.13, 0.5, 8, GALVA, METAL)
    curva(m, [0, 7.5, 0], [0.1, 8.3, 0], [1.5, 8.35, 0], 0.07, GALVA)
    m.prisma([[1.35, 8.33], [1.45, 8.46], [2, 8.44], [2.12, 8.36], [2.05, 8.31]], -0.14, 0.14, 0x6d7477, METAL)
    m.caja(1.75, 8.31, 0, 0.42, 0.03, 0.22, LUZ, TINTE)
  }),
  farolaPueblo: hacer((m) => {
    m.torno(0, 0, 0, [[0.17, 0], [0.17, 0.25], [0.11, 0.35], [0.11, 0.8], [0.065, 0.95], [0.045, 3.1], [0.075, 3.15], [0.04, 3.25]], 8, NEGRO, METAL)
    farol(m, 0, 3.27, 0)
  }),
  // Se cuelga a 3,9 m; el origen está al pie de la fachada.
  farolaPared: hacer((m) => {
    m.caja(0.03, 3.95, 0, 0.05, 0.5, 0.14, NEGRO, METAL)
    curva(m, [0.05, 4.1, 0], [0.35, 4.45, 0], [0.62, 4.28, 0], 0.035, NEGRO, 4, 4)
    curva(m, [0.05, 3.8, 0], [0.3, 3.85, 0], [0.36, 4.28, 0], 0.025, NEGRO, 3, 3)
    farol(m, 0.62, 3.55, 0)
  }),
  farolaBaja: hacer((m) => {
    m.cilindro(0, 0, 0, 0.07, 0.05, 4.3, 8, 0x4a5256, METAL)
    m.caja(0.28, 4.3, 0, 0.72, 0.07, 0.2, 0x4a5256, METAL)
    m.caja(0.36, 4.258, 0, 0.45, 0.02, 0.15, LUZ, TINTE)
  }),
  posteMadera: hacer((m) => {
    m.cilindro(0, -0.3, 0, 0.14, 0.095, 10, 8, 0x6a5743, MADERA)
    m.caja(0.1, 9.2, 0, 0.1, 0.1, 1.7, GALVA, METAL)
    for (const z of [-0.75, 0.75]) { m.barra([0.1, 8.7, 0], [0.1, 9.18, z * 0.7], 0.05, GALVA, METAL, 3); aislador(m, 0.1, 9.25, z, 0.3) }
    aislador(m, 0, 9.65, 0, 0.27)
  }),
  posteHormigon: hacer((m) => {
    m.prisma([[-0.19, -0.3], [0.19, -0.3], [0.1, 10.5], [-0.1, 10.5]], -0.13, 0.13, HORMIGON)
    for (let y = 1.2; y < 9.5; y += 1.05) for (const s of [-1, 1]) m.caja(0, y, s * 0.131, 0.16 - y * 0.008, 0.62, 0.012, 0x6f6c65)
    m.caja(0, 10.05, 0, 0.1, 0.1, 1.95, GALVA, METAL)
    for (const z of [-0.85, 0.85]) aislador(m, 0, 10.08, z, 0.28)
    aislador(m, 0, 10.5, 0, 0.27)
  }),
  posteCelosia: hacer((m) => {
    const c = 0x949b9d
    celosia(m, [0, 1.3, 2.6, 3.9, 5.2, 6.4, 7.6, 8.8, 10, 11.1, 12.2, 13.1], (y) => 0.4 - 0.022 * y, 0.07, 0.035, c)
    m.caja(0, 11.85, 0, 0.1, 0.1, 2.9, c, METAL)
    for (const z of [-1.35, 1.35]) { m.barra([0, 11.2, 0], [0, 11.8, z * 0.7], 0.05, c, METAL, 3); aislador(m, 0, 11.88, z, 0.25) }
    aislador(m, 0, 13.1, 0, 0.35)
    m.caja(0, 0.1, 0, 1, 0.3, 1, HORMIGON)
  }),
  torre: torre([[-3.5, 15.6], [3.3, 18.1], [-3.1, 20.6]], 25),
  torreDoble: torre([[-3.5, 15.1], [3.5, 15.1], [-4.5, 18.9], [4.5, 18.9], [-3.3, 22.7], [3.3, 22.7]], 28),
  // Poste de la línea de Toulouse a Bayona: la vía queda en +Z.
  catenaria: hacer((m) => {
    m.caja(0, 3.7, 0, 0.22, 7.4, 0.24, 0x8c9294, METAL)
    m.caja(0, 0.1, 0, 0.7, 0.4, 0.7, HORMIGON)
    m.barra([0, 7, 0.1], [0, 6.35, 2.9], 0.06, GALVA)
    m.barra([0, 5.4, 0.1], [0, 6.35, 2.7], 0.06, GALVA)
    m.barra([0, 5.5, 0.1], [0, 5.3, 2.9], 0.04, GALVA, METAL, 3)
  }),
  banco: hacer((m) => {
    for (const x of [-0.02, 0.13, 0.28]) m.caja(x, 0.45, 0, 0.12, 0.04, 1.7, TABLA, MADERA_LISA)
    for (const y of [0.62, 0.79]) m.caja(-0.2 - (y - 0.6) * 0.25, y, 0, 0.035, 0.12, 1.7, TABLA, MADERA_LISA)
    for (const z of [-0.6, 0.6]) {
      m.barra([0.28, 0, z], [0.22, 0.43, z], 0.045, NEGRO); m.barra([-0.16, 0, z], [-0.1, 0.43, z], 0.045, NEGRO)
      m.barra([0.32, 0.42, z], [-0.14, 0.42, z], 0.04, NEGRO); m.barra([-0.12, 0.42, z], [-0.28, 0.88, z], 0.04, NEGRO)
    }
  }),
  bancoPiedra: hacer((m) => {
    m.caja(0, 0.4, 0, 0.48, 0.13, 1.7, GRANITO)
    for (const z of [-0.55, 0.55]) m.caja(0, 0.15, z, 0.38, 0.38, 0.22, 0x85817a, PIEDRA)
  }),
  papelera: hacer((m) => {
    m.cilindro(0.08, 0.28, 0, 0.17, 0.2, 0.52, 10, VERDE, METAL, 0, false)
    m.torno(0.08, 0.8, 0, [[0.215, 0], [0.215, 0.05], [0.18, 0.06]], 10, VERDE, METAL)
    m.cilindro(0.08, 0.3, 0, 0.16, 0.16, 0.42, 8, 0x101213)
    m.caja(-0.15, 0.5, 0, 0.06, 1, 0.06, NEGRO, METAL)
  }),
  // Carga trasera: cuerpo de color, tapa curva y ruedas.
  contenedor: hacer((m) => {
    m.prisma([[-0.42, 0.22], [0.42, 0.22], [0.52, 1.12], [-0.52, 1.12]], -0.62, 0.62, PINTURA, MADERA_LISA)
    m.prisma([[-0.55, 1.12], [0.56, 1.12], [0.45, 1.27], [0.1, 1.36], [-0.3, 1.33]], -0.66, 0.66, PINTURA, MADERA_LISA)
    for (const z of [-0.69, 0.69]) m.caja(0, 1.08, z, 0.3, 0.06, 0.08, NEGRO, METAL)
    for (const y of [0.5, 0.8]) m.caja(0.47, y, 0, 0.06, 0.05, 1.1, PINTURA, MADERA_LISA)
    for (const x of [-0.32, 0.32]) for (const z of [-0.5, 0.5]) m.caja(x, 0.11, z, 0.2, 0.22, 0.08, 0x17191b)
  }),
  // Recogida de vidrio.
  iglu: hacer((m) => {
    m.torno(0, 0, 0, [[0.62, 0], [0.68, 0.3], [0.68, 0.85], [0.58, 1.25], [0.36, 1.52], [0.12, 1.6], [0, 1.6]], 12, PINTURA, MADERA_LISA)
    for (const s of [-1, 1]) m.cilindro(s * 0.56, 1.06, 0, 0.14, 0.14, 0.16, 8, 0x111314)
  }),
  // Pilón de plaza con dos caños.
  fuente: hacer((m) => {
    m.torno(0, 0, 0, [[0.85, 0], [0.85, 0.5], [0.9, 0.52], [0.9, 0.62], [0.72, 0.62], [0.72, 0.46]], 8, GRANITO, PIEDRA, Math.PI / 8)
    m.torno(0, 0.46, 0, [[0.72, 0], [0, 0.001]], 8, 0x39505a, TINTE, Math.PI / 8)
    m.caja(0, 0.75, 0, 0.36, 1.5, 0.36, 0x8d8980, PIEDRA)
    m.caja(0, 1.53, 0, 0.5, 0.1, 0.5, GRANITO)
    m.torno(0, 1.58, 0, [[0.25, 0], [0, 0.3]], 4, GRANITO, MATE, Math.PI / 4)
    for (const s of [-1, 1]) { m.barra([s * 0.17, 1.05, 0], [s * 0.42, 1, 0], 0.045, HIERRO); m.barra([s * 0.42, 1, 0], [s * 0.44, 0.48, 0], 0.02, 0xbcd0d8, TINTE, 3) }
  }),
  abrevadero: hacer((m) => {
    for (const z of [-1.2, 1.2]) m.caja(0, 0.33, z, 0.8, 0.72, 0.16, GRANITO, PIEDRA)
    for (const x of [-0.34, 0.34]) m.caja(x, 0.33, 0, 0.14, 0.72, 2.5, GRANITO, PIEDRA)
    m.caja(0, 0.55, 0, 0.6, 0.02, 2.3, 0x39505a, TINTE)
    m.caja(-0.48, 0.7, 0, 0.24, 1.5, 0.5, 0x8d8980, PIEDRA)
    m.barra([-0.36, 1, 0], [-0.05, 0.96, 0], 0.045, HIERRO)
    m.barra([-0.05, 0.96, 0], [-0.03, 0.56, 0], 0.02, 0xbcd0d8, TINTE, 3)
  }),
  lavadero: hacer((m) => {
    for (const x of [-2, 2]) for (const z of [-2.6, 2.6]) m.caja(x, 1.2, z, 0.2, 2.4, 0.2, MADERA_V, MADERA)
    for (const x of [-2, 2]) m.caja(x, 2.45, 0, 0.18, 0.2, 5.6, MADERA_V, MADERA)
    for (const z of [-2.6, 0, 2.6]) m.caja(0, 2.45, z, 4.2, 0.16, 0.16, MADERA_V, MADERA)
    tejado(m, -2.6, 2.6, -3.1, 3.1, 2.45, 1.5)
    for (const x of [-0.95, 0.95]) m.caja(x, 0.3, 0, 0.3, 0.7, 4, GRANITO, PIEDRA)
    for (const z of [-1.9, 1.9]) m.caja(0, 0.3, z, 1.8, 0.7, 0.3, GRANITO, PIEDRA)
    m.caja(0, 0.5, 0, 1.7, 0.02, 3.6, 0x39505a, TINTE)
  }),
  buzon: hacer((m) => {
    m.caja(0, 0.45, 0, 0.12, 0.9, 0.2, 0xb99a2b, MADERA_LISA)
    m.prisma([[-0.17, 0.75], [0.17, 0.75], [0.17, 1.3], [0.08, 1.4], [-0.08, 1.4], [-0.17, 1.3]], -0.2, 0.2, 0xe0b02c, MADERA_LISA)
    m.caja(0.172, 1.22, 0, 0.01, 0.03, 0.28, 0x111314)
  }),
  marquesina: hacer((m) => {
    const c = 0x4a5256
    for (const z of [-1.7, 0, 1.7]) m.caja(-0.62, 1.15, z, 0.07, 2.3, 0.07, c, METAL)
    for (const z of [-1.7, 1.7]) m.caja(0.35, 1.15, z, 0.06, 2.3, 0.06, c, METAL)
    m.prisma([[-0.75, 2.28], [0.75, 2.42], [0.75, 2.5], [-0.75, 2.36]], -1.85, 1.85, c, METAL)
    for (const y of [0.25, 1.15, 2.05]) m.caja(-0.62, y, 0, 0.04, 0.05, 3.4, c, METAL)
    for (const y of [0.25, 2.05]) m.caja(-0.15, y, -1.7, 1, 0.05, 0.04, c, METAL)
    m.caja(-0.15, 1.15, 1.7, 0.9, 1.7, 0.06, 0xb9bdb8, MADERA_LISA)
    m.caja(-0.38, 0.45, -0.1, 0.34, 0.05, 2.8, TABLA, MADERA_LISA)
    for (const z of [-1.1, 0.9]) m.caja(-0.38, 0.22, z, 0.08, 0.44, 0.06, c, METAL)
  }),
  // Refugio de obra con tejado de pizarra.
  marquesinaPueblo: hacer((m) => {
    m.caja(-0.85, 1.1, 0, 0.22, 2.3, 3.2, 0x928b7e, PIEDRA)
    for (const z of [-1.5, 1.5]) {
      m.caja(-0.2, 1.1, z, 1.3, 2.3, 0.22, 0x928b7e, PIEDRA)
      m.caja(0.72, 1.12, z, 0.16, 2.25, 0.16, MADERA_V, MADERA)
    }
    m.caja(0.72, 2.28, 0, 0.16, 0.16, 3.3, MADERA_V, MADERA)
    tejado(m, -1.25, 1.15, -1.95, 1.95, 2.3, 1)
    m.caja(-0.5, 0.46, 0, 0.42, 0.06, 2.7, TABLA, MADERA)
  }),
  cruz: hacer((m) => {
    m.caja(0, 0.15, 0, 1.3, 0.34, 1.3, GRANITO, PIEDRA)
    m.caja(0, 0.45, 0, 0.9, 0.3, 0.9, GRANITO, PIEDRA)
    m.caja(0, 0.85, 0, 0.5, 0.55, 0.5, GRANITO)
    m.prisma([[-0.14, 1.1], [0.14, 1.1], [0.1, 2.9], [-0.1, 2.9]], -0.12, 0.12, GRANITO)
    m.caja(0, 2.5, 0, 0.17, 0.2, 0.95, GRANITO)
  }),
  cruzHierro: hacer((m) => {
    m.caja(0, 0.35, 0, 0.65, 0.75, 0.65, GRANITO, PIEDRA)
    m.caja(0, 0.76, 0, 0.75, 0.1, 0.75, GRANITO)
    m.barra([0, 0.8, 0], [0, 2.5, 0], 0.055, HIERRO)
    m.barra([0, 2.05, -0.42], [0, 2.05, 0.42], 0.05, HIERRO)
    for (const s of [-1, 1]) for (const y of [1.8, 2.3]) m.barra([0, y, 0], [0, 2.05, s * 0.25], 0.025, HIERRO, METAL, 3)
  }),
  // Obelisco sobre gradas, con la lápida lisa: sin nombres.
  memorial: hacer((m) => {
    m.caja(0, 0.1, 0, 2.2, 0.3, 2.2, GRANITO, PIEDRA)
    m.caja(0, 0.35, 0, 1.6, 0.25, 1.6, GRANITO, PIEDRA)
    m.caja(0, 0.95, 0, 0.95, 1, 0.95, 0xa39f96)
    m.caja(0, 1.5, 0, 1.1, 0.12, 1.1, 0xa39f96)
    m.torno(0, 1.55, 0, [[0.48, 0], [0.3, 2], [0, 2.35]], 4, 0xa39f96, MATE, Math.PI / 4)
    m.caja(0.482, 0.98, 0, 0.02, 0.62, 0.66, 0x4f5254, TINTE)
  }),
  bolardo: hacer((m) => {
    m.cilindro(0, 0, 0, 0.06, 0.05, 0.8, 8, HIERRO, METAL)
    m.torno(0, 0.8, 0, [[0.075, 0], [0.075, 0.06], [0.04, 0.13], [0, 0.14]], 8, HIERRO, METAL)
  }),
  bloque: hacer((m) => m.prisma([[-0.38, -0.1], [0.4, -0.1], [0.33, 0.55], [0.1, 0.72], [-0.3, 0.6]], -0.6, 0.6, GRANITO, PIEDRA)),
  // Levantada, para no cerrar el paso: la pluma sube desde su caseta.
  barreraElevadiza: hacer((m) => {
    m.caja(0, 0.5, 0, 0.35, 1, 0.3, 0xc9782a, MADERA_LISA)
    for (let i = 0; i < 6; i++) m.barra([0, 0.9 + i * 0.6, 0.1 + i * 0.1], [0, 0.9 + (i + 1) * 0.6, 0.1 + (i + 1) * 0.1], 0.08, i % 2 ? BLANCO : ROJO, MADERA_LISA)
  }),
  // Semibarrera de paso a nivel, levantada, con su luz roja apagada.
  barreraTren: hacer((m) => {
    m.caja(0, 0.55, 0, 0.5, 1.1, 0.45, 0xd7d8d4, MADERA_LISA)
    const at = (k: number): V3 => [0.1, 1 + k * 0.985, 0.28 + k * 0.17]
    for (let i = 0; i < 9; i++) m.barra(at(i * 0.55), at(i * 0.55 + 0.55), 0.1 - i * 0.004, i % 2 ? BLANCO : ROJO, MADERA_LISA)
    m.cilindro(-0.1, 0, -0.55, 0.05, 0.05, 2.6, 6, BLANCO, METAL)
    m.caja(-0.02, 2.35, -0.55, 0.05, 0.62, 0.5, NEGRO)
    m.prisma([[0.02, 2.25], [0.12, 2.27], [0.12, 2.43], [0.02, 2.45]], -0.65, -0.45, 0x5d1512, TINTE)
  }),
  verjaMetal: verja(false),
  verjaMadera: verja(true),
  espejo: hacer((m) => {
    m.cilindro(0, 0, 0, 0.035, 0.035, 2.6, 6, GALVA, METAL)
    disco(m, 0.04, 2.5, 0.42, NEGRO, MATE, 16)
    disco(m, 0.055, 2.5, 0.42, 0xc33a24, MADERA_LISA, 16)
    disco(m, 0.08, 2.5, 0.34, 0x8ea3ac, METAL, 16)
  }),
  semaforo: hacer((m) => {
    m.cilindro(0, 0, 0, 0.06, 0.05, 2.5, 8, 0x3b4144, METAL)
    m.caja(0.02, 2.95, 0, 0.18, 0.95, 0.32, 0x15181a, MADERA_LISA)
    for (const [y, c] of [[3.25, 0x6b1512], [2.95, 0x6e4a12], [2.65, 0x1f9a52]]) {
      disco(m, 0.118, y, 0.1, c, TINTE, 10)
      m.prisma([[0.11, y + 0.1], [0.3, y + 0.07], [0.3, y + 0.09], [0.11, y + 0.125]], -0.11, 0.11, 0x15181a)
    }
  }),
  hidrante: hacer((m) => {
    m.cilindro(0, 0, 0, 0.14, 0.14, 0.08, 8, 0x8d1f1a, METAL)
    m.cilindro(0, 0.08, 0, 0.1, 0.1, 0.55, 8, ROJO, MADERA_LISA)
    m.torno(0, 0.63, 0, [[0.13, 0], [0.13, 0.08], [0.07, 0.17], [0, 0.18]], 8, ROJO, MADERA_LISA)
    m.barra([0.08, 0.45, 0], [0.2, 0.45, 0], 0.11, 0xb9bcbd, METAL, 6)
    for (const s of [-1, 1]) m.barra([0, 0.47, s * 0.08], [0, 0.47, s * 0.17], 0.08, 0xb9bcbd, METAL, 6)
  }),
  mesaPicnic: hacer((m) => {
    for (const x of [-0.3, -0.1, 0.1, 0.3]) m.caja(x, 0.75, 0, 0.18, 0.045, 1.8, TABLA, MADERA)
    for (const s of [-1, 1]) {
      for (const d of [0.62, 0.77]) m.caja(s * d, 0.44, 0, 0.13, 0.045, 1.8, TABLA, MADERA)
      for (const z of [-0.6, 0.6]) m.barra([s * 0.6, 0, z], [s * 0.22, 0.73, z], 0.08, MADERA_V, MADERA)
    }
    for (const z of [-0.6, 0.6]) m.caja(0, 0.4, z, 1.6, 0.08, 0.05, MADERA_V, MADERA)
  }),
  columpio: hacer((m) => {
    for (const z of [-1.6, 1.6]) for (const x of [-0.75, 0.75]) m.barra([x, 0, z], [0, 2.2, z * 0.94], 0.09, 0x7d5a35, MADERA_LISA)
    m.barra([0, 2.2, -1.6], [0, 2.2, 1.6], 0.09, 0x3d6a86)
    for (const z of [-0.7, 0.7]) {
      for (const d of [-0.22, 0.22]) m.barra([0, 2.16, z + d], [0, 0.48, z + d], 0.018, GALVA, METAL, 3)
      m.caja(0, 0.46, z, 0.2, 0.05, 0.48, NEGRO)
    }
  }),
  tobogan: hacer((m) => {
    const c = 0x3d6a86
    for (const z of [-0.28, 0.28]) { m.barra([-1.4, 0, z], [-0.75, 1.5, z], 0.05, c); m.barra([-0.3, 0, z], [-0.3, 2.1, z], 0.06, c); m.barra([-0.75, 1.5, z], [-0.75, 2.1, z], 0.05, c); m.barra([-0.75, 2.1, z], [-0.3, 2.1, z], 0.05, c) }
    for (let i = 1; i < 6; i++) m.barra([-1.4 + i * 0.11, i * 0.25, -0.28], [-1.4 + i * 0.11, i * 0.25, 0.28], 0.04, GALVA)
    m.caja(-0.52, 1.48, 0, 0.5, 0.05, 0.6, TABLA, MADERA_LISA)
    const p = [[-0.28, 1.5], [0.9, 0.5], [1.5, 0.32]]
    for (let i = 0; i < 2; i++) {
      const [a, b] = [p[i], p[i + 1]]
      m.quad([a[0], a[1], -0.24], [b[0], b[1], -0.24], [b[0], b[1], 0.24], [a[0], a[1], 0.24], 0xb5452f, TINTE)
      for (const z of [-0.24, 0.24]) m.quad([a[0], a[1], z], [b[0], b[1], z], [b[0], b[1] + 0.16, z], [a[0], a[1] + 0.16, z], 0xb5452f, TINTE)
    }
  }),
  pilonaSilla: pilona(9.2, 2.7, 0.3, 6),
  pilonaCabina: pilona(13.5, 2.9, 0.42, 8),
  pilonaArrastre: pilona(7.6, 1.1, 0.16, 2),
  // Lo que cuelga del cable tiene el origen en la pinza.
  silla: hacer((m) => {
    m.barra([0, 0, 0], [0, -1, 0], 0.05, GALVA); m.barra([0, -1, 0], [-0.25, -1.9, 0], 0.05, GALVA)
    m.barra([-0.25, -1.9, -1], [-0.25, -1.9, 1], 0.05, GALVA)
    for (const z of [-1, 1]) { m.barra([-0.25, -1.9, z], [-0.2, -2.45, z], 0.045, GALVA); m.barra([-0.2, -2.45, z], [0.3, -2.42, z], 0.045, GALVA) }
    m.caja(0.05, -2.42, 0, 0.5, 0.07, 1.9, NEGRO, MADERA_LISA)
    m.caja(-0.25, -2.12, 0, 0.06, 0.45, 1.9, NEGRO, MADERA_LISA)
    m.barra([0.34, -2.15, -0.95], [0.34, -2.15, 0.95], 0.035, GALVA)
  }),
  cabina: hacer((m) => {
    m.barra([0, 0, 0], [0, -1.3, 0], 0.07, GALVA)
    m.torno(0, -3.6, 0, [[0, -0.02], [0.85, 0], [1.05, 0.25], [1.05, 0.75]], 8, 0xc9ccca, TINTE, Math.PI / 8)
    m.torno(0, -2.85, 0, [[1.05, 0], [0.95, 1.1]], 8, CRISTAL, TINTE, Math.PI / 8)
    m.torno(0, -1.75, 0, [[0.97, 0], [0.8, 0.28], [0, 0.4]], 8, 0xc9ccca, TINTE, Math.PI / 8)
  }),
  percha: hacer((m) => {
    m.barra([0, 0, 0], [0.1, -1.1, 0], 0.05, NEGRO)
    m.barra([0.1, -1.1, 0], [0.55, -3.3, 0], 0.03, GALVA, METAL, 3)
    m.cilindro(0.55, -3.36, 0, 0.14, 0.14, 0.05, 6, NEGRO)
  }),
  canon: hacer((m) => {
    m.cilindro(0, 0, 0, 0.12, 0.1, 2.6, 8, 0xc9a63a, MADERA_LISA)
    m.caja(0, 0.1, 0, 0.9, 0.2, 0.9, HORMIGON)
    const a: V3 = [-0.45, 2.75, 0], b: V3 = [0.6, 3.15, 0]
    m.barra(a, b, 0.72, 0xd2a92f, MADERA_LISA, 10, 0.86)
    m.barra([b[0] - 0.03, b[1] - 0.012, 0], [b[0] + 0.02, b[1] + 0.008, 0], 0.8, NEGRO, MATE, 10, 0.02)
    m.barra([a[0] + 0.03, a[1] + 0.012, 0], [a[0] - 0.02, a[1] - 0.008, 0], 0.68, NEGRO, MATE, 10, 0.02)
    m.caja(-0.05, 2.4, 0.2, 0.35, 0.45, 0.25, 0x4a5256, METAL)
  }),
  surtidor: hacer((m) => {
    m.caja(0, 0.08, 0, 1.1, 0.16, 2.4, HORMIGON)
    m.caja(0, 0.95, 0, 0.5, 1.6, 0.85, 0xd8dad8, MADERA_LISA)
    m.caja(0, 1.82, 0, 0.54, 0.14, 0.9, 0x3a4549, MADERA_LISA)
    for (const s of [-1, 1]) {
      m.caja(s * 0.255, 1.45, 0, 0.02, 0.3, 0.55, 0x1c2d26, TINTE)
      for (const k of [0, 1, 2]) m.caja(s * 0.29, 0.98, (k - 1) * 0.28, 0.09, 0.26, 0.09, [0x2a6a42, NEGRO, 0x9a7a2a][k])
      curva(m, [s * 0.3, 0.9, 0.42], [s * 0.55, 0.2, 0.52], [s * 0.3, 1.2, 0.46], 0.035, NEGRO, 5, 3)
    }
  }),
  marquesinaGasolina: hacer((m) => {
    for (const z of [-3.2, 3.2]) m.caja(0, 2.3, z, 0.3, 4.6, 0.3, 0xc9ccca, MADERA_LISA)
    m.caja(0, 4.95, 0, 7, 0.75, 11, 0xdfe0dc, MADERA_LISA)
    m.caja(0, 4.95, 0, 7.04, 0.22, 11.04, 0x7f8a8c, MADERA_LISA)
    for (const x of [-1.8, 1.8]) for (const z of [-3.2, 0, 3.2]) m.caja(x, 4.565, z, 0.6, 0.02, 0.6, LUZ, TINTE)
  }),
  cocheCompacto: coche(3.95, 1.72, 1.46, 0.9, [0.02, 0.16, 0.55, 0.75], 0.86),
  cocheFamiliar: coche(4.6, 1.8, 1.47, 0.92, [0.02, 0.11, 0.54, 0.71], 0.86),
  cocheTodoterreno: coche(4.45, 1.86, 1.66, 1.02, [0.02, 0.1, 0.56, 0.72], 0.98),
  furgoneta: coche(5.1, 1.95, 2, 1.12, [0.005, 0.03, 0.66, 0.82], 1.04),
  jardinera: hacer((m) => {
    m.prisma([[-0.22, 0], [0.22, 0], [0.27, 0.45], [-0.27, 0.45]], -0.6, 0.6, 0x7a5c3f, MADERA)
    for (let i = 0; i < 9; i++) {
      const z = -0.48 + i * 0.12, x = ((i * 7) % 5) * 0.06 - 0.12, h = 0.16 + ((i * 3) % 4) * 0.035
      m.torno(x, 0.42, z, [[0.05, 0], [0.11, h * 0.5], [0, h]], 5, i % 3 ? 0x446332 : 0x527239, MATE, i)
      m.torno(x, 0.42 + h * 0.75, z, [[0.05, 0], [0.06, 0.05], [0, 0.08]], 4, [0xb7352f, 0xc76b86, 0xd9d2c2][i % 3], MATE, i)
    }
  }),
  tope: hacer((m) => {
    for (const z of [-0.75, 0.75]) { m.barra([0.3, 0, z], [0.3, 1.1, z], 0.13, HIERRO); m.barra([-0.7, 0, z], [0.3, 1, z], 0.11, HIERRO) }
    for (let i = 0; i < 6; i++) m.caja(0.38, 1, -1.1 + i * 0.44, 0.16, 0.26, 0.44, i % 2 ? BLANCO : ROJO, MADERA_LISA)
  }),
  cargador: hacer((m) => {
    m.caja(0, 0.78, 0, 0.26, 1.5, 0.42, 0xd8dad8, MADERA_LISA)
    m.caja(0.135, 1.22, 0, 0.01, 0.2, 0.28, 0x16242a, TINTE)
    m.caja(0.14, 0.85, 0, 0.03, 0.14, 0.14, NEGRO)
    m.caja(0, 1.55, 0, 0.28, 0.06, 0.44, 0x3c8a5a, MADERA_LISA)
    curva(m, [0.14, 0.85, 0], [0.45, 0.2, 0.1], [0.1, 0.35, 0.24], 0.03, NEGRO, 4, 3)
  }),
  armario: hacer((m) => {
    m.caja(0, 0.05, 0, 0.4, 0.2, 0.9, HORMIGON)
    m.caja(0, 0.65, 0, 0.34, 1.05, 0.84, 0xbfc0b8, MADERA_LISA)
    m.caja(0, 1.2, 0, 0.42, 0.06, 0.92, 0xa9aaa2, MADERA_LISA)
    m.caja(0.175, 0.65, 0, 0.01, 0.95, 0.02, 0x6d6e68)
  }),
  antena: hacer((m) => {
    celosia(m, Array.from({ length: 19 }, (_, i) => i * 1.66), (y) => 0.75 - 0.018 * y, 0.08, 0.04, 0x9aa1a3)
    for (const [y, a] of [[28.4, 0], [28.4, 2.1], [28.4, 4.2], [25.5, 1], [25.5, 3.1]]) m.caja(Math.cos(a) * 0.55, y, -Math.sin(a) * 0.55, 0.16, 2, 0.32, 0xd6d8d6, MADERA_LISA, a)
    m.caja(1.8, 1.1, 0, 1.2, 2.2, 1.6, 0xb9bbb4, MADERA_LISA)
  }),
  // Pórtico de gálibo, sobre el eje de la vía.
  galibo: hacer((m) => {
    for (const z of [-2.6, 2.6]) m.barra([0, 0, z], [0, 2.5, z], 0.1, GALVA)
    for (let i = 0; i < 8; i++) m.caja(0, 2.5, -2.275 + i * 0.65, 0.09, 0.14, 0.65, i % 2 ? BLANCO : ROJO, MADERA_LISA)
  }),
}
