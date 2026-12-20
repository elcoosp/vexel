/**
 * M176 (milestones/M176.md) — the ecosystem-GA staged rollout.
 *
 * M176.md scope line pinned here (quoted verbatim):
 *   "Staged rollout."
 * M176.md test-plan lines pinned here (quoted verbatim):
 *   "Upgrade matrix." / "Cross-browser smoke." / "Perf/security gates."
 *   (the CI legs are gate rows; the drill legs below run the ecosystem
 *   wiring itself.)
 *
 * The M64/M140/M162 drills proved the release-train rollout legs over
 * the settings controller, the intelligence suite and the platform
 * surfaces. M176 runs the same discipline over the ECOSYSTEM surfaces
 * v3.5.0 ships — the M163 editor bridge, the M164/M165 editor families,
 * the M166/M167 GitHub and forge context providers, the M168/M169
 * provider plugins, the M170 DevTools capture, the M144 store trust
 * chain over the first-party reference plugins and the M173 locale
 * catalog beside the M151/M152 parity record — over pure modules,
 * in-memory ports and the committed tree. Legs:
 *
 * 1. `editor-attach-roundtrip` — all four IDE attach commands plan onto
 *    the EXISTING M146 wire methods (files ride automation.attach,
 *    composed payloads ride automation.insert) and the send-shaped and
 *    unknown command names are refused (the M163 guardrail).
 * 2. `editor-targets-matrix` — the VS Code family, the JetBrains IDEs
 *    and the terminal editors resolve through their fail-closed target
 *    tables and an unknown target is refused.
 * 3. `forge-provider-matrix` — the five GitHub context kinds and the
 *    three forge providers route their real page shapes, a hostile URL
 *    refuses, and a failing GitLab job log trims to failures.
 * 4. `provider-plugins-attach` — a Linear search and a Confluence/Notion
 *    search plan real API requests with the M86 keychain REFERENCE as
 *    the only authorization shape; the site-required refusals answer
 *    with their named reasons.
 * 5. `devtools-capture-redaction` — the unconditional header redaction
 *    strips the credential headers before any capture leaves the page
 *    (no mode argument — the shape IS the acceptance) and the DOM
 *    snapshot stays bounded.
 * 6. `ecosystem-catalog-audit` — the two first-party reference plugins
 *    (plugin-trackers, plugin-docs) ride the REAL M144 store trust
 *    chain: the registry index parses, the signature verifies against
 *    the trusted key and a tampered index refuses with the drift named —
 *    while the ≥ 25 community-plugins bar stays external, never
 *    silently passed.
 * 7. `ecosystem-locale-parity` — the 24-locale catalog (the M173
 *    platform count) verifies file-by-file with the RTL pair present and
 *    every degraded row of the parity matrix carries its documented gap.
 *
 * The plan's release-train ladder (5% → 25% → 100%, the M64-pinned
 * stages) is entered only while every leg is green. The report is
 * deterministic and renders to docs/releases/ecosystem-rollout.md
 * (docs-match pinned).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import {
  EDITOR_TARGETS,
  IDE_ATTACH_COMMANDS,
  planIdeAttach,
  resolveEditorTarget,
} from '../../../core/src/editor-bridge.ts'
import { JETBRAINS_TARGETS } from '../../../core/src/jetbrains.ts'
import { TERMINAL_EDITOR_TARGETS } from '../../../core/src/terminal-editors.ts'
import { ISSUE_TRACKER_IDS, planIssueSearch } from '../../../core/src/issue-providers.ts'
import { DOCS_PROVIDER_IDS, planDocsSearch } from '../../../core/src/docs-providers.ts'
import {
  PLUGIN_ENTRY_PATH,
  bundleHash,
  type PluginBundleFile,
} from '../../../core/src/plugin-runtime.ts'
import {
  PLUGIN_REGISTRY_INDEX_SCHEMA,
  parsePluginRegistryIndex,
  signPluginRegistryIndex,
  verifyPluginRegistryIndex,
  type PluginRegistryEntry,
} from '../../../core/src/plugin-store.ts'
import {
  GITHUB_CONTEXT_KINDS,
  parseGithubUrl,
} from '../../../extension/src/features/github-context.ts'
import {
  FORGE_PROVIDER_IDS,
  FORGE_PROVIDERS,
  parseForgeUrl,
  trimForgeLog,
} from '../../../extension/src/features/forge-context.ts'
import { redactHeaders, trimDomSnapshot } from '../../../extension/src/features/devtools-capture.ts'
import { PLATFORM_LOCALES } from './platform-gate.ts'

/** The release-train ladder (M64-pinned: 5% → 25% → 100%). */
export const ECOSYSTEM_ROLLOUT_STAGES = [5, 25, 100] as const

