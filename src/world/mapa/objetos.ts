/**
 * Objetos de la calle y de la carretera: farolas, líneas eléctricas, mobiliario, barreras, muros, vallas y vía férrea.
 * Lee las tablas `obj/…` de `tools/mapa/objetos.py`. Cada pieza se junta en una malla para lo que se ve de lejos, otra por
 * cuadro de 256 m para lo mediano y otra por cuadro de 128 m para lo pequeño; estas dos solo se montan y se dibujan cerca.
 */
import * as THREE from 'three'
import type { Tables } from './format'
import { GRAVA, Malla, MADERA, MADERA_LISA, MATE, METAL, PIEDRA, SETO, TINTE, type Modelo } from './objetosMalla'
import { MODELOS, PINTURAS } from './objetosModelos'

// El orden de estas dos listas es el de los números de las tablas; `objetos.py` las lee de aquí.
export const TIPOS = 'farolaBrazo farolaPueblo farolaPared farolaBaja posteMadera posteHormigon posteCelosia torre torreDoble catenaria banco bancoPiedra papelera contenedor iglu fuente abrevadero lavadero buzon marquesina marquesinaPueblo cruz cruzHierro memorial bolardo bloque barreraElevadiza barreraTren verjaMetal verjaMadera espejo semaforo hidrante mesaPicnic columpio tobogan pilonaSilla pilonaCabina pilonaArrastre silla cabina percha canon surtidor marquesinaGasolina cocheCompacto cocheFamiliar cocheTodoterreno furgoneta jardinera tope cargador armario antena galibo'.split(' ')
export const LINEAS = 'bionda biondaMadera pretil barandilla muro muroSeco contencion murete vallaAlambre vallaMadera vallaMetal seto via viaPaso viaPuente'.split(' ')
/** Distancia en metros a la que se dejan de dibujar los objetos pequeños y los medianos. */
export const CERCA = 190, MEDIA = 300
/** Se ven desde lejos. */
const GRANDES = new Set('posteMadera posteHormigon posteCelosia torre torreDoble catenaria marquesina marquesinaPueblo lavadero cruz memorial pilonaSilla pilonaCabina pilonaArrastre silla cabina marquesinaGasolina antena'.split(' '))
const MEDIANOS = new Set('farolaBrazo farolaPueblo farolaPared farolaBaja cocheCompacto cocheFamiliar cocheTodoterreno furgoneta barreraTren contenedor iglu percha cruzHierro canon'.split(' '))

/** Dónde se cuelgan los cables de cada apoyo: [lado (z), altura], de izquierda a derecha de la línea. */
const ENGANCHES: Record<string, [number, number][]> = {
  posteMadera: [[-0.75, 9.55], [0, 9.9], [0.75, 9.55]],
  posteHormigon: [[-0.85, 10.35], [0, 10.75], [0.85, 10.35]],
  posteCelosia: [[-1.35, 12.1], [0, 13.45], [1.35, 12.1]],
  torre: [[-3.5, 15.6], [3.3, 18.1], [-3.1, 20.6], [0, 25]],
  torreDoble: [[-3.5, 15.1], [3.5, 15.1], [-4.5, 18.9], [4.5, 18.9], [-3.3, 22.7], [3.3, 22.7], [0, 28]],
  pilonaSilla: [[-2.7, 8.75], [2.7, 8.75]],
  pilonaCabina: [[-2.9, 13.1], [2.9, 13.1]],
  pilonaArrastre: [[-1.1, 7.2], [1.1, 7.2]],
  catenaria: [[2.9, 6.3], [2.9, 5.2]],
}
const COLGADOS: Record<string, [string, number]> = { pilonaSilla: ['silla', 22], pilonaCabina: ['cabina', 60], pilonaArrastre: ['percha', 12] }

interface Punto { tipo: string; x: number; y: number; z: number; yaw: number; escala: number; variante: number }
interface Linea { tipo: string; p: Float32Array; alto: number; ancho: number; variante: number }

export function puntos(t: Tables): Punto[] {
  const a = t['obj/p'], out: Punto[] = []
  for (let i = 0; a && i < a.length; i += 7) {
    out.push({ tipo: TIPOS[a[i]], x: a[i + 1] / 100, y: a[i + 2] / 100, z: a[i + 3] / 100, yaw: a[i + 4] / 1000, escala: a[i + 5] / 100, variante: a[i + 6] })
  }
  return out
}

