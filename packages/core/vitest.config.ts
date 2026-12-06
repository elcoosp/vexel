import { defineConfig } from 'vitest/config'

// M26 (milestones/M26.md): standalone vitest config for the Stryker mutation
// run (`pnpm mutation`). The root config's projects/lingui setup is not
// needed for @vexel/core's pure-logic suite.
export default defineConfig({
  test: {
    environment: 'node',
    include: ['test/**/*.test.ts'],
  },
})
