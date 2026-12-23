/**
 * M26 (milestones/M26.md) — the mutation-gate artifact contract.
 *
 * The M26 rows pinned here (RED first):
 *   - Scope: "Stryker mutation testing on core and repair primitives with
 *     score threshold >= 75% and survivors reviewed."
 *   - Acceptance: "Mutation score >= 75% on core; survivors triaged."
 *
 * Stryker measures the score; this module makes the measured score a
 * first-class repo artifact (the ADR 0017 rule: "a score that only exists
 * on someone's scheduled run cannot fail a PR"). The committed artifact
 * (`docs/mutation/<target>.json`) carries:
 *   - the score Stryker measured, with the reconciled mutant counters;
 *   - the fingerprint of everything that determines the score (the mutated
 *     sources resolved from the config's `mutate` globs, the Stryker config
 *     itself and the vitest config + test files the runner executes);
 *   - every survivor with its location and mutator name.
 * `buildMutationGate` recomputes the fingerprint from the live tree, so a
 * score recorded against different bytes fails closed as stale (the same
 * contract the M195 benchmarks dashboard uses for its committed twin).
 *
 * Survivors are triaged in `docs/audits/m26-mutation-triage.md`: every
 * survivor id in an artifact must have a triage row with a verdict
 * (equivalent | noise | test-gap-fixed | accepted), and a survivor left
 * without a verdict fails the gate.
 */
import fs from 'node:fs'
import path from 'node:path'
import { createHash } from 'node:crypto'

export const MUTATION_SCORE_FLOOR = 75

export interface MutationTargetSpec {
  /** plan-facing target id (also the artifact file stem) */
  id: 'core' | 'repair'
  /** milestone the target pins */
  milestone: string
  /** repo-root-relative package dir the Stryker run executes in (the mutate globs and report paths are package-relative) */
  packageDir: string
  /** the dir the config's mutate globs and the report's file keys resolve against ('.' = repo root) */
  mutateRoot: string
  /** repo-root-relative Stryker JSON report (not committed) */
  reportPath: string
  /** repo-root-relative committed score artifact */
  artifactPath: string
  /** repo-root-relative Stryker config */
  configPath: string
  /** repo-root-relative vitest config the runner loads */
  vitestConfigPath: string
  /** repo-root-relative dirs whose test files feed the run */
  testDirs?: string[]
  /** explicit repo-root-relative test files the mutation run executes */
  testFiles?: string[]
}

export const MUTATION_TARGETS: MutationTargetSpec[] = [
  {
    id: 'core',
    milestone: 'M26',
    packageDir: 'packages/core',
    mutateRoot: 'packages/core',
    reportPath: 'packages/core/reports/mutation/mutation.json',
    artifactPath: 'docs/mutation/core.json',
    configPath: 'packages/core/stryker.config.json',
    vitestConfigPath: 'packages/core/vitest.config.ts',
    testDirs: ['packages/core/test'],
  },
  {
    id: 'repair',
    milestone: 'M26',
    packageDir: 'packages/extension',
    mutateRoot: '.',
    reportPath: 'packages/extension/reports/mutation/mutation.json',
    artifactPath: 'docs/mutation/repair.json',
    configPath: 'packages/extension/stryker.config.json',
    vitestConfigPath: 'packages/extension/vitest.mutation.config.ts',
    testFiles: [
      'packages/extension/test/unit/repair-v2.test.ts',
      'packages/extension/test/unit/repair-verify.test.ts',
      'packages/extension/test/unit/code-repair-invariants.test.ts',
      'packages/extension/test/unit/stream-stability.test.ts',
      'packages/extension/test/unit/highlight-corpus.test.ts',
    ],
  },
]

export const MUTATION_TRIAGE_PATH = 'docs/audits/m26-mutation-triage.md'

