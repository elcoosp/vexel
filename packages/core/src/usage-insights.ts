/**
 * core/usage-insights — the M126 local usage insights engine.
 *
 * M126 (milestones/M126.md): "Provide a local-only dashboard of feature
 * usage and suggest improvements (unused skills, large attachments,
 * repeated manual steps)."
 *
 * Acceptance criteria encoded here (milestones/M126.md, quoted verbatim):
 * - "No data leaves the device (egress test)." — the engine is pure
 *   string/number work with no I/O seam at all: no fetch, no imports of
 *   any environment primitive (the egress tests in
 *   packages/core/test/usage-insights.test.ts pin both the runtime and
 *   the static half). The panel renders what this module derives;
 *   nothing here can transmit anything anywhere.
 * - "Counters can be wiped." — `wipeUsageCounters` answers the empty
 *   document (full) or the prefix-scoped document (one feature), the
 *   schema always preserved; the extension surfaces both as buttons.
 * - "Insights actionable." — every card `deriveUsageInsights` returns
 *   carries a non-empty `action` id the panel routes to an existing
 *   surface (the skill manager, the attachment manager, the skill
 *   editor's record flow); a card without an action would be dead
 *   weight, so the type makes it impossible.
 *
 * Design decisions:
 * - Counters are LOCAL-day buckets (the device's own timezone, `dayKeyLocal`
 *   — "local-only" is also honest about *which* local), keyed by a strict
 *   `feature.action` vocabulary (lowercase, dotted, no wildcards). The
 *   vocabulary is the privacy story: a counter can never carry content,
 *   only that something happened, and the shape validator refuses
 *   anything else at the store boundary.
 * - Retention: 90 days (the plan's "retention"), swept lazily on every
 *   record/derive (`sweepUsageCounters` is also exported for the panel's
 *   explicit sweep), plus a hard 400-day bucket cap so a tampered store
 *   can never grow without bound. Caps refuse with RangeError — never
 *   silently truncate a count the user might act on.
 * - The three plan card kinds map to the three existing surfaces:
 *   repeated manual steps from these counters ("record it as a skill" →
 *   the M89 editor), unused skills from the injected skill usage rows
 *   (the M91 suggestion data has the same shape), large attachments from
 *   the injected attachment rows (the M41 ledger's totals). The engine
 *   invents NO fourth kind and never fabricates numbers — an empty
 *   counter document answers zero cards.
 * - "Export own stats." is a versioned, self-contained document (the
 *   same discipline as the M108/M116 exports): schema id, exportedAt,
 *   the swept totals, the raw day buckets and the derived cards — JSON
 *   round-trippable by construction (plain numbers and strings only).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

import { fnv1a64Hex } from './repo-map.ts'

/** Result schema version (bump when the counter or card shape changes). */
export const USAGE_INSIGHTS_VERSION = 'vexel.usage-insights/v1'

/** The retention window in days (the plan's "retention"; swept on use). */
export const USAGE_RETENTION_DAYS = 90

/** The hard bucket cap (a tampered store can never grow past this). */
export const USAGE_MAX_DAYS = 400

/** Distinct action keys per local day (the vocabulary stays small). */
export const USAGE_MAX_KEYS_PER_DAY = 64

/** Per-key per-day count cap (a hot loop can never inflate one bucket). */
export const USAGE_MAX_COUNT_PER_DAY = 10_000

/** Repeated-step threshold: same action this often in the window → card. */
export const REPEAT_STEP_THRESHOLD = 5

/** A skill quiet longer than this many days is "unused". */
export const UNUSED_SKILL_DAYS = 30

/** A single attachment at or above this size is "large". */
export const LARGE_ATTACHMENT_BYTES = 4 * 1024 * 1024

/** The card action vocabulary — every card routes to an existing surface. */
export type UsageInsightAction = 'skill-manager' | 'attachment-manager' | 'record-skill'

/** The plan's three card kinds (nothing else is derived). */
export type UsageInsightKind = 'repeated-step' | 'unused-skill' | 'large-attachment'

// ---------------------------------------------------------------------------
// Counter document
// ---------------------------------------------------------------------------

