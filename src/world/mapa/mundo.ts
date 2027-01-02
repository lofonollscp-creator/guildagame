import type { World } from '../worlds'
import { cargarEdificios, choquesEdificios, construir as edificios, liberar as soltarEdificios } from './edificios'
import { Mapa, type Modulo } from './mapa'
import { actualizar, choques, construir as objetos, liberar as soltarObjetos } from './objetos'
import { construir as senales, postes, soltar as soltarSenales, SignSheets } from './senales'
import type * as THREE from 'three'

/** Salida por defecto: la frontera, hacia Aran. */
const SALIDA = { x: -21, z: 38.8, rumbo: -2.08 }   // Pont de Rei, hacia Les

/** El mapa real: N125/N-230, C-28, Luchon y los pueblos del valle. */
export async function mapaReal(q: URLSearchParams, progress: (done: number, total: number) => void): Promise<World> {
  const base = `${import.meta.env.BASE_URL}mundo/mapa/`
  const url = new URL(base, location.href).href
  const [material, laminas, plano] = await Promise.all([
    cargarEdificios(url), SignSheets.load(url),
    fetch(`${base}plano.json`).then((r) => r.json() as Promise<{ salidas: { nombre: string; x: number; z: number; rumbo: number }[] }>),
  ])
  const modulos: Modulo[] = [
    {
      construir: (t) => edificios(t, { material }), liberar: (o) => soltarEdificios(o as THREE.Mesh),
      solidos: (t) => ({ muros: [], choques: choquesEdificios(t).map((c) => ({ forma: 'caja' as const, x: c.x, y: c.y + c.alto / 2, z: c.z, hx: c.ancho / 2, hy: c.alto / 2, hz: c.fondo / 2, yaw: c.rumbo, pitch: 0 })) }),
    },
    {
      construir: (t) => senales(t, { senales: laminas }), liberar: (o) => soltarSenales(o, { senales: laminas }),
      solidos: (t) => ({ muros: [], choques: postes(t).map((p) => ({ forma: 'cilindro' as const, x: p.x, y: p.y + 1.2, z: p.z, hx: 0.05, hy: 1.3, hz: 0, yaw: 0, pitch: 0 })) }),
    },
    { construir: (t) => objetos(t), liberar: soltarObjetos, actualizar, solidos: (t) => ({ muros: [], choques: choques(t) }) },
  ]
  const mapa = await Mapa.abrir(base, modulos)
  const num = (k: string) => (q.has(k) ? Number(q.get(k)) : NaN)
  const sitio = plano.salidas.find((s) => s.nombre === q.get('sitio'))
  const en = Number.isFinite(num('x') + num('z')) ? { x: num('x'), z: num('z'), rumbo: num('r') || 0 } : sitio ?? SALIDA
  const viajar = async (x: number, z: number, rumbo: number, avance = progress) => {
    await mapa.ir(x, z, avance)
    const gx = x - mapa.origen.x, gz = z - mapa.origen.z
    const near = mapa.cerca(gx, gz, 500)
    // Entre varias casi igual de cerca, la carretera buena.
    const c = near && (mapa.cerca(gx, gz, near.d + 25, 5) ?? near)
    if (!c) throw new Error('No hay carretera en ese punto')
    return mapa.carril(c, rumbo)
  }
  const start = await viajar(en.x, en.z, en.rumbo)
  return {
    id: 'mapa', real: true, start,
    // Mejor la carretera buena aunque haya un callejón algo más cerca.
    recolocate: (x, z, rumbo) => {
      const near = mapa.cerca(x, z, 300), main = near && mapa.cerca(x, z, near.d + 6, 3)
      const c = main ?? near
      return c && mapa.carril(c, rumbo)
    },
    along: () => 0,
    colliders: (w, s) => { mapa.fisicaEn(w, s); return [] },
    scenery: async (scene) => { scene.add(mapa.raiz); return { time: mapa.tiempo } },
    lost: (x, y, z) => { const c = mapa.cerca(x, z, 400); return c ? y < c.y - 60 : y < -400 },
    map: {
      follow: (p, vx, vz) => mapa.seguir(p, vx, vz),
      travel: viajar,
      absolute: (x, z) => ({ x: x + mapa.origen.x, z: z + mapa.origen.z }),
      stats: () => ({ loaded: mapa.cargadas.size, failed: mapa.fallos }),
    },
  }
}