export function lineas(t: Tables): Linea[] {
  const d = t['obj/lt'], v = t['obj/l'], out: Linea[] = []
  for (let i = 0, k = 0; d && i < d.length; i += 5) {
    const p = new Float32Array(d[i + 1] * 3)
    for (let n = 0; n < p.length; n++) p[n] = v[k++] / 100
    out.push({ tipo: LINEAS[d[i]], p, alto: d[i + 2] / 100, ancho: d[i + 3] / 100, variante: d[i + 4] })
  }
  return out
}

/** Trazado de cables con su flecha. `colgar` recibe cada punto de las sillas, cabinas o perchas. */
function cables(t: Tables, tramo: (a: number[], b: number[]) => void, colgar: (tipo: string, x: number, y: number, z: number, yaw: number) => void) {
  const c = t['obj/c']
  for (let i = 0; c && i < c.length; i += 13) {
    const extremo = (o: number) => {
      const tipo = TIPOS[c[i + o]], yaw = c[i + o + 4] / 1000, s = c[i + o + 5] / 100
      const x = c[i + o + 1] / 100, y = c[i + o + 2] / 100, z = c[i + o + 3] / 100
      return { tipo, yaw, at: (ENGANCHES[tipo] ?? []).map(([l, h]) => [x + l * s * Math.sin(yaw), y + h * s, z + l * s * Math.cos(yaw)]) }
    }
    const A = extremo(1), B = extremo(7), modo = c[i]
    // Modo 1: baja tensión trenzada, un solo cable.
    const pa = modo === 1 ? A.at.slice(1, 2) : A.at, pb = modo === 1 ? B.at.slice(1, 2) : B.at
    if (Math.cos(A.yaw - B.yaw) < 0) for (const q of [pb]) q.sort((m, n) => (m[1] === n[1] ? 1 : 0) || m[1] - n[1])
    const n = Math.min(pa.length, pb.length)
    for (let k = 0; k < n; k++) {
      // Entre apoyos distintos se reparten: el primero con el primero y el último con el último.
      const a = pa[n === 1 ? pa.length >> 1 : Math.round((k * (pa.length - 1)) / (n - 1))], b = pb[n === 1 ? pb.length >> 1 : Math.round((k * (pb.length - 1)) / (n - 1))]
      const L = Math.hypot(b[0] - a[0], b[2] - a[2]), flecha = modo === 2 ? L * 0.012 : Math.min(0.03 * L, 6e-5 * L * L + 0.25)
      const pasos = L > 120 ? 12 : L > 35 ? 7 : 4
      const en = (u: number) => [a[0] + (b[0] - a[0]) * u, a[1] + (b[1] - a[1]) * u - 4 * flecha * u * (1 - u), a[2] + (b[2] - a[2]) * u]
      let antes = a
      for (let m = 1; m <= pasos; m++) { const q = en(m / pasos); tramo(antes, q); antes = q }
      const cuelga = COLGADOS[A.tipo]
      if (modo === 2 && cuelga) {
        const yaw = Math.atan2(-(b[2] - a[2]), b[0] - a[0]) + (k ? Math.PI : 0)
        for (let s = cuelga[1] * 0.5; s < L; s += cuelga[1]) { const q = en(s / L); colgar(cuelga[0], q[0], q[1], q[2], yaw) }
      }
    }
  }
}

const azar = (n: number) => { const s = Math.sin(n * 127.1 + 11.7) * 43758.5453; return s - Math.floor(s) }
const GALVA = 0x9fa5a8, HORMIGON = 0xa09d94, MADERA_V = 0x7d6a52, NEGRO = 0x2b2f31

