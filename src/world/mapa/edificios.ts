/** Dibujo de los edificios: una malla por pieza, con todas las fachadas y cubiertas en una textura en capas. */
import * as THREE from 'three'
import { CAPAS, mallaEdificios, OCTETOS, type MallaEdificios } from './edificios-forma'
import type { Tables } from './format'

export { choquesEdificios, mallaEdificios, type Caja, type MallaEdificios } from './edificios-forma'

interface Indice { lado: number; columnas: number; capas: { nombre: string; vano?: number[]; fondo?: number; tinte?: number[] | null }[] }

const MATERIALES = CAPAS.indexOf('lamas_abierta'), HUECOS = CAPAS.length - MATERIALES
const capa = (n: (typeof CAPAS)[number]) => CAPAS.indexOf(n).toFixed(1)

const VERTICE = /* glsl */`
attribute vec4 aCapa; attribute vec4 aVano; attribute vec4 aRitmo; attribute vec4 aRitmo2; attribute vec4 aTinte; attribute vec4 aTinte2;
flat varying vec4 vCapa; flat varying vec4 vVano; flat varying vec4 vRitmo; flat varying vec4 vRitmo2; flat varying vec4 vTinte; flat varying vec4 vTinte2;
varying vec2 vMetros; varying vec3 vLugar; flat varying vec3 vCaraN;
vec3 aLineal(vec3 c) { return pow(c / 255.0, vec3(2.2)); }
`
const VERTICE_CUERPO = /* glsl */`
#include <begin_vertex>
vCapa = aCapa; vVano = aVano; vRitmo = aRitmo; vRitmo2 = aRitmo2;
vTinte = vec4(aLineal(aTinte.rgb), aTinte.a / 255.0); vTinte2 = vec4(aLineal(aTinte2.rgb), aTinte2.a / 100.0);
vMetros = uv; vLugar = (modelMatrix * vec4(position, 1.0)).xyz; vCaraN = mat3(modelMatrix) * normal;
`

const FRAGMENTO = /* glsl */`
uniform sampler2DArray uCapas;
uniform vec4 uVanos[${HUECOS}];
uniform vec4 uTintes[${HUECOS}];
uniform float uFondos[${HUECOS}];
flat varying vec4 vCapa; flat varying vec4 vVano; flat varying vec4 vRitmo; flat varying vec4 vRitmo2; flat varying vec4 vTinte; flat varying vec4 vTinte2;
varying vec2 vMetros; varying vec3 vLugar; flat varying vec3 vCaraN;
float edifAzar(vec2 p) { return fract(sin(dot(p, vec2(12.9898, 78.233)) + vCapa.z * 1.37) * 43758.5453); }
bool edifBit(float b) { return mod(floor(vCapa.y / b), 2.0) > 0.5; }
bool edifEn(vec4 r, vec2 p) { return p.x > r.x && p.x < r.z && p.y > r.y && p.y < r.w; }
`

