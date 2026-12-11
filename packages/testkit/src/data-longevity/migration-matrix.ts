/**
 * M197 (milestones/M197.md) — the migration test matrix harness.
 *
 * "Migrations pass from all historical fixtures." The harness feeds every
 * historical fixture through the REAL `defineStore` migration chain (the
 * same code chrome.storage rides) over an in-memory area port, and
 * reports one row per (store, fromVersion): ok, the migrated value, or
 * the typed error code. Never throws — failures are rows.
 */
import {
  defineStore,
  memoryAreaPort,
  memoryLockRunner,
  type StoreDef,
} from '../../../extension/src/storage/store.ts'
import type { MigrationFixtureTable } from './fixtures.ts'

export interface MigrationRow {
  store: string
  fromVersion: number
  toVersion: number
  ok: boolean
  value?: unknown
  error?: string
}

export interface MigrationMatrixReport {
  rows: MigrationRow[]
  passed: number
  failed: number
}

export async function runMigrationMatrix(
  defs: ReadonlyArray<StoreDef<unknown>>,
  fixtures: MigrationFixtureTable
): Promise<MigrationMatrixReport> {
  const rows: MigrationRow[] = []
  for (const def of defs) {
    const storeFixtures = fixtures[def.key] ?? []
    for (const fixture of storeFixtures) {
      const area = memoryAreaPort({ [def.key]: fixture.raw })
      const store = defineStore<unknown>(def, { area, locks: memoryLockRunner(), now: () => 0 })
      try {
        const result = await store.get()
        if (result.ok) {
          rows.push({
            store: def.key,
            fromVersion: fixture.fromVersion,
            toVersion: def.version,
            ok: true,
            value: result.value,
          })
        } else {
          rows.push({
            store: def.key,
            fromVersion: fixture.fromVersion,
            toVersion: def.version,
            ok: false,
            error: result.code,
          })
        }
      } catch (err) {
        rows.push({
          store: def.key,
          fromVersion: fixture.fromVersion,
          toVersion: def.version,
          ok: false,
          error: String(err instanceof Error ? err.message : err),
        })
      }
    }
  }
  return {
    rows,
    passed: rows.filter((row) => row.ok).length,
    failed: rows.filter((row) => !row.ok).length,
  }
}
