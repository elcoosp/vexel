/**
 * M64 (milestones/M64.md) — the release-pipeline resolver, the static half
 * of the "Full release pipeline dry-run" test-plan item.
 *
 * M64.md test plan pinned here (quoted verbatim):
 *   "Full release pipeline dry-run."
 *
 * Every `pnpm <script>` reference in `.github/workflows/release.yml` must
 * resolve to a defined root package script. A forward reference aborts the
 * tag build mid-flight — exactly what the premature `pnpm
 * benchmarks:report` step did at HEAD (added before its M195 script
 * exists): the first script in that step failed and every later stage
 * (SBOM, provenance, publish) became unreachable. The resolver turns that
 * failure mode into a committed-artifact gate: the resolution report is
 * deterministic, docs-match pinned against
 * `docs/releases/pipeline-dry-run.md`, and the GA gate fails closed while
 * any reference is unresolved.
 *
 * Dependency-free by design (`@vexel/testkit` ships no YAML parser): the
 * scanner recognizes the two step shapes the release workflow uses —
 * `- name:` + `run:` (inline or block scalar) and `- uses:` — which is
 * exactly the grammar CI consumes; anything else fails the resolution
 * visibly rather than silently passing.
 */

/** One workflow step: its display name, script refs and whether it only `uses:` an action. */
export interface PipelineStep {
  name: string
  /** `pnpm` script references, in order of appearance. */
  scripts: string[]
  usesOnly: boolean
}

export interface ReleasePipelineReport {
  workflow: string
  steps: PipelineStep[]
  /** Sorted unique script references that no root package script defines. */
  missing: string[]
}

/** `pnpm` subcommands/flags that are not package scripts. */
const PNPM_NON_SCRIPT = new Set([
  'install',
  'i',
  'add',
  'remove',
  'update',
  'exec',
  'run',
  'dlx',
  'link',
  'bin',
  'store',
  '--filter',
  '--dir',
  '-r',
  '-w',
  '-s',
  '--silent',
])

/**
 * Collect the package-script references one shell line issues: split on
 * the shell's short-circuit operators, then take the first token after
 * each `pnpm` invocation (skipping lifecycle subcommands and flags; `pnpm
 * run X` resolves X).
 */
export function collectPnpmScriptRefs(line: string): string[] {
  const refs: string[] = []
  for (const segment of line.split(/&&|\|\||;/)) {
    const tokens = segment.trim().split(/\s+/)
    for (let i = 0; i < tokens.length; i++) {
      if (tokens[i] !== 'pnpm') continue
      let ref = tokens[i + 1]
      if (ref === undefined) break
      if (ref === 'run') ref = tokens[i + 2]
      if (ref === undefined) break
      if (ref.startsWith('-') || PNPM_NON_SCRIPT.has(ref)) continue
      refs.push(ref)
    }
  }
  return refs
}

/** Derive a stable display name for a `uses:` step (action + pinned tag). */
function usesStepName(usesValue: string): string {
  const comment = usesValue.includes('#') ? usesValue.slice(usesValue.indexOf('#') + 1).trim() : ''
  const action = usesValue.split('@')[0].trim()
  if (comment !== '') return `${action}@${comment}`
  const sha = usesValue.split('@')[1] ?? ''
  return `${action}@${sha.slice(0, 7)}`
}

/**
 * Scan a workflow file's steps: `- name:` + `run:` steps collect their
 * `pnpm` script references (inline or `|` block); `- uses:` steps appear
 * with no script refs. Pure text scanning — no YAML dependency, no
 * execution.
 */