/** Perfil extruido a lo largo de una línea. `perfil`: [lado izquierdo +, altura]; `suelo` baja la base hasta el terreno. */
function extruir(m: Malla, p: Float32Array, perfil: [number, number][], color: number, mat: number, cerrado = false, tapas = false) {
  const n = p.length / 3, k = perfil.length
  const lados: [number, number][] = []
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
    const unit = (q: number, r: number) => { const x = p[r * 3] - p[q * 3], z = p[r * 3 + 2] - p[q * 3 + 2], l = Math.hypot(x, z) || 1; return [x / l, z / l] }
    const [x0, z0] = unit(a, i === 0 ? b : i), [x1, z1] = unit(i === n - 1 ? a : i, b)
    let nx = z0 + z1, nz = -(x0 + x1)
    const l = Math.hypot(nx, nz) || 1
    nx /= l; nz /= l
    // Inglete: se alarga en las esquinas, con tope.
    const c = Math.max(0.4, nx * z1 - nz * x1)
    lados.push([nx / c, nz / c])
  }
  const at = (i: number, j: number): [number, number, number] => [p[i * 3] + lados[i][0] * perfil[j][0], p[i * 3 + 1] + perfil[j][1], p[i * 3 + 2] + lados[i][1] * perfil[j][0]]
  for (let i = 0; i < n - 1; i++) for (let j = 0; j < (cerrado ? k : k - 1); j++) m.quad(at(i, j), at(i + 1, j), at(i + 1, (j + 1) % k), at(i, (j + 1) % k), color, mat)
  if (tapas) for (const i of [0, n - 1]) for (let j = 1; j < k - 1; j++) m.tri(at(i, 0), at(i, j), at(i, j + 1), color, mat)
}

/** Recorre una línea cada `paso` metros (ajustado para que acabe en punta). */
function cada(p: Float32Array, paso: number, f: (x: number, y: number, z: number, yaw: number, i: number) => void, mitad = false) {
  const n = p.length / 3
  let L = 0
  for (let i = 1; i < n; i++) L += Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 2] - p[i * 3 - 1])
  const veces = Math.max(1, Math.round(L / paso)), d = L / veces
  let s = 0, i = 1, seg = 0, k = mitad ? 0.5 : 0
  for (; k <= veces + 1e-6 - (mitad ? 0.5 : 0); k++) {
    const meta = Math.min(k * d, L - 1e-4)
    for (; i < n; i++) {
      seg = Math.hypot(p[i * 3] - p[i * 3 - 3], p[i * 3 + 2] - p[i * 3 - 1])
      if (s + seg >= meta) break
      s += seg
    }
    if (i >= n) return
    const u = seg ? (meta - s) / seg : 0, a = i * 3 - 3, b = i * 3
    f(p[a] + (p[b] - p[a]) * u, p[a + 1] + (p[b + 1] - p[a + 1]) * u, p[a + 2] + (p[b + 2] - p[a + 2]) * u, Math.atan2(-(p[b + 2] - p[a + 2]), p[b] - p[a]), k)
  }
}