/** The mutant statuses Stryker emits, with the killed class first. */
const KILLED_STATUSES = new Set(['Killed', 'Timeout'])
const IGNORED_STATUSES = new Set(['Ignored'])

export interface MutationArtifact {
  schema: 'vexel.mutation.v1'
  milestone: string
  target: string
  strykerConfig: string
  vitestConfig: string
  mutateGlobs: string[]
  fingerprint: string
  score: number
  counts: {
    total: number
    killed: number
    survived: number
    noCoverage: number
    timeout: number
    compileError: number
    ignored: number
  }
  perFile: Array<{ file: string; total: number; score: number }>
  survivors: Array<{
    id: string
    mutator: string
    file: string
    line: number
    replacement: string
    status: string
  }>
}

export interface MutationGateResult {
  passed: boolean
  problems: string[]
  targets: Array<{
    id: string
    score: number
    total: number
    survivors: number
    noCoverage: number
    fingerprintMatch: boolean
    triageRows: number
    untriaged: number
  }>
}

/** Expand one Stryker `mutate` glob against the repo root (fast-glob subset: `**`, `*`, `!` negations are filtered by the caller). */
function expandGlob(root: string, pattern: string): string[] {
  // Node 24 ships fs.glob; Stryker globs are a subset (dir/**/*.ts).
  const fsGlob = (fs as unknown as { globSync?: (p: string, o?: { cwd?: string }) => string[] })
    .globSync
  if (!fsGlob) throw new Error('node:fs globSync unavailable (node >= 22 required)')
  return fsGlob(pattern, { cwd: root }).map((p) => p.split(path.sep).join('/')).sort()
}

function resolveMutateGlobs(config: { mutate?: string[] }): {
  included: string[]
  excluded: string[]
} {
  const included: string[] = []
  const excluded: string[] = []
  for (const g of config.mutate ?? []) {
    if (g.startsWith('!')) excluded.push(g.slice(1))
    else included.push(g)
  }
  return { included, excluded }
}

/**
 * Fingerprint over the exact bytes that determine the score: the mutated
 * sources (per the config's mutate globs), both configs, and every test
 * file under the target's test dirs. Sorted by path; sha256 of the joined
 * `path\0sha256(content)` records.
 */
export function computeMutationFingerprint(root: string, spec: MutationTargetSpec): string {
  const config = JSON.parse(fs.readFileSync(path.join(root, spec.configPath), 'utf8')) as {
    mutate?: string[]
  }
  const { included, excluded } = resolveMutateGlobs(config)
  const excludedAbs = new Set(excluded)
  const files: string[] = []
  for (const glob of included) {
    // Stryker globs resolve against mutateRoot (the package dir for the
    // package-root core run, the repo root for the root-run repair target);
    // fingerprint keys are repo-root-relative either way.
    for (const rel of expandGlob(path.join(root, spec.mutateRoot), glob)) {
      if (excludedAbs.has(rel)) continue
      files.push(path.posix.join(spec.mutateRoot, rel))
    }
  }
  files.push(spec.configPath, spec.vitestConfigPath)
  for (const dir of spec.testDirs ?? []) {
    collectTestFiles(path.join(root, dir), dir, files)
  }
  files.push(...(spec.testFiles ?? []))
  files.sort()
  const hash = createHash('sha256')
  for (const rel of files) {
    const abs = path.join(root, rel)
    if (!fs.existsSync(abs)) continue
    const content = fs.readFileSync(abs)
    hash.update(rel)
    hash.update('\0')
    hash.update(createHash('sha256').update(content).digest('hex'))
    hash.update('\n')
  }
  return hash.digest('hex')
}

function collectTestFiles(absDir: string, relDir: string, out: string[]): void {
  if (!fs.existsSync(absDir)) return
  for (const entry of fs.readdirSync(absDir, { withFileTypes: true })) {
    const rel = `${relDir}/${entry.name}`
    if (entry.isDirectory()) collectTestFiles(path.join(absDir, entry.name), rel, out)
    else if (entry.name.endsWith('.test.ts')) out.push(rel)
  }
}

