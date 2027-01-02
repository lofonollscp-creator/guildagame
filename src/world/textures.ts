import * as THREE from 'three'
import { clamp, lerp, makeRandom } from '../core/math'

/** Texturas generadas por código: el proyecto no usa imágenes de terceros. */

/** Ruido que encaja consigo mismo en los bordes. */
function tileNoise(size: number, cells: number, seed: number): Float32Array {
  const rnd = makeRandom(seed)
  const g = Float32Array.from({ length: cells * cells }, rnd)
  const out = new Float32Array(size * size)
  for (let y = 0; y < size; y++) {
    const fy = (y / size) * cells, iy = Math.floor(fy), ty = fy - iy, v = ty * ty * (3 - 2 * ty)
    const r0 = (iy % cells) * cells, r1 = ((iy + 1) % cells) * cells
    for (let x = 0; x < size; x++) {
      const fx = (x / size) * cells, ix = Math.floor(fx), tx = fx - ix, u = tx * tx * (3 - 2 * tx)
      const c0 = ix % cells, c1 = (ix + 1) % cells
      out[y * size + x] = lerp(lerp(g[r0 + c0], g[r0 + c1], u), lerp(g[r1 + c0], g[r1 + c1], u), v)
    }
  }
  return out
}

function canvasOf(w: number, h = w): [HTMLCanvasElement, CanvasRenderingContext2D] {
  const c = document.createElement('canvas')
  c.width = w
  c.height = h
  return [c, c.getContext('2d')!]
}

function finish(canvas: HTMLCanvasElement, srgb: boolean, repeat = true): THREE.CanvasTexture {
  const t = new THREE.CanvasTexture(canvas)
  t.colorSpace = srgb ? THREE.SRGBColorSpace : THREE.NoColorSpace
  if (repeat) t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.anisotropy = 8
  return t
}

function pixels(size: number, srgb: boolean, f: (i: number) => [number, number, number]): THREE.CanvasTexture {
  const [c, g] = canvasOf(size)
  const img = g.createImageData(size, size)
  for (let i = 0; i < size * size; i++) {
    const [r, gg, b] = f(i)
    img.data[i * 4] = r
    img.data[i * 4 + 1] = gg
    img.data[i * 4 + 2] = b
    img.data[i * 4 + 3] = 255
  }
  g.putImageData(img, 0, 0)
  return finish(c, srgb)
}

function normalFrom(height: Float32Array, size: number, strength: number): THREE.CanvasTexture {
  return pixels(size, false, (i) => {
    const x = i % size, y = (i / size) | 0
    const l = height[y * size + ((x + size - 1) % size)], r = height[y * size + ((x + 1) % size)]
    const u = height[((y + size - 1) % size) * size + x], d = height[((y + 1) % size) * size + x]
    const nx = (l - r) * strength, ny = (d - u) * strength
    const k = 127.5 / Math.hypot(nx, ny, 1)
    return [nx * k + 127.5, ny * k + 127.5, k + 127.5]
  })
}

export interface Pbr { map: THREE.Texture; normalMap: THREE.Texture; roughnessMap?: THREE.Texture }

/** Aglomerado: áridos claros y oscuros sobre betún. Cubre 4 x 4 m. */
export function asphaltTextures(): Pbr {
  const N = 1024
  const stones = tileNoise(N, 400, 1), fine = tileNoise(N, 511, 2), tone = tileNoise(N, 300, 3)
  const mid = tileNoise(N, 40, 4), wide = tileNoise(N, 7, 5)
  const h = new Float32Array(N * N)
  for (let i = 0; i < h.length; i++) h[i] = clamp((stones[i] - 0.28) * 2, 0, 1) * 0.75 + fine[i] * 0.25
  // Grietas selladas: líneas finas y oscuras que vagan por la baldosa.
  const crack = new Float32Array(N * N)
  const rnd = makeRandom(12)
  for (let k = 0; k < 3; k++) {
    let x = rnd() * N, y = rnd() * N, a = rnd() * 6.28
    for (let s = 0; s < 500; s++) {
      a += (rnd() - 0.5) * 0.5
      x = (x + Math.cos(a) + N) % N
      y = (y + Math.sin(a) + N) % N
      for (let d = -1; d <= 1; d++) crack[(((y | 0) + d + N) % N) * N + (x | 0)] = d === 0 ? 0.55 : 0.25
    }
  }
  const map = pixels(N, true, (i) => {
    const aggregate = h[i] * (0.55 + tone[i] * 0.9)
    const v = (74 + aggregate * 36 + (mid[i] - 0.5) * 12 + (wide[i] - 0.5) * 14) * (1 - crack[i])
    return [v * 1.0, v * 0.995, v * 0.975]
  })
  const roughnessMap = pixels(N, false, (i) => {
    const r = clamp(0.95 - h[i] * 0.16 - (wide[i] - 0.5) * 0.12, 0, 1) * 255
    return [0, r, 0]
  })
  return { map, normalMap: normalFrom(h, N, 1.5), roughnessMap }
}

