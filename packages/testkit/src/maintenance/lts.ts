/**
 * maintenance/lts — the M196 policy half: support windows and the
 * deprecation policy (pure).
 *
 *   M196 (milestones/M196.md), scope tasks 1-2:
 *   "LTS definition and support windows.",
 *   "Deprecation policy with minimum notice."
 *
 * The support model is RELATIVE: windows are computed from each
 * release line's release date, never from invented calendar dates —
 * `docs/maintenance.md` publishes the tiers, and `supportStatus`
 * answers supported / eol-soon / eol for any (releasedAt, asOf) pair.
 * The deprecation policy pins the 90-day minimum notice floor (the
 * same 90-day window `SECURITY.md` grants reporters — one honest
 * number for both halves of the project's trust commitments) and
 * validates the deprecation registry: real entries only, with the
 * scheduled legacy-bridge retirement citing ROADMAP M104 and the
 * pending `ui-tokens.ts` removal citing its own documented state.
 *
 * Acceptance criterion pinned here (quoted verbatim):
 *   - "Policies published." → the tiers, the floor and the registry are
 *     exported data pinned docs-match-code against docs/maintenance.md.
 *
 * Pure logic only: no I/O, no clock reads — every function takes its
 * time explicitly.
 */

// ---------------------------------------------------------------------------
// Support tiers (scope: "LTS definition and support windows.")
// ---------------------------------------------------------------------------

export type SupportTier = 'stable' | 'lts'

export interface TierPolicy {
  /** Months of full support from the line's release date. */
  windowMonths: number
  /** Whether the line keeps receiving security patches after EOL. */
  securityOnlyAfterEol: boolean
  /** Days before the horizon where the line reports `eol-soon`. */
  eolSoonDays: number
}

/**
 * The published support policy: the latest minor line is `stable`
 * (6 months, nothing after EOL — upgrade instead); the previous minor
 * line is promoted to `lts` (12 months, security-only after EOL — the
 * channel the store's installed base rides).
 */
export const SUPPORT_TIERS: Readonly<Record<SupportTier, TierPolicy>> = {
  stable: { windowMonths: 6, securityOnlyAfterEol: false, eolSoonDays: 30 },
  lts: { windowMonths: 12, securityOnlyAfterEol: true, eolSoonDays: 30 },
}

const DAY_MS = 86_400_000
/** Month length used for policy math — 30 days, documented, not calendar-precise. */
const POLICY_MONTH_DAYS = 30

/** The support horizon: releasedAt + the tier window (deterministic). */
export function supportHorizon(releasedAt: number, tier: SupportTier): number {
  return releasedAt + SUPPORT_TIERS[tier]!.windowMonths * POLICY_MONTH_DAYS * DAY_MS
}

export interface SupportStatus {
  tier: SupportTier
  /** The line's support horizon (epoch ms). */
  supportedUntil: number
  status: 'supported' | 'eol-soon' | 'eol'
  /** Days left before the horizon (negative once past it). */
  remainingDays: number
  /** Whether a security-only patch would ship to this line today. */
  securityPatchEligible: boolean
}

/**
 * The support verdict for one release line at `asOf`: inside the
 * window → `supported`; within `eolSoonDays` of the horizon →
 * `eol-soon`; past it → `eol`, with the tier's security-only rule
 * deciding whether patches still ship. Never throws.
 */
export function supportStatus(releasedAt: number, tier: SupportTier, asOf: number): SupportStatus {
  const policy = SUPPORT_TIERS[tier]!
  const supportedUntil = supportHorizon(releasedAt, tier)
  const remainingDays = Math.round((supportedUntil - asOf) / DAY_MS)
  const status: SupportStatus['status'] =
    remainingDays <= 0 ? 'eol' : remainingDays <= policy.eolSoonDays ? 'eol-soon' : 'supported'
  return {
    tier,
    supportedUntil,
    status,
    remainingDays,
    securityPatchEligible: status !== 'eol' || policy.securityOnlyAfterEol,
  }
}

// ---------------------------------------------------------------------------
// Deprecation policy (scope: "Deprecation policy with minimum notice.")
// ---------------------------------------------------------------------------

/**
 * The minimum notice a deprecation must grant before removal — 90
 * days, mirroring `SECURITY.md`'s disclosure window so both halves of
 * the project's trust commitments share one number.
 */
export const MIN_DEPRECATION_NOTICE_DAYS = 90

export interface DeprecationRecord {
  /** `dep-<slug>` — stable id for the migration table. */
  id: string
  /** The feature or module being retired (a repo path when code). */
  feature: string
  /** `deprecated` = live and announced; `scheduled` = planned, not yet announced. */
  kind: 'deprecated' | 'scheduled'
  /** Version the deprecation shipped in (deprecated records). */
  deprecatedIn?: string
  /** When the deprecation was announced (epoch ms — deprecated records). */
  deprecatedAt?: number
  /** Earliest legal removal date (epoch ms — deprecated records). */
  removalEarliest?: number
  /** The release that will retire it (scheduled records). */
  scheduledFor?: string
  /** What replaces the feature (the migration target). */
  replacedBy: string
  /** The migration doc (repo path — pinned to exist by the docs-match test). */
  migration: string
  /** The granted notice, in days (deprecated records — ≥ the floor). */
  noticeDays?: number
  /** The plan citation a scheduled retirement must carry (e.g. M104). */
  citation?: string
}