/** Parse a Stryker mutation-report.json into the committed artifact shape. */
export function summarizeStrykerReport(
  root: string,
  spec: MutationTargetSpec,
  fingerprint: string,
  report: unknown,
): MutationArtifact {
  const files = (report as { files?: Record<string, { mutants?: Array<Record<string, unknown>> }> })
    .files
  if (!files) throw new Error('Stryker report has no files map')
  const counts = {
    total: 0,
    killed: 0,
    survived: 0,
    noCoverage: 0,
    timeout: 0,
    compileError: 0,
    ignored: 0,
  }
  const perFile: Array<{ file: string; total: number; score: number }> = []
  const survivors: MutationArtifact['survivors'] = []
  for (const [fileRaw, entry] of Object.entries(files)) {
    // Stryker report paths resolve against mutateRoot; artifact keys are repo-root-relative.
    const file = path.posix.join(spec.mutateRoot, fileRaw.split(path.sep).join('/'))
    const mutants = entry.mutants ?? []
    let killedHere = 0
    let validHere = 0
    for (const m of mutants) {
      const status = String(m['status'] ?? '')
      counts.total += 1
      if (KILLED_STATUSES.has(status)) {
        counts.killed += 1
        killedHere += 1
        validHere += 1
      } else if (status === 'Survived') {
        counts.survived += 1
        validHere += 1
        survivors.push({
          id: String(m['id'] ?? ''),
          mutator: String(m['mutatorName'] ?? ''),
          file,
          line: Number(
            (m['location'] as { start?: { line?: number } } | undefined)?.start?.line ?? 0,
          ),
          replacement: String(m['replacement'] ?? ''),
          status,
        })
      } else if (status === 'NoCoverage') {
        counts.noCoverage += 1
      } else if (status === 'Timeout') {
        counts.timeout += 1
        killedHere += 1
        validHere += 1
      } else if (status === 'CompileError') {
        counts.compileError += 1
      } else if (IGNORED_STATUSES.has(status)) {
        counts.ignored += 1
      }
    }
    if (mutants.length > 0) {
      perFile.push({
        file,
        total: mutants.length,
        score: validHere === 0 ? 0 : Math.round((killedHere / validHere) * 10000) / 100,
      })
    }
  }
  // Stryker's own formula (mutation-testing-metrics): NoCoverage mutants
  // count against the score; compile errors and ignored mutants drop out.
  const valid =
    counts.killed + counts.survived + counts.noCoverage + counts.timeout
  const score = valid === 0 ? 0 : Math.round(((counts.killed + counts.timeout) / valid) * 10000) / 100
  const config = JSON.parse(
    fs.readFileSync(path.join(root, spec.configPath), 'utf8'),
  ) as { mutate?: string[] }
  perFile.sort((a, b) => a.file.localeCompare(b.file))
  return {
    schema: 'vexel.mutation.v1',
    milestone: spec.milestone,
    target: spec.id,
    strykerConfig: spec.configPath,
    vitestConfig: spec.vitestConfigPath,
    mutateGlobs: config.mutate ?? [],
    fingerprint,
    score,
    counts,
    perFile,
    survivors: survivors.sort((a, b) => a.id.localeCompare(b.id)),
  }
}

/**
 * Parse the triage doc: rows of the form
 * `| <target> | <survivor id> | ... | <verdict> |` → Map<"target/id", verdict>.
 */
export function parseTriageVerdicts(root: string, triagePath: string): Map<string, string> {
  const text = fs.readFileSync(path.join(root, triagePath), 'utf8')
  const verdicts = new Map<string, string>()
  const allowed = new Set(['equivalent', 'noise', 'test-gap-fixed', 'accepted'])
  for (const line of text.split('\n')) {
    if (!line.startsWith('|')) continue
    const cells = line.split('|').map((c) => c.trim())
    if (cells.length < 5) continue
    const [target, id, , , verdictRaw] = cells
    if (!id || id === 'id' || id.startsWith('-')) continue
    const verdict = verdictRaw.toLowerCase()
    if (!allowed.has(verdict)) continue
    verdicts.set(`${target}/${id}`, verdict)
  }
  return verdicts
}

