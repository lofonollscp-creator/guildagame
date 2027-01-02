/** Lee las piezas que escribe `tools/mapa/formato.py`: tablas numéricas con nombre. Sin gráficos. */
export type Table = Int32Array | Uint32Array | Int16Array | Uint16Array | Uint8Array | Int8Array | Float32Array
export type Tables = Record<string, Table>

const ARRAYS = { i4: Int32Array, u4: Uint32Array, i2: Int16Array, u2: Uint16Array, u1: Uint8Array, i1: Int8Array, f4: Float32Array }
type Kind = keyof typeof ARRAYS

export async function gunzip(b: ArrayBuffer): Promise<ArrayBuffer> {
  return new Response(new Blob([b]).stream().pipeThrough(new DecompressionStream('gzip'))).arrayBuffer()
}

/** `b` ya descomprimido. */
export function readTables(b: ArrayBuffer): Tables {
  const bytes = new Uint8Array(b), view = new DataView(b)
  if (view.getUint32(0, true) !== 0x50414d47) throw new Error('Pieza del mapa no válida')
  const n = view.getUint32(4, true), base = 8 + n
  const head = JSON.parse(new TextDecoder().decode(bytes.subarray(8, base))) as [string, Kind, number, number, number, number, number][]
  const out: Tables = {}
  for (const [name, kind, size, cols, coded, at, length] of head) {
    const A = ARRAYS[kind]
    if (!coded) { out[name] = new A(b.slice(base + at, base + at + length)); continue }
    const a = new A(size), rows = size / cols, p = base + at
    for (let c = 0, i = 0; c < cols; c++) {
      let v = 0
      for (let r = 0; r < rows; r++, i++) {
        const z = (bytes[p + i] | (bytes[p + size + i] << 8) | (bytes[p + 2 * size + i] << 16) | (bytes[p + 3 * size + i] << 24)) >>> 0
        v = (v + ((z >>> 1) ^ -(z & 1))) | 0
        a[r * cols + c] = v
      }
    }
    out[name] = a
  }
  return out
}