export interface DeprecationViolation {
  code: 'id-format' | 'notice-floor' | 'removal-date' | 'citation' | 'shape'
  message: string
}

export interface DeprecationVerdict {
  ok: boolean
  violations: DeprecationViolation[]
}

/**
 * Validates one deprecation record against the published policy: the
 * `dep-<slug>` id shape, the notice floor (≥ 90 days, and consistent
 * with the record's own `noticeDays`), the removal date respecting the
 * notice (`removalEarliest ≥ deprecatedAt + floor`), the plan citation
 * for scheduled retirements, and the replacedBy/migration shape.
 * Never throws.
 */
export function validateDeprecation(record: DeprecationRecord): DeprecationVerdict {
  const violations: DeprecationViolation[] = []
  if (!/^dep-[a-z0-9-]+$/.test(record.id)) {
    violations.push({ code: 'id-format', message: 'id must match dep-<slug>' })
  }
  if (record.replacedBy.trim().length === 0 || record.migration.trim().length === 0) {
    violations.push({ code: 'shape', message: 'replacedBy and migration are required' })
  }
  if (record.kind === 'deprecated') {
    if (typeof record.noticeDays !== 'number' || record.noticeDays < MIN_DEPRECATION_NOTICE_DAYS) {
      violations.push({
        code: 'notice-floor',
        message:
          'notice is ' +
          String(record.noticeDays ?? 0) +
          ' days — the floor is ' +
          String(MIN_DEPRECATION_NOTICE_DAYS),
      })
    }
    if (
      typeof record.deprecatedAt === 'number' &&
      typeof record.removalEarliest === 'number' &&
      record.removalEarliest < record.deprecatedAt + MIN_DEPRECATION_NOTICE_DAYS * DAY_MS
    ) {
      violations.push({
        code: 'removal-date',
        message:
          'removalEarliest does not respect the ' +
          String(MIN_DEPRECATION_NOTICE_DAYS) +
          '-day notice',
      })
    }
    if (
      typeof record.noticeDays === 'number' &&
      typeof record.deprecatedAt === 'number' &&
      typeof record.removalEarliest === 'number'
    ) {
      if (record.removalEarliest < record.deprecatedAt + record.noticeDays * DAY_MS) {
        violations.push({
          code: 'removal-date',
          message: "removalEarliest precedes the record's own notice window",
        })
      }
    }
  }
  if (record.kind === 'scheduled') {
    if (
      record.scheduledFor === undefined ||
      record.citation === undefined ||
      !/M\d+/.test(record.citation)
    ) {
      violations.push({
        code: 'citation',
        message: 'a scheduled retirement must cite the release and the plan milestone (M*)',
      })
    }
  }
  return { ok: violations.length === 0, violations }
}

/**
 * Whether the record is legally removable at `asOf`: a `deprecated`
 * record past its `removalEarliest`, or never (a `scheduled` record
 * still owes its notice once it lands). Never throws.
 */
export function dueForRemoval(record: DeprecationRecord, asOf: number): boolean {
  if (record.kind !== 'deprecated') return false
  return typeof record.removalEarliest === 'number' ? asOf >= record.removalEarliest : false
}

// ---------------------------------------------------------------------------
// The registry (real entries only — each cites its own documented state)
// ---------------------------------------------------------------------------

/**
 * The live deprecation registry. Entries:
 * - `dep-legacy-http-bridge` — the M0-era HTTP bridge is DEPRECATED as of
 *   v2.0.0 (ROADMAP M104, "legacy bridge deprecated"): the transport
 *   serves until the v2.2.0 sunset (2029-04-01, the M104 "keep legacy
 *   path for two minors" mitigation), every response carries the
 *   timeline headers and the startup warns
 *   (packages/bridge/src/v2/deprecation.ts); the migration path is
 *   `vexel-companion migrate-from-bridge` — docs/companion/bridge-migration.md.
 * - `dep-ui-tokens-legacy-constants` — `src/features/ui-tokens.ts`
 *   documents itself as "Legacy TS design-token constants … deleted
 *   when the last surface CSS role leaves" (AGENTS.md §1); @vexel/ui's
 *   generated tokens replace it. Deprecated in v0.3.0 with the full
 *   90-day notice budget.
 */
export const DEPRECATIONS: readonly DeprecationRecord[] = [
  {
    id: 'dep-legacy-http-bridge',
    feature: 'packages/bridge (the loopback HTTP transport)',
    kind: 'deprecated',
    deprecatedIn: 'v2.0.0',
    deprecatedAt: Date.UTC(2029, 0, 1),
    removalEarliest: Date.UTC(2029, 3, 1),
    noticeDays: 90,
    citation: 'M104',
    replacedBy:
      'the companion Native Messaging transport (packages/protocol/src/companion.ts seam)',
    migration: 'docs/companion/bridge-migration.md',
  },
  {
    id: 'dep-ui-tokens-legacy-constants',
    feature: 'packages/extension/src/features/ui-tokens.ts',
    kind: 'deprecated',
    deprecatedIn: 'v0.3.0',
    deprecatedAt: Date.UTC(2029, 6, 1),
    removalEarliest: Date.UTC(2029, 9, 30),
    noticeDays: 91,
    replacedBy:
      '@vexel/ui generated tokens (packages/ui/src/tokens.css via scripts/generate-tokens.ts)',
    migration: 'docs/design-tokens.md',
  },
]

