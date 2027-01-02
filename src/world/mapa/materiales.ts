import * as THREE from 'three'
import { asphaltTextures, grassTextures, gravelTextures, pavingTextures } from '../textures'

/** Escala de una textura que se repite `k` veces en los 512 m de la pieza. */
const s = (k: number) => `${k}.0 / 512.0`

/** Texturas y materiales comunes a todas las piezas. Las baldosas caben enteras en 512 m: no hay junta entre piezas. */
export class Materiales {
  readonly tiempo = { value: 0 }
  /** Qué hay cargado en cada casilla de 512 m: 1 trozo lejano, 2 pieza. Sirve para recortar lo que queda debajo. */
  readonly mapa: THREE.DataTexture
  readonly marco = { value: new THREE.Vector4() }
  private asfalto = asphaltTextures()
  private hierba = grassTextures()
  private grava = gravelTextures()
  private losa = pavingTextures()
  readonly marca: THREE.MeshStandardMaterial
  readonly acera: THREE.MeshStandardMaterial
  readonly obra: THREE.MeshStandardMaterial
  readonly calzada: THREE.MeshStandardMaterial

  constructor(readonly oeste: number, readonly norte: number, readonly ancho: number, readonly alto: number) {
    this.mapa = new THREE.DataTexture(new Uint8Array(ancho * alto), ancho, alto, THREE.RedFormat)
    this.mapa.needsUpdate = true

    this.calzada = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0.8, metalness: 0 })
    this.calzada.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, {
        uA: { value: this.asfalto.map }, uAn: { value: this.asfalto.normalMap }, uAr: { value: this.asfalto.roughnessMap },
        uG: { value: this.grava.map }, uL: { value: this.losa.map },
      })
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute vec4 via;\nvarying vec3 vP;\nvarying vec2 vTono;\nvarying vec4 vFirme;')
        .replace('#include <begin_vertex>', `#include <begin_vertex>
vP = position;
vTono = via.yz / 255.0;
vFirme = vec4(via.x == 1.0, via.x == 2.0, via.x == 3.0, via.x == 4.0);`)
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vP;
varying vec2 vTono;
varying vec4 vFirme;
uniform sampler2D uA, uAn, uAr, uG, uL;
float rug;`)
        .replace('#include <map_fragment>', `
