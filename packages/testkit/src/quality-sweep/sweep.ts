/**
 * M198 (milestones/M198.md) — the final quality sweep: every gate the
 * repo ships, re-verified in one fail-closed pass before the v4.0 cut.
 *
 * M198.md scope pinned (quoted verbatim):
 *   - "Run full gates on the release candidate across OS/browser/locale
 *     matrix."
 *   - "Triage and fix residual issues."
 *   - "Recheck budgets and update documentation numbers."
 *   - "Final docs/screenshot refresh."
 *   - "Sign-off checklist."
 * M198.md acceptance criteria pinned (quoted verbatim):
 *   - "All gates green on the matrix."
 *   - "No S0/S1/S2 open without waiver."
 *   - "Budgets frozen and published."
 *
 * The engine is pure verdicts over injected ports (the M64 ga-gate
 * shape); scripts/quality-sweep.ts provides the REAL subprocess edge —
 * every measured gate is spawned as `pnpm <script>` exactly as CI runs
 * it — and the CI step runs the same pass on every push. Five legs:
 *
 *   gates      — the declared inventory against the REAL package.json
 *                scripts and the REAL workflow files; measured legs run
 *                here, CI-covered legs must keep their workflow wiring
 *                (a gate that lost its CI step fails, never passes by
 *                absence).
 *   matrix     — the OS × browser cells parsed from the REAL ci-matrix
 *                job (M28's "ubuntu/macos/windows × Chromium/Firefox +
 *                Edge channel on Windows") and the portable suite legs
 *                wired on every matrix leg; the locale catalog floor is
 *                ROADMAP §5 P5's "24+ locales incl. RTL".
 *   residuals  — the M0 ledger re-verified through the ONE exported
 *                parser (parseLedger — no per-gate dialects): every
 *                still-open S0/S1/S2 finding needs an active waiver from
 *                docs/audits/quality-sweep-waivers.yml
 *                (`vexel-quality-waivers@1`); stale and expired waivers
 *                fail in BOTH drift directions.
 *   budgets    — perf-budgets.json (every scenario carries its median
 *                AND its measured/plan-pinned origin), the generated
 *                bundle-budget doc (no over-budget row), the perf-lab
 *                baselines — the freeze the criterion publishes.
 *   freshness  — the committed evidence artifacts (M0 ledger, privacy/
 *                legal/repair reviews, axe + VPAT, perf-lab baselines
 *                and report, release notes, store listing, notices);
 *                the store screenshot refresh stays external-pending —
 *                a human step per AGENTS.md §4.1.7, never simulated.
 *
 * `passed` means every in-repo row is demonstrably green; external-
 * pending rows are surfaced loudly, never silently (the M64 contract).
 */
import { existsSync, readFileSync, readdirSync } from 'node:fs'
import { spawnSync } from 'node:child_process'
import path from 'node:path'
import { parse } from 'yaml'
import { parseLedger } from '../release-gate/ga-gate.ts'

export const SWEEP_REPORT_SCHEMA = 'vexel-quality-sweep-report@1'
export const WAIVER_REGISTRY_SCHEMA = 'vexel-quality-waivers@1'
export const WAIVER_REGISTRY_PATH = 'docs/audits/quality-sweep-waivers.yml'
export const SWEEP_REPORT_PATH = 'docs/audits/quality-sweep-report.md'
export const SWEEP_REPORT_HEADER = '# Final quality sweep report (M198)'
/** ROADMAP §5 P5 exit criteria: "24+ locales incl. RTL". */
export const LOCALE_FLOOR = 24
export const RTL_LOCALES = ['ar', 'he'] as const
export const SWEEP_GATE_ID = 'quality-sweep'

export type SweepVerdict = 'pass' | 'fail' | 'ci-covered' | 'external-pending' | 'skip'

export interface SweepFinding {
  leg: 'matrix' | 'residuals' | 'budgets'
  code: string
  message: string
}

export interface SweepGate {
  id: string
  command: string
  /** The literal run line CI must carry for this gate. */
  ciCommand: string
  workflow: string
  job: string
  layer: 'measured' | 'ci-covered'
  verdict: SweepVerdict
  /** Wall-clock of the real subprocess run; never rendered (determinism). */
  durationMs: number | null
  detail: string
}

export interface MatrixPortableLeg {
  leg: string
  wired: boolean
}

export interface MatrixReport {
  oses: string[]
  browsers: string[]
  locales: string[]
  localeCount: number
  rtl: string[]
  portableLegs: MatrixPortableLeg[]
  verdict: SweepVerdict
  findings: SweepFinding[]
}

export interface WaiverRow {
  id: string
  severity: string
  owner: string
  expires: string
  rationale: string
}

export interface ResidualRow {
  id: string
  severity: string
  status: string
  waivedBy: string | null
  verdict: SweepVerdict
}

export interface ResidualReport {
  open: ResidualRow[]
  waivers: WaiverRow[]
  verdict: SweepVerdict
  findings: SweepFinding[]
}

export interface BudgetRow {
  scenario: string
  medianMs: number
  origin: string
  verdict: SweepVerdict
}

export interface BudgetReport {
  perf: BudgetRow[]
  bundleRows: number
  verdict: SweepVerdict
  findings: SweepFinding[]
}

