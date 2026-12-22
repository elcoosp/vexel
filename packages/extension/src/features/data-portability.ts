/**
 * M197 (milestones/M197.md) — the extension-side export/restore wiring.
 *
 *   "Complete export (settings, library, packs, snippets, …) in documented
 *   formats." / "Import with validation and conflict handling."
 *
 * The gatherer reads the versioned stores through the `VexelStores`
 * registry (ADR 0004), decrypts the M20 sealed envelopes through the
 * injected `VaultSealPort` (the offscreen vault in production, a fake in
 * tests), and hands plaintext sections to the pure @vexel/core archive
 * engine. NOTHING here invents a storage key — the PRIV-01 inventory
 * stays authoritative.
 *
 * Not exportable, by the M20 privacy discipline: the encrypted caches
 * (`threadCache`, `skillIndex` — discardable, never user data), the
 * bridge pairing token reference (a secret), and session-scoped state.
 * `profiles` and `drift-patch` ride their own providers outside
 * `VexelStores` (settings/profiles-store.ts, adapters/drift-updates.ts);
 * the gatherer reports them as skipped so the export is honest about its
 * coverage, and their providers can plug in without a format change.
 */
import {
  buildDataExport,
  canonicalJson,
  deserializeDataExport,
  planDataImport,
  verifyDataExport,
  type DataArchiveV1,
  type DataSection,
} from '@vexel/core'
import type { VexelStores } from '../storage/namespaces.ts'

export interface VaultSealPort {
  decrypt(envelope: { iv: string; ct: string }): Promise<unknown>
  encrypt(value: unknown): Promise<{ iv: string; ct: string }>
}

export interface GatherOptions {
  vault?: VaultSealPort
  generator?: string
  exportedAt?: string
  now?: () => number
}

export type GatheredSection = { ok: true; value: DataSection } | { ok: false; reason: string }

export interface GatherReport {
  /** Per-section verdict — the user previews this before sharing. */
  sections: Record<string, GatheredSection>
  /** Present on-device but deliberately not exportable (with reasons). */
  skipped: { section: string; reason: string }[]
  /** The sealed archive, when at least one section gathered. */
  archive?: DataArchiveV1
}

const EMPTY_ENVELOPE = { iv: '', ct: '' }

const isSealedEnvelope = (
  raw: unknown
): raw is { enc: { iv: string; ct: string }; updatedAt: number } =>
  !!raw &&
  typeof raw === 'object' &&
  typeof (raw as { enc?: unknown }).enc === 'object' &&
  typeof (raw as { enc: { iv?: unknown } }).enc?.iv === 'string' &&
  typeof (raw as { enc: { ct?: unknown } }).enc?.ct === 'string'

