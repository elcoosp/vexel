/**
 * M176 (milestones/M176.md) — the ecosystem-GA gate: every release-v3.5.0
 * criterion, verified from the committed artifacts and the real wiring,
 * failing closed.
 *
 * M176.md acceptance criteria pinned here (quoted verbatim):
 *   - "P5 exit criteria met."
 *   - "≥ 25 community plugins listed."
 *   - "No S0/S1 open."
 * M176.md scope lines pinned here (quoted verbatim):
 *   "Ecosystem health report (plugins, adapters, integrations)."
 *   "Partner/contributor program kickoff."
 *   "Release notes and demos."
 *   "Upgrade tests."
 *   "Staged rollout."
 * (the P5 exit criteria come from ROADMAP §5, Phase P5.) The M176 test
 * plan adds "Upgrade matrix." / "Cross-browser smoke." / "Perf/security
 * gates." as gate rows and CI checks.
 *
 * The gate turns "v3.5.0 is earned" into one check: each criterion row
 * names its artifact, parses it and answers pass/fail, or runs the REAL
 * wiring — the M155 conformance sweep over the fixture corpus, the
 * M12/M140 upgrade matrices, the M176 ecosystem rollout drill, the
 * generated ecosystem-health report and the v3.5.0 release notes (both
 * byte-compared against a fresh render), the partner-program page and
 * the M0 findings ledger. A missing or stale artifact is a `fail` —
 * never a pass-by-absence.
 *
 * The criteria that cannot be answered inside the repository (the ≥ 25
 * community-plugins catalog, named by the P5 exit criteria AND by the
 * M176 acceptance list — a store-content step) degrade to
 * `external-pending` and are surfaced loudly every run, mirroring the
 * M64 store-listing and M162 P5-PLUGINS rows. `passed` means: every
 * in-repo criterion is demonstrably met; the external rows are the
 * remaining human steps.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'

import { runExtensionUpgradeMatrix } from '../extension-upgrade/upgrade-matrix.ts'
import { runLibraryUpgradeMatrix } from '../extension-upgrade/library-upgrade-matrix.ts'
import { parseLedger } from './ga-gate.ts'
import { PLATFORM_LOCALES } from './platform-gate.ts'
import { runAdapterConformanceSweep } from './platform-rollout.ts'
import { buildEcosystemHealthReport } from './ecosystem-health.ts'
import { realRolloutPorts, runEcosystemRollout } from './ecosystem-rollout.ts'
import { buildEcosystemReleaseNotes } from '../release-cut/ecosystem-release-notes.ts'

export interface EcosystemCriterion {
  id: string
  /** The plan section the criterion is quoted from. */
  source: string
  /** The plan line, quoted verbatim. */
  criterion: string
  kind: 'artifact' | 'computed' | 'external'
}

export const ECOSYSTEM_CRITERIA: readonly EcosystemCriterion[] = [
  {
    id: 'P5-PLUGINS',
    source: 'ROADMAP §5 P5 exit criteria',
    criterion: 'Plugin SDK v1 stable with ≥ 25 community plugins',
    kind: 'external',
  },
  {
    id: 'P5-ADAPTERS',
    source: 'ROADMAP §5 P5 exit criteria',
    criterion: '5 site adapters pass the conformance suite',
    kind: 'computed',
  },
  {
    id: 'P5-PARITY',
    source: 'ROADMAP §5 P5 exit criteria',
    criterion: 'Firefox and Safari at feature parity (documented gaps only)',
    kind: 'artifact',
  },
  {
    id: 'P5-LOCALES',
    source: 'ROADMAP §5 P5 exit criteria',
    criterion: '24+ locales incl. RTL',
    kind: 'computed',
  },
  {
    id: 'M176-HEALTH',
    source: 'milestones/M176.md',
    criterion: 'Ecosystem health report (plugins, adapters, integrations).',
    kind: 'computed',
  },
  {
    id: 'M176-PARTNERS',
    source: 'milestones/M176.md',
    criterion: 'Partner/contributor program kickoff.',
    kind: 'artifact',
  },
  {
    id: 'M176-NOTES',
    source: 'milestones/M176.md',
    criterion: 'Release notes and demos.',
    kind: 'computed',
  },
  {
    id: 'M176-UPGRADE',
    source: 'milestones/M176.md test plan',
    criterion: 'Upgrade tests.',
    kind: 'computed',
  },
  {
    id: 'M176-ROLLOUT',
    source: 'milestones/M176.md',
    criterion: 'Staged rollout.',
    kind: 'computed',
  },
  {
    id: 'M176-CATALOG',
    source: 'milestones/M176.md acceptance criteria',
    criterion: '≥ 25 community plugins listed.',
    kind: 'external',
  },
  {
    id: 'M176-S0S1',
    source: 'milestones/M176.md acceptance criteria',
    criterion: 'No S0/S1 open.',
    kind: 'computed',
  },
]