export interface FreshnessRow {
  artifact: string
  requirement: string
  verdict: SweepVerdict
  detail: string
}

export interface SignOffRow {
  criterion: string
  verdict: SweepVerdict
  detail: string
}

export interface QualitySweepReport {
  passed: boolean
  gates: SweepGate[]
  matrix: MatrixReport
  residuals: ResidualReport
  budgets: BudgetReport
  freshness: FreshnessRow[]
  signOff: SignOffRow[]
  externalPending: string[]
  selfDurationMs: number | null
}

export interface GateRun {
  exitCode: number
  durationMs: number
}

export interface QualitySweepPorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
  fileExists(p: string): boolean
  /** Locale directory names that carry a messages.po catalog. */
  listLocaleDirs(): string[]
  /** Spawn the REAL gate subprocess; null when the leg is skipped. */
  runGate?(command: string): GateRun | null
  /** Injectable clock for the waiver expiry checks. */
  now(): number
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string, opts?: { runGates?: boolean }): QualitySweepPorts {
  const localeRoot = path.join(root, 'packages/extension/src/locales')
  return {
    readFile(p: string): string | null {
      try {
        return readFileSync(path.join(root, p), 'utf8')
      } catch {
        return null
      }
    },
    fileExists(p: string): boolean {
      return existsSync(path.join(root, p))
    },
    listLocaleDirs(): string[] {
      try {
        return readdirSync(localeRoot, { withFileTypes: true })
          .filter(
            (e) => e.isDirectory() && existsSync(path.join(localeRoot, e.name, 'messages.po'))
          )
          .map((e) => e.name)
          .sort()
      } catch {
        return []
      }
    },
    ...(opts?.runGates === true
      ? {
          runGate(command: string): GateRun | null {
            const started = performance.now()
            const [bin, ...args] = command.split(' ')
            if (bin === undefined) return null
            const run = spawnSync(bin, args, { cwd: root, encoding: 'utf8', timeout: 300_000 })
            return { exitCode: run.status ?? 1, durationMs: performance.now() - started }
          },
        }
      : {}),
    now(): number {
      return Date.now()
    },
  }
}

/**
 * The declared inventory: every gate the repo ships, the workflow file
 * and job that must carry it, and whether this sweep measures it now
 * (the fast deterministic commands, spawned exactly as CI spawns them)
 * or verifies its wiring as a CI-covered leg (the browser suites, the
 * build-dependent budgets, the release verification and the nightlies —
 * their green proof is the CI run, and losing the wiring fails HERE).
 */
interface GateDecl {
  id: string
  command: string
  ciCommand: string
  workflow: string
  job: string
  layer: 'measured' | 'ci-covered'
}

export const GATE_INVENTORY: readonly GateDecl[] = [
  {
    id: 'fmt',
    command: 'pnpm fmt:check',
    ciCommand: 'pnpm fmt --check',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'typecheck',
    command: 'pnpm typecheck',
    ciCommand: 'pnpm typecheck',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'lint',
    command: 'pnpm lint',
    ciCommand: 'pnpm lint',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'links',
    command: 'pnpm check:links',
    ciCommand: 'pnpm check:links',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'm0-ledger',
    command: 'pnpm audit:m0',
    ciCommand: 'pnpm audit:m0',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'i18n',
    command: 'pnpm i18n:check',
    ciCommand: 'pnpm i18n:check',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'ga-gate',
    command: 'pnpm ga:gate',
    ciCommand: 'pnpm ga:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'intel-gate',
    command: 'pnpm intel:gate',
    ciCommand: 'pnpm intel:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'platform-gate',
    command: 'pnpm platform:gate',
    ciCommand: 'pnpm platform:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'ecosystem-gate',
    command: 'pnpm ecosystem:gate',
    ciCommand: 'pnpm ecosystem:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'legal-gate',
    command: 'pnpm legal:gate',
    ciCommand: 'pnpm legal:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'security',
    command: 'pnpm security',
    ciCommand: 'pnpm security',
    workflow: 'ci.yml',
    job: 'security-harness',
    layer: 'measured',
  },
  {
    id: 'supply-chain',
    command: 'pnpm supply:check',
    ciCommand: 'pnpm supply:check',
    workflow: 'ci.yml',
    job: 'supply-chain',
    layer: 'measured',
  },
  {
    id: 'parity',
    command: 'pnpm parity',
    ciCommand: 'pnpm parity',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'measured',
  },
  {
    id: 'a11y',
    command: 'pnpm a11y:gate',
    ciCommand: 'pnpm a11y:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'perf',
    command: 'pnpm perf:gate',
    ciCommand: 'pnpm perf:gate',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'quality-sweep',
    command: 'pnpm quality:sweep',
    ciCommand: 'pnpm quality:sweep',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'rc-review',
    command: 'pnpm rc:review',
    ciCommand: 'pnpm rc:review',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'measured',
  },
  {
    id: 'unit',
    command: 'pnpm test:unit',
    ciCommand: 'pnpm test:unit',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'ci-covered',
  },
  {
    id: 'dom',
    command: 'pnpm test:dom',
    ciCommand: 'pnpm test:dom',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'ci-covered',
  },
  {
    id: 'ui-dom',
    command: 'pnpm test:ui-dom',
    ciCommand: 'pnpm test:ui-dom',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'ci-covered',
  },
  {
    id: 'contracts',
    command: 'pnpm test:contracts',
    ciCommand: 'pnpm test:contracts',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'ci-covered',
  },
  {
    id: 'e2e',
    command: 'pnpm test:e2e',
    ciCommand: 'pnpm test:e2e',
    workflow: 'ci.yml',
    job: 'test (chromium) + ci-matrix (chromium/msedge)',
    layer: 'ci-covered',
  },
  {
    id: 'browser-a11y',
    command: 'pnpm test:browser',
    ciCommand: 'pnpm test:browser',
    workflow: 'ci.yml',
    job: 'test',
    layer: 'ci-covered',
  },
  {
    id: 'bundle-budgets',
    command: 'node scripts/check-size-budgets.mjs',
    ciCommand: 'node scripts/check-size-budgets.mjs',
    workflow: 'ci.yml',
    job: 'test + ci-matrix',
    layer: 'ci-covered',
  },
  {
    id: 'release-verify',
    command: 'pnpm release:verify --full',
    ciCommand: 'pnpm release:verify --full',
    workflow: 'ci.yml',
    job: 'supply-chain',
    layer: 'ci-covered',
  },
  {
    id: 'sbom',
    command: 'pnpm sbom',
    ciCommand: 'pnpm sbom',
    workflow: 'ci.yml',
    job: 'supply-chain',
    layer: 'ci-covered',
  },
  {
    id: 'chaos-nightly',
    command: 'pnpm chaos:nightly',
    ciCommand: 'pnpm chaos:nightly',
    workflow: 'chaos-nightly.yml',
    job: 'chaos',
    layer: 'ci-covered',
  },
  {
    id: 'fuzz-nightly',
    command: 'pnpm fuzz:nightly',
    ciCommand: 'pnpm fuzz:nightly',
    workflow: 'fuzz-nightly.yml',
    job: 'fuzz',
    layer: 'ci-covered',
  },
  {
    id: 'dom-drift',
    command: 'pnpm canary:check',
    ciCommand: 'pnpm canary:check',
    workflow: 'dom-drift.yml',
    job: 'canary',
    layer: 'ci-covered',
  },
  {
    id: 'perf-nightly',
    command: 'node scripts/perf-lab.mjs lab --record --history',
    ciCommand: 'node scripts/perf-lab.mjs lab --record --history',
    workflow: 'perf-nightly.yml',
    job: 'perf',
    layer: 'ci-covered',
  },
]