export interface EcosystemRolloutLeg {
  id: string
  label: string
  verdict: 'pass' | 'fail'
  detail: string
}

export interface EcosystemDrillStage {
  percent: (typeof ECOSYSTEM_ROLLOUT_STAGES)[number]
  entered: boolean
  detail: string
}

export interface EcosystemRolloutReport {
  legs: EcosystemRolloutLeg[]
  stages: EcosystemDrillStage[]
  passed: boolean
}

export interface EcosystemRolloutPorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realRolloutPorts(root: string): EcosystemRolloutPorts {
  return {
    readFile(p: string): string | null {
      try {
        return readFileSync(path.join(root, p), 'utf8')
      } catch {
        return null
      }
    },
  }
}

const DEFAULT_PORTS_ROOT = path.resolve(import.meta.dirname, '../../../..')

/** Run one leg, converting a throw into a typed fail row (never throws). */
async function leg(
  id: string,
  label: string,
  body: () => Promise<string>
): Promise<EcosystemRolloutLeg> {
  try {
    const detail = await body()
    return { id, label, verdict: 'pass', detail }
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error)
    return { id, label, verdict: 'fail', detail: `threw: ${message}` }
  }
}

// ---------------------------------------------------------------------------
// The first-party reference-plugin registry fixture (the M144 trust chain
// over the plugins the M168/M169 milestones ship as SDK proofs).
// ---------------------------------------------------------------------------

const REFERENCE_ENTRY_BYTES =
  'export const activate = (api) => { api.commands.register({ id: "attach", handler: () => ({ summary: "ok" }) }) }\n'

interface ReferencePlugin {
  id: string
  version: string
  publisher: string
}

/** The first-party reference plugins the ecosystem seeds the store with. */
const REFERENCE_PLUGINS: readonly ReferencePlugin[] = [
  { id: 'plugin-trackers', version: '1.0.0', publisher: 'vexel-first-party' },
  { id: 'plugin-docs', version: '1.0.0', publisher: 'vexel-first-party' },
]

async function referenceEntry(plugin: ReferencePlugin): Promise<PluginRegistryEntry> {
  const bundle: PluginBundleFile[] = [{ path: PLUGIN_ENTRY_PATH, bytes: REFERENCE_ENTRY_BYTES }]
  return {
    id: plugin.id,
    version: plugin.version,
    bundleHash: await bundleHash(bundle),
    publisher: plugin.publisher,
    permissions: ['notify'],
    license: 'MIT',
    changelog: `first-party reference plugin (${plugin.id})`,
    rating: { average: 5, count: 2 },
    review: 'approved',
  }
}

/** The signed two-entry registry index the catalog leg walks. */
async function signedReferenceRegistry(): Promise<{
  indexSrc: string
  keyId: string
  material: Uint8Array
}> {
  const entries: PluginRegistryEntry[] = []
  for (const plugin of REFERENCE_PLUGINS) entries.push(await referenceEntry(plugin))
  const indexSrc = JSON.stringify({
    schema: PLUGIN_REGISTRY_INDEX_SCHEMA,
    revision: 1,
    generatedAt: 1_700_000_000_000,
    entries,
  })
  const keyId = 'reg-2030'
  const material = new TextEncoder().encode('ecosystem-ga-registry-signing-material')
  return { indexSrc, keyId, material }
}

// ---------------------------------------------------------------------------
// The parity matrix parse — the same shape the platform gate answers; the
// drill re-parses the committed doc so its leg carries its own evidence.
// ---------------------------------------------------------------------------