export type EcosystemVerdict = 'pass' | 'fail' | 'external-pending'

export interface EcosystemRow {
  id: string
  criterion: string
  source: string
  verdict: EcosystemVerdict
  detail: string
}

export interface EcosystemGatePorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string): EcosystemGatePorts {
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

export interface EcosystemGateReport {
  rows: EcosystemRow[]
  /** True when no row failed (external-pending rows never flip the gate). */
  passed: boolean
  externalPending: number
}

const RTL_LOCALES: readonly string[] = ['ar', 'he']

/** The surfaces the partner-program page must cite (the kickoff's seams). */
const PARTNER_REQUIRED_PATHS: readonly string[] = [
  'GOVERNANCE.md',
  'docs/governance/contribution-ladder.md',
  'docs/governance/rfc-process.md',
  'docs/developer-program.md',
  'packages/core/src/plugin-kit.ts',
  'packages/core/src/plugin-store.ts',
  'packages/plugin-trackers/src/index.ts',
  'packages/plugin-docs/src/index.ts',
  'docs/licensing.md',
]

/** Run every ecosystem-GA criterion; never throws — verdicts carry failures. */
export async function runEcosystemGate(ports: EcosystemGatePorts): Promise<EcosystemGateReport> {
  const rows: EcosystemRow[] = []
  const row = (id: string, verdict: EcosystemVerdict, detail: string): void => {
    const criterion = ECOSYSTEM_CRITERIA.find((c) => c.id === id)
    rows.push({
      id,
      criterion: criterion?.criterion ?? id,
      source: criterion?.source ?? '?',
      verdict,
      detail,
    })
  }

  // P5-PLUGINS — the escalation-class row: the SDK and the store machinery
  // are fully in-repo; the community catalog itself is store content (the
  // same ROADMAP §4.1.7 class as the M64 listing row). Never silent.
  row(
    'P5-PLUGINS',
    'external-pending',
    'the SDK v1 surface is stable (PLUGIN_API_VERSION 1.0.0, contract tests over host N/N-1), the store machinery is in-repo (signed registry index, automated review, revocation, ratings) and the first-party reference plugins (plugin-trackers, plugin-docs) ship as the seed — the ≥ 25 community-plugins catalog is store content; the M144 registry format holds 500 entries by design'
  )

  // P5-ADAPTERS — the conformance criterion, executed live.
  const sweep = await runAdapterConformanceSweep(
    realRolloutPorts(path.resolve(import.meta.dirname, '../../../..'))
  )
  if (sweep.passed) {
    row(
      'P5-ADAPTERS',
      'pass',
      `${sweep.adapters.length} site adapters pass the live conformance sweep (${sweep.adapters.map((a) => a.id).join(', ')}) over ${sweep.adapters.reduce((n, a) => n + a.fixtures.length, 0)} committed fixtures — every rule green, every health ≥ 0.9`
    )
  } else {
    const broken = sweep.adapters.filter((a) => a.verdict === 'fail')
    row('P5-ADAPTERS', 'fail', broken.map((a) => `${a.id}: ${a.detail}`).join('; '))
  }

  // P5-PARITY — the parity matrix, parsed from the committed doc.
  const parityMd = ports.readFile('docs/parity.md')
  if (parityMd === null) {
    row('P5-PARITY', 'fail', 'docs/parity.md missing — no parity matrix evidence')
  } else {
    const table =
      /\| Feature \| Chrome \| Edge \| Firefox \| Safari \| Documented gap \|\n\|---\|---\|---\|---\|---\|---\|\n((?:\|.*\n)+)/.exec(
        parityMd
      )
    if (table === null) {
      row(
        'P5-PARITY',
        'fail',
        'the feature matrix table is missing or changed shape (expected the Feature | Chrome | Edge | Firefox | Safari | Documented gap columns)'
      )
    } else {
      const featureRows = table[1].trim().split('\n')
      const degraded = featureRows.filter(
        (r) => r.includes('unavailable') || r.includes('degraded')
      )
      const gapsMissing = degraded.filter((r) => {
        const cells = r.split('|').map((c) => c.trim())
        return cells[cells.length - 2] === ''
      })
      if (gapsMissing.length > 0) {
        row(
          'P5-PARITY',
          'fail',
          `${gapsMissing.length} degraded matrix row(s) carry no documented gap — "documented gaps only" regressed`
        )
      } else {
        row(
          'P5-PARITY',
          'pass',
          `${featureRows.length} feature rows across Firefox and Safari; ${degraded.length} degraded cells each carry the documented gap and owning seam (generated from PARITY_FEATURES, buildParityMatrix refuses an undocumented gap) — the M151/M152 record holds`
        )
      }
    }
  }

  // P5-LOCALES — the catalog, verified file by file.
  const missingLocales = PLATFORM_LOCALES.filter(
    (locale) => ports.readFile(`packages/extension/src/locales/${locale}/messages.po`) === null
  )
  const rtlMissing = RTL_LOCALES.filter((l) => missingLocales.includes(l))
  if (missingLocales.length > 0) {
    row(
      'P5-LOCALES',
      'fail',
      `locale catalog missing ${missingLocales.join(', ')} (expected ${PLATFORM_LOCALES.length} catalogs, each packages/extension/src/locales/<id>/messages.po)${rtlMissing.length > 0 ? ` — the RTL pair lost ${rtlMissing.join(', ')}` : ''}`
    )
  } else {
    row(
      'P5-LOCALES',
      'pass',
      `${PLATFORM_LOCALES.length} locale catalogs verified in the committed tree (packages/extension/src/locales/*/messages.po), RTL pair present (${RTL_LOCALES.join(', ')}); completeness is enforced per-catalog by pnpm i18n:check in CI`
    )
  }

  // M176-HEALTH — the generated report, byte-compared.
  const healthDoc = ports.readFile('docs/ecosystem-health.md')
  const healthRender = await buildEcosystemHealthReport()
  if (healthDoc === null) {
    row(
      'M176-HEALTH',
      'fail',
      'docs/ecosystem-health.md missing — regenerate with pnpm ecosystem:gate --write-docs'
    )
  } else if (healthDoc !== healthRender) {
    row(
      'M176-HEALTH',
      'fail',
      'docs/ecosystem-health.md is not the live render (stale or hand-edited) — regenerate with pnpm ecosystem:gate --write-docs'
    )
  } else {
    row(
      'M176-HEALTH',
      'pass',
      `docs/ecosystem-health.md is the byte-exact render of the live catalogs: the adapters table measured by the conformance sweep, the plugin/store facts re-derived from the shipped constants, the integrations enumerated from the provider tables — a catalog change without a report regen fails the gate`
    )
  }

  // M176-PARTNERS — the program page, checked for the real surfaces.
  const partnerMd = ports.readFile('docs/partner-program.md')
  if (partnerMd === null) {
    row(
      'M176-PARTNERS',
      'fail',
      'docs/partner-program.md missing — the partner/contributor program is not kicked off'
    )
  } else {
    const missingPaths = PARTNER_REQUIRED_PATHS.filter((p) => !partnerMd.includes(p))
    if (missingPaths.length > 0) {
      row(
        'M176-PARTNERS',
        'fail',
        `the program page stopped citing ${missingPaths.join(', ')} (stale kickoff doc)`
      )
    } else {
      row(
        'M176-PARTNERS',
        'pass',
        `docs/partner-program.md committed: the partner/contributor program cites the governance contract, the contribution ladder, the RFC process, the developer program, the store/kit surfaces and the first-party reference plugins (${PARTNER_REQUIRED_PATHS.length} paths, every one verified present by the gate test)`
      )
    }
  }

  // M176-NOTES — the generated v3.5.0 release notes, byte-compared.
  const notesDoc = ports.readFile('docs/releases/v3.5.0-notes.md')
  const notesRender = buildEcosystemReleaseNotes()
  if (notesDoc === null) {
    row(
      'M176-NOTES',
      'fail',
      'docs/releases/v3.5.0-notes.md missing — regenerate with pnpm ecosystem:gate --write-docs'
    )
  } else if (notesDoc !== notesRender) {
    row(
      'M176-NOTES',
      'fail',
      'docs/releases/v3.5.0-notes.md is not the live render (stale or hand-edited) — regenerate with pnpm ecosystem:gate --write-docs'
    )
  } else {
    row(
      'M176-NOTES',
      'pass',
      `docs/releases/v3.5.0-notes.md is the byte-exact render of the changeset tree over the v3.0.0 → v3.5.0 delta; the walkthrough demo (examples/ecosystem-gate.mts) drives the gate, the drill and the health builder without a release`
    )
  }

  // The ecosystem drill — run once, shared by ROLLOUT and the docs render.
  const drill = await runEcosystemRollout(
    realRolloutPorts(path.resolve(import.meta.dirname, '../../../..'))
  )

  // M176-ROLLOUT — the staged rollout, executed.
  if (drill.passed) {
    row(
      'M176-ROLLOUT',
      'pass',
      `drill green: ${drill.legs.length} legs (${drill.legs.map((l) => l.id).join(', ')}), ladder ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')} (docs/releases/ecosystem-rollout.md)`
    )
  } else {
    const broken = drill.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row('M176-ROLLOUT', 'fail', `drill legs failing: ${broken.join(', ')}`)
  }

  // M176-UPGRADE — both matrices over the real stores.
  const extensionMatrix = await runExtensionUpgradeMatrix()
  const libraryMatrix = await runLibraryUpgradeMatrix()
  if (extensionMatrix.failed !== 0 || !libraryMatrix.passed) {
    row(
      'M176-UPGRADE',
      'fail',
      `upgrade matrices red: extension ${extensionMatrix.failed}/${extensionMatrix.rows.length} crashed, library ${libraryMatrix.legs.filter((l) => l.verdict === 'fail').length}/${libraryMatrix.legs.length} failing`
    )
  } else {
    row(
      'M176-UPGRADE',
      'pass',
      `both upgrade matrices green over the real store wiring: extension (${extensionMatrix.rows.length} verdict rows, 0 crashed) and library (${libraryMatrix.legs.length} era legs) — the migration rows in docs/compatibility-v3.md stay executable`
    )
  }

  // M176-CATALOG — the acceptance-list escalation row: the ≥ 25 bar, again
  // by name, so the M176.md acceptance line is pinned verbatim in the gate.
  row(
    'M176-CATALOG',
    'external-pending',
    'the ≥ 25 community-plugins listing is store content: the registry format holds 500 entries by design, the submission/review/revocation pipeline is in-repo and the first-party reference plugins (plugin-trackers, plugin-docs) are the seed — the community catalog itself is the remaining human step, surfaced loudly here every run (the M64/M162 escalation class)'
  )

  // M176-S0S1 — the ledger closure criterion.
  const ledgerMd = ports.readFile('docs/audits/m0-ledger.md')
  if (ledgerMd === null) {
    row('M176-S0S1', 'fail', 'docs/audits/m0-ledger.md missing — no findings ledger evidence')
  } else {
    const openS0S1 = parseLedger(ledgerMd).filter(
      (r) => ['S0', 'S1'].includes(r.severity) && r.status !== 'fixed'
    )
    if (openS0S1.length > 0) {
      row('M176-S0S1', 'fail', `open S0/S1 findings: ${openS0S1.map((r) => r.id).join(', ')}`)
    } else {
      row(
        'M176-S0S1',
        'pass',
        'the M0 findings ledger answers "No S0/S1 open.": every S0/S1 row is fixed (each named by its regression test) — the S2/S3 backlog is the M189 re-review input, not a release blocker'
      )
    }
  }

  const passed = rows.every((r) => r.verdict !== 'fail')
  return {
    rows,
    passed,
    externalPending: rows.filter((r) => r.verdict === 'external-pending').length,
  }
}

/** Render the gate for terminals (the CLI prints this). */
export function renderEcosystemGateReport(report: EcosystemGateReport): string {
  const out: string[] = []
  for (const r of report.rows) {
    out.push(`[${r.verdict.toUpperCase().padEnd(16)}] ${r.id} — ${r.criterion}`)
    out.push(`  ${r.source}`)
    out.push(`  ${r.detail}`)
  }
  out.push(
    report.passed
      ? `Ecosystem gate: PASS (${report.externalPending} external row(s) pending, surfaced above)`
      : 'Ecosystem gate: FAIL — no release while a row is red'
  )
  return out.join('\n')
}