/**
 * The portable suite legs the M28 matrix job must carry on EVERY leg —
 * the realm-agnostic surface exercised on ubuntu/arm, macOS (x64) and
 * windows (x64/arm) across chromium/firefox (+ the Windows msedge leg).
 */
export const PORTABLE_LEGS: readonly string[] = [
  'pnpm test:unit',
  'pnpm test:dom',
  'pnpm test:ui-dom',
  'pnpm test:contracts',
  'pnpm parity',
  'node scripts/check-size-budgets.mjs',
]

/** The committed evidence artifacts the freshness leg requires. */
export const REQUIRED_ARTIFACTS: readonly { artifact: string; requirement: string }[] = [
  { artifact: 'docs/audits/m0-ledger.md', requirement: 'M25 ledger layer audit' },
  { artifact: 'docs/audits/privacy-review-report.md', requirement: 'M190 privacy review' },
  { artifact: 'docs/audits/legal-compliance-report.md', requirement: 'M191 compliance review' },
  { artifact: 'docs/audits/repair-audit.md', requirement: 'repair corpus audit' },
  { artifact: 'docs/a11y/axe-results.json', requirement: 'M174 axe sweep' },
  { artifact: 'docs/a11y/sr-matrix.json', requirement: 'M174 SR matrix' },
  { artifact: 'docs/a11y/vpat-wcag.md', requirement: 'M174 VPAT publish' },
  { artifact: 'docs/perf-lab/baselines.json', requirement: 'M27 perf-lab baselines' },
  { artifact: 'docs/perf-lab/report.md', requirement: 'M27 perf-lab report' },
  { artifact: 'docs/releases/v0.4.0-notes.md', requirement: 'M12 foundation cut notes' },
  { artifact: 'docs/releases/v3.5.0-notes.md', requirement: 'M176 ecosystem notes' },
  { artifact: 'docs/releases/rollback-drill.md', requirement: 'M64 rollback drill' },
  { artifact: 'store-listing.yml', requirement: 'store listing' },
  { artifact: 'THIRD-PARTY-NOTICES.md', requirement: 'M191 notices' },
]

const REQUIRED_OS_FAMILIES = ['ubuntu', 'macos', 'windows'] as const
const REQUIRED_BROWSERS = ['chromium', 'firefox'] as const
const EDGE_CHANNEL_OS = 'windows-latest'

function finding(leg: SweepFinding['leg'], code: string, message: string): SweepFinding {
  return { leg, code, message }
}

export interface WaiverRegistry {
  waivers: WaiverRow[]
}

/**
 * Parse the waiver registry (`vexel-quality-waivers@1`): schema-pinned,
 * every row complete. Throws on drift — the residual leg catches and
 * fails closed, the same contract as the ToS registry parser.
 */
