import * as THREE from 'three'
import { makeRandom } from '../../core/math'
import type { Arboles } from './pieza'

/** Hasta dónde se ve el árbol con volumen y sombra; más allá, una lámina que mira a la cámara. */
const CERCA = 85
const MAX = 2600

/** Un árbol en 512 x 1024: 0 conífera, 1 y 2 frondosas, 3 matorral. Ramas de atrás adelante, con la luz desde arriba. */
function dibujar(g: CanvasRenderingContext2D, kind: number): void {
  const rnd = makeRandom(700 + kind), W = 512, H = 1024
  const tono = [[58, 84, 50], [98, 114, 54], [88, 110, 58], [96, 108, 58]][kind]
  const hoja = (x: number, y: number, r: number, a: number, l: number) => {
    g.fillStyle = `rgb(${tono.map((v) => Math.min(255, v * l)).join(',')})`
    g.beginPath()
    g.ellipse(x, y, r, r * 0.55, a, 0, 6.29)
    g.fill()
  }
  g.strokeStyle = '#3a3028'
  g.lineCap = 'round'
  const rama = (x: number, y: number, a: number, len: number, w: number, n: number) => {
    const x2 = x + Math.cos(a) * len, y2 = y - Math.sin(a) * len
    g.lineWidth = w
    g.beginPath(); g.moveTo(x, y); g.lineTo(x2, y2); g.stroke()
    if (n) for (let k = 0; k < 3; k++) rama(x + (x2 - x) * (0.5 + k * 0.24), y + (y2 - y) * (0.5 + k * 0.24), a + (rnd() - 0.5) * 1.7, len * 0.62, w * 0.55, n - 1)
  }
  if (kind === 0) {
    g.fillStyle = '#3a3028'
    g.fillRect(W / 2 - 9, 200, 18, H - 200)
    // Pisos de ramas caídas, más largos hacia abajo.
    for (let y = 30; y < H - 60; y += 9) {
      const t = (y - 30) / (H - 90), half = (14 + t ** 0.85 * W * 0.43) * (0.72 + 0.34 * Math.abs(((t * 15) % 1) - 0.15))
      for (const lado of [-1, 1]) for (let k = 0; k < 5; k++) {
        const len = half * (0.55 + rnd() * 0.5), droop = 0.22 + rnd() * 0.25, y0 = y + rnd() * 14
        for (let u = 0; u < len; u += 5) {
          const q = u / len
          hoja(W / 2 + lado * u, y0 + u * droop - q * q * 8 + (rnd() - 0.5) * 7, 4 + rnd() * 6, lado * (0.5 + rnd() * 0.5), (0.4 + 0.5 * q + rnd() * 0.4) * (0.75 + 0.25 * (1 - t)))
        }
      }
    }
    return
  }
  const bajo = kind === 3, cy = bajo ? 620 : 440, ry = bajo ? 360 : 400, rx = bajo ? 235 : 205
  rama(W / 2, H, 1.57 + (rnd() - 0.5) * 0.1, bajo ? 250 : 430, bajo ? 12 : 22, 4)
  const copas = Array.from({ length: bajo ? 90 : 130 }, () => {
    const a = rnd() * 6.283, r = Math.sqrt(rnd())
    const y = cy + Math.sin(a) * r * ry, ancho = 1 - 0.25 * Math.max(0, (y - cy) / ry)
    return { x: W / 2 + Math.cos(a) * r * rx * ancho * (0.88 + rnd() * 0.2), y, r: 24 + rnd() * 34, z: rnd() }
  }).sort((a, b) => a.z - b.z)
  for (const c of copas) {
    const fondo = 0.42 + 0.35 * c.z + 0.2 * (1 - (c.y - cy + ry) / (2 * ry))
    for (let k = 0; k < 190; k++) {
      const a = rnd() * 6.283, r = Math.sqrt(rnd()) * c.r * (1 + 0.35 * rnd()), dy = Math.sin(a) * r * 0.72
      hoja(c.x + Math.cos(a) * r, c.y + dy, 2.2 + rnd() * 4.2, rnd() * 3.14, fondo * (1.02 - (dy / c.r) * 0.55) + (rnd() - 0.5) * 0.3)
    }
  }
}