/**
 * The at-rest counter document: LOCAL-day buckets → action key → count.
 * Keys are `feature.action` pairs; values are bounded counts. Content
 * (prompts, answers, paths) can never appear — the vocabulary is
 * enforced on write (`recordUsage`) and on read (the store validator).
 */
export interface UsageCountersV1 {
  schema: typeof USAGE_INSIGHTS_VERSION
  /** 'YYYY-MM-DD' (device-local) → action key → bounded count. */
  days: Record<string, Record<string, number>>
  /** Epoch ms of the last recorded event (0 for a fresh document). */
  updatedAt: number
}

/** The strict action-key vocabulary: dotted lowercase kebab, no edge dots. */
const ACTION_KEY_RE = /^[a-z][a-z0-9-]*(\.[a-z][a-z0-9-]*)+$/

/** The strict local-day key: 'YYYY-MM-DD'. */
const DAY_KEY_RE = /^\d{4}-\d{2}-\d{2}$/

/** One day in ms (the retention arithmetic). */
const DAY_MS = 86_400_000

/** Structural validator for a persisted counter document (store boundary). */
export function isUsageCounters(raw: unknown): raw is UsageCountersV1 {
  if (raw === null || typeof raw !== 'object') return false
  const candidate = raw as { schema?: unknown; days?: unknown; updatedAt?: unknown }
  if (candidate.schema !== USAGE_INSIGHTS_VERSION) return false
  if (typeof candidate.updatedAt !== 'number' || !Number.isFinite(candidate.updatedAt)) return false
  if (candidate.updatedAt < 0) return false
  if (candidate.days === null || typeof candidate.days !== 'object') return false
  for (const [day, bucket] of Object.entries(candidate.days as Record<string, unknown>)) {
    if (!DAY_KEY_RE.test(day)) return false
    if (bucket === null || typeof bucket !== 'object') return false
    for (const [key, count] of Object.entries(bucket as Record<string, unknown>)) {
      if (!ACTION_KEY_RE.test(key)) return false
      if (typeof count !== 'number' || !Number.isInteger(count) || count < 0) return false
      if (count > USAGE_MAX_COUNT_PER_DAY) return false
    }
  }
  return true
}

function requireCounters(counters: UsageCountersV1): void {
  if (!isUsageCounters(counters)) {
    throw new RangeError('counters do not match ' + USAGE_INSIGHTS_VERSION)
  }
}

/**
 * The cheap write-path guard (per-action hot path): the schema id, the
 * timestamp and the days object are checked, and the DAY BEING WRITTEN
 * is validated bucket-local — the full-document walk stays at the load
 * boundary (the store's `isUsageCounters` on read) and on the
 * derive/sweep/export paths, where it is affordable.
 */
function requireCountersForWrite(counters: UsageCountersV1, day: string): void {
  if (
    counters === null ||
    typeof counters !== 'object' ||
    counters.schema !== USAGE_INSIGHTS_VERSION ||
    typeof counters.updatedAt !== 'number' ||
    !Number.isFinite(counters.updatedAt) ||
    counters.updatedAt < 0 ||
    counters.days === null ||
    typeof counters.days !== 'object'
  ) {
    throw new RangeError('counters do not match ' + USAGE_INSIGHTS_VERSION)
  }
  const bucket = counters.days[day]
  if (bucket !== undefined && !isUsageCounters({ ...counters, days: { [day]: bucket } })) {
    throw new RangeError('the day bucket does not match ' + USAGE_INSIGHTS_VERSION)
  }
}

/** The empty counter document (the wipe target shape). */
export function newUsageCounters(): UsageCountersV1 {
  return { schema: USAGE_INSIGHTS_VERSION, days: {}, updatedAt: 0 }
}

/**
 * The device-local calendar day for one epoch ms, 'YYYY-MM-DD'.
 * "Local-only" is honest about which local: a count made on the device
 * is bucketed in the device's own timezone, never UTC-normalized.
 */
