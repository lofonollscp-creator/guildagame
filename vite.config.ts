import { defineConfig } from 'vitest/config'

// GitHub Pages sirve el juego en /<repositorio>/
export default defineConfig({
  base: process.env.BASE_PATH ?? '/guildagame/',
  build: { target: 'es2022', chunkSizeWarningLimit: 4000 },
  test: { include: ['tests/**/*.test.ts'], testTimeout: 120_000 },
})