/** Láminas juntas: conífera, dos frondosas y matorral. */
function lamina(): THREE.CanvasTexture {
  const c = document.createElement('canvas')
  c.width = 2048
  c.height = 1024
  const g = c.getContext('2d')!
  for (let k = 0; k < 4; k++) {
    g.save()
    g.beginPath(); g.rect(k * 512 + 2, 0, 508, 1024); g.clip()
    g.translate(k * 512, 0)
    dibujar(g, k)
    g.restore()
  }
  const t = new THREE.CanvasTexture(c)
  t.colorSpace = THREE.SRGBColorSpace
  t.anisotropy = 4
  return t
}

const COMUN = `
attribute vec3 iPos;
attribute vec4 iDato;
attribute vec4 iRgb;
uniform vec3 uCentro;
varying vec2 vUvA;
varying vec3 vTinte;
varying float vAlto;
// Medidas: la altura es la medida; la copa, proporcionada.
vec2 talla() {
  float h = iDato.x / 5.0, r = iDato.z / 255.0;
  float w = iDato.y < 0.5 ? h * (0.36 + 0.12 * r) + 0.6 : iDato.y < 1.5 ? 1.6 + h * (0.46 + 0.2 * r) : h * (1.3 + 0.7 * r);
  return vec2(w, h * 1.06 + 0.25);
}
void pintar(vec2 u) {
  float r = fract(iDato.z / 255.0 * 7.0);
  float col = iDato.y < 0.5 ? 0.0 : iDato.y < 1.5 ? (r < 0.72 ? 1.0 : 2.0) : 3.0;
  float s = fract(iDato.z / 255.0 * 13.0) < 0.5 ? u.x : 1.0 - u.x;
  vUvA = vec2((col + clamp(s, 0.01, 0.99)) / 4.0, u.y);
  // La sombra de la foto no es color: se usa a medias la luz y, del tono, solo cuánto amarillea.
  vec3 c = iRgb.rgb;
  float l = dot(c, vec3(1.0 / 3.0)) + 1.0;
  float light = clamp(0.62 + l / 190.0, 0.68, 1.25) * (0.86 + 0.28 * r), warm = clamp((c.r - c.b) / l, -0.1, 0.5);
  vTinte = iDato.y < 0.5 ? vec3(light * 0.95, light, light * 0.95) * 1.15
    : vec3(light * (0.82 + warm * 0.75), light * clamp(0.9 + (c.g - c.r) / l * 0.3, 0.85, 1.05), light * (0.8 - warm * 0.5));
  vAlto = u.y;
}`

const fragmento = (sh: { fragmentShader: string }) => {
  sh.fragmentShader = sh.fragmentShader
    .replace('#include <common>', '#include <common>\nvarying vec2 vUvA;\nvarying vec3 vTinte;\nvarying float vAlto;\nuniform sampler2D uLamina;')
    .replace('#include <map_fragment>', `
vec4 t = texture2D(uLamina, vUvA);
// De lejos la media de transparencia adelgaza la copa: se compensa con el nivel de detalle.
vec2 px = fwidth(vUvA) * vec2(2048.0, 1024.0);
t.a *= 1.0 + clamp(log2(max(px.x, px.y)), 0.0, 6.0) * 0.28;
if (t.a < 0.42) discard;
diffuseColor.rgb *= t.rgb * vTinte * (0.62 + 0.45 * vAlto);`)
    .replace('#include <normal_fragment_begin>', '#include <normal_fragment_begin>\nnormal = normalize(vNormal);')
    .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3(0.0);')
}

