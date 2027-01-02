import { gunzip, readTables } from './format'
import { cuadricula, memorias, preparar } from './pieza'

/** Hilo de carga: baja, descomprime y prepara piezas sin parar el dibujo. */
export type Pedido = { n: number; url: string; tipo: 'pieza' | 'lejos' | 'fondo'; i: number; j: number }

const foto = (b: Uint8Array) => createImageBitmap(new Blob([b as BlobPart], { type: 'image/webp' }), { colorSpaceConversion: 'none', premultiplyAlpha: 'none' })

self.onmessage = async (e: MessageEvent<Pedido>) => {
  const { n, url, tipo, i, j } = e.data
  try {
    const r = await fetch(url)
    if (!r.ok) throw new Error(`${url}: ${r.status}`)
    const t = readTables(await gunzip(await r.arrayBuffer()))
    let out: object, images: ImageBitmap[]
    if (tipo === 'pieza') {
      const p = preparar(i, j, t)
      images = await Promise.all([foto(p.foto), foto(p.mascara)])
      out = { ...p, foto: null, mascara: null }
    } else {
      const cols = tipo === 'lejos' ? 65 : t.medidas[1]
      images = [await foto(t.foto as Uint8Array)]
      out = { ...cuadricula(t.alto, cols, tipo === 'lejos' ? 32 : t.caja[2]), caja: t.caja }
    }
    const move: Transferable[] = [...memorias(out), ...images]
    ;(self as unknown as Worker).postMessage({ n, out, images }, move)
  } catch (err) {
    ;(self as unknown as Worker).postMessage({ n, error: String(err) })
  }
}
