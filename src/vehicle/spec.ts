import data from './vehicles.json'

/** Parámetros de un vehículo. Unidades SI salvo que el nombre diga otra cosa. */
export type VehicleSpec = Omit<(typeof data)['compacto'], 'drive' | 'engine'> & {
  drive: string
  engine: Omit<(typeof data)['compacto']['engine'], 'torqueCurve'> & { torqueCurve: number[][] }
}

export const vehicleIds = Object.keys(data)

/** Devuelve una copia, para que los ajustes en vivo no alteren el original. */
export function loadSpec(id = 'compacto'): VehicleSpec {
  const spec = (data as Record<string, VehicleSpec>)[id]
  if (!spec) throw new Error(`Vehículo desconocido: ${id}`)
  return structuredClone(spec)
}