/** Read every exportable section; build the sealed archive. */
export async function gatherDataExport(
  stores: VexelStores,
  opts: GatherOptions = {}
): Promise<GatherReport> {
  const sections: Record<string, GatheredSection> = {}
  const skipped: { section: string; reason: string }[] = []

  async function readStore(name: string, get: () => Promise<unknown>): Promise<void> {
    try {
      const raw = await get()
      if (raw === undefined) {
        sections[name] = { ok: false, reason: 'absent' }
        return
      }
      sections[name] = { ok: true, value: { schema: SECTION_FOR[name]!, data: raw } }
    } catch (err) {
      sections[name] = { ok: false, reason: String(err instanceof Error ? err.message : err) }
    }
  }

  async function readSealed(name: string, get: () => Promise<unknown>): Promise<void> {
    if (!opts.vault) {
      skipped.push({ section: name, reason: 'sealed-unavailable' })
      return
    }
    try {
      const raw = await get()
      if (!isSealedEnvelope(raw)) {
        sections[name] = { ok: false, reason: 'sealed shape invalid' }
        return
      }
      if (raw.enc.iv === EMPTY_ENVELOPE.iv && raw.enc.ct === EMPTY_ENVELOPE.ct) {
        skipped.push({ section: name, reason: 'empty' })
        return
      }
      const data = await opts.vault.decrypt(raw.enc)
      sections[name] = { ok: true, value: { schema: SECTION_FOR[name]!, data } }
    } catch (err) {
      sections[name] = {
        ok: false,
        reason: 'decrypt-failed: ' + String(err instanceof Error ? err.message : err),
      }
    }
  }

  // readable stores (plaintext at rest, versioned envelopes)
  await readStore('settings', async () => ({
    locale: await stores.settings.locale.get().then((r) => (r.ok ? r.value : null)),
    onboarded: await stores.settings.onboarded.get().then((r) => (r.ok ? r.value : false)),
  }))
  await readStore('recents', () =>
    stores.recents.recentFiles.get().then((r) => (r.ok ? r.value : []))
  )
  await readStore('search-frecency', () =>
    stores.recents.searchFrecency.get().then((r) => (r.ok ? r.value : {}))
  )
  await readStore('code-toolbar-prefs', () =>
    stores.recents.codeToolbarPrefs.get().then((r) => (r.ok ? r.value : {}))
  )
  await readStore('ai-models', () => stores.ai.models.get().then((r) => (r.ok ? r.value : {})))
  await readStore('context-packs', () =>
    stores.deepLinks.packs.get().then((r) => (r.ok ? r.value : []))
  )
  await readStore('imported-workflows', () =>
    stores.deepLinks.workflows.get().then((r) => (r.ok ? r.value : []))
  )
  await readStore('session-modes', () =>
    stores.modes.threadModes.get().then((r) => (r.ok ? r.value : {}))
  )
  await readStore('security-lint-suppressions', () =>
    stores.securityLint.suppressions.get().then((r) => (r.ok ? r.value : {}))
  )
  await readStore('skill-suggest', () =>
    stores.skills.suggestState.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readStore('tutorials', () =>
    stores.tutorials.progress.get().then((r) => (r.ok ? r.value : undefined))
  )

  // sealed stores (plaintext exists only through the vault)
  await readSealed('prompt-history', () =>
    stores.history.promptHistory.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('thread-library', () =>
    stores.library.threads.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('snippets', () =>
    stores.snippets.snippets.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('embeddings', () =>
    stores.embeddings.vectors.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('rewrite-feedback', () =>
    stores.rewrite.feedback.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('memory-notes', () =>
    stores.memory.notes.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('personalization', () =>
    stores.personalization.rules.get().then((r) => (r.ok ? r.value : undefined))
  )
  await readSealed('workflow-runs', () =>
    stores.workflows.runs.get().then((r) => (r.ok ? r.value : undefined))
  )

  // deliberately not exportable (M20 privacy discipline)
  skipped.push({ section: 'thread-cache', reason: 'cache — discardable, never user data' })
  skipped.push({ section: 'skill-index', reason: 'cache — discardable bridge mirror' })
  skipped.push({ section: 'bridge-token', reason: 'secret reference — never exported' })
  skipped.push({ section: 'session', reason: 'session-scoped state' })
  skipped.push({
    section: 'mcp-invocations',
    reason: 'derived invocation-frequency shortcuts — re-derivable from use',
  })
  skipped.push({
    section: 'carryover-handoff',
    reason: 'consumed-once hand-off with a 5-minute TTL — transient',
  })
  skipped.push({
    section: 'usage-insights',
    reason: 'opt-in derived usage counters — 90-day retention, wiped on demand',
  })
  // wired by their own providers (profiles-store.ts, adapters/drift-updates.ts)
  skipped.push({ section: 'profiles', reason: 'provider-not-wired' })
  skipped.push({ section: 'drift-patch', reason: 'provider-not-wired' })

  const usable: Record<string, DataSection> = {}
  for (const [name, section] of Object.entries(sections)) {
    if (section.ok) usable[name] = section.value
  }
  let archive: DataArchiveV1 | undefined
  if (Object.keys(usable).length > 0) {
    archive = await buildDataExport(usable, {
      generator: opts.generator ?? 'vexel-extension/0.3.0',
      exportedAt: opts.exportedAt ?? new Date(opts.now?.() ?? Date.now()).toISOString(),
    })
  }
  return { sections, skipped, archive }
}

const SECTION_FOR: Record<string, string> = {
  settings: 'vexel.settings/v1',
  recents: 'vexel.recents/v1',
  'search-frecency': 'vexel.search-frecency/v1',
  'code-toolbar-prefs': 'vexel.code-toolbar-prefs/v1',
  'ai-models': 'vexel.ai-models/v1',
  'context-packs': 'vexel.context-packs/v1',
  'imported-workflows': 'vexel.imported-workflows/v1',
  'session-modes': 'vexel.session-modes/v1',
  'security-lint-suppressions': 'vexel.security-lint-suppressions/v1',
  'skill-suggest': 'vexel.skill-suggest/v1',
  tutorials: 'vexel.tutorials/v1',
  'prompt-history': 'vexel.prompt-history/v1',
  'thread-library': 'vexel.thread-library/v1',
  snippets: 'vexel.snippets/v1',
  embeddings: 'vexel.embeddings/v1',
  'rewrite-feedback': 'vexel.rewrite-feedback/v1',
  'memory-notes': 'vexel.memory-notes/v1',
  personalization: 'vexel.personalization/v1',
  'workflow-runs': 'vexel.workflow-runs/v1',
}

export interface RestoreOptions {
  vault?: VaultSealPort
  onConflict?: 'overwrite' | 'skip'
  now?: () => number
}

export interface RestoreReport {
  applied: string[]
  conflicts: string[]
  failures: { section: string; reason: string }[]
}

/** Verify, plan against the live stores, and apply — never throws. */
export async function restoreDataExport(
  stores: VexelStores,
  raw: DataArchiveV1,
  opts: RestoreOptions = {}
): Promise<RestoreReport> {
  const report: RestoreReport = { applied: [], conflicts: [], failures: [] }
  const parsed = deserializeDataExport(canonicalJson(raw))
  if (!parsed.ok) {
    report.failures.push({ section: '*', reason: parsed.reason })
    return report
  }
  const verdict = await verifyDataExport(parsed.value)
  if (!verdict.ok) {
    report.failures.push({ section: '*', reason: verdict.reason })
    return report
  }

  async function currentSection(name: string): Promise<DataSection | undefined> {
    switch (name) {
      case 'settings': {
        const locale = await stores.settings.locale.get()
        const onboarded = await stores.settings.onboarded.get()
        if (!locale.ok) return undefined
        return {
          schema: SECTION_FOR['settings']!,
          data: { locale: locale.value, onboarded: onboarded.ok ? onboarded.value : false },
        }
      }
      case 'recents':
        return stores.recents.recentFiles
          .get()
          .then((r) => (r.ok ? { schema: SECTION_FOR['recents']!, data: r.value } : undefined))
      case 'search-frecency':
        return stores.recents.searchFrecency
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['search-frecency']!, data: r.value } : undefined
          )
      case 'code-toolbar-prefs':
        return stores.recents.codeToolbarPrefs
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['code-toolbar-prefs']!, data: r.value } : undefined
          )
      case 'ai-models':
        return stores.ai.models
          .get()
          .then((r) => (r.ok ? { schema: SECTION_FOR['ai-models']!, data: r.value } : undefined))
      case 'context-packs':
        return stores.deepLinks.packs
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['context-packs']!, data: r.value } : undefined
          )
      case 'imported-workflows':
        return stores.deepLinks.workflows
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['imported-workflows']!, data: r.value } : undefined
          )
      case 'session-modes':
        return stores.modes.threadModes
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['session-modes']!, data: r.value } : undefined
          )
      case 'security-lint-suppressions':
        return stores.securityLint.suppressions
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['security-lint-suppressions']!, data: r.value } : undefined
          )
      case 'skill-suggest':
        return stores.skills.suggestState
          .get()
          .then((r) =>
            r.ok ? { schema: SECTION_FOR['skill-suggest']!, data: r.value } : undefined
          )
      case 'tutorials':
        return stores.tutorials.progress
          .get()
          .then((r) => (r.ok ? { schema: SECTION_FOR['tutorials']!, data: r.value } : undefined))
      default:
        return undefined
    }
  }

  async function writeSection(
    name: string,
    section: DataSection
  ): Promise<{ ok: boolean; reason?: string }> {
    switch (name) {
      case 'settings': {
        const data = section.data as { locale?: string; onboarded?: boolean }
        const locale = await stores.settings.locale.set(data.locale ?? 'en')
        const onboarded = await stores.settings.onboarded.set(data.onboarded ?? false)
        return locale.ok && onboarded.ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      }
      case 'recents':
        return (await stores.recents.recentFiles.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'search-frecency':
        return (await stores.recents.searchFrecency.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'code-toolbar-prefs':
        return (await stores.recents.codeToolbarPrefs.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'ai-models':
        return (await stores.ai.models.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'context-packs':
        return (await stores.deepLinks.packs.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'imported-workflows':
        return (await stores.deepLinks.workflows.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'session-modes':
        return (await stores.modes.threadModes.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'security-lint-suppressions':
        return (await stores.securityLint.suppressions.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'skill-suggest':
        return (await stores.skills.suggestState.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'tutorials':
        return (await stores.tutorials.progress.set(section.data as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      default:
        return { ok: false, reason: 'no store wired for section' }
    }
  }

  async function writeSealed(
    name: string,
    section: DataSection
  ): Promise<{ ok: boolean; reason?: string }> {
    if (!opts.vault) return { ok: false, reason: 'sealed-unavailable' }
    const enc = await opts.vault.encrypt(section.data)
    const envelope = { enc, updatedAt: opts.now?.() ?? Date.now() }
    switch (name) {
      case 'prompt-history':
        return (await stores.history.promptHistory.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'thread-library':
        return (await stores.library.threads.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'snippets':
        return (await stores.snippets.snippets.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'embeddings':
        return (await stores.embeddings.vectors.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'rewrite-feedback':
        return (await stores.rewrite.feedback.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'memory-notes':
        return (await stores.memory.notes.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'personalization':
        return (await stores.personalization.rules.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      case 'workflow-runs':
        return (await stores.workflows.runs.set(envelope as never)).ok
          ? { ok: true }
          : { ok: false, reason: 'store refused the write' }
      default:
        return { ok: false, reason: 'no store wired for section' }
    }
  }

  const SEALED = new Set([
    'prompt-history',
    'thread-library',
    'snippets',
    'embeddings',
    'rewrite-feedback',
    'memory-notes',
    'personalization',
    'workflow-runs',
  ])
  const current: Record<string, DataSection> = {}
  for (const name of Object.keys(parsed.value.sections)) {
    if (!SEALED.has(name)) {
      const live = await currentSection(name)
      if (live) current[name] = live
    }
  }
  const plan = planDataImport(parsed.value, current, { onConflict: opts.onConflict ?? 'overwrite' })

  for (const [name, decision] of Object.entries(plan.sections)) {
    if (decision.action === 'conflict') {
      report.conflicts.push(name)
      continue
    }
    if (decision.action !== 'apply') continue
    const section = parsed.value.sections[name]!
    const outcome = SEALED.has(name)
      ? await writeSealed(name, section)
      : await writeSection(name, section)
    if (outcome.ok) report.applied.push(name)
    else report.failures.push({ section: name, reason: outcome.reason ?? 'write failed' })
  }
  return report
}
