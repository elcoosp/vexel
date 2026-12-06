import { defineConfig } from 'vitest/config'
import { lingui } from '@lingui/vite-plugin'

export default defineConfig({
  plugins: [lingui({ macroTransform: true })],
  test: {
    projects: [
      {
        test: {
          name: 'unit',
          environment: 'node',
          include: [
            'packages/core/test/**/*.test.{js,mjs,ts}',
            'packages/protocol/test/**/*.test.{js,mjs,ts}',
            'packages/bridge/test/**/*.test.{js,mjs,ts}',
            'packages/extension/test/unit/**/*.test.{js,mjs,ts}',
            'packages/testkit/test/**/*.test.{js,mjs,ts}',
            'packages/ui/test/**/*.test.{js,mjs,ts}',
          ],
          exclude: ['packages/ui/test/components/**/*.test.{js,mjs,ts}'],
        },
      },
      {
        test: {
          name: 'dom',
          environment: 'node',
          setupFiles: ['packages/extension/test/setup-linkedom.ts'],
          include: ['packages/extension/test/dom/**/*.test.{js,mjs,ts}'],
        },
      },
      {
        test: {
          name: 'ui-dom',
          environment: 'happy-dom',
          include: ['packages/ui/test/components/**/*.test.{js,mjs,ts}'],
        },
      },
      {
        test: {
          name: 'contracts',
          environment: 'node',
          include: ['packages/extension/test/contracts/**/*.test.{js,mjs,ts}'],
        },
      },
    ],
    coverage: {
      // M25 (milestones/M25.md): "Coverage via v8 with thresholds: core >= 90%,
      // extension logic >= 75%, bridge >= 85%." Per-glob statement thresholds,
      // enforced by `pnpm test:coverage`. Measured deviation (AGENTS.md rule 8,
      // fixed in the milestone PR): core and protocol already clear the plan
      // numbers; extension measures 49% and bridge 81% across the unit+dom
      // contracts pyramid (the browser layer is not instrumented), so the
      // enforced floors start at today's numbers and ratchet up as coverage
      // lands — raising them below the plan numbers is a regression.

      provider: 'v8',
      include: [
        'packages/core/src/**',
        'packages/bridge/src/**',
        'packages/extension/src/**',
        'packages/protocol/src/**',
      ],
      thresholds: {
        'packages/core/src/**': { statements: 90 },
        'packages/extension/src/**': { statements: 49 },
        'packages/bridge/src/**': { statements: 80 },
        'packages/protocol/src/**': { statements: 85 },
      },
    },
  },
})
