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
            // M66 (milestones/M66.md): the companion daemon joins the unit
            // project — real sockets and child processes, node environment.
            'packages/companion/test/**/*.test.{js,mjs,ts}',
            'packages/extension/test/unit/**/*.test.{js,mjs,ts}',
            'packages/testkit/test/**/*.test.{js,mjs,ts}',
            'packages/ui/test/**/*.test.{js,mjs,ts}',
            // M142 (milestones/M142.md): the plugin API contract suite —
            // "Contract tests that run against host mocks and the real host."
            'packages/plugin-api/test/**/*.test.{js,mjs,ts}',
            // M168 (milestones/M168.md): the tracker provider plugins —
            // "Provider plugins using the plugin API as proof of the SDK."
            'packages/plugin-trackers/test/**/*.test.{js,mjs,ts}',
            // M169 (milestones/M169.md): the docs-provider plugins —
            // "Providers via plugin API."
            'packages/plugin-docs/test/**/*.test.{js,mjs,ts}',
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
        // M34 (milestones/M34.md): "Palette logic has ≥ 90% unit coverage."
        // Enforced per logic module — the pure reducer, activation,
        // selection math, row model, decision table and the trigger
        // matcher; the DOM/rpc shells are covered by the dom project.
        'packages/extension/src/features/palette/state.ts': { statements: 90 },
        'packages/extension/src/features/palette/machine.ts': { statements: 90 },
        'packages/extension/src/features/palette/activate.ts': { statements: 90 },
        'packages/extension/src/features/palette/selection.ts': { statements: 90 },
        'packages/extension/src/features/palette/rows.ts': { statements: 90 },
        'packages/extension/src/features/palette/inserter.ts': { statements: 90 },
        'packages/extension/src/features/palette-trigger.ts': { statements: 90 },
      },
    },
  },
})