const COLOR = /* glsl */`
float rugosidad = 0.92, metalico = 0.0, relieve = 0.0;
float capaRelieve = vCapa.x;
{
  vec2 m = vMetros;
  vec2 gx = dFdx(m), gy = dFdy(m);
  float lejos = length(gx) + length(gy);
  if (edifBit(16.0)) {
    vec4 r = textureGrad(uCapas, vec3(m.x / 2.6, 1.0 - m.y / 2.6, vCapa.x), gx * vec2(1.0, -1.0) / 2.6, gy * vec2(1.0, -1.0) / 2.6);
    // De lejos los barrotes se funden: el corte baja para que la barandilla no desaparezca.
    if (r.a < mix(0.45, 0.16, clamp(lejos * 12.0, 0.0, 1.0))) discard;
    diffuseColor.rgb = r.rgb;
    rugosidad = 0.6;
  } else {
    vec2 g1 = gx * vec2(1.0, -1.0) / 4.0, g2 = gy * vec2(1.0, -1.0) / 4.0;
    vec2 desvio = vec2(vCapa.z * 0.137, 0.0);
    #define EDIF_CAPA(l) textureGrad(uCapas, vec3(vec2(m.x, -m.y) / 4.0 + desvio, l), g1, g2)
    vec4 base = EDIF_CAPA(vCapa.x);
    vec3 col = base.rgb * vTinte.rgb * (edifBit(8.0) ? 4.6 : 1.0);
    relieve = 1.0;
    if (vCapa.x < 1.5) relieve = 0.35;
    float ancho = vRitmo.x / 40.0, alto = vRitmo.y / 40.0, largo = ancho * vRitmo.z;
    bool pared = vRitmo2.w < 239.0;
    float aleroV = vRitmo2.w / 4.0, dRemate = aleroV - m.y;
    // Manchas grandes, para que la repetición no se note.
    float mancha = textureGrad(uCapas, vec3(vLugar.xz * 0.031 + vLugar.y * 0.043, 1.0), gx * 0.03, gy * 0.03).r;
    col *= 0.72 + 0.34 * mancha;
    vec3 liso = col;
    if (pared) {
      if (edifBit(4.0) && vRitmo2.z > 0.5 && m.y > aleroV) { col = EDIF_CAPA(${capa('tabla_oscura')}).rgb * 1.25; capaRelieve = ${capa('tabla_oscura')}; }
      if (edifBit(1.0) && vRitmo.z > 0.5) {
        float lado = min(m.x, largo - m.x), pieza = mod(floor(m.y / 0.4), 2.0);
        float t = 1.0 - smoothstep(0.0, 0.02, lado - 0.3 - 0.16 * pieza);
        if (m.y < aleroV) {
          vec3 s = EDIF_CAPA(${capa('silleria')}).rgb * (1.0 - 0.35 * smoothstep(0.018, 0.0, abs(fract(m.y / 0.4) - 0.5) * 0.4 - 0.19 < 0.0 ? 1.0 : 0.0));
          col = mix(col, s, t * 0.85);
        }
      }
      if (edifBit(2.0) && m.y > 0.5) {
        float f = m.y - floor(m.y / alto + 0.5) * alto;
        float banda = smoothstep(0.13, 0.11, abs(f - 0.02));
        col = mix(col, EDIF_CAPA(${capa('silleria')}).rgb * (f > 0.07 ? 1.12 : 1.0), banda * 0.9);
        col *= 1.0 - 0.35 * smoothstep(0.1, 0.0, abs(f + 0.16));
      }
      if (vCapa.w < 254.0 && m.y < vTinte2.a) {
        vec4 z = EDIF_CAPA(vCapa.w);
        col = z.rgb * (1.0 - 0.3 * smoothstep(0.06, 0.0, vTinte2.a - m.y)); capaRelieve = vCapa.w; relieve = 1.0;
      }
      // Salpicaduras abajo y sombra del alero arriba.
      float mugre = smoothstep(0.9, 0.0, m.y + 0.5 * mancha - 0.3);
      col *= 1.0 - 0.3 * mugre;
      if (vRitmo2.z < 0.5) col *= 0.66 + 0.34 * smoothstep(-0.1, 0.9, dRemate);

      if (vRitmo.z > 0.5) {
        vec2 id = floor(vec2(m.x / ancho, m.y / alto));
        vec2 p = vec2(m.x - (id.x + 0.5) * ancho, m.y - id.y * alto);
        float fila0 = vRitmo2.x - 128.0, l = 255.0, az = edifAzar(id);
        if (id.x >= 0.0 && id.x < vRitmo.z && id.y >= fila0) {
          float idPuerta = mod(vRitmo2.y, 16.0), idCochera = floor(vRitmo2.y / 16.0);
          if (id.y < vRitmo.w) {
            bool balcon = id.y > 0.5 && (edifBit(128.0) || edifBit(64.0) && mod(id.y, 2.0) > 0.5);
            l = id.y < fila0 + 0.5 ? vVano.x : vVano.y;
            if (id.y > fila0 + 0.5 && vVano.z < 254.0) {
              if (balcon) l = vVano.z;
              else if (!edifBit(64.0) && !edifBit(128.0) && az < 0.2) l = vVano.z;
            }
            if (!balcon && edifAzar(id + 31.7) > vTinte.a) l = 255.0;
            if (id.y < fila0 + 0.5 && vVano.w < 254.0) {
              if (id.x == idPuerta) l = vVano.w;
              else if (id.x == idCochera && idCochera < 14.5) l = ancho > 2.3 ? (edifBit(32.0) ? ${capa('garaje')} : ${capa('porton')}) : l;
            }
          } else if (vRitmo2.z > 0.5) {
            // Hastial: solo donde cabe bajo el tejado.
            float sube = (id.y * alto + 2.4 - aleroV) / (vRitmo2.z / 10.0);
            if (abs((id.x + 0.5) * ancho - largo * 0.5) + 0.75 < largo * 0.5 * (1.0 - sube)) l = vVano.y == 255.0 ? ${capa('ventanuco')} : (ancho > 2.3 && !edifBit(64.0)) ? vVano.y : ${capa('ventanuco')};
          }
        }
        if (l < 254.0) {
          int k = int(l + 0.5) - ${MATERIALES};
          vec4 r = uVanos[k];
          vec3 V = normalize(cameraPosition - vLugar), N = normalize(vCaraN), T = vec3(N.z, 0.0, -N.x);
          float fondo = uFondos[k];
          vec2 q = p;
          bool dentro = fondo > 0.0 && edifEn(r, p), jamba = false;
          if (dentro) {
            q = p - vec2(dot(V, T), V.y) / max(dot(V, N), 0.12) * fondo;
            jamba = !edifEn(r, q);
          }
          vec2 e1 = gx * vec2(1.0, -1.0) / 2.6, e2 = gy * vec2(1.0, -1.0) / 2.6;
          if (jamba) {
            // Canto del muro: más oscuro el dintel, más claro el alféizar.
            float a = q.y > r.w ? 0.34 : q.y < r.y ? 0.95 : 0.6;
            col = mix(vCapa.x < 1.5 ? liso : vec3(0.42, 0.38, 0.32), liso, 0.4) * a;
            relieve = 0.0;
          } else if (abs(q.x) < 1.299 && q.y > 0.001 && q.y < 2.599) {
            vec4 h = textureGrad(uCapas, vec3(q.x / 2.6 + 0.5, 1.0 - q.y / 2.6, l), e1, e2);
            float hay = smoothstep(0.05, 0.7, h.a);
            vec4 t = uTintes[k];
            vec3 c = h.rgb;
            bool cristal = h.a > 0.7 && h.a < 0.9 && (dentro || fondo == 0.0);
            if (!cristal && t.z > t.x && edifEn(t, vec2(abs(q.x) + 0.0001, q.y))) c *= vTinte2.rgb * 1.25;
            if (dentro) {
              // Sombra del dintel y de la jamba sobre la carpintería.
              c *= 0.5 + 0.5 * smoothstep(0.0, 0.28 + fondo, r.w - q.y);
              c *= 0.75 + 0.25 * smoothstep(0.0, fondo, min(q.x - r.x, r.z - q.x));
            }
            if (cristal) {
              rugosidad = 0.06; metalico = 0.55;
              c = c * 0.75 + vec3(0.045, 0.055, 0.065);
              hay = 1.0;
            }
            col = mix(col, c, hay);
            relieve *= 1.0 - hay;
          }
        }
      }
    }
    diffuseColor.rgb = col;
    if (vCapa.x > ${(CAPAS.indexOf('pizarra') - 0.5).toFixed(1)} && vCapa.x < ${(CAPAS.indexOf('pizarra') + 0.5).toFixed(1)}) rugosidad = 0.62;
    relieve *= 1.0 - smoothstep(0.02, 0.09, lejos);
  }
}
`