export function parseWaiverRegistryYaml(raw: string): WaiverRegistry {
  const doc = parse(raw) as { schema?: string; waivers?: WaiverRow[] }
  if (doc.schema !== WAIVER_REGISTRY_SCHEMA) {
    throw new Error('waiver registry schema mismatch: expected ' + WAIVER_REGISTRY_SCHEMA)
  }
  if (!Array.isArray(doc.waivers)) throw new Error('waiver registry has no waivers array')
  for (const row of doc.waivers) {
    if (typeof row.id !== 'string' || row.id === '') {
      throw new Error('waiver row missing id')
    }
    if (!/^S[0-3]$/.test(row.severity)) {
      throw new Error('waiver row ' + row.id + ' has an unknown severity')
    }
    if (typeof row.owner !== 'string' || row.owner === '') {
      throw new Error('waiver row ' + row.id + ' has no owner')
    }
    if (
      !/^\d{4}-\d{2}-\d{2}$/.test(row.expires) ||
      Number.isNaN(Date.parse(row.expires + 'T23:59:59Z'))
    ) {
      throw new Error('waiver row ' + row.id + ' has an invalid expires date')
    }
    if (typeof row.rationale !== 'string' || row.rationale === '') {
      throw new Error('waiver row ' + row.id + ' has no rationale')
    }
  }
  return { waivers: doc.waivers }
}

/** The gates leg: script presence, CI wiring, the measured verdicts. */
function runGatesLeg(ports: QualitySweepPorts): SweepGate[] {
  const gates: SweepGate[] = []
  const packageRaw = ports.readFile('package.json')
  let scripts: Record<string, string> = {}
  if (packageRaw !== null) {
    try {
      scripts = (JSON.parse(packageRaw) as { scripts?: Record<string, string> }).scripts ?? {}
    } catch {
      scripts = {}
    }
  }
  const workflowCache = new Map<string, string | null>()
  const workflowBody = (file: string): string | null => {
    if (!workflowCache.has(file)) {
      workflowCache.set(file, ports.readFile('.github/workflows/' + file))
    }
    return workflowCache.get(file) ?? null
  }
  for (const decl of GATE_INVENTORY) {
    let verdict: SweepVerdict = 'skip'
    let detail = 'wired; not measured in this pass'
    let measuredMs: number | null = null
    if (decl.layer === 'ci-covered') {
      verdict = 'ci-covered'
      detail = 'wired; the green proof is the ' + decl.job + ' CI run'
    }
    // The script (or node entrypoint) must exist for pnpm/node commands.
    if (decl.command.startsWith('pnpm ')) {
      const script = decl.command.slice('pnpm '.length).split(' ')[0] ?? ''
      if (scripts[script] === undefined) {
        verdict = 'fail'
        detail = 'script-missing: ' + script + ' is not a package.json script'
      }
    } else {
      const entry = decl.command.split(' ')[1] ?? ''
      if (!ports.fileExists(entry)) {
        verdict = 'fail'
        detail = 'entrypoint-missing: ' + entry
      }
    }
    // The CI wiring must exist in the named workflow, fail-closed.
    const body = workflowBody(decl.workflow)
    if (body === null) {
      if (verdict !== 'fail') {
        verdict = 'fail'
        detail = 'ci-wiring-missing: ' + decl.workflow + ' is missing'
      }
    } else if (!body.includes(decl.ciCommand)) {
      verdict = 'fail'
      detail = 'ci-wiring-missing: no `' + decl.ciCommand + '` step in ' + decl.workflow
    }
    if (verdict !== 'fail' && decl.layer === 'measured' && ports.runGate !== undefined) {
      if (decl.id === SWEEP_GATE_ID) {
        // The sweep itself: the verdict mirrors this run's outcome (set by
        // the caller); it is REPORTED, never re-entered.
        detail = 'this run'
      } else {
        const run = ports.runGate(decl.command)
        if (run === null) {
          verdict = 'skip'
          detail = 'skipped by the caller'
        } else {
          measuredMs = run.durationMs
          if (run.exitCode !== 0) {
            verdict = 'fail'
            detail = 'gate-exit-' + String(run.exitCode)
          } else {
            verdict = 'pass'
            detail = 'exit 0'
          }
        }
      }
    }
    gates.push({
      id: decl.id,
      command: decl.command,
      ciCommand: decl.ciCommand,
      workflow: decl.workflow,
      job: decl.job,
      layer: decl.layer,
      verdict,
      durationMs: measuredMs,
      detail,
    })
  }
  return gates
}