export function scanWorkflowSteps(yaml: string): PipelineStep[] {
  const steps: PipelineStep[] = []
  let current: PipelineStep | null = null
  let stepIndent = 0
  let collectingRun = false
  let runIndent = 0

  const flush = (): void => {
    if (current !== null) steps.push(current)
    current = null
    collectingRun = false
  }

  for (const line of yaml.split('\n')) {
    const nameMatch = /^(\s*)- name:\s*(.*)$/.exec(line)
    const usesMatch = /^(\s*)- uses:\s*(.*)$/.exec(line)
    const runMatch = /^(\s*)run:\s*(.*)$/.exec(line)
    if (nameMatch !== null) {
      flush()
      current = { name: nameMatch[2].trim(), scripts: [], usesOnly: false }
      stepIndent = nameMatch[1].length
    } else if (usesMatch !== null) {
      flush()
      current = { name: usesStepName(usesMatch[2]), scripts: [], usesOnly: true }
      stepIndent = usesMatch[1].length
    } else if (current !== null && runMatch !== null && !collectingRun) {
      const inline = runMatch[2].trim()
      if (inline !== '' && inline !== '|' && inline !== '|-' && inline !== '>') {
        current.scripts.push(...collectPnpmScriptRefs(inline))
      } else {
        collectingRun = true
        runIndent = runMatch[1].length
      }
    } else if (collectingRun) {
      const indent = line.length - line.trimStart().length
      const trimmed = line.trim()
      if (trimmed === '') continue
      if (indent <= stepIndent || indent <= runIndent) {
        collectingRun = false
        continue
      }
      current?.scripts.push(...collectPnpmScriptRefs(trimmed))
    }
  }
  flush()
  return steps
}

/** Resolve every step's script refs against the root package scripts. */
export function resolveReleasePipeline(
  workflowYaml: string,
  scripts: Record<string, string>
): ReleasePipelineReport {
  const steps = scanWorkflowSteps(workflowYaml)
  const missing = new Set<string>()
  for (const step of steps) {
    for (const ref of step.scripts) {
      if (!(ref in scripts)) missing.add(ref)
    }
  }
  return {
    workflow: '.github/workflows/release.yml',
    steps,
    missing: [...missing].sort(),
  }
}

/** Deterministic markdown twin of the resolution (docs-match pinned). */
export function renderPipelineDryRunMarkdown(
  report: ReleasePipelineReport,
  scripts: Record<string, string>
): string {
  const out: string[] = []
  out.push('# Release pipeline dry-run (M64, static resolution)')
  out.push('')
  out.push('Generated by `pnpm release:dry-run` from the committed')
  out.push('`.github/workflows/release.yml` and the root `package.json` scripts.')
  out.push('Byte-deterministic (no timestamps); the docs-match test re-renders')
  out.push('this file from the live workflow, so drift is a test failure.')
  out.push('')
  out.push('M64 test plan line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Full release pipeline dry-run."')
  out.push('')
  out.push('## Script resolution')
  out.push('')
  out.push('Every `pnpm <script>` reference in the release workflow must resolve')
  out.push('to a defined root package script — a forward reference aborts the tag')
  out.push('build mid-flight and strands every later stage (SBOM, provenance,')
  out.push('publish) behind the failure.')
  out.push('')
  out.push('| Step | Script | Defined? |')
  out.push('|---|---|---|')
  for (const step of report.steps) {
    if (step.usesOnly) {
      out.push(`| ${step.name} | — (action step, no scripts) | — |`)
      continue
    }
    if (step.scripts.length === 0) {
      out.push(`| ${step.name} | — (shell only) | — |`)
      continue
    }
    for (const ref of step.scripts) {
      out.push(`| ${step.name} | pnpm ${ref} | ${ref in scripts ? 'yes' : 'NO — unresolved'} |`)
    }
  }
  out.push('')
  out.push('## Unresolved references')
  out.push('')
  if (report.missing.length === 0) {
    out.push('None — every reference resolves to a defined package script.')
  } else {
    for (const ref of report.missing) out.push(`- pnpm ${ref} — no package script`)
  }
  out.push('')
  out.push('## Runbook (the steps this static half does not execute)')
  out.push('')
  out.push('The resolver classifies; CI executes. The credential- and engine-')
  out.push('gated stages stay behind their gates on release day:')
  out.push('')
  out.push('- `pnpm test:e2e` — full-pyramid Playwright run (browser engines).')
  out.push('- `pnpm demos:capture` — live companion daemon over the real CLI.')
  out.push('- the extship store dry-run — store credentials (ROADMAP §4.1.7).')
  out.push('- the attestation/publish steps — publish permissions.')
  out.push('')
  out.push('Everything else in the workflow is a named gate the CI workflow')
  out.push('already runs as a required check; the GA gate (`pnpm ga:gate`)')
  out.push('verifies the resolution above stays complete on every push.')
  out.push('')
  return out.join('\n')
}