/** Parte de una línea que se ve de lejos (`m`), detalle cercano (`c`) y alambres (`hilo`). */
function linea(l: Linea, lejos: Malla, cerca: (x: number, z: number) => Malla, hilo: (x: number, z: number, a: number[], b: number[]) => void) {
  const { p, alto: h, ancho: w } = l
  const poste = (paso: number, f: (m: Malla, x: number, y: number, z: number, yaw: number) => void, mitad = false) =>
    cada(p, paso, (x, y, z, yaw) => f(cerca(x, z), x, y, z, yaw), mitad)
  const barra = (y: number, grueso: number, color: number, mat: number) =>
    extruir(lejos, p, [[grueso / 2, y - grueso / 2], [grueso / 2, y + grueso / 2], [-grueso / 2, y + grueso / 2], [-grueso / 2, y - grueso / 2]], color, mat, true)
  const alambre = (y: number) => {
    for (let i = 3; i < p.length; i += 3) hilo(p[i], p[i + 2], [p[i - 3], p[i - 2] + y, p[i - 1]], [p[i], p[i + 1] + y, p[i + 2]])
  }
  const color = (base: number[]) => base[l.variante % base.length]
  switch (l.tipo) {
    case 'bionda':
      // Doble onda de 31 cm con la cara a la izquierda de la línea; poste en C cada 4 m.
      extruir(lejos, p, [[0.05, 0.42], [0.13, 0.465], [0.13, 0.515], [0.05, 0.575], [0.13, 0.635], [0.13, 0.685], [0.05, 0.73]], GALVA, METAL)
      poste(4, (m, x, y, z, yaw) => {
        m.caja(x - 0.06 * Math.sin(yaw) * -1, y + 0.2, z - 0.06 * Math.cos(yaw) * -1, 0.06, 1, 0.1, GALVA, METAL, yaw)
      })
      break
    case 'biondaMadera':
      // Troncos de madera con alma de acero, en postes de madera.
      extruir(lejos, p, [[0.04, 0.44], [0.13, 0.44], [0.19, 0.5], [0.19, 0.6], [0.13, 0.66], [0.04, 0.66]], MADERA_V, MADERA, true)
      poste(4, (m, x, y, z, yaw) => m.cilindro(x, y - 0.3, z, 0.1, 0.09, 1.05, 7, MADERA_V, MADERA, yaw))
      break
    case 'pretil': {
      // Muro de puente de obra, con albardilla.
      extruir(lejos, p, [[w / 2, -0.15], [w / 2, h - 0.1], [-w / 2, h - 0.1], [-w / 2, -0.15]], color([0x8f897d, 0x99958a]), PIEDRA, false, true)
      extruir(lejos, p, [[w / 2 + 0.05, h - 0.1], [w / 2 + 0.05, h], [-w / 2 - 0.05, h], [-w / 2 - 0.05, h - 0.1]], HORMIGON, MATE, true, true)
      break
    }
    case 'barandilla': {
      const c = color([0x50585b, 0x3f5a49, 0x9fa5a8])
      for (const y of [h, 0.55, 0.12]) barra(y, y === h ? 0.06 : 0.04, c, METAL)
      poste(2, (m, x, y, z, yaw) => m.caja(x, y + h / 2 - 0.1, z, 0.05, h + 0.2, 0.05, c, METAL, yaw))
      poste(0.16, (m, x, y, z) => m.caja(x, y + h / 2 + 0.06, z, 0.014, h - 0.14, 0.014, c, METAL, 0, true))
      break
    }
    case 'muro': case 'muroSeco': case 'contencion': {
      const seco = l.tipo === 'muroSeco', c = color(seco ? [0x857f73, 0x7b766c] : [0x928b7e, 0x9c978b, 0x8a8378])
      extruir(lejos, p, [[w / 2, -0.5], [w / 2, h], [-w / 2, h], [-w / 2, -0.5]], c, PIEDRA, false, true)
      if (!seco) extruir(lejos, p, [[w / 2 + 0.04, h - 0.01], [w / 2 + 0.04, h + 0.07], [-w / 2 - 0.04, h + 0.07], [-w / 2 - 0.04, h - 0.01]], 0x86837b, MATE, true, true)
      break
    }
    case 'murete':
      extruir(lejos, p, [[w / 2, -0.4], [w / 2, h], [-w / 2, h], [-w / 2, -0.4]], HORMIGON, MATE, false, true)
      break
    case 'vallaAlambre':
      poste(2.5, (m, x, y, z, yaw) => m.cilindro(x, y - 0.1, z, 0.045, 0.04, h + 0.12, 5, 0x72675a, MADERA, yaw))
      for (const u of [0.3, 0.62, 0.95]) alambre(h * u)
      break
    case 'vallaMadera':
      poste(2.4, (m, x, y, z, yaw) => m.cilindro(x, y - 0.1, z, 0.065, 0.06, h + 0.16, 6, 0x6f5a42, MADERA, yaw))
      for (const u of [0.45, 0.9]) barra(h * u, 0.085, 0x76614a, MADERA)
      break
    case 'vallaMetal': {
      // Malla de simple torsión: postes, barra alta y alambres.
      const c = color([0x4b5d50, 0x8c9294])
      poste(2.5, (m, x, y, z, yaw) => m.caja(x, y + h / 2, z, 0.05, h, 0.05, c, METAL, yaw))
      barra(h, 0.035, c, METAL)
      for (let u = 0.12; u < 0.96; u += 0.14) alambre(h * u)
      break
    }
    case 'seto': {
      const c = color([0x3f5a2c, 0x4a6133, 0x35502f]), q = new Float32Array(p)
      // Caras algo irregulares para que no parezca un bloque.
      for (let i = 0; i < q.length; i += 3) q[i + 1] += (azar(p[i] + p[i + 2]) - 0.5) * 0.14
      extruir(lejos, q, [[w * 0.42, -0.2], [w * 0.52, h * 0.5], [w * 0.42, h * 0.93], [0, h], [-w * 0.42, h * 0.93], [-w * 0.52, h * 0.5], [-w * 0.42, -0.2]], c, SETO, false, true)
      break
    }
    case 'via': case 'viaPaso': case 'viaPuente': {
      if (l.tipo === 'via') extruir(lejos, p, [[2.5, -0.75], [1.65, -0.17], [-1.65, -0.17], [-2.5, -0.75]], 0x817a70, GRAVA)
      if (l.tipo === 'viaPuente') {
        // Tablero con su balasto, petos bajos y barandilla.
        extruir(lejos, p, [[1.9, -0.17], [-1.9, -0.17]], 0x817a70, GRAVA)
        extruir(lejos, p, [[2.2, -1.2], [2.2, 0.05], [1.9, 0.05], [1.9, -0.17]], 0x7d7a73, MATE)
        extruir(lejos, p, [[-1.9, -0.17], [-1.9, 0.05], [-2.2, 0.05], [-2.2, -1.2], [2.2, -1.2]], 0x7d7a73, MATE)
        for (const s of [-2.1, 2.1]) for (const y of [0.55, 1.05]) extruir(lejos, p, [[s, y], [s + 0.05, y], [s + 0.05, y + 0.05], [s, y + 0.05]], 0x50585b, METAL, true)
        poste(2, (m, x, y, z, yaw) => { for (const s of [-2.08, 2.08]) m.caja(x + s * Math.sin(yaw), y + 0.55, z + s * Math.cos(yaw), 0.05, 1, 0.05, 0x50585b, METAL, yaw) })
      }
      for (const s of [-0.7535, 0.7535]) {
        extruir(lejos, p, [[s + 0.036, -0.15], [s + 0.036, 0], [s - 0.036, 0], [s - 0.036, -0.15]], 0x6f5646, MATE)
        extruir(lejos, p, [[s + 0.03, 0.002], [s - 0.03, 0.002]], 0xb4b8ba, METAL)
      }
      if (l.tipo !== 'viaPaso') poste(0.6, (m, x, y, z, yaw) => m.caja(x, y - 0.17, z, 0.26, 0.09, 2.4, l.variante ? 0x6a5a49 : 0x9a968d, l.variante ? MADERA : MATE, yaw, true))
      break
    }
  }
}

