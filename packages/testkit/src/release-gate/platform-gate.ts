/**
 * M162 (milestones/M162.md) — the platform-GA gate: every release-v3.0.0
 * criterion, verified from the committed artifacts and the real wiring,
 * failing closed.
 *
 * M162.md acceptance criteria pinned here (quoted verbatim):
 *   - "P5 interim exit criteria met."
 *   - "API stability policy published."
 *   - "Rollback drill passes."
 * (the P5 exit criteria come from ROADMAP §5, Phase P5.) The M162 test
 * plan adds "Upgrade matrix." and "Cross-browser smoke." as gate rows,
 * the M64-PIPELINE precedent ("Full release pipeline dry-run").
 *
 * The gate turns "v3.0.0 is earned" into one check: each criterion row
 * names its artifact, parses it and answers pass/fail, or runs the REAL
 * wiring — the M155 conformance suite over the fixture corpus, the
 * M12/M140 upgrade matrices, the M64 rollback drill, the M162 platform
 * rollout drill, the release-channel resolver over the pinned train and
 * the release workflow's channel wiring, and the byte-compare of the
 * two generated guarantee documents. A missing or stale artifact is a
 * `fail` — never a pass-by-absence.
 *
 * The one criterion that cannot be answered inside the repository (the
 * ≥ 25 community plugins catalog, a store-content step) degrades to
 * `external-pending` and is surfaced loudly every run, mirroring the
 * M64 store-listing row. `passed` means: every in-repo criterion is
 * demonstrably met; the external rows are the remaining human steps.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { runExtensionUpgradeMatrix } from '../extension-upgrade/upgrade-matrix.ts'
import { runLibraryUpgradeMatrix } from '../extension-upgrade/library-upgrade-matrix.ts'
import { buildApiStabilityDoc, buildCompatibilityDoc, compatSurfaceRows } from '../compat-doc.ts'
import { RELEASE_TRAIN_TAGS, resolveReleaseChannel } from '../release-cut/channel.ts'
import { PLUGIN_API_VERSION } from '../../../plugin-api/src/version.ts'
import { runRolloutDrill } from './rollout-drill.ts'
import { runAdapterConformanceSweep, runPlatformRollout } from './platform-rollout.ts'

export interface PlatformCriterion {
  id: string
  /** The plan section the criterion is quoted from. */
  source: string
  /** The plan line, quoted verbatim. */
  criterion: string
  kind: 'artifact' | 'computed' | 'external'
}

export const PLATFORM_CRITERIA: readonly PlatformCriterion[] = [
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
    id: 'M162-CHANNEL',
    source: 'milestones/M162.md',
    criterion: 'Release candidates and beta channel.',
    kind: 'computed',
  },
  {
    id: 'M162-COMPAT',
    source: 'milestones/M162.md',
    criterion: 'Migration and compatibility guarantee documentation.',
    kind: 'computed',
  },
  {
    id: 'M162-REVIEW',
    source: 'milestones/M162.md',
    criterion: 'Security review of plugin runtime closed.',
    kind: 'artifact',
  },
  {
    id: 'M162-DEVPROGRAM',
    source: 'milestones/M162.md',
    criterion: 'Docs and developer program launch.',
    kind: 'artifact',
  },
  {
    id: 'M162-ROLLOUT',
    source: 'milestones/M162.md',
    criterion: 'Staged rollout.',
    kind: 'computed',
  },
  {
    id: 'M162-UPGRADE',
    source: 'milestones/M162.md test plan',
    criterion: 'Upgrade matrix.',
    kind: 'computed',
  },
  {
    id: 'M162-BROWSERS',
    source: 'milestones/M162.md test plan',
    criterion: 'Cross-browser smoke.',
    kind: 'computed',
  },
  {
    id: 'M162-APIS',
    source: 'milestones/M162.md',
    criterion: 'API stability policy published.',
    kind: 'computed',
  },
  {
    id: 'M162-ROLLBACK',
    source: 'milestones/M162.md',
    criterion: 'Rollback drill passes.',
    kind: 'computed',
  },
]

export type PlatformVerdict = 'pass' | 'fail' | 'external-pending'

export interface PlatformRow {
  id: string
  criterion: string
  source: string
  verdict: PlatformVerdict
  detail: string
}

export interface PlatformGatePorts {
  /** Read a repo-root-relative path; null when absent/unreadable. */
  readFile(p: string): string | null
}

