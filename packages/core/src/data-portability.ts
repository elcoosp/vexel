/**
 * M197 (milestones/M197.md) — the data-portability archive engine.
 *
 *   "Complete export (settings, library, packs, snippets, …) in documented
 *   formats." / "Import with validation and conflict handling." /
 *   "Export/import round-trips losslessly." / "Corruption detected and
 *   reported."
 *
 * PURE core (the M1 discipline): the archive is one versioned envelope
 * over the user-data sections; the extension gatherer
 * (`packages/extension/src/features/data-portability.ts`) reads the
 * versioned stores through the `VexelStores` registry, decrypts the M20
 * sealed envelopes through an injected vault port and hands plaintext
 * sections here. Nothing node- or DOM-specific: WebCrypto is the only
 * ambient (available in the extension, the bridge and Node).
 *
 * Format (ADR 0059, documented in docs/data-longevity.md):
 *   { format: "vexel.data-export", version: 1, generator, exportedAt,
 *     sections: { [name]: { schema: "vexel.<name>/v1", data } }, checksum }
 * The checksum is SHA-256 over the canonical JSON (sorted keys) of the
 * archive without the checksum field — byte flips anywhere fail closed.
 *
 * NOT exportable, by policy (the M20 privacy discipline): the encrypted
 * caches (`vexel:thread-cache:v7`, `vexel:skill-index:v1` — discardable,
 * never user data), the bridge pairing token reference (a secret), session
 * state, the derived counters (usage insights, MCP invocation shortcuts)
 * and the consumed-once carry-over hand-off — each documented in the
 * generated exclusion table, so no at-rest store is silent. Every
 * user-data store (memory notes, personalization rules, context packs,
 * session modes, workflow runs, imported deep-link workflows, security-lint
 * suppressions, the skill-suggest mute record, tutorial progress) is a
 * section in the registry.
 */

export const DATA_EXPORT_FORMAT = 'vexel.data-export'
export const DATA_EXPORT_VERSION = 1

/**
 * The documented section formats. Every exportable section names the
 * schema its data rides; `docs/data-longevity.md` is generated from this
 * registry and pinned docs-match-code.
 */
export const SECTION_SCHEMAS = {
  settings: 'vexel.settings/v1',
  profiles: 'vexel.profiles/v1',
  recents: 'vexel.recents/v1',
  'search-frecency': 'vexel.search-frecency/v1',
  'code-toolbar-prefs': 'vexel.code-toolbar-prefs/v1',
  'prompt-history': 'vexel.prompt-history/v1',
  'thread-library': 'vexel.thread-library/v1',
  snippets: 'vexel.snippets/v1',
  embeddings: 'vexel.embeddings/v1',
  'rewrite-feedback': 'vexel.rewrite-feedback/v1',
  'ai-models': 'vexel.ai-models/v1',
  'drift-patch': 'vexel.drift-patch/v1',
  // the M197 completion: every remaining at-rest user-data store joins the
  // registry (the scope names "packs" and "memory" explicitly; the rest are
  // the persisted user state the VexelStores registry holds). Derived
  // counters and transient hand-offs stay OUT (documented exclusions below).
  'memory-notes': 'vexel.memory-notes/v1',
  personalization: 'vexel.personalization/v1',
  'context-packs': 'vexel.context-packs/v1',
  'session-modes': 'vexel.session-modes/v1',
  'workflow-runs': 'vexel.workflow-runs/v1',
  'imported-workflows': 'vexel.imported-workflows/v1',
  'security-lint-suppressions': 'vexel.security-lint-suppressions/v1',
  'skill-suggest': 'vexel.skill-suggest/v1',
  tutorials: 'vexel.tutorials/v1',
} as const

export type SectionName = keyof typeof SECTION_SCHEMAS

export interface DataSection {
  schema: string
  data: unknown
}

export interface DataArchiveV1 {
  format: typeof DATA_EXPORT_FORMAT
  version: typeof DATA_EXPORT_VERSION
  generator: string
  exportedAt: string
  sections: Record<string, DataSection>
  checksum: string
}