/** Árboles del mapa: una llamada de dibujo por pieza y un grupo cercano con volumen que acompaña al coche. */
export class Bosque {
  private tex = lamina()
  private centro = { value: new THREE.Vector3(1e9, 0, 0) }
  private lejos: THREE.MeshStandardMaterial
  private cerca: THREE.InstancedBufferGeometry
  readonly volumen: THREE.Mesh
  private at = new THREE.Vector3(1e9, 0, 0)
  private piezas = new Map<string, { a: Arboles; grupo: THREE.Object3D }>()

  constructor() {
    const uni = { uLamina: { value: this.tex }, uCentro: this.centro }
    this.lejos = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0.9, side: THREE.DoubleSide })
    this.lejos.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni)
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>${COMUN}`)
        .replace('#include <beginnormal_vertex>', `
vec3 pie = (modelMatrix * vec4(iPos, 1.0)).xyz;
vec2 haciaCam = normalize(cameraPosition.xz - pie.xz + vec2(1e-4, 0.0));
vec3 lado = vec3(haciaCam.y, 0.0, -haciaCam.x);
vec3 objectNormal = normalize(lado * position.x * 1.3 + vec3(haciaCam.x, 0.0, haciaCam.y) * 0.55 + vec3(0.0, 0.75, 0.0));`)
        .replace('#include <begin_vertex>', `