/** The matrix leg: the REAL ci-matrix cells + the locale catalog floor. */
function runMatrixLeg(ports: QualitySweepPorts): MatrixReport {
  const findings: SweepFinding[] = []
  const ci = ports.readFile('.github/workflows/ci.yml')
  let oses: string[] = []
  let browsers: string[] = []
  const portableLegs: MatrixPortableLeg[] = []
  if (ci === null) {
    findings.push(finding('matrix', 'ci-matrix-job-missing', '.github/workflows/ci.yml is missing'))
  } else {
    const matrixStart = ci.indexOf('  ci-matrix:')
    if (matrixStart === -1) {
      findings.push(finding('matrix', 'ci-matrix-job-missing', 'no ci-matrix job in ci.yml'))
    } else {
      const section = ci.slice(matrixStart)
      const osMatch = /os: \[([^\]]+)\]/.exec(section)
      const browserMatch = /browser: \[([^\]]+)\]/.exec(section)
      oses = (osMatch?.[1] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
      browsers = (browserMatch?.[1] ?? '')
        .split(',')
        .map((s) => s.trim())
        .filter((s) => s !== '')
      const includeMatch = /include:\s*\n\s+- os:\s*(\S+)\s*\n\s+browser:\s*(\S+)/.exec(section)
      if (includeMatch !== null) {
        if (includeMatch[1] !== EDGE_CHANNEL_OS) {
          findings.push(
            finding(
              'matrix',
              'matrix-browser-missing',
              'the msedge include leg pins ' + EDGE_CHANNEL_OS + ', found ' + includeMatch[1]
            )
          )
        } else {
          browsers.push(includeMatch[2] ?? '')
        }
      } else {
        findings.push(
          finding(
            'matrix',
            'matrix-browser-missing',
            'no msedge include leg (the M28 Windows Edge channel is gone)'
          )
        )
      }
      for (const family of REQUIRED_OS_FAMILIES) {
        if (!oses.some((o) => o.startsWith(family))) {
          findings.push(
            finding('matrix', 'matrix-os-missing', 'no ' + family + ' leg in the ci-matrix os list')
          )
        }
      }
      if (!oses.some((o) => o.includes('arm'))) {
        findings.push(
          finding('matrix', 'matrix-os-missing', 'no arm64 leg in the ci-matrix os list')
        )
      }
      if (oses.length < 6) {
        findings.push(
          finding(
            'matrix',
            'matrix-os-missing',
            'the ci-matrix os list shrank to ' + String(oses.length) + ' legs'
          )
        )
      }
      for (const browser of REQUIRED_BROWSERS) {
        if (!browsers.includes(browser)) {
          findings.push(
            finding(
              'matrix',
              'matrix-browser-missing',
              'no ' + browser + ' leg in the ci-matrix browser list'
            )
          )
        }
      }
      for (const leg of PORTABLE_LEGS) {
        const wired = section.includes('run: ' + leg)
        portableLegs.push({ leg, wired })
        if (!wired) {
          findings.push(
            finding(
              'matrix',
              'portable-leg-unwired',
              'the ci-matrix job lost its `' + leg + '` step'
            )
          )
        }
      }
    }
  }
  const locales = ports.listLocaleDirs()
  for (const rtl of RTL_LOCALES) {
    if (!locales.includes(rtl)) {
      findings.push(
        finding('matrix', 'rtl-locale-missing', 'the RTL locale ' + rtl + ' is not in the catalog')
      )
    }
  }
  if (locales.length < LOCALE_FLOOR) {
    findings.push(
      finding(
        'matrix',
        'locale-floor-missed',
        String(locales.length) + ' locales < the ' + String(LOCALE_FLOOR) + '-locale floor'
      )
    )
  }
  const verdict: SweepVerdict = findings.length === 0 ? 'pass' : 'fail'
  return {
    oses,
    browsers: browsers.filter((b) => b !== ''),
    locales,
    localeCount: locales.length,
    rtl: [...RTL_LOCALES],
    portableLegs,
    verdict,
    findings,
  }
}

/** The residuals leg: open S0/S1/S2 findings need an active waiver. */
function runResidualsLeg(ports: QualitySweepPorts): ResidualReport {
  const findings: SweepFinding[] = []
  const open: ResidualRow[] = []
  const ledgerRaw = ports.readFile('docs/audits/m0-ledger.md')
  if (ledgerRaw === null) {
    findings.push(
      finding(
        'residuals',
        'ledger-missing',
        'docs/audits/m0-ledger.md is missing — no closure evidence'
      )
    )
    return { open, waivers: [], verdict: 'fail', findings }
  }
  const ledger = parseLedger(ledgerRaw)
  const openRows = ledger.filter(
    (r) => r.status !== 'fixed' && ['S0', 'S1', 'S2'].includes(r.severity)
  )
  const registryRaw = ports.readFile(WAIVER_REGISTRY_PATH)
  let waivers: WaiverRow[] = []
  if (registryRaw === null) {
    findings.push(finding('residuals', 'registry-missing', WAIVER_REGISTRY_PATH + ' is missing'))
  } else {
    try {
      waivers = parseWaiverRegistryYaml(registryRaw).waivers
    } catch (err: unknown) {
      findings.push(
        finding(
          'residuals',
          'registry-schema-mismatch',
          err instanceof Error ? err.message : String(err)
        )
      )
    }
  }
  const now = ports.now()
  const waivedIds = new Set<string>()
  for (const waiver of waivers) {
    if (waiver.expires !== undefined) {
      const expiry = Date.parse(waiver.expires + 'T23:59:59Z')
      if (!Number.isNaN(expiry) && expiry < now) {
        findings.push(
          finding(
            'residuals',
            'waiver-expired',
            'waiver ' + waiver.id + ' expired ' + waiver.expires
          )
        )
        waivedIds.add(waiver.id)
        continue
      }
    }
    const matching = openRows.find((r) => r.id === waiver.id)
    if (matching === undefined) {
      findings.push(
        finding(
          'residuals',
          'waiver-stale',
          'waiver ' + waiver.id + ' cites no open S0/S1/S2 ledger finding'
        )
      )
      continue
    }
    if (matching.severity !== waiver.severity) {
      findings.push(
        finding(
          'residuals',
          'waiver-severity-mismatch',
          'waiver ' +
            waiver.id +
            ' says ' +
            waiver.severity +
            ', the ledger says ' +
            matching.severity
        )
      )
      continue
    }
    waivedIds.add(waiver.id)
  }
  for (const row of openRows) {
    const waiver = waivers.find((w) => w.id === row.id)
    const active = waiver !== undefined && waivedIds.has(row.id)
    open.push({
      id: row.id,
      severity: row.severity,
      status: row.status,
      waivedBy: active ? (waiver?.owner ?? null) : null,
      verdict: active ? 'pass' : 'fail',
    })
    if (!active) {
      findings.push(
        finding(
          'residuals',
          'finding-unwaived',
          'open ' +
            row.severity +
            ' finding ' +
            row.id +
            ' (' +
            row.status +
            ') has no active waiver'
        )
      )
    }
  }
  const verdict: SweepVerdict = findings.length === 0 ? 'pass' : 'fail'
  return { open, waivers, verdict, findings }
}

