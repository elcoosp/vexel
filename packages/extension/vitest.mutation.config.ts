import { defineConfig } from 'vitest/config'
import { lingui } from '@lingui/vite-plugin'

// M26 (milestones/M26.md): the vitest config for the repair-primitives
// Stryker run (`pnpm mutation:repair`). Scope task: "Stryker mutation
// testing on core and repair primitives with score threshold >= 75%".
//
// This config is loaded with the repo ROOT as the working directory (the
// repair suites import the shared `packages/testkit` corpus builders, which
// a package-local Stryker sandbox cannot see), so every include path is
// repo-root-relative. The lingui plugin is required because the transitive
// import chain of the repair suites reaches `code-highlight.ts`, which uses
// `@lingui/core/macro`; LINGUI_CONFIG is set by the `mutation:repair`
// script, exactly like the root config's unit project does.
//
// The repair primitives (`packages/extension/src/features/repair/`) are
// pure by mandate (M50 split the pipeline so "each stage [is] unit-tested;
// no DOM in assemble/validate"), so these five headless unit suites are the
// mutant-killers; the DOM walker in code-repair.ts executes the plan these
// stages build.
export default defineConfig({
  plugins: [lingui({ macroTransform: true })],
  test: {
    environment: 'node',
    // Instrumented mutants re-run these suites many times slower than
    // native; the 5 s default misclassifies slow property tests (M50 fuzz)
    // as failures during the dry run and as `Timeout` kills afterwards.
    testTimeout: 60000,
    // The M26 property budget for the instrumented run (see
    // test/mutation-setup.ts); the uninstrumented suites keep 100 runs.
    setupFiles: ['packages/extension/test/mutation-setup.ts'],
    include: [
      'packages/extension/test/unit/repair-v2.test.ts',
      'packages/extension/test/unit/repair-verify.test.ts',
      'packages/extension/test/unit/code-repair-invariants.test.ts',
      'packages/extension/test/unit/stream-stability.test.ts',
      'packages/extension/test/unit/highlight-corpus.test.ts',
    ],
  },
})