let material: THREE.MeshStandardMaterial | null = null, hilos: THREE.LineBasicMaterial | null = null

/** Un solo material: el color va en cada vértice y el cuarto canal dice de qué es (piedra, madera, metal, seto). */
function materiales() {
  if (material && hilos) return { material, hilos }
  material = new THREE.MeshStandardMaterial({ vertexColors: true, side: THREE.DoubleSide, roughness: 0.9 })
  material.onBeforeCompile = (s) => {
    s.vertexShader = s.vertexShader
      .replace('#include <common>', '#include <common>\nvarying vec3 vSitio;\nvarying vec3 vCara;')
      .replace('#include <begin_vertex>', '#include <begin_vertex>\nvSitio = position;\nvCara = normal;')
    s.fragmentShader = s.fragmentShader
      .replace('#include <common>', `#include <common>
varying vec3 vSitio;
varying vec3 vCara;
float azarO(vec2 p) { return fract(sin(dot(p, vec2(127.1, 311.7))) * 43758.5453); }
float ruidoO(vec2 p) { vec2 i = floor(p), f = fract(p); f = f * f * (3. - 2. * f);
  return mix(mix(azarO(i), azarO(i + vec2(1, 0)), f.x), mix(azarO(i + vec2(0, 1)), azarO(i + 1.), f.x), f.y); }`)
      .replace('#include <color_fragment>', `
int mat = int(vColor.a * 255. + .5) / 30;
vec3 base = pow(vColor.rgb, vec3(2.2));
vec3 cara = normalize(vCara);
vec2 uvO = abs(cara.y) > .7 ? vSitio.xz : vec2(dot(vSitio.xz, normalize(vec2(-cara.z, cara.x) + 1e-5)), vSitio.y);
float lejosO = clamp(1. - length(fwidth(uvO)) * 9., 0., 1.);
if (mat == ${PIEDRA / 30}) {
  // Mampostería: hiladas de alto irregular con juntas oscuras.
  vec2 q = uvO * vec2(2.6, 4.6);
  q.y += ruidoO(vec2(q.x * .6, floor(q.y))) * .35;
  float fila = floor(q.y);
  q.x = q.x * (.7 + .6 * azarO(vec2(fila, 3.))) + azarO(vec2(fila, 7.)) * 5.;
  vec2 c = floor(q), f = fract(q);
  float junta = smoothstep(0., .13, min(min(f.x, 1. - f.x), min(f.y, 1. - f.y) * .7));
  float tono = .74 + .5 * azarO(c) + .18 * (ruidoO(uvO * 14.) - .5);
  base *= mix(1., mix(.48, tono, junta), .15 + .85 * lejosO);
  base = mix(base, base * vec3(1.06, 1., .9), azarO(c + 9.) * lejosO);
} else if (mat == ${GRAVA / 30}) {
  base *= mix(.95, .55 + .9 * azarO(floor(vSitio.xz * 21.) + floor(vSitio.y * 21.)), lejosO * .8 + .1) * (.85 + .3 * ruidoO(vSitio.xz * .9));
} else if (mat == ${MADERA / 30}) {
  base *= mix(1., .72 + .5 * ruidoO(vSitio.xz * 38. + vSitio.y * vec2(2.5)), lejosO);
} else if (mat == ${SETO / 30}) {
  float n = ruidoO(uvO * 11.) * .6 + ruidoO(uvO * 27.) * .4;
  base *= mix(.85, .35 + 1.15 * n, .3 + .7 * lejosO);
} else if (mat == ${MATE / 30}) {
  base *= mix(1., .88 + .24 * ruidoO(uvO * 3.1), .8);
}
diffuseColor.rgb *= base;`)
      .replace('#include <roughnessmap_fragment>', `float roughnessFactor = mat == ${METAL / 30} ? .42 : mat == ${TINTE / 30} ? .32 : mat == ${MADERA_LISA / 30} ? .7 : .92;`)
      .replace('#include <metalnessmap_fragment>', `float metalnessFactor = mat == ${METAL / 30} ? .55 : 0.;`)
  }
  material.customProgramCacheKey = () => 'objetos-mapa'
  hilos = new THREE.LineBasicMaterial({ color: NEGRO, transparent: true, opacity: 0.75, depthWrite: false })
  return { material, hilos }
}

