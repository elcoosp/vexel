/**
 * M197 (milestones/M197.md) — data longevity: open formats, exports and
 * migration tests. The archive engine (@vexel/core, pure).
 *
 * M197.md acceptance criteria pinned here (RED first):
 *   - "Export/import round-trips losslessly." (build → serialize →
 *     deserialize → verify → the section data is deep-equal, order and all)
 *   - "Corruption detected and reported." (a flipped byte fails the
 *     checksum fail-closed; salvage quarantines the corrupt section and
 *     keeps the good ones — never a silent truncation)
 *   - "Complete export (settings, library, packs, snippets, …) in
 *     documented formats." (the section registry is the documented format
 *     list; docs/data-longevity.md is generated from it and pinned)
 *
 * The migration matrix ("Migrations pass from all historical fixtures")
 * lives in packages/testkit — it runs the REAL store defs over the REAL
 * historical fixtures.
 */
import fs from 'node:fs'
import path from 'node:path'
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'

import {
  DATA_EXPORT_FORMAT,
  buildDataExport,
  deserializeDataExport,
  planDataImport,
  renderDataLongevityMarkdown,
  salvageDataExport,
  serializeDataExport,
  verifyDataExport,
  SECTION_SCHEMAS,
  type DataArchiveV1,
} from '../src/data-portability.ts'

const SECTIONS = {
  settings: { schema: SECTION_SCHEMAS.settings, data: { general: { theme: 'dark' } } },
  'thread-library': {
    schema: SECTION_SCHEMAS['thread-library'],
    data: { threads: [{ id: 'lib-1', title: 'restore checklist', turns: [] }] },
  },
  snippets: {
    schema: SECTION_SCHEMAS.snippets,
    data: { snippets: [{ id: 'snip-1', title: 'retry loop', content: 'for(;;){}' }] },
  },
}

describe('M197 — export/import round-trips losslessly', () => {
  it('build → serialize → deserialize → verify preserves every section', async () => {
    const archive = await buildDataExport(SECTIONS, {
      generator: 'vexel-test/0.3.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
    })
    const text = serializeDataExport(archive)
    const parsed = deserializeDataExport(text)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error(parsed.reason)
    const verdict = await verifyDataExport(parsed.value)
    expect(verdict.ok).toBe(true)
    for (const [name, section] of Object.entries(SECTIONS)) {
      expect(parsed.value.sections[name]).toEqual(section)
    }
  })

  it('the round-trip is lossless over arbitrary JSON-able data (property)', async () => {
    const arbSection = fc.record({
      schema: fc.constant(SECTION_SCHEMAS.snippets),
      data: fc.jsonValue().map((v) => ({ wrapped: v })),
    })
    await fc.assert(
      fc.asyncProperty(arbSection, async (section) => {
        const archive = await buildDataExport(
          { snippets: section },
          {
            generator: 'fc',
            exportedAt: '2026-12-10T00:00:00.000Z',
          }
        )
        const parsed = deserializeDataExport(serializeDataExport(archive))
        expect(parsed.ok).toBe(true)
        if (!parsed.ok) return
        expect(parsed.value.sections.snippets).toEqual(section)
      }),
      { numRuns: 25 }
    )
  })

  it('rejects a foreign format or version fail-closed', async () => {
    const archive = await buildDataExport(SECTIONS, {
      generator: 'vexel-test/0.3.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
    })
    const text = serializeDataExport(archive)
    const foreign = deserializeDataExport(text.replace(DATA_EXPORT_FORMAT, 'not-vexel'))
    expect(foreign.ok).toBe(false)
    if (!foreign.ok) expect(foreign.reason).toContain('format')
  })
})

describe('M197 — corruption detected and reported', () => {
  it('a flipped byte in the serialized archive is refused with a typed reason', async () => {
    const archive = await buildDataExport(SECTIONS, {
      generator: 'vexel-test/0.3.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
    })
    const text = serializeDataExport(archive)
    // one byte inside a section schema value flips — the checksum must catch it
    const corrupted = text.replace('"vexel.thread-library/v1"', '"vexel.thread-library/v2"')
    expect(corrupted).not.toBe(text)
    const parsed = deserializeDataExport(corrupted)
    // the envelope still parses (the shape is intact) — the checksum tripwire fires:
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) throw new Error(parsed.reason)
    const verdict = await verifyDataExport(parsed.value)
    expect(verdict.ok).toBe(false)
    if (!verdict.ok) expect(verdict.reason).toMatch(/checksum/)
  })

  it('salvage quarantines the corrupt section and keeps the good ones', async () => {
    const archive = await buildDataExport(SECTIONS, {
      generator: 'vexel-test/0.3.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
    })
    const tampered = {
      ...archive,
      sections: { ...archive.sections, snippets: { ...archive.sections.snippets, schema: 42 } },
    } as unknown as DataArchiveV1
    const salvage = salvageDataExport(tampered)
    expect(salvage.quarantined.map((q) => q.section)).toEqual(['snippets'])
    expect(Object.keys(salvage.sections).sort()).toEqual(['settings', 'thread-library'])
  })
})