export function dayKeyLocal(now: number): string {
  if (!Number.isFinite(now) || now < 0) throw new RangeError('now must be a finite epoch ms')
  const d = new Date(now)
  const y = String(d.getFullYear())
  const m = String(d.getMonth() + 1).padStart(2, '0')
  const day = String(d.getDate()).padStart(2, '0')
  return y + '-' + m + '-' + day
}

/**
 * Record one use of `actionKey` into the device-local day bucket (pure:
 * returns a NEW document, the input untouched). Enforces the vocabulary,
 * the per-day key cap and the per-key count cap with RangeError — a
 * refused count is louder than a wrong one.
 */
export function recordUsage(
  counters: UsageCountersV1,
  actionKey: string,
  now: number
): UsageCountersV1 {
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite epoch ms')
  }
  if (!ACTION_KEY_RE.test(actionKey)) {
    throw new RangeError('actionKey must match feature.action lowercase vocabulary: ' + actionKey)
  }
  const day = dayKeyLocal(now)
  requireCountersForWrite(counters, day)
  const bucket = counters.days[day] ?? {}
  const current = bucket[actionKey]
  if (current !== undefined) {
    if (current >= USAGE_MAX_COUNT_PER_DAY) {
      throw new RangeError('per-day count cap reached for ' + actionKey)
    }
  } else if (Object.keys(bucket).length >= USAGE_MAX_KEYS_PER_DAY) {
    throw new RangeError('per-day key cap reached')
  }
  const nextBucket: Record<string, number> = { ...bucket, [actionKey]: (current ?? 0) + 1 }
  return {
    schema: USAGE_INSIGHTS_VERSION,
    days: { ...counters.days, [day]: nextBucket },
    updatedAt: Math.max(now, counters.updatedAt),
  }
}

/**
 * Drop every day bucket older than the retention window and cap the
 * stored buckets at the hard limit (oldest first). Pure; safe to run on
 * every derive.
 */
export function sweepUsageCounters(counters: UsageCountersV1, now: number): UsageCountersV1 {
  requireCounters(counters)
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite epoch ms')
  }
  const cutoff = dayKeyLocal(now - USAGE_RETENTION_DAYS * DAY_MS)
  const kept: Record<string, Record<string, number>> = {}
  const dayKeys = Object.keys(counters.days)
    .filter((k) => DAY_KEY_RE.test(k) && k >= cutoff)
    .sort()
  for (const key of dayKeys.slice(-USAGE_MAX_DAYS)) {
    kept[key] = counters.days[key] as Record<string, number>
  }
  return { schema: USAGE_INSIGHTS_VERSION, days: kept, updatedAt: counters.updatedAt }
}

/**
 * Wipe counters (AC: "Counters can be wiped."). Without a prefix the
 * answer is the empty document (schema preserved, updatedAt reset —
 * there is no last event anymore). With a `prefix` (e.g. 'palette.')
 * only the matching action keys are removed, everywhere in time.
 */
export function wipeUsageCounters(counters: UsageCountersV1, prefix?: string): UsageCountersV1 {
  requireCounters(counters)
  if (prefix === undefined) return newUsageCounters()
  if (!/^[a-z][a-z0-9-]*\.$/.test(prefix)) {
    throw new RangeError('wipe prefix must be a feature prefix like "palette."')
  }
  const days: Record<string, Record<string, number>> = {}
  for (const [day, bucket] of Object.entries(counters.days)) {
    const kept: Record<string, number> = {}
    for (const [key, count] of Object.entries(bucket)) {
      if (!key.startsWith(prefix)) kept[key] = count
    }
    if (Object.keys(kept).length > 0) days[day] = kept
  }
  return { schema: USAGE_INSIGHTS_VERSION, days, updatedAt: counters.updatedAt }
}
/** Total uses of one action key, or of a whole `feature.` prefix, in the stored window. */
export function totalUses(counters: UsageCountersV1, keyOrPrefix: string): number {
  requireCounters(counters)
  let sum = 0
  for (const bucket of Object.values(counters.days)) {
    for (const [key, count] of Object.entries(bucket)) {
      if (key === keyOrPrefix || key.startsWith(keyOrPrefix)) sum += count
    }
  }
  return sum
}

// ---------------------------------------------------------------------------
// Insights derivation
// ---------------------------------------------------------------------------