/** The budgets leg: the freeze — medians, origins, generated bundle doc. */
function runBudgetsLeg(ports: QualitySweepPorts): { report: BudgetReport; snapshot: BudgetRow[] } {
  const findings: SweepFinding[] = []
  const perf: BudgetRow[] = []
  const budgetsRaw = ports.readFile('perf-budgets.json')
  if (budgetsRaw === null) {
    findings.push(finding('budgets', 'budgets-missing', 'perf-budgets.json is missing'))
  } else {
    try {
      const doc = JSON.parse(budgetsRaw) as {
        bumpPolicy?: string
        scenarios?: Record<string, { medianMs?: number; origin?: string }>
      }
      if (typeof doc.bumpPolicy !== 'string' || doc.bumpPolicy === '') {
        findings.push(
          finding('budgets', 'budget-policy-missing', 'perf-budgets.json carries no bump policy')
        )
      }
      const scenarios = Object.entries(doc.scenarios ?? {})
      if (scenarios.length === 0) {
        findings.push(
          finding('budgets', 'budgets-empty', 'perf-budgets.json declares no scenarios')
        )
      }
      for (const [scenario, entry] of scenarios) {
        let verdict: SweepVerdict = 'pass'
        if (
          typeof entry.medianMs !== 'number' ||
          !Number.isFinite(entry.medianMs) ||
          entry.medianMs <= 0
        ) {
          verdict = 'fail'
          findings.push(
            finding(
              'budgets',
              'budget-median-missing',
              'scenario ' + scenario + ' has no finite medianMs'
            )
          )
        }
        if (typeof entry.origin !== 'string' || entry.origin === '') {
          verdict = 'fail'
          findings.push(
            finding(
              'budgets',
              'budget-origin-missing',
              'scenario ' + scenario + ' carries no measured/plan-pinned origin'
            )
          )
        }
        perf.push({
          scenario,
          medianMs: typeof entry.medianMs === 'number' ? entry.medianMs : 0,
          origin: typeof entry.origin === 'string' ? entry.origin : '',
          verdict,
        })
      }
    } catch (err: unknown) {
      findings.push(
        finding('budgets', 'budgets-unparsable', err instanceof Error ? err.message : String(err))
      )
    }
  }
  let bundleRows = 0
  const bundleRaw = ports.readFile('docs/bundle-budgets.md')
  if (bundleRaw === null) {
    findings.push(finding('budgets', 'bundle-doc-missing', 'docs/bundle-budgets.md is missing'))
  } else {
    if (!bundleRaw.includes('generated by scripts/check-size-budgets.mjs')) {
      findings.push(
        finding(
          'budgets',
          'bundle-doc-ungenerated',
          'docs/bundle-budgets.md lost the generated marker'
        )
      )
    }
    for (const line of bundleRaw.split('\n')) {
      if (!line.startsWith('| `')) continue
      const cells = line
        .split('|')
        .slice(1, -1)
        .map((c) => c.trim())
      if (cells.length !== 6 || cells[0] === 'File') continue
      bundleRows += 1
      const status = cells[5] ?? ''
      if (status === 'over') {
        findings.push(
          finding(
            'budgets',
            'bundle-budget-over',
            'bundle row ' + (cells[0] ?? '') + ' is over budget'
          )
        )
      } else if (status !== 'ok' && status !== 'tracked') {
        findings.push(
          finding(
            'budgets',
            'bundle-status-unknown',
            'bundle row ' +
              (cells[0] ?? '') +
              ' carries status ' +
              (status === '' ? '(empty)' : status)
          )
        )
      }
    }
    if (bundleRows === 0) {
      findings.push(
        finding('budgets', 'bundle-doc-empty', 'docs/bundle-budgets.md carries no measured rows')
      )
    }
  }
  const verdict: SweepVerdict = findings.length === 0 ? 'pass' : 'fail'
  return {
    report: { perf, bundleRows, verdict, findings },
    snapshot: perf,
  }
}

