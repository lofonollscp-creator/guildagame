import { readFileSync } from 'node:fs'
import { describe, expect, it } from 'vitest'
import { decode, Plan, type PlanData } from '../src/ui/mapScreen'

const data = JSON.parse(readFileSync('public/mundo/mapa/plano.json', 'utf8')) as PlanData
const plan = new Plan(data)
const exit = (n: string) => data.salidas.find((s) => s.nombre === n)!

describe('plano', () => {
  it('reconstruye las líneas a partir de diferencias', () => {
    expect([...decode([9, 100, 200, 5, -3, 1, 1], 1)]).toEqual([100, 200, 105, 197, 106, 198])
  })
  it('sabe en qué carretera y junto a qué pueblo está el coche', () => {
    expect(plan.where(exit('Bossòst').x, exit('Bossòst').z)).toBe('N-230 · Bossòst')
    expect(plan.where(exit('Arties').x, exit('Arties').z)).toBe('C-28 · Arties')
    expect(plan.where(exit('Fos').x, exit('Fos').z)).toBe('N 125 · Fos')
  })
  it('cada salida está sobre una carretera y mira a lo largo de ella', () => {
    expect(data.salidas.length).toBeGreaterThanOrEqual(25)
    for (const s of data.salidas) {
      const near = plan.nearest(s.x, s.z, 10)!
      expect(near, s.nombre).not.toBeNull()
      expect(Math.abs(Math.cos(near.rumbo - s.rumbo)), s.nombre).toBeGreaterThan(0.8)
    }
  })
  it('no encuentra carretera en mitad del monte', () => {
    expect(plan.nearest(12000, 6000, 300)).toBeNull()
  })
})