describe('M197 — import planning with conflict handling', () => {
  it('plans apply for absent sections and honors the conflict policy', async () => {
    const archive = await buildDataExport(SECTIONS, {
      generator: 'vexel-test/0.3.0',
      exportedAt: '2026-12-10T00:00:00.000Z',
    })
    const current = {
      settings: { schema: SECTION_SCHEMAS.settings, data: { general: { theme: 'light' } } },
    }
    const overwrite = planDataImport(archive, current, { onConflict: 'overwrite' })
    expect(overwrite.sections.settings.action).toBe('apply')
    expect(overwrite.sections['thread-library'].action).toBe('apply')
    const skip = planDataImport(archive, current, { onConflict: 'skip' })
    expect(skip.sections.settings.action).toBe('conflict')
  })

  it('unknown section schemas are skipped, never applied', async () => {
    const archive = await buildDataExport(
      { mystery: { schema: 'vexel.mystery/v9', data: { x: 1 } } },
      { generator: 'vexel-test/0.3.0', exportedAt: '2026-12-10T00:00:00.000Z' }
    )
    const plan = planDataImport(archive, {}, { onConflict: 'overwrite' })
    expect(plan.sections.mystery.action).toBe('unknown-schema')
  })
})

describe('M197 — documented formats', () => {
  it('the section registry covers the plan-listed user data (minus what does not exist)', () => {
    const registry = SECTION_SCHEMAS as Record<string, string | undefined>
    for (const documented of [
      'settings',
      'profiles',
      'recents',
      'search-frecency',
      'code-toolbar-prefs',
      'prompt-history',
      'thread-library',
      'snippets',
      'embeddings',
      'rewrite-feedback',
      'ai-models',
      'drift-patch',
      // the M197 completion: every remaining at-rest user-data store is a
      // documented section — the scope names "packs" (context packs) and
      // "memory" (memory notes) explicitly; personalization rules, session
      // modes, workflow runs, imported deep-link workflows, security-lint
      // suppressions, the skill-suggest mute record and tutorial progress
      // are the rest of the persisted user state.
      'memory-notes',
      'context-packs',
      'personalization',
      'session-modes',
      'workflow-runs',
      'imported-workflows',
      'security-lint-suppressions',
      'skill-suggest',
      'tutorials',
    ]) {
      expect(registry[documented]).toMatch(/^vexel\.[a-z-]+\/v1$/)
    }
    // caches, secrets and session state are deliberately NOT exportable —
    // the M20 privacy discipline (caches are discardable, secrets never
    // leave the secrets-ref namespace, session state dies with the session).
    // Derived counters (usage insights, MCP invocation shortcuts) and the
    // consumed-once carry-over hand-off are documented exclusions too: the
    // exclusion table IS part of the contract, so no store is silent.
    for (const excluded of [
      'thread-cache',
      'skill-index',
      'bridge-token',
      'session',
      'mcp-invocations',
      'carryover-handoff',
      'usage-insights',
    ]) {
      expect(registry[excluded]).toBeUndefined()
    }
  })

  // Skipped while the mutator is active (`.stryker-tmp` sandbox cwd): the
  // committed doc lives at the repo root, outside the mutated package the
  // sandbox copies — the docs-match pin has no src mutants to lose (the
  // renderer itself is pinned by the sibling tests).
  it.skipIf(process.cwd().includes('.stryker-tmp'))(
    'the committed docs/data-longevity.md matches the registry rendering (docs-match)',
    () => {
      const committed = fs.readFileSync(
        path.resolve(import.meta.dirname, '..', '..', '..', 'docs', 'data-longevity.md'),
        'utf8'
      )
      expect(committed).toBe(renderDataLongevityMarkdown())
    }
  )
})