export function gravelTextures(): Pbr {
  const N = 512
  const a = tileNoise(N, 110, 21), b = tileNoise(N, 250, 22), c = tileNoise(N, 9, 23), t = tileNoise(N, 90, 24)
  const h = new Float32Array(N * N)
  for (let i = 0; i < h.length; i++) h[i] = a[i] * 0.7 + b[i] * 0.3
  const map = pixels(N, true, (i) => {
    const v = 70 + h[i] * 85 + (c[i] - 0.5) * 30
    const g = clamp((c[i] - 0.55) * 3, 0, 1) * 0.35
    return [v * (1 + t[i] * 0.06) * (1 - g * 0.5), v * 0.95, v * (0.84 - g * 0.5)]
  })
  return { map, normalMap: normalFrom(h, N, 2.6) }
}

/** Hierba de cuneta: matas verdes y secas. Cubre 5 x 5 m. */
export function grassTextures(): Pbr {
  const N = 1024
  const [c, g] = canvasOf(N)
  g.fillStyle = '#3d4424'
  g.fillRect(0, 0, N, N)
  const rnd = makeRandom(44)
  const tuft = tileNoise(N, 14, 45)
  for (let k = 0; k < 42000; k++) {
    const x = rnd() * N, y = rnd() * N
    const m = tuft[(y | 0) * N + (x | 0)]
    const dry = clamp((m - 0.5) * 2.2 + (rnd() - 0.5) * 0.7, 0, 1)
    const l = 0.6 + rnd() * 0.65
    g.strokeStyle = `rgb(${lerp(70, 134, dry) * l},${lerp(92, 122, dry) * l},${lerp(38, 66, dry) * l})`
    g.lineWidth = 1 + rnd() * 1.4
    const a = rnd() * 6.28, len = 6 + rnd() * 15
    // Se repite en los bordes para que la baldosa encaje.
    for (const ox of x < 24 ? [0, N] : x > N - 24 ? [0, -N] : [0]) for (const oy of y < 24 ? [0, N] : y > N - 24 ? [0, -N] : [0]) {
      g.beginPath()
      g.moveTo(x + ox, y + oy)
      g.lineTo(x + ox + Math.cos(a) * len, y + oy + Math.sin(a) * len)
      g.stroke()
    }
  }
  const d = g.getImageData(0, 0, N, N).data
  const h = new Float32Array(N * N)
  for (let i = 0; i < h.length; i++) h[i] = d[i * 4 + 1] / 150
  return { map: finish(c, true), normalMap: normalFrom(h, N, 1.4) }
}

/** Losas de acera de 50 cm, en una baldosa de 2 m. */
export function pavingTextures(): Pbr {
  const N = 512, B = N / 4
  const grain = tileNoise(N, 200, 61), stain = tileNoise(N, 10, 62)
  const rnd = makeRandom(63)
  const tones = Array.from({ length: 16 }, () => 0.9 + rnd() * 0.18)
  const h = new Float32Array(N * N)
  for (let i = 0; i < h.length; i++) {
    const x = i % B, y = ((i / N) | 0) % B
    h[i] = Math.min(x, y, B - x, B - y) < 2 ? 0 : 0.8 + grain[i] * 0.2
  }
  const map = pixels(N, true, (i) => {
    const t = tones[(((i / N / B) | 0) % 4) * 4 + (((i % N) / B) | 0)]
    const v = (h[i] === 0 ? 70 : 142 * t + (grain[i] - 0.5) * 26) + (stain[i] - 0.5) * 26
    return [v, v * 0.97, v * 0.92]
  })
  return { map, normalMap: normalFrom(h, N, 2) }
}

/** Un vano de fachada (ventana con contraventanas) de una planta. */
export function facadeTexture(style: number): THREE.CanvasTexture {
  const W = 256, H = 256
  const [c, g] = canvasOf(W, H)
  const plaster = ['#cfc4ae', '#c9b79a', '#b9b3a6', '#d6cfc0'][style]
  const shutter = ['#5b6b58', '#6b4a35', '#49596b', '#7a6a55'][style]
  const rnd = makeRandom(90 + style)
  g.fillStyle = plaster
  g.fillRect(0, 0, W, H)
  for (let k = 0; k < 2600; k++) {
    g.fillStyle = `rgba(${rnd() < 0.5 ? '40,34,26' : '255,250,238'},${rnd() * 0.07})`
    g.fillRect(rnd() * W, rnd() * H, 2 + rnd() * 22, 1 + rnd() * 6)
  }
  const x = 92, y = 62, w = 72, h = 112
  g.fillStyle = '#a89d8a'
  g.fillRect(x - 9, y - 9, w + 18, h + 20)
  g.fillStyle = '#23282c'
  g.fillRect(x, y, w, h)
  const sky = g.createLinearGradient(0, y, 0, y + h)
  sky.addColorStop(0, 'rgba(170,190,205,.55)')
  sky.addColorStop(1, 'rgba(70,80,85,.15)')
  g.fillStyle = sky
  g.fillRect(x, y, w, h)
  g.fillStyle = '#ddd6c8'
  g.fillRect(x + w / 2 - 3, y, 6, h)
  for (const k of [0, 0.33, 0.66]) g.fillRect(x, y + h * k, w, 4)
  g.fillStyle = shutter
  for (const sx of [x - 48, x + w + 9]) {
    g.fillRect(sx, y - 4, 39, h + 8)
    g.fillStyle = 'rgba(0,0,0,.28)'
    for (let k = 0; k < 15; k++) g.fillRect(sx + 4, y + k * 7.6, 31, 2.4)
    g.fillStyle = shutter
  }
  g.fillStyle = 'rgba(0,0,0,.22)'
  g.fillRect(x - 9, y + h + 11, w + 18, 4)
  return finish(c, true)
}

