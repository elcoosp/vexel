/**
 * M63 bench — the settings profiles seams.
 *
 * The acceptance criterion ("Profile switch applies < 200 ms") has to hold
 * on the popup's quick-switch path: one precedence resolve over the FULL
 * settings doc (the switch patch is a full doc) plus one storage write.
 * The bench pins the resolve side on this machine: 50 profiles against a
 * full doc must resolve in ≤ 5 ms p95 each (400× under the criterion) (the write rides the M4
 * controller, already budgeted by the storage bench), the per-site
 * override pick over 64 overrides in ≤ 0.5 ms p95, and the M63 search
 * haystack + matcher over all schema fields in ≤ 2 ms p95 (the options
 * filter runs per keystroke).
 */
import { resolveProfileSettings, pickSiteOverride, originHost } from '../src/settings/profiles.ts'
import { settingsMatchQuery } from '../src/settings/search.ts'
import {
  DEFAULT_SETTINGS,
  SETTINGS_FIELDS,
  type SettingsField,
  type VexelSettings,
} from '../src/settings/schema.ts'

function percentile95(samples: number[]): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor(samples.length * 0.95))]
}

const BUDGET_RESOLVE_MS = 5
const BUDGET_PICK_MS = 0.5
const BUDGET_SEARCH_MS = 2

let ok = true

const base: VexelSettings = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as VexelSettings

/** 50 full-doc profiles (the PROFILES_MAX cap shape). */
const profiles = Array.from({ length: 50 }, (_, i) => ({
  id: 'profile-' + String(i),
  name: 'Profile ' + String(i),
  patch: JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>,
}))

// 1. the switch resolve: base ← profile (full doc) ← site override (full doc).
const resolveSamples: number[] = []
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const resolved = resolveProfileSettings(base, profiles[i % profiles.length]!, profiles[0]!)
  if (!resolved.ok) throw new Error('resolve regression')
  resolveSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const resolveP95 = percentile95(resolveSamples)
console.log(
  '  full-doc profile resolve p95: ' +
    resolveP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_RESOLVE_MS) +
    ' ms)'
)
if (resolveP95 > BUDGET_RESOLVE_MS) ok = false

// 2. the per-site override pick over the worst case override list.
const overrides = Array.from({ length: 64 }, (_, i) => ({
  pattern: '*.sub-' + String(i) + '.example.com',
  profileId: 'profile-' + String(i % 50),
}))
overrides.push({ pattern: 'www.google.com', profileId: 'profile-0' })
const pickSamples: number[] = []
const host = originHost('https://www.google.com/search?udm=50')
if (host === null) throw new Error('origin regression')
for (let i = 0; i < 200; i++) {
  const t0 = process.hrtime.bigint()
  const picked = pickSiteOverride(host, overrides)
  if (picked?.profileId !== 'profile-0') throw new Error('pick regression')
  pickSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const pickP95 = percentile95(pickSamples)
console.log(
  '  override pick (65 patterns) p95: ' +
    pickP95.toFixed(4) +
    ' ms (budget ' +
    String(BUDGET_PICK_MS) +
    ' ms)'
)
if (pickP95 > BUDGET_PICK_MS) ok = false

// 3. the options search: haystack + conjunctive matcher over every field.
const fields: readonly SettingsField[] = SETTINGS_FIELDS
const searchSamples: number[] = []
let matched = 0
for (let i = 0; i < 100; i++) {
  const t0 = process.hrtime.bigint()
  for (const field of fields) {
    const label = field.description.split(' ').slice(0, 3).join(' ')
    if (settingsMatchQuery(field, label, 'token budget')) matched++
  }
  searchSamples.push(Number(process.hrtime.bigint() - t0) / 1e6)
}
const searchP95 = percentile95(searchSamples)
console.log(
  '  search over ' +
    String(fields.length) +
    ' fields p95: ' +
    searchP95.toFixed(3) +
    ' ms (budget ' +
    String(BUDGET_SEARCH_MS) +
    ' ms, ' +
    String(matched) +
    ' conjunctive hits per pass)'
)
if (matched === 0) throw new Error('search regression: no field matched')
if (searchP95 > BUDGET_SEARCH_MS) ok = false

if (!ok) {
  console.error('settings profiles bench: BUDGET FAILURE')
  process.exit(1)
}
console.log('settings profiles bench: ok')