/** One skill's usage row (the shape the skill surfaces already answer). */
export interface SkillUsageRow {
  /** The skill name (display vocabulary, never content). */
  name: string
  /** Epoch ms of the last use; null = never used since tracking began. */
  lastUsedAt: number | null
}

/** One attachment's usage row (the M41 ledger totals shape). */
export interface AttachmentUsageRow {
  /** The attachment's display name. */
  name: string
  /** Total bytes carried by this attachment across uses. */
  bytes: number
}

/** The optional environment: the usage rows the other surfaces already hold. */
export interface UsageInsightsIo {
  skills?: readonly SkillUsageRow[]
  attachments?: readonly AttachmentUsageRow[]
}

/** One insight card: a kind, the data that justifies it, and the action. */
export interface UsageInsightCard {
  /** Stable id (kind + subject) — the panel's list key and memo seam. */
  id: string
  kind: UsageInsightKind
  /** The card's subject: the skill/attachment name or the action key. */
  label: string
  /** AC "Insights actionable": a non-empty action id, always. */
  action: UsageInsightAction
  /** For repeated-step cards: the counted action key. */
  actionKey?: string
  /** The windowed count (repeated-step) — never fabricated. */
  count?: number
  /** The bytes (large-attachment) — never fabricated. */
  bytes?: number
  /** Epoch ms of the last use where meaningful, else null. */
  lastUsedAt: number | null
  /** The deterministic evidence lines the panel can render verbatim. */
  evidence: string[]
}

export interface UsageInsightsResult {
  version: typeof USAGE_INSIGHTS_VERSION
  /** The swept window the cards were derived from (the honest basis). */
  windowDays: number
  cards: readonly UsageInsightCard[]
  /** `ui-<fnv1a64>` over the swept inputs (panel memoization). */
  cacheKey: string
}

/**
 * Derive the insight cards for the swept counters plus the injected
 * usage rows (pure, deterministic — same inputs, byte-equal cards in a
 * stable order: repeated steps by count desc, unused skills and large
 * attachments by severity desc then name). An empty document with no
 * rows answers zero cards: the engine invents nothing.
 */
export function deriveUsageInsights(
  counters: UsageCountersV1,
  io: UsageInsightsIo,
  now: number
): UsageInsightsResult {
  requireCounters(counters)
  if (typeof now !== 'number' || !Number.isFinite(now) || now < 0) {
    throw new RangeError('now must be a finite epoch ms')
  }
  const swept = sweepUsageCounters(counters, now)

  // 1. Repeated manual steps: an action past the threshold in the window.
  const windowTotals = new Map<string, number>()
  for (const bucket of Object.values(swept.days)) {
    for (const [key, count] of Object.entries(bucket)) {
      windowTotals.set(key, (windowTotals.get(key) ?? 0) + count)
    }
  }
  const repeated: UsageInsightCard[] = []
  for (const [key, count] of windowTotals) {
    if (count < REPEAT_STEP_THRESHOLD) continue
    repeated.push({
      id: 'repeated-step/' + key,
      kind: 'repeated-step',
      label: key,
      action: 'record-skill',
      actionKey: key,
      count,
      lastUsedAt: swept.updatedAt,
      evidence: [
        key +
          ': ' +
          String(count) +
          ' times in the ' +
          String(USAGE_RETENTION_DAYS) +
          '-day retention',
      ],
    })
  }
  repeated.sort((a, b) => (b.count ?? 0) - (a.count ?? 0) || a.label.localeCompare(b.label))

  // 2. Unused skills: never used, or quiet past the unused window.
  const unused: UsageInsightCard[] = []
  const seenSkills = new Set<string>()
  for (const skill of io.skills ?? []) {
    if (typeof skill.name !== 'string' || skill.name === '') continue
    if (seenSkills.has(skill.name)) continue
    seenSkills.add(skill.name)
    const quietDays =
      skill.lastUsedAt === null || !Number.isFinite(skill.lastUsedAt)
        ? null
        : Math.floor((now - (skill.lastUsedAt as number)) / DAY_MS)
    if (quietDays === null || quietDays > UNUSED_SKILL_DAYS) {
      const lastUsed =
        skill.lastUsedAt === null || !Number.isFinite(skill.lastUsedAt)
          ? 'never used since tracking began'
          : 'unused for ' + String(quietDays) + ' days'
      unused.push({
        id: 'unused-skill/' + skill.name,
        kind: 'unused-skill',
        label: skill.name,
        action: 'skill-manager',
        lastUsedAt: skill.lastUsedAt ?? null,
        evidence: [skill.name + ': ' + lastUsed],
      })
    }
  }
  unused.sort((a, b) => a.label.localeCompare(b.label))

  // 3. Large attachments: at or above the byte threshold, largest first.
  const large: UsageInsightCard[] = []
  const seenAttachments = new Set<string>()
  for (const attachment of io.attachments ?? []) {
    if (typeof attachment.name !== 'string' || attachment.name === '') continue
    if (!Number.isFinite(attachment.bytes) || (attachment.bytes as number) <= 0) continue
    if (seenAttachments.has(attachment.name)) continue
    seenAttachments.add(attachment.name)
    if ((attachment.bytes as number) >= LARGE_ATTACHMENT_BYTES) {
      large.push({
        id: 'large-attachment/' + attachment.name,
        kind: 'large-attachment',
        label: attachment.name,
        action: 'attachment-manager',
        bytes: attachment.bytes,
        lastUsedAt: null,
        evidence: [attachment.name + ': ' + String(attachment.bytes) + ' bytes attached'],
      })
    }
  }
  large.sort((a, b) => (b.bytes ?? 0) - (a.bytes ?? 0) || a.label.localeCompare(b.label))

  const cards = [...repeated, ...unused, ...large]
  return {
    version: USAGE_INSIGHTS_VERSION,
    windowDays: Object.keys(swept.days).length,
    cards,
    cacheKey: usageInsightsCacheKey(swept),
  }
}