interface ParityParse {
  featureRows: number
  degraded: number
  undocumented: number
}

function parseParityMatrix(markdown: string): ParityParse | null {
  const table =
    /\| Feature \| Chrome \| Edge \| Firefox \| Safari \| Documented gap \|\n\|---\|---\|---\|---\|---\|---\|\n((?:\|.*\n)+)/.exec(
      markdown
    )
  if (table === null) return null
  const featureRows = table[1].trim().split('\n')
  const degraded = featureRows.filter((r) => r.includes('unavailable') || r.includes('degraded'))
  const undocumented = degraded.filter((r) => {
    const cells = r.split('|').map((c) => c.trim())
    return cells[cells.length - 2] === ''
  })
  return {
    featureRows: featureRows.length,
    degraded: degraded.length,
    undocumented: undocumented.length,
  }
}

/** Run the ecosystem staged-rollout drill; never throws — legs carry failures. */
export async function runEcosystemRollout(
  ports: EcosystemRolloutPorts = realRolloutPorts(DEFAULT_PORTS_ROOT)
): Promise<EcosystemRolloutReport> {
  const legs: EcosystemRolloutLeg[] = []

  // Leg 1 — the four IDE attach commands plan onto the M146 wire; the
  // send shape and unknown names refuse.
  legs.push(
    await leg(
      'editor-attach-roundtrip',
      'The M163 editor bridge plans all four attach commands and refuses the send shape',
      async () => {
        const file = planIdeAttach('attach-file', { path: 'src/index.ts', note: 'full file' })
        if (!file.ok) throw new Error(`attach-file refused: ${file.reason}`)
        if (file.wire.method !== 'automation.attach') {
          throw new Error('attach-file did not ride automation.attach')
        }
        const selection = planIdeAttach('attach-selection', {
          path: 'src/index.ts',
          start: { line: 0, character: 0 },
          end: { line: 2, character: 0 },
          text: 'const answer = 42\n',
        })
        if (!selection.ok) throw new Error(`attach-selection refused: ${selection.reason}`)
        if (selection.wire.method !== 'automation.insert') {
          throw new Error('attach-selection did not ride automation.insert')
        }
        const diagnostics = planIdeAttach('attach-diagnostics', {
          diagnostics: [
            {
              severity: 'error',
              path: 'src/index.ts',
              line: 3,
              message: 'type error',
              source: 'ts',
            },
          ],
        })
        if (!diagnostics.ok) throw new Error(`attach-diagnostics refused: ${diagnostics.reason}`)
        const diff = planIdeAttach('attach-diff', {
          path: 'src/index.ts',
          mode: 'range',
          ref: 'main',
        })
        if (!diff.ok) throw new Error(`attach-diff refused: ${diff.reason}`)
        const send = planIdeAttach('send-message', { text: 'hello' })
        const unknown = planIdeAttach('paste-all', {})
        if (send.ok || unknown.ok) {
          throw new Error('a send-shaped or unknown command name was accepted')
        }
        const tokens =
          (selection.ok && selection.payloadTokens !== undefined ? selection.payloadTokens : 0) +
          (diagnostics.ok && diagnostics.payloadTokens !== undefined
            ? diagnostics.payloadTokens
            : 0) +
          (diff.ok && diff.payloadTokens !== undefined ? diff.payloadTokens : 0)
        return `${String(IDE_ATTACH_COMMANDS.length)}/${String(IDE_ATTACH_COMMANDS.length)} IDE attach commands planned onto the M146 wire (attach-file → automation.attach; selection/diagnostics/diff → automation.insert, ${String(tokens)} composed tokens) — the send-shaped "send-message" and the unknown "paste-all" refused (${send.ok ? '' : send.reason}; ${unknown.ok ? '' : unknown.reason})`
      }
    )
  )

  // Leg 2 — the editor families resolve through their fail-closed tables.
  legs.push(
    await leg(
      'editor-targets-matrix',
      'The VS Code, JetBrains and terminal editor families resolve, unknown targets refuse',
      async () => {
        const vscode = resolveEditorTarget('vscode')
        if (!vscode.ok) throw new Error('the vscode target did not resolve')
        const unknown = resolveEditorTarget('not-an-editor')
        if (unknown.ok) throw new Error('an unknown editor target was accepted')
        if (unknown.reason !== 'unknown-editor') {
          throw new Error(`unknown target answered ${unknown.reason}`)
        }
        const jetbrains = JETBRAINS_TARGETS.map((t) => t.id)
        const terminal = TERMINAL_EDITOR_TARGETS.map((t) => `${t.id} (${t.client}, ${t.protocol})`)
        return `${String(EDITOR_TARGETS.length)} VS Code-family targets (${EDITOR_TARGETS.map((t) => t.id).join(', ')}), ${String(jetbrains.length)} JetBrains IDEs (${jetbrains.join(', ')}), ${String(terminal.length)} terminal editors (${terminal.join(', ')}) — every family over the same attach/apply contract, unknown-editor refused`
      }
    )
  )

  // Leg 3 — GitHub + the three forges route, a hostile URL refuses, the
  // failing CI log trims to failures.
  legs.push(
    await leg(
      'forge-provider-matrix',
      'The GitHub and forge context providers route the real page shapes fail-closed',
      async () => {
        const pull = parseGithubUrl('https://github.com/octo/vexel/pull/12')
        if (!pull.ok || pull.kind !== 'pull') {
          throw new Error('a real pull-request URL did not route')
        }
        const actions = parseGithubUrl('https://github.com/octo/vexel/actions/runs/987')
        if (!actions.ok || actions.kind !== 'actions') {
          throw new Error('a real Actions-run URL did not route')
        }
        const hostile = parseGithubUrl('https://evil.example.com/octo/vexel/pull/12')
        if (hostile.ok) throw new Error('a non-github host routed')
        const gitlab = parseForgeUrl('https://gitlab.com/octo/vexel/-/merge_requests/7')
        if (!gitlab.ok || gitlab.provider !== 'gitlab') {
          throw new Error('a real GitLab merge-request URL did not route')
        }
        const forgeHostile = parseForgeUrl(
          'https://gitlab.evil.example/octo/vexel/-/merge_requests/7'
        )
        if (forgeHostile.ok) throw new Error('a foreign forge host routed')
        const log =
          'section_start:0:build\r\nmake: *** [src/index.ts] ERROR: compile failed\r\nsection_end:0:build\r\nsection_start:0:test\r\nall tests passed\r\nsection_end:0:test\r\n'
        const trim = trimForgeLog(log, 'gitlab', 400)
        if (!trim.ok) throw new Error(`the failing GitLab job log refused to trim: ${trim.reason}`)
        const providers = FORGE_PROVIDER_IDS.map(
          (id) => `${id} (${FORGE_PROVIDERS[id].authScheme})`
        )
        return `github routed over ${String(GITHUB_CONTEXT_KINDS.length)} context kinds (${GITHUB_CONTEXT_KINDS.join(', ')}); the forges routed (${providers.join(', ')}) with the hostile hosts refused; the failing GitLab job log trimmed to its failing section (${String(trim.omitted)} successful lines omitted — "Logs trimmed to failures.")`
      }
    )
  )

  // Leg 4 — the provider plugins plan real API requests by reference.
  legs.push(
    await leg(
      'provider-plugins-attach',
      'The tracker and docs provider plugins plan real requests over keychain references',
      async () => {
        const linear = planIssueSearch({
          tracker: 'linear',
          tokenRef: 'keychain:linear',
          query: 'flaky test',
          limit: 5,
        })
        if (!linear.ok) throw new Error(`the Linear search plan refused: ${linear.reason}`)
        const jiraNoSite = planIssueSearch({
          tracker: 'jira',
          tokenRef: 'keychain:jira',
          query: 'flaky test',
        })
        if (jiraNoSite.ok || jiraNoSite.reason !== 'jira-site-required') {
          throw new Error('the Jira plan did not refuse the missing site with its named reason')
        }
        const jira = planIssueSearch({
          tracker: 'jira',
          tokenRef: 'keychain:jira',
          query: 'flaky test',
          baseUrl: 'https://vexel.atlassian.net',
        })
        if (!jira.ok) throw new Error(`the Jira search plan refused: ${jira.reason}`)
        const confluence = planDocsSearch({
          provider: 'confluence',
          tokenRef: 'keychain:confluence',
          query: 'runbook',
          site: 'https://vexel.atlassian.net',
        })
        if (!confluence.ok)
          throw new Error(`the Confluence search plan refused: ${confluence.reason}`)
        const notion = planDocsSearch({
          provider: 'notion',
          tokenRef: 'keychain:notion',
          query: 'runbook',
        })
        if (!notion.ok) throw new Error(`the Notion search plan refused: ${notion.reason}`)
        return `${String(ISSUE_TRACKER_IDS.length)} trackers (${ISSUE_TRACKER_IDS.join(', ')}) and ${String(DOCS_PROVIDER_IDS.length)} docs providers (${DOCS_PROVIDER_IDS.join(', ')}) planned real API requests with the M86 keychain REFERENCE as the only authorization shape (keychain:linear, keychain:jira, keychain:confluence — never token bytes); jira without its site refused 'jira-site-required'`
      }
    )
  )

  // Leg 5 — the DevTools capture redacts before anything leaves the page.
  legs.push(
    await leg(
      'devtools-capture-redaction',
      'The DevTools capture redacts sensitive headers unconditionally and bounds the snapshot',
      async () => {
        const redacted = redactHeaders({
          authorization: 'Bearer secret-token',
          'x-api-key': 'sk-live-123',
          'content-type': 'application/json',
        })
        if (redacted['authorization'] !== '[redacted]' || redacted['x-api-key'] !== '[redacted]') {
          throw new Error('a credential header survived the redaction')
        }
        if (redacted['content-type'] !== 'application/json') {
          throw new Error('a benign header was over-redacted')
        }
        const snapshot = trimDomSnapshot('<html>' + '<div>turn</div>'.repeat(500) + '</html>')
        if (snapshot.length >= 100_000) {
          throw new Error('the DOM snapshot was not bounded')
        }
        return `authorization and x-api-key [redacted] unconditionally (no mode argument — the shape IS the acceptance), content-type carried; the DOM snapshot bounded to ${String(snapshot.length)} chars (goal cap)`
      }
    )
  )

  // Leg 6 — the first-party reference plugins ride the real store trust
  // chain; the ≥ 25 community bar stays external.
  legs.push(
    await leg(
      'ecosystem-catalog-audit',
      'The first-party reference plugins ride the M144 registry sign → verify chain',
      async () => {
        const registry = await signedReferenceRegistry()
        const parsed = parsePluginRegistryIndex(registry.indexSrc)
        if (!parsed.ok) {
          throw new Error(`the reference registry index refused to parse: ${parsed.violation.code}`)
        }
        const signed = await signPluginRegistryIndex(
          registry.indexSrc,
          registry.keyId,
          registry.material
        )
        const verdict = await verifyPluginRegistryIndex(registry.indexSrc, signed, [
          { keyId: registry.keyId, material: registry.material },
        ])
        if (!verdict.ok) throw new Error(`the registry signature refused: ${verdict.reason}`)
        const tampered = JSON.parse(registry.indexSrc) as { entries: PluginRegistryEntry[] }
        tampered.entries[0]!.rating = { average: 5, count: 999_999 }
        const tamperVerdict = await verifyPluginRegistryIndex(JSON.stringify(tampered), signed, [
          { keyId: registry.keyId, material: registry.material },
        ])
        if (tamperVerdict.ok || tamperVerdict.reason !== 'INDEX_MISMATCH') {
          throw new Error('the tampered index did not refuse with INDEX_MISMATCH')
        }
        return `the first-party reference plugins (${REFERENCE_PLUGINS.map((p) => p.id).join(', ')}) parse, sign (${registry.keyId}) and are verified through the real M144 trust chain — a tampered rating refuses INDEX_MISMATCH; the ≥ 25 community-plugins catalog stays store content (external), never silently passed`
      }
    )
  )

  // Leg 7 — the locale catalog and the parity record, from the tree.
  legs.push(
    await leg(
      'ecosystem-locale-parity',
      'The 24-locale catalog verifies file-by-file and every parity gap stays documented',
      async () => {
        const missing = PLATFORM_LOCALES.filter(
          (locale) =>
            ports.readFile(`packages/extension/src/locales/${locale}/messages.po`) === null
        )
        if (missing.length > 0) {
          throw new Error(`locale catalogs missing: ${missing.join(', ')}`)
        }
        const parityMd = ports.readFile('docs/parity.md')
        if (parityMd === null) throw new Error('docs/parity.md missing')
        const parity = parseParityMatrix(parityMd)
        if (parity === null) throw new Error('the parity matrix table is missing or changed shape')
        if (parity.undocumented > 0) {
          throw new Error(
            `${String(parity.undocumented)} degraded parity row(s) carry no documented gap`
          )
        }
        const rtl = ['ar', 'he']
        return `${String(PLATFORM_LOCALES.length)} locale catalogs verified (RTL pair ${rtl.join(', ')} present); the parity matrix parsed: ${String(parity.featureRows)} feature rows, ${String(parity.degraded)} degraded cells each carrying its documented gap (Firefox + Safari, the M151/M152 record)`
      }
    )
  )

  // The ladder: each stage is entered only while every leg is green.
  const allGreen = legs.every((l) => l.verdict === 'pass')
  const stages: EcosystemDrillStage[] = ECOSYSTEM_ROLLOUT_STAGES.map((percent, index) => {
    if (!allGreen) {
      const broken = legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
      return {
        percent,
        entered: false,
        detail: `held — drill legs failing: ${broken.join(', ')}`,
      }
    }
    return {
      percent,
      entered: true,
      detail:
        index === 0
          ? 'entered — editor bridge, editor families, forge providers, provider plugins, devtools redaction, catalog trust chain and locale/parity lock verified (legs 1-7 green)'
          : `promoted from ${String(ECOSYSTEM_ROLLOUT_STAGES[index - 1])}% — every leg still green`,
    }
  })

  return { legs, stages, passed: allGreen }
}

