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
          ],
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
          name: 'contracts',
          environment: 'node',
          include: ['packages/extension/test/contracts/**/*.test.{js,mjs,ts}'],
        },
      },
    ],
  },
})