const NORMAL = /* glsl */`
#include <normal_fragment_maps>
if (relieve > 0.01) {
  // Relieve del material: pendiente de la altura guardada en el canal alfa.
  vec3 e0 = dFdx(-vViewPosition), e1 = dFdy(-vViewPosition);
  vec2 s0 = dFdx(vMetros), s1 = dFdy(vMetros);
  float giro = sign(s0.x * s1.y - s1.x * s0.y);
  vec3 S = normalize(e0 * s1.y - e1 * s0.y) * giro, B = normalize(e1 * s0.x - e0 * s1.x) * giro;
  vec2 c = vec2(vMetros.x, -vMetros.y) / 4.0 + vec2(vCapa.z * 0.137, 0.0);
  float h0 = texture(uCapas, vec3(c, capaRelieve)).a;
  float hx = texture(uCapas, vec3(c + vec2(0.0025, 0.0), capaRelieve)).a - h0, hy = texture(uCapas, vec3(c + vec2(0.0, -0.0025), capaRelieve)).a - h0;
  normal = normalize(normal - (S * hx + B * hy) * 2.2 * relieve);
}
`

export class EdificiosMaterial {
  readonly material: THREE.MeshStandardMaterial
  constructor(readonly textura: THREE.DataArrayTexture, indice: Indice) {
    const vanos: THREE.Vector4[] = [], tintes: THREE.Vector4[] = [], fondos: number[] = []
    for (const c of indice.capas.slice(MATERIALES)) {
      vanos.push(new THREE.Vector4(...((c.vano ?? [0, 0, 0, 0]) as [number, number, number, number])))
      tintes.push(new THREE.Vector4(...((c.tinte ?? [0, 0, 0, 0]) as [number, number, number, number])))
      fondos.push(c.fondo ?? 0)
    }
    this.material = new THREE.MeshStandardMaterial({ roughness: 1, metalness: 0 })
    this.material.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uCapas: { value: textura }, uVanos: { value: vanos }, uTintes: { value: tintes }, uFondos: { value: fondos } })
      sh.vertexShader = sh.vertexShader.replace('#include <common>', `#include <common>\n${VERTICE}`).replace('#include <begin_vertex>', VERTICE_CUERPO)
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>\n${FRAGMENTO}`)
        .replace('#include <map_fragment>', COLOR)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = rugosidad;')
        .replace('#include <metalnessmap_fragment>', 'float metalnessFactor = metalico;')
        .replace('#include <normal_fragment_maps>', NORMAL)
    }
    this.material.customProgramCacheKey = () => 'edificios'
  }
  dispose() { this.textura.dispose(); this.material.dispose() }
}

async function pixeles(url: string, lado: number, columnas: number, capas: number): Promise<Uint8ClampedArray> {
  const r = await fetch(url)
  if (!r.ok) throw new Error(`${url}: ${r.status}`)
  const im = await createImageBitmap(await r.blob(), { colorSpaceConversion: 'none' })
  const w = lado * columnas, h = lado * Math.ceil(capas / columnas)
  const c = new OffscreenCanvas(w, h), g = c.getContext('2d', { willReadFrequently: true })!
  g.imageSmoothingQuality = 'high'
  g.drawImage(im, 0, 0, w, h)
  im.close()
  return g.getImageData(0, 0, w, h).data
}

/** Carga la textura y crea el material, uno para todas las piezas. `url` es la carpeta `mundo/mapa/`; `lado` 512 o 256 (gama baja: 16 MB en vez de 63). */
export async function cargarEdificios(url: string, lado = 512, anisotropia = 8): Promise<EdificiosMaterial> {
  const indice = (await (await fetch(`${url}edificios.json`)).json()) as Indice
  if (indice.capas.length !== CAPAS.length || indice.capas.some((c, i) => c.nombre !== CAPAS[i])) throw new Error('edificios.json no corresponde a esta versión')
  const n = indice.capas.length, cols = indice.columnas
  const [rgb, a] = await Promise.all([pixeles(`${url}edificios.webp`, lado, cols, n), pixeles(`${url}edificios-a.webp`, lado, cols, n)])
  const data = new Uint8Array(lado * lado * 4 * n), ancho = lado * cols
  for (let k = 0, o = 0; k < n; k++) {
    const x0 = (k % cols) * lado, y0 = Math.floor(k / cols) * lado
    for (let y = 0; y < lado; y++) for (let x = 0, i = ((y0 + y) * ancho + x0) * 4; x < lado; x++, i += 4, o += 4) {
      data[o] = rgb[i]; data[o + 1] = rgb[i + 1]; data[o + 2] = rgb[i + 2]; data[o + 3] = a[i]
    }
  }
  const t = new THREE.DataArrayTexture(data, lado, lado, n)
  t.format = THREE.RGBAFormat
  t.colorSpace = THREE.SRGBColorSpace
  t.wrapS = t.wrapT = THREE.RepeatWrapping
  t.magFilter = THREE.LinearFilter
  t.minFilter = THREE.LinearMipmapLinearFilter
  t.generateMipmaps = true
  t.anisotropy = anisotropia
  t.needsUpdate = true
  return new EdificiosMaterial(t, indice)
}

/** Malla de three.js a partir de la que calcula `mallaEdificios` (que puede venir de un `Worker`). */
export function aMalla(m: MallaEdificios, material: EdificiosMaterial): THREE.Mesh {
  const g = new THREE.BufferGeometry()
  g.setAttribute('position', new THREE.BufferAttribute(m.posicion, 3))
  g.setAttribute('normal', new THREE.BufferAttribute(m.normal, 4, true))
  g.setAttribute('uv', new THREE.BufferAttribute(m.uv, 2))
  const datos = new THREE.InterleavedBuffer(m.datos, OCTETOS)
  ;['aCapa', 'aVano', 'aRitmo', 'aRitmo2', 'aTinte', 'aTinte2'].forEach((n, i) => g.setAttribute(n, new THREE.InterleavedBufferAttribute(datos, 4, i * 4)))
  g.setIndex(new THREE.BufferAttribute(m.indices, 1))
  g.boundingSphere = new THREE.Sphere(new THREE.Vector3(m.esfera[0], m.esfera[1], m.esfera[2]), m.esfera[3])
  const mesh = new THREE.Mesh(g, material.material)
  mesh.name = 'edificios'
  mesh.castShadow = mesh.receiveShadow = true
  return mesh
}

export interface ContextoEdificios { material: EdificiosMaterial; detalle?: boolean }

/** Una malla por pieza, en coordenadas de la pieza: quien la añade la coloca en `(512 i, 0, 512 j)`. */
export function construir(tablas: Tables, contexto: ContextoEdificios): THREE.Mesh | null {
  const m = mallaEdificios(tablas, contexto.detalle ?? true)
  return m && aMalla(m, contexto.material)
}

/** Libera la malla de una pieza. El material es común: `EdificiosMaterial.dispose()` al cerrar. */
export function liberar(mesh: THREE.Mesh): void {
  mesh.removeFromParent()
  mesh.geometry.dispose()
}