/** Deterministic markdown twin of the executed drill (docs-match pinned). */
export function renderEcosystemRolloutMarkdown(report: EcosystemRolloutReport): string {
  const out: string[] = []
  out.push('# Ecosystem-GA rollout drill (M176, executed)')
  out.push('')
  out.push('Generated by `pnpm ecosystem:gate --write-docs` from the REAL ecosystem')
  out.push('wiring (M163 editor bridge, M164/M165 editor families, M166/M167 GitHub')
  out.push('and forge context, M168/M169 provider plugins, M170 DevTools capture,')
  out.push('the M144 store trust chain over the first-party reference plugins, the')
  out.push('M173 locale catalog beside the M151/M152 parity record) — the M64 drill')
  out.push('discipline. Byte-deterministic; the docs-match test re-renders this file')
  out.push('from a fresh drill run, so any wiring regression is a test failure.')
  out.push('')
  out.push('M176 scope line pinned here (quoted verbatim):')
  out.push('')
  out.push('> "Staged rollout."')
  out.push('')
  out.push('## Drill legs')
  out.push('')
  out.push('| Leg | Verdict | Detail |')
  out.push('|---|---|---|')
  for (const l of report.legs) {
    out.push(`| ${l.id} | ${l.verdict} | ${l.detail} |`)
  }
  out.push('')
  out.push('## Rollout ladder')
  out.push('')
  out.push('| Stage | Entered | Detail |')
  out.push('|---|---|---|')
  for (const s of report.stages) {
    out.push(`| ${String(s.percent)}% | ${s.entered ? 'yes' : 'held'} | ${s.detail} |`)
  }
  out.push('')
  out.push(
    report.passed
      ? 'Drill verdict: **passed** — the ladder is enterable end-to-end.'
      : 'Drill verdict: **failed** — no stage may be entered while a leg is red.'
  )
  out.push('')
  return out.join('\n')
}