interface Cuadro { puntos: Punto[]; malla: Malla; hilos: number[]; grupo: THREE.Group | null; x: number; z: number; lado: number; hasta: number }

const poner = (m: Malla, q: Punto) => {
  const modelo: Modelo | undefined = MODELOS[q.tipo]
  if (modelo) m.modelo(modelo, q.x, q.y, q.z, q.yaw, q.escala, PINTURAS[q.variante % PINTURAS.length])
}

function mallaDe(m: Malla, sombra: boolean) {
  const mesh = new THREE.Mesh(m.geometria(), materiales().material)
  mesh.castShadow = sombra
  mesh.receiveShadow = true
  return mesh
}
function hilosDe(a: number[]) {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.Float32BufferAttribute(a, 3))
  return new THREE.LineSegments(g, materiales().hilos)
}

/** Grupo con los objetos de una pieza, en coordenadas relativas a su esquina. Hay que llamar a `actualizar` al moverse. */
export function construir(tablas: Tables, _contexto?: unknown): THREE.Object3D | null {
  if (!tablas['obj/p'] && !tablas['obj/lt'] && !tablas['obj/c']) return null
  const grupo = new THREE.Group(), lejos = new Malla(), alambres: number[] = []
  grupo.name = 'objetos'
  const cuadros = new Map<number, Cuadro>()
  const cuadro = (x: number, z: number, lado = 128, hasta = CERCA) => {
    const n = 512 / lado, i = Math.max(0, Math.min(n - 1, Math.floor(x / lado))), j = Math.max(0, Math.min(n - 1, Math.floor(z / lado))), k = lado * 100 + i * 4 + j
    let c = cuadros.get(k)
    if (!c) cuadros.set(k, (c = { puntos: [], malla: new Malla(), hilos: [], grupo: null, x: (i + 0.5) * lado, z: (j + 0.5) * lado, lado, hasta }))
    return c
  }
  for (const q of puntos(tablas)) {
    if (GRANDES.has(q.tipo)) poner(lejos, q)
    else if (MEDIANOS.has(q.tipo)) cuadro(q.x, q.z, 256, MEDIA).puntos.push(q)
    else cuadro(q.x, q.z).puntos.push(q)
  }
  for (const l of lineas(tablas)) linea(l, lejos, (x, z) => cuadro(x, z).malla, (x, z, a, b) => cuadro(x, z).hilos.push(...a, ...b))
  cables(tablas, (a, b) => alambres.push(...a, ...b), (tipo, x, y, z, yaw) => {
    const q = { tipo, x, y, z, yaw, escala: 1, variante: 0 }
    if (GRANDES.has(tipo)) poner(lejos, q)
    else cuadro(x, z, 256, MEDIA).puntos.push(q)
  })
  if (lejos.triangulos) grupo.add(mallaDe(lejos, true))
  if (alambres.length) grupo.add(hilosDe(alambres))
  grupo.userData.cuadros = [...cuadros.values()]
  return grupo
}

