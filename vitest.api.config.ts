import { defineConfig } from 'vitest/config'

export default defineConfig({
  test: {
    environment: 'node',
    // The report is printed; other reporters may hide the output of passing tests.
    reporters: ['default'],
    include: ['test/api-coverage/**/*.test.ts'],
  },
})