export type PortabilityResult<T> = { ok: true; value: T } | { ok: false; reason: string }

const SECTION_SCHEMA_RE = /^vexel\.[a-z-]+\/v1$/

/** Canonical JSON: sorted object keys, stable bytes — the checksum basis. */
export function canonicalJson(value: unknown): string {
  // Negative zero: JSON.stringify collapses -0 to "0", which loses the sign
  // across the export → import round-trip (the M197 property test caught
  // it). Emit "-0" so the canonical bytes stay lossless; JSON.parse reads
  // it back as -0.
  if (value === 0 && Object.is(value, -0)) return '-0'
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null'
  if (Array.isArray(value)) return '[' + value.map((v) => canonicalJson(v)).join(',') + ']'
  const keys = Object.keys(value as Record<string, unknown>).sort()
  return (
    '{' +
    keys
      .map(
        (key) => JSON.stringify(key) + ':' + canonicalJson((value as Record<string, unknown>)[key])
      )
      .join(',') +
    '}'
  )
}

async function sha256Hex(text: string): Promise<string> {
  const bytes = new TextEncoder().encode(text)
  const digest = await globalThis.crypto.subtle.digest('SHA-256', bytes)
  return [...new Uint8Array(digest)].map((b) => b.toString(16).padStart(2, '0')).join('')
}

export interface DataExportMeta {
  generator: string
  exportedAt: string
}

/** Build the archive over the gathered sections (checksum computed). */
export async function buildDataExport(
  sections: Record<string, DataSection>,
  meta: DataExportMeta
): Promise<DataArchiveV1> {
  const checksum = await sha256Hex(
    canonicalJson({
      format: DATA_EXPORT_FORMAT,
      version: DATA_EXPORT_VERSION,
      generator: meta.generator,
      exportedAt: meta.exportedAt,
      sections,
    })
  )
  const archive: DataArchiveV1 = {
    format: DATA_EXPORT_FORMAT,
    version: DATA_EXPORT_VERSION,
    generator: meta.generator,
    exportedAt: meta.exportedAt,
    sections,
    checksum,
  }
  return archive
}

export function serializeDataExport(archive: DataArchiveV1): string {
  return canonicalJson(archive)
}

export function deserializeDataExport(text: string): PortabilityResult<DataArchiveV1> {
  let raw: unknown
  try {
    raw = JSON.parse(text)
  } catch (err) {
    return { ok: false, reason: 'parse: ' + String(err instanceof Error ? err.message : err) }
  }
  if (
    !raw ||
    typeof raw !== 'object' ||
    Array.isArray(raw) ||
    (raw as Record<string, unknown>).format !== DATA_EXPORT_FORMAT
  ) {
    return { ok: false, reason: 'format: not a vexel data export' }
  }
  const archive = raw as Record<string, unknown>
  if (archive.version !== DATA_EXPORT_VERSION) {
    return { ok: false, reason: 'format: unsupported export version ' + String(archive.version) }
  }
  if (typeof archive.checksum !== 'string' || archive.checksum.length !== 64) {
    return { ok: false, reason: 'format: missing or malformed checksum' }
  }
  if (
    !archive.sections ||
    typeof archive.sections !== 'object' ||
    Array.isArray(archive.sections)
  ) {
    return { ok: false, reason: 'format: sections must be an object' }
  }
  return { ok: true, value: archive as unknown as DataArchiveV1 }
}

/** The checksum + per-section schema check — corruption's tripwire. */
export async function verifyDataExport(archive: DataArchiveV1): Promise<PortabilityResult<null>> {
  const { checksum, ...payload } = archive
  const computed = await sha256Hex(canonicalJson(payload))
  if (computed !== checksum) {
    return { ok: false, reason: 'checksum: archive bytes do not match the sealed checksum' }
  }
  for (const [name, section] of Object.entries(archive.sections)) {
    if (!section || typeof section !== 'object' || typeof section.schema !== 'string') {
      return { ok: false, reason: `section: ${name} is not a {schema, data} pair` }
    }
    try {
      JSON.parse(canonicalJson(section.data))
    } catch {
      return { ok: false, reason: `section: ${name} data is not JSON-able` }
    }
  }
  return { ok: true, value: null }
}