/** Check one parsed artifact against the live tree state. Exported for the fail-closed probes. */
export function checkArtifact(
  spec: MutationTargetSpec,
  artifact: MutationArtifact,
  freshFingerprint: string,
  verdicts: Map<string, string>,
): string[] {
  const problems: string[] = []
  if (artifact.schema !== 'vexel.mutation.v1') {
    problems.push(`${spec.id}: unknown artifact schema ${String(artifact.schema)}`)
    return problems
  }
  if (artifact.target !== spec.id) {
    problems.push(`${spec.id}: artifact target says ${String(artifact.target)}`)
  }
  // Reconcile the counters (a doctored artifact fails here before the score matters).
  const c = artifact.counts
  const accounted = c.killed + c.survived + c.noCoverage + c.timeout + c.compileError + c.ignored
  if (accounted !== c.total) {
    problems.push(
      `${spec.id}: mutant counters do not reconcile (${accounted} != ${c.total})`,
    )
  }
  const survivorCount = artifact.survivors.length
  if (survivorCount !== c.survived) {
    problems.push(
      `${spec.id}: survivor list has ${survivorCount} rows but counts.survived is ${c.survived}`,
    )
  }
  if (artifact.score < MUTATION_SCORE_FLOOR) {
    problems.push(
      `${spec.id}: measured score ${artifact.score} is below the M26 bar (${MUTATION_SCORE_FLOOR})`,
    )
  }
  // Staleness: the fingerprint must match the live tree.
  const fingerprintMatch = freshFingerprint === artifact.fingerprint
  if (!fingerprintMatch) {
    problems.push(
      `${spec.id}: committed score is stale — fingerprint mismatch over ${spec.configPath} + mutated sources + tests; re-run \`pnpm mutation\` / \`pnpm mutation:repair\``,
    )
  }
  // Survivors triaged.
  let untriaged = 0
  for (const s of artifact.survivors) {
    if (!verdicts.has(`${spec.id}/${s.id}`)) untriaged += 1
  }
  if (untriaged > 0) {
    problems.push(
      `${spec.id}: ${untriaged} survivor(s) without a triage verdict in ${MUTATION_TRIAGE_PATH}`,
    )
  }
  return problems
}

/** Build the gate over the committed artifacts + the live tree. */
export function buildMutationGate(root: string): MutationGateResult {
  const problems: string[] = []
  const targets: MutationGateResult['targets'] = []
  const verdicts = parseTriageVerdicts(root, MUTATION_TRIAGE_PATH)
  for (const spec of MUTATION_TARGETS) {
    const artifactPath = path.join(root, spec.artifactPath)
    if (!fs.existsSync(artifactPath)) {
      problems.push(`${spec.id}: missing committed artifact ${spec.artifactPath}`)
      continue
    }
    const artifact = JSON.parse(fs.readFileSync(artifactPath, 'utf8')) as MutationArtifact
    const fresh = computeMutationFingerprint(root, spec)
    problems.push(...checkArtifact(spec, artifact, fresh, verdicts))
    targets.push({
      id: spec.id,
      score: artifact.score,
      total: artifact.counts.total,
      survivors: artifact.survivors.length,
      noCoverage: artifact.counts.noCoverage,
      fingerprintMatch: fresh === artifact.fingerprint,
      triageRows: verdicts.size,
      untriaged: artifact.survivors.filter((s) => !verdicts.has(`${spec.id}/${s.id}`)).length,
    })
  }
  return { passed: problems.length === 0, problems, targets }
}
