/**
 * M197 (milestones/M197.md) — the migration test matrix.
 *
 * M197.md acceptance criterion pinned here (RED first): "Migrations pass
 * from all historical fixtures." The matrix runs the REAL store defs from
 * `@vexel/extension`'s namespace registry (the same `defineStore` chains
 * chrome.storage rides) over historical fixtures for every schema version
 * each store ever released: the M3 legacy raw shapes (version 0) and the
 * current versioned envelopes.
 */
import { describe, expect, it } from 'vitest'

import { runMigrationMatrix } from '../src/data-longevity/migration-matrix.ts'
import type { StoreDef } from '../../extension/src/storage/store.ts'
import { defineStore, memoryAreaPort, memoryLockRunner } from '../../extension/src/storage/store.ts'
import { MIGRATION_MATRIX_FIXTURES } from '../src/data-longevity/fixtures.ts'
import {
  CODE_TOOLBAR_PREFS_STORE_DEF,
  CONTEXT_PACKS_STORE_DEF,
  IMPORTED_WORKFLOWS_STORE_DEF,
  LOCALE_STORE_DEF,
  MEMORY_NOTES_STORE_DEF,
  ONBOARDED_STORE_DEF,
  PERSONALIZATION_STORE_DEF,
  PROMPT_HISTORY_STORE_DEF,
  RECENT_FILES_STORE_DEF,
  SEARCH_FRECENCY_STORE_DEF,
  SESSION_MODES_STORE_DEF,
  SECURITY_LINT_SUPPRESSIONS_STORE_DEF,
  SKILL_INDEX_STORE_DEF,
  SKILL_SUGGEST_STORE_DEF,
  THREAD_CACHE_STORE_DEF,
  TUTORIAL_PROGRESS_STORE_DEF,
  WORKFLOW_RUNS_STORE_DEF,
} from '../../extension/src/storage/namespaces.ts'
import { SETTINGS_STORE_DEF } from '../../extension/src/settings/store.ts'

describe('M197 — migrations pass from all historical fixtures', () => {
  const defs = [
    SETTINGS_STORE_DEF,
    LOCALE_STORE_DEF,
    ONBOARDED_STORE_DEF,
    RECENT_FILES_STORE_DEF,
    SEARCH_FRECENCY_STORE_DEF,
    THREAD_CACHE_STORE_DEF,
    PROMPT_HISTORY_STORE_DEF,
    CODE_TOOLBAR_PREFS_STORE_DEF,
    SKILL_INDEX_STORE_DEF,
    // the M197 completion sections with a defined v0 absorb step
    MEMORY_NOTES_STORE_DEF,
    PERSONALIZATION_STORE_DEF,
    SKILL_SUGGEST_STORE_DEF,
    TUTORIAL_PROGRESS_STORE_DEF,
    CONTEXT_PACKS_STORE_DEF,
    IMPORTED_WORKFLOWS_STORE_DEF,
  ] as const

  it('every fixture of every released schema version migrates cleanly', async () => {
    const report = await runMigrationMatrix(
      [...defs] as unknown as Array<StoreDef<unknown>>,
      MIGRATION_MATRIX_FIXTURES
    )
    expect(report.rows.length).toBeGreaterThanOrEqual(defs.length)
    for (const row of report.rows) {
      expect(
        row.ok,
        `${row.store} v${row.fromVersion} → v${row.toVersion} failed: ${row.error ?? ''}`
      ).toBe(true)
    }
  })

  it('each store has at least one legacy (version 0) fixture', async () => {
    const report = await runMigrationMatrix(
      [...defs] as unknown as Array<StoreDef<unknown>>,
      MIGRATION_MATRIX_FIXTURES
    )
    const legacyStores = new Set(
      report.rows.filter((row) => row.fromVersion === 0).map((row) => row.store)
    )
    for (const def of defs) {
      expect(legacyStores.has(def.key), `${def.key} has no legacy fixture`).toBe(true)
    }
  })

  it('the M20 cache discard is pinned: legacy thread-cache payloads do not survive', async () => {
    const report = await runMigrationMatrix(
      [...defs] as unknown as Array<StoreDef<unknown>>,
      MIGRATION_MATRIX_FIXTURES
    )
    const cacheRows = report.rows.filter(
      (row) => row.store === 'vexel:thread-cache:v7' && row.fromVersion !== 2
    )
    expect(cacheRows.length).toBeGreaterThanOrEqual(2)
    for (const row of cacheRows) {
      expect(row.ok).toBe(true)
      expect(row.value as Record<string, unknown>).toEqual({})
    }
  })

  it('stores that never released a raw shape fail closed on a foreign v0 write', async () => {
    // session-modes (M93), security-lint suppressions (M120) and workflow
    // runs (M95) released exactly ONE schema (the current v1 envelope era —
    // post-M3, no bare-value era ever existed). A raw value in those keys is
    // corruption, and the honest matrix verdict is the typed refusal — not a
    // silent fallback invention. Pinned against the REAL defineStore chains.
    for (const def of [
      SESSION_MODES_STORE_DEF,
      SECURITY_LINT_SUPPRESSIONS_STORE_DEF,
      WORKFLOW_RUNS_STORE_DEF,
    ] as const) {
      const area = memoryAreaPort({ [def.key]: { rogue: 'raw write' } })
      const store = defineStore<unknown>(def as StoreDef<unknown>, {
        area,
        locks: memoryLockRunner(),
        now: () => 0,
      })
      const result = await store.get()
      expect(result.ok, def.key).toBe(false)
      if (!result.ok) expect(result.code, def.key).toBe('schema-mismatch')
    }
  })
})