export interface ImportPolicy {
  /** A section present on-device with different bytes: overwrite or keep. */
  onConflict: 'overwrite' | 'skip'
}

export interface ImportPlanSection {
  action: 'apply' | 'skip' | 'conflict' | 'unknown-schema'
  reason?: string
}

export interface ImportPlan {
  sections: Record<string, ImportPlanSection>
}

/**
 * Plan the import against the current on-device state. Unknown schemas
 * (a newer Vexel wrote them) are skipped, never applied; identical data
 * is skipped without a write.
 */
export function planDataImport(
  archive: DataArchiveV1,
  current: Record<string, DataSection>,
  policy: ImportPolicy
): ImportPlan {
  const plan: ImportPlan = { sections: {} }
  for (const [name, section] of Object.entries(archive.sections)) {
    if (!(name in SECTION_SCHEMAS)) {
      plan.sections[name] = {
        action: 'unknown-schema',
        reason: 'schema ' + String(section?.schema) + ' is not known to this version',
      }
      continue
    }
    const live = current[name]
    if (!live) {
      plan.sections[name] = { action: 'apply' }
      continue
    }
    if (canonicalJson(live.data) === canonicalJson(section.data)) {
      plan.sections[name] = { action: 'skip', reason: 'identical' }
      continue
    }
    plan.sections[name] =
      policy.onConflict === 'overwrite'
        ? { action: 'apply', reason: 'conflict overwritten by policy' }
        : { action: 'conflict', reason: 'on-device data differs (policy: skip)' }
  }
  return plan
}

/** Quarantine verdict for one section during salvage. */
function sectionIsSound(name: string, section: unknown): boolean {
  if (!section || typeof section !== 'object' || Array.isArray(section)) return false
  const record = section as Record<string, unknown>
  if (typeof record.schema !== 'string' || !SECTION_SCHEMA_RE.test(record.schema)) return false
  try {
    JSON.parse(canonicalJson(record.data))
  } catch {
    return false
  }
  void name
  return true
}

export interface SalvageResult {
  /** The sections that verified — safe to import. */
  sections: Record<string, DataSection>
  /** The quarantined ones with reasons — reported, never dropped silently. */
  quarantined: { section: string; reason: string }[]
}

/** Corruption repair tool: keep the sound sections, quarantine the rest. */
export function salvageDataExport(archive: DataArchiveV1): SalvageResult {
  const sections: Record<string, DataSection> = {}
  const quarantined: { section: string; reason: string }[] = []
  for (const [name, section] of Object.entries(archive.sections ?? {})) {
    if (sectionIsSound(name, section)) {
      sections[name] = section as DataSection
    } else {
      quarantined.push({ section: name, reason: 'section failed the schema/data sanity check' })
    }
  }
  return { sections, quarantined }
}