// ---------------------------------------------------------------------------
// Export own stats
// ---------------------------------------------------------------------------

/** The versioned self-export ("Export own stats.") — JSON-clean by shape. */
export interface UsageStatsExportV1 {
  schema: typeof USAGE_INSIGHTS_VERSION
  exportedAt: number
  /** Action key (or feature prefix summed per key) → windowed total. */
  totals: Record<string, number>
  /** The raw swept day buckets (the export owns its own basis). */
  days: Record<string, Record<string, number>>
  insights: readonly UsageInsightCard[]
}

/**
 * Build the self-export: the swept totals, the raw swept buckets and the
 * derived cards in one versioned document. Plain numbers and strings
 * only, so JSON.stringify round-trips byte-equal (pinned by test).
 */
export function exportUsageStats(
  counters: UsageCountersV1,
  cards: readonly UsageInsightCard[],
  now: number
): UsageStatsExportV1 {
  const swept = sweepUsageCounters(counters, now)
  const totals: Record<string, number> = {}
  for (const bucket of Object.values(swept.days)) {
    for (const [key, count] of Object.entries(bucket)) {
      totals[key] = (totals[key] ?? 0) + count
    }
  }
  return {
    schema: USAGE_INSIGHTS_VERSION,
    exportedAt: now,
    totals,
    days: swept.days,
    insights: cards,
  }
}

// ---------------------------------------------------------------------------
// Cache key
// ---------------------------------------------------------------------------

/**
 * `ui-<fnv1a64>` over the counter document — the panel's memo seam (the
 * M112/M118 content-hash convention). Equal documents answer equal keys;
 * any recorded or swept change flips it.
 */
export function usageInsightsCacheKey(counters: UsageCountersV1): string {
  requireCounters(counters)
  const canonical = [
    USAGE_INSIGHTS_VERSION,
    String(counters.updatedAt),
    ...Object.keys(counters.days)
      .sort()
      .flatMap((day) => {
        const bucket = counters.days[day] as Record<string, number>
        return Object.keys(bucket)
          .sort()
          .map((key) => day + '\u001f' + key + '\u001f' + String(bucket[key] ?? 0))
      }),
  ].join('\u001e')
  return 'ui-' + fnv1a64Hex(canonical)
}
