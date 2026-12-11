import { fileURLToPath } from 'node:url'
import { defineConfig } from 'vitest/config'

export default defineConfig({
  resolve: {
    // Test against the compiler's source, so the tests do not depend on build order.
    alias: { 'jotlang/v05': fileURLToPath(new URL('../compiler/src/v05/index.ts', import.meta.url)) },
  },
  test: {
    include: ['tests/**/*.test.ts'],
    environment: 'node',
  },
})
