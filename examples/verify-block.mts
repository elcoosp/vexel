/**
 * M118 example — the Verify action without a browser.
 *
 * Drives the pure planner tables the companion route and the Verify
 * card share: the per-language recipes (the scaffold + argv the
 * companion executes — "using workspace tooling versions where
 * possible"), the overlay path grammar ("Verification never modifies
 * the real workspace." — the escape corpus is refused before any byte
 * exists), the clamped time limits ("Timeouts handled."), the
 * content-hash cache key ("Caching by content hash."), and the honest
 * result vocabulary ("Result badge and expandable output") mapped from
 * an engine-shaped run — pass, fail with diagnostics, and the timeout
 * badge.
 *
 * A real deployment materializes the temp workspace in the companion
 * and spawns the toolchain through the M76/M77 engine under the plan's
 * resource limits; this example runs the identical pure path offline.
 *
 * Run: node examples/verify-block.mts
 */
import {
  describeToolchainUnavailable,
  planVerifyRun,
  summarizeVerifyRun,
  verifyCacheKey,
  type VerifyEngineRun,
} from '../packages/core/src/verify-block.ts'

// 1. The recipe table: what the companion would execute per language.
const SNIPPET = 'const answer: number = 42\n'
for (const language of ['ts', 'python', 'rust', 'go'] as const) {
  const plan = planVerifyRun({ language, code: SNIPPET })
  if (!plan.ok) {
    console.log('[denied]', language, plan.code, plan.reason)
    continue
  }
  console.log(
    '[recipe]',
    language.padEnd(7),
    'toolchain=' + plan.recipe.toolchain,
    'argv=' + JSON.stringify(plan.recipe.argv),
    'overlay=' + plan.overlayPath,
    'scaffold=' + JSON.stringify(plan.recipe.scaffoldFiles.map((f) => f.path))
  )
}

// 2. The overlay path grammar: escapes are refused before any byte exists.
console.log('\n[overlay grammar] "Verification never modifies the real workspace."')
for (const escape of ['../outside.ts', '/etc/passwd', 'C:\\temp\\main.ts', 'src/../../x.ts']) {
  const plan = planVerifyRun({ language: 'ts', code: SNIPPET, path: escape })
  console.log(
    '  ' + JSON.stringify(escape).padEnd(24),
    plan.ok ? 'PLANNED (bug!)' : 'refused ' + plan.code
  )
}

// 3. The time budget clamps ("Timeouts handled.").
const plan30 = planVerifyRun({ language: 'ts', code: SNIPPET, timeoutMs: 120_000 + 1 })
const planMin = planVerifyRun({ language: 'ts', code: SNIPPET, timeoutMs: 1 })
console.log(
  '\n[limits]',
  'over-cap ask →',
  plan30.ok ? plan30.timeoutMs : plan30.code,
  '· floor ask →',
  planMin.ok ? planMin.timeoutMs : planMin.code
)

// 4. The content-hash cache key: stable, printable, divergent.
const keyA = verifyCacheKey({ language: 'ts', code: SNIPPET, path: 'src/answer.ts' })
const keyB = verifyCacheKey({ language: 'ts', code: SNIPPET, path: 'src/answer.ts' })
const keyC = verifyCacheKey({
  language: 'ts',
  code: 'const answer: number = 43\n',
  path: 'src/answer.ts',
})
console.log('\n[cache]', keyA, '| repeat:', keyA === keyB, '| one byte differs:', keyA !== keyC)

// 5. The honest badge vocabulary ("Result badge and expandable output").
console.log('\n[badges]')
const runPass: VerifyEngineRun = {
  status: 'ok',
  exitCode: 0,
  signal: null,
  stdout: '',
  stderr: '',
  truncated: false,
  durationMs: 4210,
  pid: 42,
}
const runFail: VerifyEngineRun = {
  status: 'ok',
  exitCode: 2,
  signal: null,
  stdout: '',
  stderr: 'src/index.ts(1,7): error TS2322: Type "string" is not assignable to type "number".',
  truncated: false,
  durationMs: 5120,
  pid: 42,
}
const runTimeout: VerifyEngineRun = {
  status: 'timeout',
  exitCode: null,
  signal: 'SIGKILL',
  stdout: '',
  stderr: '',
  truncated: false,
  durationMs: 30_000,
  pid: 42,
}
for (const [name, run] of [
  ['pass', runPass],
  ['fail', runFail],
  ['timeout', runTimeout],
] as const) {
  const report = summarizeVerifyRun(run, { language: 'ts' })
  console.log(
    '  ',
    name.padEnd(8),
    '→ status=' + report.status,
    'exit=' + String(report.exitCode),
    'findings=' + report.findings.length
  )
}
console.log('[unavailable]', describeToolchainUnavailable('cargo', 'rust'))
