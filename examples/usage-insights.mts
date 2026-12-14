/**
 * M126 example — the local usage insights engine without a browser.
 *
 * Drives the pure engine the dashboard shares: the day-bucketed counters
 * over the strict `feature.action` vocabulary (device-local day keys,
 * caps that refuse instead of truncating), the 90-day retention sweep
 * ("Local counters with retention and reset."), the full and scoped
 * wipes ("Counters can be wiped."), the three plan card kinds derived
 * deterministically — repeated manual steps past the window threshold,
 * unused skills from the M91-shaped usage rows (freshness never
 * fabricated), large attachments at the byte threshold ("Insights
 * actionable." — every card carries an action), and the versioned JSON
 * self-export ("Export own stats.").
 *
 * A real deployment runs this inside the extension: the recording seam
 * rides the apply/export actions behind the `features.usageInsights`
 * opt-in, the rail's Insights button opens the panel, and the store
 * `vexel:usage-insights:v1` holds the at-rest document.
 *
 * Run: node examples/usage-insights.mts
 */
import {
  LARGE_ATTACHMENT_BYTES,
  REPEAT_STEP_THRESHOLD,
  USAGE_INSIGHTS_VERSION,
  USAGE_RETENTION_DAYS,
  dayKeyLocal,
  deriveUsageInsights,
  exportUsageStats,
  newUsageCounters,
  recordUsage,
  sweepUsageCounters,
  totalUses,
  usageInsightsCacheKey,
  wipeUsageCounters,
  type AttachmentUsageRow,
  type SkillUsageRow,
} from '../packages/core/src/usage-insights.ts'

const DAY = 86_400_000
const NOW = Date.UTC(2026, 5, 15, 12, 0, 0)

console.log('schema:', USAGE_INSIGHTS_VERSION, '· retention:', USAGE_RETENTION_DAYS, 'days')

// 1. Record a week of real-shaped actions (vocabulary keys only).
let counters = newUsageCounters()
const actions: Array<[string, number]> = [
  ['apply.run', 0],
  ['apply.run', 0],
  ['apply.run', 1],
  ['apply.run', 2],
  ['apply.run', 3],
  ['apply.run', 4],
  ['apply.run', 5],
  ['export.run', 1],
  ['export.run', 2],
  ['export.run', 3],
  ['export.run', 4],
  ['palette.open', 2],
  ['palette.open', 3],
]
for (const [key, daysAgo] of actions) {
  counters = recordUsage(counters, key, NOW - daysAgo * DAY)
}
console.log('\n[record]')
console.log('  apply.run total:', totalUses(counters, 'apply.run'))
console.log('  export.run total:', totalUses(counters, 'export.run'))
console.log('  day buckets:', Object.keys(counters.days).sort())

// 2. The caps refuse loudly (never silently truncate).
const saturated = newUsageCounters()
for (let i = 0; i < 64; i++) void recordUsage(saturated, 'step.k' + String(i), NOW)
try {
  recordUsage(saturated, 'step.overflow', NOW)
} catch (err) {
  console.log('\n[caps]')
  console.log('  per-day key cap refuses:', (err as Error).message)
}

// 3. Derive the cards (the plan's three kinds, deterministic order).
const skills: SkillUsageRow[] = [
  { name: 'Fresh Skill', lastUsedAt: NOW - 2 * DAY },
  { name: 'Stale Skill', lastUsedAt: NOW - (USAGE_RETENTION_DAYS + 5) * DAY },
  { name: 'Never-recorded Skill', lastUsedAt: null },
]
const attachments: AttachmentUsageRow[] = [
  { name: 'notes.md', bytes: 2_048 },
  { name: 'corpus.zip', bytes: LARGE_ATTACHMENT_BYTES * 2 },
]
const derived = deriveUsageInsights(counters, { skills, attachments }, NOW)
console.log('\n[insights] windowDays:', derived.windowDays, '· cacheKey:', derived.cacheKey)
for (const card of derived.cards) {
  console.log('  -', card.kind, '·', card.label, '→ action:', card.action)
  for (const line of card.evidence) console.log('      ', line)
}
console.log('  threshold check: export.run hit', REPEAT_STEP_THRESHOLD, 'uses in the window')

// 4. Retention + the wipes ("Counters can be wiped.").
const oldDay = dayKeyLocal(NOW - (USAGE_RETENTION_DAYS + 3) * DAY)
counters = { ...counters, days: { ...counters.days, [oldDay]: { 'apply.run': 1 } } }
const swept = sweepUsageCounters(counters, NOW)
console.log('\n[retention]')
console.log('  swept bucket gone:', swept.days[oldDay] === undefined)
const scoped = wipeUsageCounters(swept, 'apply.')
console.log(
  '  scoped wipe leaves apply.*:',
  totalUses(scoped, 'apply.'),
  '/ export.run:',
  totalUses(scoped, 'export.run')
)
const wiped = wipeUsageCounters(swept)
console.log('  full wipe:', wiped.days, 'schema kept:', wiped.schema === USAGE_INSIGHTS_VERSION)

// 5. The versioned self-export ("Export own stats.").
const fresh = recordUsage(newUsageCounters(), 'export.run', NOW)
const exportCards = deriveUsageInsights(fresh, {}, NOW).cards
const doc = exportUsageStats(fresh, exportCards, NOW)
console.log('\n[export]')
console.log('  round-trips JSON:', JSON.parse(JSON.stringify(doc)).schema === doc.schema)
console.log(
  '  totals:',
  doc.totals,
  '· cacheKey stable:',
  usageInsightsCacheKey(fresh) === deriveUsageInsights(fresh, {}, NOW).cacheKey
)