export function slateTexture(): THREE.CanvasTexture {
  const N = 512
  const [c, g] = canvasOf(N)
  const rnd = makeRandom(77)
  g.fillStyle = '#2b2f34'
  g.fillRect(0, 0, N, N)
  const rows = 16, H = N / rows, W = N / 12
  for (let r = 0; r < rows; r++) for (let k = -1; k < 13; k++) {
    const v = 62 + rnd() * 34
    g.fillStyle = `rgb(${v},${v * 1.04},${v * 1.1})`
    g.fillRect(k * W + (r % 2) * (W / 2) + 1, r * H + 1, W - 2, H - 3)
  }
  return finish(c, true)
}

/** Silueta de árbol con transparencia: 0 abeto, 1 frondosa suelta, 2 frondosa de bosque, con copa casi hasta el suelo. */
export function treeTexture(kind: number): THREE.CanvasTexture {
  const W = 512, H = 1024
  const [c, g] = canvasOf(W, H)
  const rnd = makeRandom(200 + kind)
  g.fillStyle = '#3c3025'
  g.fillRect(W / 2 - (kind === 2 ? 8 : 13), H * (kind ? 0.5 : 0.3), kind === 2 ? 16 : 26, H)
  const leaf = (x: number, y: number, r: number, light: number) => {
    const base = kind === 2 ? [88, 108, 52] : kind ? [74, 96, 42] : [38, 62, 42]
    g.fillStyle = `rgb(${base.map((v) => v * light).join(',')})`
    g.beginPath()
    g.ellipse(x, y, r, r * (kind ? 0.75 : 0.34), (rnd() - 0.5) * 1.4, 0, 6.29)
    g.fill()
  }
  if (kind === 0) {
    for (let k = 0; k < 7000; k++) {
      const t = Math.pow(rnd(), 0.62)
      const tier = 0.72 + 0.28 * Math.abs(((t * 13) % 1) - 0.1)
      const half = t * W * 0.43 * tier
      const q = (rnd() * 2 - 1)
      leaf(W / 2 + q * half, 24 + t * (H - 130) + Math.abs(q) * 26, 5 + rnd() * 11, 0.5 + rnd() * 0.75 - Math.abs(q) * 0.05)
    }
  } else {
    const blobs = Array.from({ length: kind === 2 ? 70 : 34 }, () => {
      if (kind === 2) {
        // Copa ovalada e irregular: más ancha a media altura y con huecos abajo.
        const t = rnd(), half = W * 0.37 * Math.sin(Math.PI * (0.14 + 0.78 * t)) ** 0.8
        return [W / 2 + (rnd() * 2 - 1) * half, H * (0.07 + 0.82 * t), W * (0.06 + rnd() * 0.075)]
      }
      const a = rnd() * 6.28, r = Math.sqrt(rnd())
      return [W / 2 + Math.cos(a) * r * W * 0.33, H * 0.45 + Math.sin(a) * r * H * 0.33, W * (0.08 + rnd() * 0.09)]
    })
    for (let k = 0; k < (kind === 2 ? 24000 : 15000); k++) {
      const [bx, by, br] = blobs[(rnd() * blobs.length) | 0]
      const a = rnd() * 6.28, r = Math.sqrt(rnd()) * br
      const dy = Math.sin(a) * r
      leaf(bx + Math.cos(a) * r, by + dy, 3 + rnd() * 6, 0.72 - (dy / br) * 0.3 + rnd() * 0.45)
    }
  }
  const t = finish(c, true, false)
  t.generateMipmaps = true
  return t
}

/** Placa con un número (marcas de 100 m). */
export function numberTexture(text: string): THREE.CanvasTexture {
  const [c, g] = canvasOf(256, 128)
  g.fillStyle = '#f2f2ee'
  g.fillRect(0, 0, 256, 128)
  g.strokeStyle = '#1b1b1b'
  g.lineWidth = 7
  g.strokeRect(8, 8, 240, 112)
  g.fillStyle = '#1b1b1b'
  g.font = 'bold 76px sans-serif'
  g.textAlign = 'center'
  g.textBaseline = 'middle'
  g.fillText(text, 128, 70)
  return finish(c, true, false)
}