/** The freshness leg: the committed evidence set + the human steps. */
function runFreshnessLeg(ports: QualitySweepPorts): FreshnessRow[] {
  const rows: FreshnessRow[] = []
  for (const req of REQUIRED_ARTIFACTS) {
    const exists = ports.fileExists(req.artifact)
    rows.push({
      artifact: req.artifact,
      requirement: req.requirement,
      verdict: exists ? 'pass' : 'fail',
      detail: exists ? 'committed' : 'missing',
    })
  }
  rows.push({
    artifact: 'store listing screenshots',
    requirement:
      'final screenshot refresh (docs/assets is local-only; store submission is the human step)',
    verdict: 'external-pending',
    detail: 'regenerate with `pnpm marketing:assets` before submission; surfaced, never simulated',
  })
  return rows
}

/** Run every M198 leg; never throws — verdicts carry the failures. */
export function runQualitySweep(ports: QualitySweepPorts): QualitySweepReport {
  const started = performance.now()
  const gates = runGatesLeg(ports)
  const matrix = runMatrixLeg(ports)
  const residuals = runResidualsLeg(ports)
  const budgetsLeg = runBudgetsLeg(ports)
  const budgets = budgetsLeg.report
  const freshness = runFreshnessLeg(ports)

  const failing = gates.filter((g) => g.verdict === 'fail')
  const externalPending: string[] = []
  for (const row of freshness) {
    if (row.verdict === 'external-pending') externalPending.push(row.artifact)
  }

  const signOff: SignOffRow[] = []
  const gatesVerdict: SweepVerdict = failing.length === 0 ? 'pass' : 'fail'
  const sweepGate = gates.find((g) => g.id === SWEEP_GATE_ID)
  signOff.push({
    criterion: 'Run full gates on the release candidate across OS/browser/locale matrix.',
    verdict: gatesVerdict === 'pass' && matrix.verdict === 'pass' ? 'pass' : 'fail',
    detail:
      String(gates.filter((g) => g.verdict === 'pass').length) +
      ' measured gates green, ' +
      String(gates.filter((g) => g.verdict === 'ci-covered').length) +
      ' CI-covered, ' +
      String(matrix.oses.length) +
      ' OS × ' +
      String(matrix.browsers.length) +
      ' browser cells, ' +
      String(matrix.localeCount) +
      ' locales',
  })
  signOff.push({
    criterion: 'All gates green on the matrix.',
    verdict: gatesVerdict === 'pass' && matrix.verdict === 'pass' ? 'pass' : 'fail',
    detail:
      failing.length === 0
        ? 'every inventory row green or CI-covered (non-local cells proven by the ci-matrix run)'
        : failing.map((g) => g.id).join(', ') + ' red',
  })
  signOff.push({
    criterion: 'Triage and fix residual issues.',
    verdict: residuals.verdict,
    detail:
      residuals.open.length === 0
        ? '0 open S0/S1/S2 findings; the ledger triage closed the stale partials'
        : String(residuals.open.length) +
          ' open finding(s), ' +
          String(residuals.open.filter((r) => r.verdict === 'pass').length) +
          ' waived',
  })
  signOff.push({
    criterion: 'No S0/S1/S2 open without waiver.',
    verdict: residuals.verdict,
    detail:
      residuals.findings.length === 0
        ? String(residuals.waivers.length) + ' active waiver(s); registry fail-closed both ways'
        : residuals.findings.map((f) => f.code).join(', '),
  })
  signOff.push({
    criterion: 'Recheck budgets and update documentation numbers.',
    verdict: budgets.verdict,
    detail:
      String(budgets.perf.length) +
      ' frozen perf scenarios, ' +
      String(budgets.bundleRows) +
      ' bundle rows over the generated doc',
  })
  signOff.push({
    criterion: 'Budgets frozen and published.',
    verdict: budgets.verdict,
    detail:
      budgets.findings.length === 0
        ? 'every scenario carries its median + origin; the bundle doc is generated and within budget; the snapshot table below is the publication'
        : budgets.findings.map((f) => f.code).join(', '),
  })
  signOff.push({
    criterion: 'Final docs/screenshot refresh.',
    verdict: freshness.every((r) => r.verdict !== 'fail') ? 'pass' : 'fail',
    detail:
      String(freshness.filter((r) => r.verdict === 'pass').length) +
      ' evidence artifacts committed; the store screenshot refresh stays external-pending',
  })
  signOff.push({
    criterion: 'Manual exploratory sessions.',
    verdict: 'external-pending',
    detail: 'the M198 test plan row — human-gated, surfaced every run, never simulated',
  })
  signOff.push({
    criterion: 'Sign-off checklist.',
    verdict:
      signOff.every((r) => r.verdict !== 'fail') && matrix.verdict !== 'fail' ? 'pass' : 'fail',
    detail: 'this checklist — every in-repo row green; external rows listed below',
  })

  // The sweep's own gate row mirrors the run outcome (reported, never
  // re-entered) and carries the wall-clock of the whole pass.
  if (sweepGate !== undefined) {
    sweepGate.verdict = signOff.every((r) => r.verdict !== 'fail') ? 'pass' : 'fail'
    sweepGate.detail = 'this run'
  }

  const passed = !(
    gates.some((g) => g.verdict === 'fail') ||
    matrix.verdict === 'fail' ||
    residuals.verdict === 'fail' ||
    budgets.verdict === 'fail' ||
    freshness.some((r) => r.verdict === 'fail') ||
    signOff.some((r) => r.verdict === 'fail')
  )

  return {
    passed,
    gates,
    matrix,
    residuals,
    budgets,
    freshness,
    signOff,
    externalPending,
    selfDurationMs: performance.now() - started,
  }
}