/** Muestra lo pequeño y lo mediano cerca de (x, z), en coordenadas de la pieza; `alcance` multiplica las distancias. Basta llamarla unas pocas veces por segundo. */
export function actualizar(grupo: THREE.Object3D, x: number, z: number, alcance = 1): void {
  for (const c of (grupo.userData.cuadros ?? []) as Cuadro[]) {
    const d = Math.hypot(Math.max(0, Math.abs(x - c.x) - c.lado / 2), Math.max(0, Math.abs(z - c.z) - c.lado / 2)), ver = d < c.hasta * alcance
    if (ver && !c.grupo) {
      c.grupo = new THREE.Group()
      for (const q of c.puntos) poner(c.malla, q)
      if (c.malla.triangulos) c.grupo.add(mallaDe(c.malla, true))
      if (c.hilos.length) c.grupo.add(hilosDe(c.hilos))
      c.puntos = []
      c.hilos = []
      c.malla = new Malla()
      grupo.add(c.grupo)
      c.grupo.updateMatrixWorld(true)
    }
    if (c.grupo) c.grupo.visible = ver
  }
}

/** Libera la memoria de una pieza que se quita. Los materiales son comunes y se quedan. */
export function liberar(grupo: THREE.Object3D): void {
  grupo.traverse((o) => { if (o instanceof THREE.Mesh || o instanceof THREE.LineSegments) o.geometry.dispose() })
  grupo.userData.cuadros = []
}

/** Obstáculo: caja (medias medidas `hx`, `hy`, `hz`; `hx` a lo largo del rumbo) o cilindro (`hx` radio, `hy` media altura). Giro: `yaw` y después `pitch`. */
export interface Choque { forma: 'caja' | 'cilindro'; x: number; y: number; z: number; hx: number; hy: number; hz: number; yaw: number; pitch: number }