/** The generated `docs/data-longevity.md` — the documented formats (M197). */
export function renderDataLongevityMarkdown(): string {
  const excluded = [
    ['`vexel:thread-cache:v7`', 'encrypted cache — discardable, never user data (M20)'],
    ['`vexel:skill-index:v1`', 'bridge skill-metadata mirror — discardable cache (M24)'],
    ['`bridgeToken`', 'secret reference — never exported (M18/M20)'],
    ['`vexel:session`', 'session-scoped state — dies with the session (M3)'],
    [
      '`vexel:mcp-invocations:v1`',
      'M98 invocation-frequency shortcuts — derived ranking ledger, re-derived from use (metadata only)',
    ],
    [
      '`vexel:carryover:v1`',
      'M125 consumed-once carry-over hand-off with a 5-minute TTL — transient, like session state',
    ],
    [
      '`vexel:usage-insights:v1`',
      'M126 opt-in derived usage counters — 90-day retention, wiped on demand',
    ],
    [
      'profiles · drift-patch',
      'gathered by their own providers (profiles-store.ts, adapters/drift-updates.ts); pluggable without a format change',
    ],
  ]
  const lines = [
    '<!-- generated by scripts/generate-data-longevity-docs.ts from SECTION_SCHEMAS — do not edit by hand (M197 docs-match) -->',
    '',
    '# Data longevity: the export format',
    '',
    'The complete user-data export is one versioned archive (ADR 0059):',
    '',
    '```json',
    '{',
    '  "format": "vexel.data-export",',
    '  "version": 1,',
    '  "generator": "vexel-extension/x.y.z",',
    '  "exportedAt": "<ISO timestamp>",',
    '  "sections": {',
    '    "<name>": { "schema": "vexel.<name>/v1", "data": { … } }',
    '  },',
    '  "checksum": "<sha-256 over the canonical JSON of the archive without this field>"',
    '}',
    '```',
    '',
    'Canonical JSON sorts object keys, so the checksum is byte-stable. A flipped',
    'byte anywhere fails `verifyDataExport` (checksum) — corruption is reported,',
    'never silently truncated; `salvageDataExport` quarantines broken sections',
    'and keeps the sound ones. Import plans sections per conflict policy',
    '(`overwrite` | `skip`); unknown section schemas (written by a newer Vexel)',
    'are skipped, never applied.',
    '',
    '## Section formats',
    '',
    '| Section | Schema | At-rest store |',
    '| --- | --- | --- |',
  ]
  for (const [name, schema] of Object.entries(SECTION_SCHEMAS)) {
    lines.push(`| ${name} | \`${schema}\` | \`${SECTION_STORE_KEY[name] ?? 'via provider'}\` |`)
  }
  lines.push('', '## Deliberately not exportable', '')
  lines.push('| Key | Reason |', '| --- | --- |')
  for (const [key, reason] of excluded) lines.push(`| ${key} | ${reason} |`)
  lines.push('')
  return lines.join('\n')
}

/** Where each section lives at rest (the PRIV-01 inventory keys). */
export const SECTION_STORE_KEY: Record<string, string> = {
  settings: 'vexel:locale + vexel_onboarded_v1 (+ vexel:settings via the settings controller)',
  profiles: 'vexel:settings-profiles:v1',
  recents: 'vexel:recent-files',
  'search-frecency': 'vexel:search-frecency:v1',
  'code-toolbar-prefs': 'vexel:code-toolbar-prefs:v1',
  'prompt-history': 'vexel:prompt-history:v1 (sealed {iv, ct} envelope)',
  'thread-library': 'vexel:thread-library:v1 (sealed {iv, ct} envelope)',
  snippets: 'vexel:snippets:v1 (sealed {iv, ct} envelope)',
  embeddings: 'vexel:embeddings:v1 (sealed {iv, ct} envelope)',
  'rewrite-feedback': 'vexel:rewrite-feedback:v1 (sealed {iv, ct} envelope)',
  'ai-models': 'vexel:ai-models:v1',
  'drift-patch': 'vexel:drift-patch:v1',
  'memory-notes': 'vexel:memory-notes:v1 (sealed {iv, ct} envelope)',
  personalization: 'vexel:personalization:v1 (sealed {iv, ct} envelope)',
  'context-packs': 'vexel:context-packs:v1',
  'session-modes': 'vexel:session-modes:v1',
  'workflow-runs': 'vexel:workflow-runs:v1 (sealed {iv, ct} envelope)',
  'imported-workflows': 'vexel:imported-workflows:v1',
  'security-lint-suppressions': 'vexel:security-lint:v1',
  'skill-suggest': 'vexel:skill-suggest:v1',
  tutorials: 'vexel:tutorials:v1',
}