vec2 p = vP.xz;
vec3 a = texture2D(uA, p * ${s(128)}).rgb;
// Manchas y parches: el firme de una carretera de montaña nunca es de un solo tono.
float m1 = texture2D(uAr, p * ${s(11)}).g, m2 = texture2D(uAr, p * ${s(29)} + 0.37).g;
float parche = smoothstep(0.85, 0.88, m1) * 0.12;
float vieja = 1.0 - vFirme.x;
a *= (0.74 + (vTono.x - 0.5) * 0.9 + (m2 - 0.84) * 1.6 - parche * vieja) * (1.0 + 0.16 * vieja);
a *= 1.0 - vTono.y * 0.13;
vec3 h = vec3(dot(texture2D(uA, p * ${s(96)}).rgb, vec3(0.33))) * vec3(2.25, 2.2, 2.05);
vec3 g = texture2D(uG, p * ${s(205)}).rgb;
vec3 l = texture2D(uL, p * ${s(256)}).rgb * 0.72;
diffuseColor.rgb = a * (1.0 - clamp(vFirme.y + vFirme.z + vFirme.w, 0.0, 1.0)) + h * vFirme.y + g * vFirme.z + l * vFirme.w;
rug = texture2D(uAr, p * ${s(128)}).g;`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(rug, 0.95, vFirme.z);')
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
vec3 nw = inverseTransformDirection(normal, viewMatrix);
vec3 tn = texture2D(uAn, vP.xz * ${s(128)}).xyz * 2.0 - 1.0;
nw = normalize(nw + vec3(tn.x, 0.0, -tn.y) * 0.55 * (1.0 - smoothstep(20.0, 90.0, length(vViewPosition))));
normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);`)
    }
    this.marca = new THREE.MeshStandardMaterial({ color: 0xd2d2cb, roughness: 0.75, polygonOffset: true, polygonOffsetFactor: -2, polygonOffsetUnits: -6 })
    this.marca.onBeforeCompile = (sh) => {
      sh.uniforms.uAr = { value: this.asfalto.roughnessMap }
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec2 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position.xz;')
      // Pintura gastada a trozos.
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec2 vP;\nuniform sampler2D uAr;')
        .replace('#include <map_fragment>', `diffuseColor.rgb *= 0.62 + 0.38 * smoothstep(0.76, 0.84, texture2D(uAr, vP * ${s(37)}).g) * smoothstep(0.74, 0.9, texture2D(uAr, vP * ${s(128)}).g + 0.06);`)
    }
    this.acera = new THREE.MeshStandardMaterial({ roughness: 0.92, envMapIntensity: 0.85 })
    this.acera.onBeforeCompile = (sh) => {
      sh.uniforms.uL = { value: this.losa.map }
      sh.vertexShader = sh.vertexShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;').replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;')
      sh.fragmentShader = sh.fragmentShader.replace('#include <common>', '#include <common>\nvarying vec3 vP;\nuniform sampler2D uL;')
        .replace('#include <map_fragment>', `diffuseColor.rgb *= texture2D(uL, vP.xz * ${s(256)}).rgb * 0.95;`)
    }
    // Tableros, petos y túneles: hormigón, asfalto y luces de techo según `mat`.
    this.obra = new THREE.MeshStandardMaterial({ roughness: 0.93, side: THREE.DoubleSide, envMapIntensity: 0.8 })
    this.obra.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uA: { value: this.asfalto.map }, uG: { value: this.grava.map } })
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nattribute float mat;\nattribute float dentro;\nvarying vec3 vP;\nvarying float vM;\nvarying float vD;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;\nvM = mat;\nvD = dentro;')
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vP;\nvarying float vM;\nvarying float vD;\nuniform sampler2D uA, uG;')
        .replace('#include <map_fragment>', `
vec3 as = texture2D(uA, vP.xz * ${s(128)}).rgb;
vec2 q = vec2(vP.x + vP.z, vP.y);
vec3 ho = vec3(0.34, 0.325, 0.3) * (0.75 + 0.9 * texture2D(uG, q / 3.1).g) * (0.8 + 0.7 * texture2D(uG, q / 23.0).g);
diffuseColor.rgb = vM < 0.5 ? as : ho;`)
        .replace('#include <emissivemap_fragment>', `
// Alumbrado del túnel: luminarias a trozos y la luz que dejan en las paredes.
if (vD > 0.5) {
  totalEmissiveRadiance += diffuseColor.rgb * vec3(1.0, 0.86, 0.62) * 0.5;
  if (vM > 5.5 && fract((vP.x + vP.z) / 9.0) < 0.22) totalEmissiveRadiance += vec3(5.0, 4.4, 3.4);
}`)
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nif (vD > 0.5) { reflectedLight.indirectDiffuse *= 0.12; reflectedLight.indirectSpecular *= 0.1; }')
    }
  }

  cubrir(i: number, j: number, v: number, lado = 1): void {
    const d = this.mapa.image.data as Uint8Array
    for (let b = j; b < j + lado; b++) for (let a = i; a < i + lado; a++) {
      const c = a - this.oeste, r = b - this.norte
      if (c >= 0 && r >= 0 && c < this.ancho && r < this.alto) d[r * this.ancho + c] = v
    }
    this.mapa.needsUpdate = true
  }
  estado(i: number, j: number): number {
    const c = i - this.oeste, r = j - this.norte
    return c >= 0 && r >= 0 && c < this.ancho && r < this.alto ? (this.mapa.image.data as Uint8Array)[r * this.ancho + c] : 0
  }
  /** Mueve el marco de la máscara cuando cambia el origen flotante. */
  mover(ox: number, oz: number): void {
    this.marco.value.set(this.oeste * 512 - ox, this.norte * 512 - oz, 1 / (this.ancho * 512), 1 / (this.alto * 512))
  }

  /** Terreno de una pieza: la ortofoto da el color; de cerca se le suma hierba, grava, pavimento o agua. */
  terreno(foto: THREE.Texture, mascara: THREE.Texture): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0.8 })
    mat.customProgramCacheKey = () => 'terreno'
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, {
        uFoto: { value: foto }, uMask: { value: mascara }, uTime: this.tiempo, uA: { value: this.asfalto.map },
        uGrass: { value: this.hierba.map }, uGravel: { value: this.grava.map }, uGrassN: { value: this.hierba.normalMap }, uGravelN: { value: this.grava.normalMap },
      })
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec3 vP;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvP = position;')
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', `#include <common>
varying vec3 vP;
uniform sampler2D uFoto, uMask, uGrass, uGravel, uGrassN, uGravelN, uA;
uniform float uTime;
vec3 gMask; float gNear;`)
        .replace('#include <map_fragment>', `