/** Radio y altura de los obstáculos redondos; medidas enteras [largo x, alto, ancho z] de los demás. */
const REDONDOS: Record<string, [number, number]> = {
  farolaBrazo: [0.1, 3], farolaPueblo: [0.12, 3], farolaBaja: [0.08, 3], posteMadera: [0.16, 3], posteHormigon: [0.2, 3], catenaria: [0.18, 3], papelera: [0.25, 0.9], iglu: [0.65, 1.6],
  cruz: [0.5, 1.8], cruzHierro: [0.3, 1.8], bolardo: [0.09, 0.9], espejo: [0.05, 2], semaforo: [0.1, 3], hidrante: [0.15, 0.9], pilonaSilla: [0.4, 3], pilonaCabina: [0.5, 3], pilonaArrastre: [0.2, 3], canon: [0.3, 2], barreraTren: [0.3, 1.2], barreraElevadiza: [0.2, 1.1],
}
const CAJAS: Record<string, [number, number, number]> = {
  posteCelosia: [0.8, 3, 0.8], torre: [4.2, 3, 4.2], torreDoble: [4.8, 3, 4.8], banco: [0.6, 0.8, 1.7], bancoPiedra: [0.5, 0.45, 1.6], contenedor: [1.1, 1.4, 1.5], fuente: [1.3, 1.5, 1.3], abrevadero: [0.9, 0.7, 2.6], buzon: [0.4, 1.4, 0.45],
  marquesina: [1.5, 2.4, 3.6], marquesinaPueblo: [2, 2.6, 3.4], memorial: [2.2, 3.2, 2.2], bloque: [0.8, 0.8, 1.4], verjaMetal: [0.1, 1.2, 4], verjaMadera: [0.1, 1.2, 4], mesaPicnic: [1.6, 0.8, 1.9], columpio: [1.6, 2.2, 3.4], tobogan: [3, 1.8, 0.7], surtidor: [0.6, 1.6, 1],
  cocheCompacto: [3.9, 1.4, 1.7], cocheFamiliar: [4.6, 1.4, 1.8], cocheTodoterreno: [4.5, 1.6, 1.85], furgoneta: [5.2, 2.1, 1.95], jardinera: [0.5, 0.6, 1.2], tope: [0.8, 1.1, 2.4], cargador: [0.35, 1.5, 0.5], armario: [0.4, 1.2, 0.9], antena: [1.6, 3, 1.6],
}
const GRUESO: Record<string, [number, number]> = { bionda: [0.28, 0.78], biondaMadera: [0.3, 0.75], barandilla: [0.1, 0], vallaAlambre: [0.1, 0], vallaMadera: [0.14, 0], vallaMetal: [0.1, 0] }

/** Obstáculos de una pieza, en sus coordenadas. Sin gráficos. */
export function choques(tablas: Tables): Choque[] {
  const out: Choque[] = []
  const caja = (x: number, y: number, z: number, [l, h, w]: [number, number, number], yaw: number, pitch = 0) =>
    out.push({ forma: 'caja', x, y, z, hx: l / 2, hy: h / 2, hz: w / 2, yaw, pitch })
  for (const q of puntos(tablas)) {
    const r = REDONDOS[q.tipo], c = CAJAS[q.tipo]
    if (r) out.push({ forma: 'cilindro', x: q.x, y: q.y + r[1] / 2, z: q.z, hx: r[0], hy: r[1] / 2, hz: r[0], yaw: q.yaw, pitch: 0 })
    else if (c) caja(q.x, q.y + (c[1] * q.escala) / 2, q.z, [c[0] * q.escala, c[1] * q.escala, c[2] * q.escala], q.yaw)
    else if (q.tipo === 'lavadero') {
      // Cubierta sobre cuatro pilares y la pila en medio.
      for (const dx of [-2, 2]) for (const dz of [-2.6, 2.6]) out.push({ forma: 'cilindro', x: q.x + dx * Math.cos(q.yaw) + dz * Math.sin(q.yaw), y: q.y + 1.2, z: q.z - dx * Math.sin(q.yaw) + dz * Math.cos(q.yaw), hx: 0.15, hy: 1.2, hz: 0.15, yaw: 0, pitch: 0 })
      caja(q.x, q.y + 0.35, q.z, [2, 0.7, 3.8], q.yaw)
    } else if (q.tipo === 'marquesinaGasolina') {
      for (const dz of [-3.2, 3.2]) out.push({ forma: 'cilindro', x: q.x + dz * Math.sin(q.yaw), y: q.y + 2, z: q.z + dz * Math.cos(q.yaw), hx: 0.2, hy: 2, hz: 0.2, yaw: 0, pitch: 0 })
    }
  }
  for (const l of lineas(tablas)) {
    if (l.tipo.startsWith('via')) continue
    const [w, h] = GRUESO[l.tipo] ?? [l.ancho, 0], alto = h || l.alto, p = l.p
    for (let i = 3; i < p.length; i += 3) {
      const dx = p[i] - p[i - 3], dy = p[i + 1] - p[i - 2], dz = p[i + 2] - p[i - 1], L = Math.hypot(dx, dz)
      if (L < 0.05) continue
      caja((p[i] + p[i - 3]) / 2, (p[i + 1] + p[i - 2]) / 2 + alto / 2, (p[i + 2] + p[i - 1]) / 2, [Math.hypot(L, dy) + 0.05, alto, w], Math.atan2(-dz, dx), Math.atan2(dy, L))
    }
  }
  return out
}
