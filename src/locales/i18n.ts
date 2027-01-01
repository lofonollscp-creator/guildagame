import config from '../config.json'
import es from './es.json'

const tables: Record<string, Record<string, string>> = { es }

/** Texto traducido; `{v}` se sustituye por los valores dados. */
export function t(key: string, values: Record<string, string | number> = {}): string {
  const text = tables[config.defaultLocale][key]
  if (text === undefined) throw new Error(`Falta el texto: ${key}`)
  return text.replace(/\{(\w+)\}/g, (_, k: string) => String(values[k] ?? ''))
}