float dist = length(vViewPosition);
vec2 tuv = vP.xz / 512.0;
vec3 photo = texture2D(uFoto, tuv).rgb;
gMask = texture2D(uMask, tuv).rgb;
gNear = 1.0 - smoothstep(18.0, 130.0, dist);
vec3 gN = inverseTransformDirection(normalize(vNormal), viewMatrix);
// En las paredes la foto aérea se estira: se proyecta el detalle de lado y se añade roca.
float steep = smoothstep(0.3, 0.55, 1.0 - gN.y);
vec2 side = abs(gN.x) > abs(gN.z) ? vP.zy : vP.xy;
vec2 duv = mix(vP.xz, side, step(0.5, steep));
vec3 gr = texture2D(uGrass, duv * ${s(102)}).rgb, gv = texture2D(uGravel, duv * ${s(205)}).rgb;
float crag = texture2D(uGravel, side * ${s(27)}).g * 0.6 + texture2D(uGrass, side * ${s(16)}).g;
vec3 grBig = texture2D(uGrass, vP.xz * ${s(22)}).rgb;
vec3 grAvg = vec3(0.13, 0.145, 0.045), gvAvg = vec3(0.17, 0.155, 0.115);
vec3 soft = mix(photo, grAvg, 0.42);
// La foto trae ruido de color en lo claro: la grava y el pavimento toman sobre todo su luz.
float lum = dot(photo, vec3(0.25, 0.65, 0.1));
vec3 hard = mix(photo, lum * vec3(1.06, 1.0, 0.88), 0.75) * 0.78;
vec3 pav = mix(vec3(0.1), vec3(lum), 0.5);
vec3 as = texture2D(uA, vP.xz * ${s(128)}).rgb;
vec3 tone = mix(mix(soft, hard, gMask.g), pav, gMask.b);
vec3 detail = mix(mix(mix(gr, grBig, 0.35) / grAvg, vec3(gv.g / gvAvg.g), gMask.g), as / 0.105, gMask.b);
vec3 c = mix(photo, tone * clamp(detail, 0.25, 2.2), gNear);
vec3 rock = mix(vec3(0.085, 0.088, 0.07), vec3(0.21, 0.2, 0.17), smoothstep(0.1, 0.42, crag)) * clamp(gv / gvAvg, 0.5, 1.6);
c = mix(c, mix(rock, c * 1.2, 0.35), steep * (1.0 - smoothstep(350.0, 900.0, dist)) * (1.0 - gMask.b));
c = mix(c, mix(photo, vec3(0.016, 0.05, 0.05), 0.55), gMask.r);
diffuseColor.rgb *= c;`)
        .replace('#include <roughnessmap_fragment>', 'float roughnessFactor = mix(roughness, 0.09, smoothstep(0.4, 0.8, gMask.r));')
        // En un valle cerrado el río refleja ladera, no el cielo abierto.
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nfloat shine = smoothstep(0.4, 0.8, gMask.r);\nreflectedLight.indirectSpecular *= shine * 0.3;\nreflectedLight.directSpecular *= mix(0.15, 1.0, shine);')
        .replace('#include <normal_fragment_begin>', `#include <normal_fragment_begin>
vec3 nw = inverseTransformDirection(normal, viewMatrix);
vec3 tn = mix(texture2D(uGrassN, vP.xz * ${s(102)}).xyz, texture2D(uGravelN, vP.xz * ${s(205)}).xyz, gMask.g) * 2.0 - 1.0;
vec3 w1 = texture2D(uGrassN, vP.xz * ${s(57)} + vec2(0.0, -uTime * 0.11)).xyz * 2.0 - 1.0;
vec3 w2 = texture2D(uGrassN, vP.zx * ${s(37)} + vec2(uTime * 0.05, 0.0)).xyz * 2.0 - 1.0;
float wet = smoothstep(0.4, 0.8, gMask.r);
vec2 bump = mix(tn.xy * 0.7 * gNear * (1.0 - gMask.b * 0.8), (w1.xy + w2.xy) * 0.09 * (1.0 - smoothstep(60.0, 400.0, length(vViewPosition))), wet);
nw = normalize(mix(nw, vec3(0.0, 1.0, 0.0), wet * 0.8) + vec3(bump.x, 0.0, -bump.y));
normal = normalize((viewMatrix * vec4(nw, 0.0)).xyz);`)
    }
    return mat
  }

  /** Relieve lejano: solo la foto. `nivel` 1 se oculta bajo las piezas; 0, también bajo los trozos. */
  lejano(foto: THREE.Texture, ancho: number, alto: number, nivel: 0 | 1): THREE.MeshStandardMaterial {
    const mat = new THREE.MeshStandardMaterial({ roughness: 1, envMapIntensity: 0.8, side: THREE.DoubleSide })
    mat.customProgramCacheKey = () => `lejano${nivel}`
    mat.onBeforeCompile = (sh) => {
      Object.assign(sh.uniforms, { uFoto: { value: foto }, uTam: { value: new THREE.Vector2(1 / ancho, 1 / alto) }, uMapa: { value: this.mapa }, uMarco: this.marco })
      sh.vertexShader = sh.vertexShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFar;\nvarying vec2 vCasa;\nuniform vec2 uTam;\nuniform vec4 uMarco;')
        .replace('#include <begin_vertex>', '#include <begin_vertex>\nvFar = position.xz * uTam;\nvCasa = ((modelMatrix * vec4(position, 1.0)).xz - uMarco.xy) * uMarco.zw;')
      sh.fragmentShader = sh.fragmentShader
        .replace('#include <common>', '#include <common>\nvarying vec2 vFar;\nvarying vec2 vCasa;\nuniform sampler2D uFoto, uMapa;')
        .replace('#include <map_fragment>', `if (texture2D(uMapa, vCasa).r * 255.0 > ${nivel ? '1.5' : '0.5'}) discard;
diffuseColor.rgb *= texture2D(uFoto, vFar).rgb;`)
        .replace('#include <lights_fragment_end>', '#include <lights_fragment_end>\nreflectedLight.directSpecular = reflectedLight.indirectSpecular = vec3(0.0);')
    }
    return mat
  }
}