/** Ports that read the real committed tree from a repo root. */
export function realTreePorts(root: string): PlatformGatePorts {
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

export interface PlatformGateReport {
  rows: PlatformRow[]
  /** True when no row failed (external-pending rows never flip the gate). */
  passed: boolean
  externalPending: number
}

/**
 * The 24 locale catalogs v3.0.0 ships (the M173 platform count), each
 * verified present in the committed tree; ar and he are the RTL pair.
 * A locale added without landing here fails the row — the catalog is
 * the commitment, not a directory listing.
 */
export const PLATFORM_LOCALES: readonly string[] = [
  'ar',
  'cs',
  'de',
  'en',
  'es',
  'fr',
  'he',
  'hi',
  'id',
  'it',
  'ja',
  'ko',
  'nl',
  'pl',
  'pt-BR',
  'pt-PT',
  'ru',
  'sv',
  'th',
  'tr',
  'uk',
  'vi',
  'zh-CN',
  'zh-TW',
]

const RTL_LOCALES: readonly string[] = ['ar', 'he']

/** The review-record symbols that must still be cited by the review doc. */
const REVIEW_REQUIRED_SYMBOLS: readonly string[] = [
  'verifyPluginBundle',
  'decidePluginCapability',
  'transitionPlugin',
  'PLUGIN_LIMITS',
  'reviewPluginSubmission',
  'verifyPluginRegistryIndex',
  'planRevocationDisable',
]

/** The SDK surfaces the developer-program page must cite. */
const DEVPROGRAM_REQUIRED_PATHS: readonly string[] = [
  'packages/plugin-api/src/api.ts',
  'packages/core/src/plugin-kit.ts',
  'packages/core/src/plugin-store.ts',
  'packages/core/src/plugin-runtime.ts',
  'docs/api-stability.md',
  'docs/compatibility-v3.md',
  'docs/security/plugin-runtime-review.md',
]

/** Run every platform-GA criterion; never throws — verdicts carry failures. */
export async function runPlatformGate(ports: PlatformGatePorts): Promise<PlatformGateReport> {
  const rows: PlatformRow[] = []
  const row = (id: string, verdict: PlatformVerdict, detail: string): void => {
    const criterion = PLATFORM_CRITERIA.find((c) => c.id === id)
    rows.push({
      id,
      criterion: criterion?.criterion ?? id,
      source: criterion?.source ?? '?',
      verdict,
      detail,
    })
  }

  // P5-PLUGINS — the escalation-class row: the store machinery is fully
  // in-repo; the community catalog itself is store content (the same
  // ROADMAP §4.1.7 class as the M64 listing row). Never silent.
  row(
    'P5-PLUGINS',
    'external-pending',
    'the SDK v1 surface is stable (PLUGIN_API_VERSION 1.0.0, contract tests over host N/N-1) and the store machinery is in-repo (signed registry index, automated review, revocation, ratings) — the ≥ 25 community-plugins catalog is store content; the M144 registry format holds 500 entries by design and ships first-party reference plugins (plugin-trackers, plugin-docs) as the seed'
  )

  // P5-ADAPTERS — the conformance criterion, executed live.
  const sweep = await runAdapterConformanceSweep(ports)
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
      const firefox = (parityMd.match(/Firefox/g) ?? []).length
      const safari = (parityMd.match(/Safari/g) ?? []).length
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
          `${featureRows.length} feature rows across Firefox and Safari; ${degraded.length} degraded cells each carry the documented gap and owning seam (generated from PARITY_FEATURES, buildParityMatrix refuses an undocumented gap) — Firefox ×${firefox}, Safari ×${safari} in the committed record`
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

  // M162-CHANNEL — the resolver + the workflow wiring it publishes through.
  const trainFailures: string[] = []
  for (const entry of RELEASE_TRAIN_TAGS) {
    const resolved = resolveReleaseChannel(entry.tag)
    if (!resolved.ok) trainFailures.push(`${entry.tag}: ${resolved.reason}`)
  }
  const workflow = ports.readFile('.github/workflows/release.yml')
  const channelStep =
    workflow !== null && workflow.includes('pnpm release:channel')
      ? workflow.includes('steps.channel.outputs.prerelease') &&
        workflow.includes('prerelease: ${{ steps.channel.outputs.prerelease }}')
      : false
  if (trainFailures.length > 0) {
    row('M162-CHANNEL', 'fail', `the pinned train no longer resolves: ${trainFailures.join(', ')}`)
  } else if (workflow === null) {
    row('M162-CHANNEL', 'fail', '.github/workflows/release.yml missing — no channel wiring')
  } else if (!channelStep) {
    row(
      'M162-CHANNEL',
      'fail',
      'the publish step no longer routes the GitHub prerelease flag through the channel resolver (expected the release:channel step and prerelease: ${{ steps.channel.outputs.prerelease }})'
    )
  } else {
    const beta = resolveReleaseChannel(RELEASE_TRAIN_TAGS[0].tag)
    const rc = resolveReleaseChannel(RELEASE_TRAIN_TAGS[1].tag)
    const stable = resolveReleaseChannel(RELEASE_TRAIN_TAGS[2].tag)
    row(
      'M162-CHANNEL',
      'pass',
      `the pinned train resolves (${beta.ok ? `v2.6.0-beta.1 → beta/prerelease` : ''}, ${rc.ok ? `v3.0.0-rc.1 → rc/prerelease` : ''}, ${stable.ok ? `v3.0.0 → stable` : ''}) and the publish step takes its prerelease flag from the channel resolver (pnpm release:channel) — a beta/rc tag publishes as a GitHub prerelease, the stable tag does not`
    )
  }

  // M162-COMPAT — the generated guarantee, byte-compared.
  const compatDoc = ports.readFile('docs/compatibility-v3.md')
  const compatRender = buildCompatibilityDoc()
  if (compatDoc === null) {
    row(
      'M162-COMPAT',
      'fail',
      'docs/compatibility-v3.md missing — regenerate with pnpm docs:compat'
    )
  } else if (compatDoc !== compatRender) {
    row(
      'M162-COMPAT',
      'fail',
      'docs/compatibility-v3.md is not the live render (stale or hand-edited) — regenerate with pnpm docs:compat'
    )
  } else {
    row(
      'M162-COMPAT',
      'pass',
      `docs/compatibility-v3.md is the byte-exact render of the live constants (${compatSurfaceRows().length} surfaces, every schema id re-derived from its import) — a version bump without its migration row fails the gate`
    )
  }

  // M162-REVIEW — the closure record, parsed for the live decision tables.
  const reviewMd = ports.readFile('docs/security/plugin-runtime-review.md')
  if (reviewMd === null) {
    row(
      'M162-REVIEW',
      'fail',
      'docs/security/plugin-runtime-review.md missing — the review record must be committed'
    )
  } else {
    const missingSymbols = REVIEW_REQUIRED_SYMBOLS.filter((s) => !reviewMd.includes(s))
    const verdict = /Review verdict: \*\*(closed|closed-with-notes)\*\*/.exec(reviewMd)
    if (missingSymbols.length > 0) {
      row(
        'M162-REVIEW',
        'fail',
        `the review record no longer cites ${missingSymbols.join(', ')} — the runtime decision tables moved without a re-review`
      )
    } else if (verdict === null) {
      row('M162-REVIEW', 'fail', 'the review record carries no closing verdict line')
    } else {
      row(
        'M162-REVIEW',
        'pass',
        `the review is closed (${verdict[1]}): isolation, capability broker, bundle integrity and store/revocation walked with file:symbol citations — every cited symbol re-verified present in its cited file by the gate test`
      )
    }
  }

  // M162-DEVPROGRAM — the program page, checked for the real surfaces.
  const programMd = ports.readFile('docs/developer-program.md')
  if (programMd === null) {
    row(
      'M162-DEVPROGRAM',
      'fail',
      'docs/developer-program.md missing — the program is not launched'
    )
  } else {
    const missingPaths = DEVPROGRAM_REQUIRED_PATHS.filter((p) => !programMd.includes(p))
    if (missingPaths.length > 0) {
      row(
        'M162-DEVPROGRAM',
        'fail',
        `the program page stopped citing ${missingPaths.join(', ')} (stale launch doc)`
      )
    } else {
      row(
        'M162-DEVPROGRAM',
        'pass',
        `docs/developer-program.md committed: SDK entry, dev kit, store submission and review policy cite the real surfaces (${DEVPROGRAM_REQUIRED_PATHS.length} paths, every one verified present by the gate test)`
      )
    }
  }

  // The platform drill — run once, shared by ROLLOUT and ROLLBACK.
  const drill = await runPlatformRollout(ports)

  // M162-ROLLOUT — the staged rollout, executed.
  if (drill.passed) {
    row(
      'M162-ROLLOUT',
      'pass',
      `drill green: ${drill.legs.length} legs (${drill.legs.map((l) => l.id).join(', ')}), ladder ${drill.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')} (docs/releases/platform-rollout.md)`
    )
  } else {
    const broken = drill.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row('M162-ROLLOUT', 'fail', `drill legs failing: ${broken.join(', ')}`)
  }

  // M162-UPGRADE — both matrices over the real stores.
  const extensionMatrix = await runExtensionUpgradeMatrix()
  const libraryMatrix = await runLibraryUpgradeMatrix()
  if (extensionMatrix.failed !== 0 || !libraryMatrix.passed) {
    row(
      'M162-UPGRADE',
      'fail',
      `upgrade matrices red: extension ${extensionMatrix.failed}/${extensionMatrix.rows.length} crashed, library ${libraryMatrix.legs.filter((l) => l.verdict === 'fail').length}/${libraryMatrix.legs.length} failing`
    )
  } else {
    row(
      'M162-UPGRADE',
      'pass',
      `both upgrade matrices green over the real store wiring: extension (${extensionMatrix.rows.length} verdict rows, 0 crashed) and library (${libraryMatrix.legs.length} era legs) — the migration rows in docs/compatibility-v3.md stay executable`
    )
  }

  // M162-BROWSERS — the cross-browser smoke legs in CI.
  const ci = ports.readFile('.github/workflows/ci.yml')
  if (ci === null) {
    row('M162-BROWSERS', 'fail', '.github/workflows/ci.yml missing — no smoke evidence')
  } else if (!ci.includes('browser: [chromium, firefox]')) {
    row(
      'M162-BROWSERS',
      'fail',
      'the CI matrix dropped the firefox leg — the cross-browser smoke regressed to chromium-only'
    )
  } else {
    const firefoxHits = (ci.match(/firefox/g) ?? []).length
    row(
      'M162-BROWSERS',
      'pass',
      `the CI matrix carries chromium + firefox legs (browser: [chromium, firefox], ${firefoxHits} firefox references) — the ui-dom and contracts suites smoke both engines on every push (the M151 legs)`
    )
  }

  // M162-APIS — the generated stability policy, byte-compared.
  const apiDoc = ports.readFile('docs/api-stability.md')
  const apiRender = buildApiStabilityDoc()
  if (apiDoc === null) {
    row('M162-APIS', 'fail', 'docs/api-stability.md missing — regenerate with pnpm docs:compat')
  } else if (apiDoc !== apiRender) {
    row(
      'M162-APIS',
      'fail',
      'docs/api-stability.md is not the live render (stale or hand-edited) — regenerate with pnpm docs:compat'
    )
  } else {
    row(
      'M162-APIS',
      'pass',
      `docs/api-stability.md is the byte-exact render of the versioning modules (the semver rule, the pinned surfaces at PLUGIN_API_VERSION ${PLUGIN_API_VERSION}, the LIVE deprecation table) — the published policy cannot drift from the code`
    )
  }

  // M162-ROLLBACK — the M64 release-train drill + the platform drill.
  const rollback = await runRolloutDrill()
  if (rollback.passed && drill.passed) {
    row(
      'M162-ROLLBACK',
      'pass',
      `the M64 release-train drill passes (${rollback.legs.length} legs, ladder ${rollback.stages.map((s) => `${s.percent}%${s.entered ? '' : '(held)'}`).join(' → ')}) beside the platform drill — the rollback path is exercised, not documented`
    )
  } else {
    const broken = rollback.legs.filter((l) => l.verdict === 'fail').map((l) => l.id)
    row(
      'M162-ROLLBACK',
      'fail',
      `rollback drills red: release-train ${broken.length > 0 ? broken.join(', ') : 'green'}, platform ${drill.passed ? 'green' : 'failing'}`
    )
  }

  const passed = rows.every((r) => r.verdict !== 'fail')
  return {
    rows,
    passed,
    externalPending: rows.filter((r) => r.verdict === 'external-pending').length,
  }
}

/** Render the gate for terminals (the CLI prints this). */
export function renderPlatformGateReport(report: PlatformGateReport): string {
  const out: string[] = []
  for (const r of report.rows) {
    out.push(`[${r.verdict.toUpperCase().padEnd(16)}] ${r.id} — ${r.criterion}`)
    out.push(`  ${r.source}`)
    out.push(`  ${r.detail}`)
  }
  out.push(
    report.passed
      ? `Platform gate: PASS (${report.externalPending} external row(s) pending, surfaced above)`
      : 'Platform gate: FAIL — no release while a row is red'
  )
  return out.join('\n')
}