// ---------------------------------------------------------------------------
// The published renders (docs/maintenance.md consumes the facts)
// ---------------------------------------------------------------------------

/** The support-policy table: one row per tier, the published windows. */
export function renderSupportPolicy(): string {
  const lines: string[] = [
    '## Support tiers',
    '',
    '| Tier | Window | After EOL | EOL-soon warning |',
    '|---|---|---|---|',
  ]
  for (const [tier, policy] of Object.entries(SUPPORT_TIERS) as Array<[SupportTier, TierPolicy]>) {
    lines.push(
      '| `' +
        tier +
        '` | ' +
        String(policy.windowMonths) +
        ' months from the line release | ' +
        (policy.securityOnlyAfterEol ? 'security patches only' : 'nothing — upgrade') +
        ' | ' +
        String(policy.eolSoonDays) +
        ' days |'
    )
  }
  return lines.join('\n')
}

/** The deprecation table: one row per registry record, in registry order. */
export function renderDeprecationTable(): string {
  const lines: string[] = [
    '## Deprecations',
    '',
    '| Record | Feature | Status | Removal | Replaced by | Migration |',
    '|---|---|---|---|---|---|',
  ]
  for (const record of DEPRECATIONS) {
    const removal =
      record.kind === 'deprecated'
        ? 'earliest ' + new Date(record.removalEarliest ?? 0).toISOString().slice(0, 10)
        : 'with ' + String(record.scheduledFor) + ' (' + String(record.citation) + ')'
    lines.push(
      '| `' +
        record.id +
        '` | `' +
        record.feature +
        '` | ' +
        record.kind +
        ' | ' +
        removal +
        ' | ' +
        record.replacedBy +
        ' | ' +
        record.migration +
        ' |'
    )
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Bus factor (scope: "Bus-factor documentation.")
// ---------------------------------------------------------------------------

export interface BusFactorRow {
  area: string
  /** The maintenance docs that de-risk the area (paths or ADR ids). */
  docs: readonly string[]
  owners: readonly string[]
  /** How a second maintainer comes up to speed on the area. */
  backup: string
}

/**
 * The honest bus-factor table: one maintainer carries several areas
 * today; each row documents the seam that de-risks it — the package
 * map, the ADR set and the runbooks ARE the second maintainer's
 * onboarding. `docs/maintenance.md` renders this table verbatim.
 */
export const BUS_FACTOR_TABLE: readonly BusFactorRow[] = [
  {
    area: 'core + protocol (packages/core, packages/protocol)',
    docs: ['AGENTS.md §1 package map', 'ADR 0002', 'ADR 0003', 'docs/companion-protocol.md'],
    owners: ['elcoosp'],
    backup:
      'The package map + ADRs walk a new maintainer through the pure-core seams; M192 maintainer onboarding pairs the first release cut.',
  },
  {
    area: 'extension features (packages/extension/src/features)',
    docs: ['AGENTS.md §1 feature map', 'docs/shortcuts.md', 'docs/settings.md'],
    owners: ['elcoosp'],
    backup:
      'Every feature is a registry entry with a kill switch and a docs-match pin — the registry table is the onboarding checklist.',
  },
  {
    area: 'bridge + supply chain (packages/bridge, scripts/supply-*)',
    docs: [
      'docs/bridge-api.md',
      'ADR 0015',
      'docs/security/threat-model.md',
      'docs/runbooks/supply-chain.md',
    ],
    owners: ['elcoosp'],
    backup:
      'The hardened-runner and pairing ADRs plus the supply-chain runbook; the M15 pairing ceremony is documented step-by-step.',
  },
  {
    area: 'release + store operations',
    docs: [
      'AGENTS.md §5 packaging',
      'AGENTS.md §7 release sequence',
      'docs/runbooks/key-rotation.md',
    ],
    owners: ['elcoosp'],
    backup:
      'The 5-step release sequence is scripted and reproducible (M22 byte-identity gate); key rotation is a tested procedure.',
  },
]

/** The deterministic bus-factor table render (the digest's last section). */
export function RENDER_BUS_FACTOR_TABLE(): string {
  const lines: string[] = [
    '## Bus factor',
    '',
    '| Area | Owners | De-risked by | The backup path |',
    '|---|---|---|---|',
  ]
  for (const row of BUS_FACTOR_TABLE) {
    lines.push(
      '| ' +
        row.area +
        ' | ' +
        row.owners.join(', ') +
        ' | ' +
        row.docs.map((doc) => '`' + doc + '`').join(', ') +
        ' | ' +
        row.backup +
        ' |'
    )
  }
  return lines.join('\n')
}
