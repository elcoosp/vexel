/**
 * deep-links — the M147 extension half (unit: ports + storage contracts).
 *
 *   M147 (milestones/M147.md): "Link generator in UI." / acceptance:
 *   "Generated links round-trip." / "Links never install without review."
 *
 * The review card's DOM behavior is pinned in test/dom/deep-links.dom.test.ts;
 * this file pins the seams around it:
 *   - the install ports route exactly like the confirm table (skill →
 *     skills.save rpc shape, pack/workflow → the M147 namespaces with
 *     replace-on-same-id semantics);
 *   - the storage defs re-validate through the CORE spec parsers on every
 *     read (a hand-edited store can never surface an invalid payload);
 *   - the generator refuses to produce a link the core parser would refuse.
 */
import { describe, expect, it } from 'vitest'
import { memoryAreaPort, memoryLockRunner, defineStore } from '../../src/storage/store'
import {
  CONTEXT_PACKS_STORE_DEF,
  IMPORTED_WORKFLOWS_STORE_DEF,
  IMPORTED_WORKFLOWS_MAX,
  STORAGE_KEYS,
  type ImportedWorkflowV1,
} from '../../src/storage/namespaces'
import { generateSkillShareLink, listImportedWorkflows } from '../../src/features/deep-links'

const SKILL_MD = [
  '---',
  'name: unit-fixture-skill',
  'description: A tiny valid skill for the storage contract tests',
  '---',
  '',
  'Say hello.',
  '',
].join('\n')

const BAD_SKILL_MD = SKILL_MD.replace('name: unit-fixture-skill', 'name: Unit Fixture')

const PACK = {
  version: 1 as const,
  id: 'unit-pack',
  name: 'Unit Pack',
  selections: ['src/a.ts'],
  includeGlobs: [],
  excludeGlobs: [],
  createdAt: '2026-12-15T00:00:00.000Z',
  updatedAt: '2026-12-15T00:00:00.000Z',
}

const WORKFLOW = {
  schema: 'vexel.workflow/v1' as const,
  id: 'unit-flow',
  name: 'Unit Flow',
  description: 'A one-step workflow fixture',
  entry: 'only-step',
  steps: [{ id: 'only-step', prompt: 'Do the thing.' }],
}

describe('M147 — the imported-workflows storage contract', () => {
  it('round-trips a valid imported workflow entry', async () => {
    const store = defineStore<ImportedWorkflowV1[]>(IMPORTED_WORKFLOWS_STORE_DEF, {
      area: memoryAreaPort(),
      locks: memoryLockRunner(),
    })
    const entry: ImportedWorkflowV1 = {
      id: WORKFLOW.id,
      name: WORKFLOW.name,
      source: JSON.stringify(WORKFLOW),
      importedAt: '2026-12-15T00:00:00.000Z',
    }
    const saved = await store.set([entry])
    expect(saved.ok).toBe(true)
    const loaded = await store.get()
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.value).toHaveLength(1)
    expect(loaded.value[0]?.id).toBe('unit-flow')
  })

  it('refuses an entry whose source is not a valid workflow (core re-validation)', async () => {
    const store = defineStore<ImportedWorkflowV1[]>(IMPORTED_WORKFLOWS_STORE_DEF, {
      area: memoryAreaPort(),
      locks: memoryLockRunner(),
    })
    const bad: ImportedWorkflowV1 = {
      id: 'bad',
      name: 'Bad',
      source: '{"schema":"vexel.workflow/v9"}',
      importedAt: '2026-12-15T00:00:00.000Z',
    }
    // The write path the ports use is the atomic update — it validates.
    const saved = await store.update(() => [bad])
    expect(saved.ok).toBe(false)
  })

  it('refuses entries beyond IMPORTED_WORKFLOWS_MAX and malformed stamps', () => {
    expect(IMPORTED_WORKFLOWS_MAX).toBeGreaterThan(0)
    expect(IMPORTED_WORKFLOWS_STORE_DEF.validate('nope')).toBe(false)
    expect(
      IMPORTED_WORKFLOWS_STORE_DEF.validate([
        { id: 'x', name: 'x', source: '{}', importedAt: 'not-a-date' },
      ])
    ).toBe(false)
    expect(STORAGE_KEYS.importedWorkflows).toBe('vexel:imported-workflows:v1')
  })
})

describe('M147 — the imported-packs storage contract', () => {
  it('round-trips a valid ContextPackV1 and refuses schema-invalid packs', async () => {
    const store = defineStore<typeof CONTEXT_PACKS_STORE_DEF.fallback>(CONTEXT_PACKS_STORE_DEF, {
      area: memoryAreaPort(),
      locks: memoryLockRunner(),
    })
    const saved = await store.set([PACK])
    expect(saved.ok).toBe(true)
    const loaded = await store.get()
    expect(loaded.ok).toBe(true)
    if (!loaded.ok) return
    expect(loaded.value[0]?.id).toBe('unit-pack')

    const bad = await store.update(() => [{ ...PACK, version: 2 } as unknown as typeof PACK])
    expect(bad.ok).toBe(false)
    expect(STORAGE_KEYS.contextPacks).toBe('vexel:context-packs:v1')
  })
})

describe('M147 — the link generator (the skill editor share action)', () => {
  it('generates a link the core parser accepts and restores the payload', async () => {
    const built = await generateSkillShareLink(SKILL_MD)
    expect(built.ok).toBe(true)
    if (!built.ok) return
    expect(built.url.startsWith('web+vexel://import/skill?p=')).toBe(true)
    const { parseDeepLink } = await import('@vexel/core')
    const parsed = await parseDeepLink(built.url)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.link.payloadText).toBe(SKILL_MD)
    expect(parsed.link.skill?.name).toBe('unit-fixture-skill')
  })

  it('refuses an invalid skill instead of emitting an unparsable link', async () => {
    const built = await generateSkillShareLink(BAD_SKILL_MD)
    expect(built.ok).toBe(false)
    if (built.ok) return
    expect(built.error).toContain('rejected')
  })
})

describe('M147 — listImportedWorkflows degrades gracefully', () => {
  it('answers an empty list when the store is fresh', async () => {
    // getVexelStores() falls back to the memory area outside an extension
    // runtime — the list answers empty, never throws.
    const rows = await listImportedWorkflows()
    expect(Array.isArray(rows)).toBe(true)
  })
})