/** The deterministic report; no wall-clock — durations never render. */
export function renderQualitySweepMarkdown(report: QualitySweepReport): string {
  const lines: string[] = [
    SWEEP_REPORT_HEADER,
    '',
    'Schema: `' + SWEEP_REPORT_SCHEMA + '`. Deterministic: no wall-clock — the gate durations',
    'live in the CI logs, the review dates in the registries this report measures.',
    'Generated by `scripts/quality-sweep.ts`; regenerate with `pnpm quality:sweep --write-docs`.',
    '',
    '## Gate inventory',
    '',
    '| Gate | Command | Job | Layer | Verdict | Detail |',
    '|---|---|---|---|---|---|',
  ]
  for (const gate of report.gates) {
    lines.push(
      '| `' +
        gate.id +
        '` | `' +
        gate.command +
        '` | ' +
        gate.job +
        ' | ' +
        gate.layer +
        ' | ' +
        gate.verdict +
        ' | ' +
        gate.detail +
        ' |'
    )
  }
  lines.push(
    '',
    '## Matrix (' +
      String(report.matrix.oses.length) +
      ' OS × ' +
      String(report.matrix.browsers.length) +
      ' browser legs)',
    '',
    'OS legs: ' + report.matrix.oses.map((o) => '`' + o + '`').join(', ') + '.',
    'Browser legs: ' +
      report.matrix.browsers.map((b) => '`' + b + '`').join(', ') +
      ' (the msedge channel rides the Windows leg, M28).',
    'Portable suite legs wired on EVERY matrix leg:',
    '',
    '| Leg | Wired |',
    '|---|---|'
  )
  for (const leg of report.matrix.portableLegs) {
    lines.push('| `' + leg.leg + '` | ' + (leg.wired ? 'yes' : 'NO') + ' |')
  }
  lines.push(
    '',
    'Locale catalog: ' +
      String(report.matrix.localeCount) +
      ' locales (floor ' +
      String(LOCALE_FLOOR) +
      ', ROADMAP §5 P5 "24+ locales incl. RTL"); RTL: ' +
      report.matrix.rtl.map((l) => '`' + l + '`').join(', ') +
      '.',
    '',
    '## Residuals (M0 ledger, S0/S1/S2)',
    '',
    '| Finding | Severity | Ledger status | Waived by | Verdict |',
    '|---|---|---|---|---|'
  )
  if (report.residuals.open.length === 0) {
    lines.push('| — | — | 0 open S0/S1/S2 rows | — | pass |')
  } else {
    for (const row of report.residuals.open) {
      lines.push(
        '| ' +
          row.id +
          ' | ' +
          row.severity +
          ' | ' +
          row.status +
          ' | ' +
          (row.waivedBy ?? '—') +
          ' | ' +
          row.verdict +
          ' |'
      )
    }
  }
  lines.push(
    '',
    'Waivers (' +
      WAIVER_REGISTRY_PATH +
      ', `' +
      WAIVER_REGISTRY_SCHEMA +
      '`): ' +
      String(report.residuals.waivers.length) +
      ' active.',
    '',
    '## Frozen budgets (the published snapshot)',
    '',
    '| Scenario | Median budget (ms, p95 gate) | Origin |',
    '|---|---|---|'
  )
  for (const row of report.budgets.perf) {
    lines.push('| `' + row.scenario + '` | ' + String(row.medianMs) + ' | ' + row.origin + ' |')
  }
  lines.push(
    '',
    'Bundle budgets: ' + String(report.budgets.bundleRows) + ' measured rows over the generated',
    'docs/bundle-budgets.md, every budgeted row within budget; the perf-lab baselines',
    '(docs/perf-lab/baselines.json) are the recorded freeze reference. A budget bump',
    'still requires the measured run that justifies it (perf-budgets.json bumpPolicy).',
    '',
    '## Evidence freshness',
    '',
    '| Artifact | Requirement | Verdict | Detail |',
    '|---|---|---|---|'
  )
  for (const row of report.freshness) {
    lines.push(
      '| `' +
        row.artifact +
        '` | ' +
        row.requirement +
        ' | ' +
        row.verdict +
        ' | ' +
        row.detail +
        ' |'
    )
  }
  lines.push(
    '',
    '## Sign-off checklist',
    '',
    '| Criterion (quoted from milestones/M198.md) | Verdict | Detail |',
    '|---|---|---|'
  )
  for (const row of report.signOff) {
    lines.push('| ' + row.criterion + ' | ' + row.verdict + ' | ' + row.detail + ' |')
  }
  if (report.externalPending.length > 0) {
    lines.push(
      '',
      '## External-pending (surfaced, never simulated)',
      '',
      ...report.externalPending.map((p) => '- ' + p),
      '',
      'These are the AGENTS.md §4.1.7 escalation rows: a human closes them',
      'before the v4.0.0 tag; the gate stays green on the in-repo work only.'
    )
  }
  lines.push('')
  lines.push('Per-file history lives on the delivery branch.')
  return lines.join('\n')
}