vec2 t2 = talla();
// Dentro del radio cercano lo dibuja el grupo con volumen.
float fuera = step(${CERCA}.0, distance(pie.xz, uCentro.xz));
vec3 transformed = iPos + (lado * position.x * t2.x + vec3(0.0, position.y * t2.y - 0.25, 0.0)) * fuera;
pintar(vec2(position.x + 0.5, position.y));`)
      fragmento(sh)
    }
    const planes = [0, 1, 2].map((k) => new THREE.PlaneGeometry(1, 1).translate(0, 0.5, 0).rotateY((k * Math.PI) / 3))
    const pos: number[] = [], uv: number[] = [], idx: number[] = []
    planes.forEach((g, k) => {
      pos.push(...(g.attributes.position.array as Float32Array))
      uv.push(...(g.attributes.uv.array as Float32Array))
      idx.push(...Array.from(g.index!.array, (i) => i + k * 4))
    })
    const g = (this.cerca = new THREE.InstancedBufferGeometry())
    g.setAttribute('position', new THREE.Float32BufferAttribute(pos, 3))
    g.setAttribute('uv', new THREE.Float32BufferAttribute(uv, 2))
    g.setAttribute('normal', new THREE.Float32BufferAttribute(pos.map((_, i) => (i % 3 === 1 ? 1 : 0)), 3))
    g.setIndex(idx)
    g.setAttribute('iPos', new THREE.InstancedBufferAttribute(new Float32Array(MAX * 3), 3))
    g.setAttribute('iDato', new THREE.InstancedBufferAttribute(new Uint8Array(MAX * 4), 4))
    g.setAttribute('iRgb', new THREE.InstancedBufferAttribute(new Uint8Array(MAX * 4), 4))
    g.instanceCount = 0
    const vertice = (s: string) => s.replace('#include <common>', `#include <common>${COMUN}`)
      .replace('#include <beginnormal_vertex>', '#include <beginnormal_vertex>\nfloat gi = iDato.z / 255.0 * 6.28;\nmat2 rot = mat2(cos(gi), -sin(gi), sin(gi), cos(gi));\nobjectNormal = normalize(vec3(rot * position.xz * 1.4, 0.75).xzy);')
    const puesto = 'vec2 t2 = talla();\nvec3 transformed = iPos + vec3(rot * position.xz * t2.x, position.y * t2.y - 0.25).xzy;\npintar(uv);'
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0.9, side: THREE.DoubleSide })
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni)
      sh.vertexShader = vertice(sh.vertexShader).replace('#include <begin_vertex>', puesto)
      fragmento(sh)
    }
    const sombra = new THREE.MeshDepthMaterial({ depthPacking: THREE.RGBADepthPacking, side: THREE.DoubleSide })
    sombra.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, uni)
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>${COMUN}`)
        .replace('#include <begin_vertex>', `float gi = iDato.z / 255.0 * 6.28;\nmat2 rot = mat2(cos(gi), -sin(gi), sin(gi), cos(gi));\n${puesto}`)
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vUvA;\nuniform sampler2D uLamina;')
        .replace('#include <map_fragment>', 'if (texture2D(uLamina, vUvA).a < 0.42) discard;')
    }
    this.volumen = new THREE.Mesh(g, mat)
    this.volumen.customDepthMaterial = sombra
    this.volumen.castShadow = this.volumen.receiveShadow = true
    this.volumen.frustumCulled = false
  }

  poner(clave: string, a: Arboles, grupo: THREE.Object3D): void {
    const g = new THREE.InstancedBufferGeometry()
    g.setAttribute('position', new THREE.Float32BufferAttribute([-0.5, 0, 0, 0.5, 0, 0, 0.5, 1, 0, -0.5, 1, 0], 3))
    g.setAttribute('normal', new THREE.Float32BufferAttribute([0, 1, 0, 0, 1, 0, 0, 1, 0, 0, 1, 0], 3))
    g.setIndex([0, 1, 2, 0, 2, 3])
    g.setAttribute('iPos', new THREE.InstancedBufferAttribute(a.pos, 3))
    g.setAttribute('iDato', new THREE.InstancedBufferAttribute(a.datos, 4))
    g.setAttribute('iRgb', new THREE.InstancedBufferAttribute(a.rgb, 4))
    g.instanceCount = a.pos.length / 3
    let lo = Infinity, hi = -Infinity
    for (let i = 1; i < a.pos.length; i += 3) { lo = Math.min(lo, a.pos[i]); hi = Math.max(hi, a.pos[i]) }
    g.boundingSphere = new THREE.Sphere(new THREE.Vector3(256, (lo + hi) / 2 + 10, 256), Math.hypot(370, (hi - lo) / 2 + 25))
    const m = new THREE.Mesh(g, this.lejos)
    m.name = 'arboles'
    m.receiveShadow = false
    grupo.add(m)
    this.piezas.set(clave, { a, grupo })
    this.at.x = 1e9
  }
  quitar(clave: string): void { this.piezas.delete(clave) }
  /** Fuerza a rehacer el grupo cercano, por ejemplo al mover el origen. */
  olvidar(): void { this.at.x = 1e9 }

  /** Rehace el grupo cercano cuando el coche se ha movido lo bastante. */
  seguir(p: THREE.Vector3): void {
    if (Math.hypot(p.x - this.at.x, p.z - this.at.z) < 14) return
    this.at.copy(p)
    this.centro.value.copy(p)
    const g = this.cerca
    const P = g.attributes.iPos as THREE.InstancedBufferAttribute, D = g.attributes.iDato as THREE.InstancedBufferAttribute, C = g.attributes.iRgb as THREE.InstancedBufferAttribute
    let n = 0
    for (const { a, grupo } of this.piezas.values()) {
      const ox = grupo.position.x, oz = grupo.position.z
      if (p.x < ox - CERCA || p.x > ox + 512 + CERCA || p.z < oz - CERCA || p.z > oz + 512 + CERCA) continue
      for (let i = 0; i < a.pos.length && n < MAX; i += 3) {
        const x = a.pos[i] + ox, z = a.pos[i + 2] + oz
        if ((x - p.x) ** 2 + (z - p.z) ** 2 >= CERCA * CERCA) continue
        P.setXYZ(n, x, a.pos[i + 1], z)
        const k = (i / 3) * 4
        for (let q = 0; q < 4; q++) { D.array[n * 4 + q] = a.datos[k + q]; C.array[n * 4 + q] = a.rgb[k + q] }
        n++
      }
    }
    g.instanceCount = n
    P.needsUpdate = D.needsUpdate = C.needsUpdate = true
  }
}
