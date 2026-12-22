/**
 * M197 (milestones/M197.md) — the historical migration fixtures.
 *
 * "Migration test matrix from every released schema" — each store gets a
 * fixture for every schema version it ever released: the M3 legacy raw
 * shapes (version 0, exactly what v0.3.x profiles stored) and the
 * intermediate envelopes (the M20 thread-cache v1 plaintext-era shape,
 * the settings pre-M132 v4 shape). The matrix runs them through the REAL
 * `defineStore` chains.
 */
import { DEFAULT_SETTINGS } from '../../../extension/src/settings/schema.ts'

export interface MigrationFixture {
  fromVersion: number
  raw: unknown
}

export type MigrationFixtureTable = Record<string, MigrationFixture[]>

const SETTINGS_LEGACY = structuredClone(DEFAULT_SETTINGS) as unknown as Record<string, unknown>
const SETTINGS_V4: Record<string, unknown> = structuredClone(SETTINGS_LEGACY)
// M132 added the audio section in v5; a v4 profile predates it and the
// migration backfills every additive leaf.
delete SETTINGS_V4['audio']

export const MIGRATION_MATRIX_FIXTURES: MigrationFixtureTable = {
  // settings (v5): the pre-envelope foreign write + the v4 envelope
  'vexel:settings': [
    { fromVersion: 0, raw: SETTINGS_LEGACY },
    { fromVersion: 4, raw: { __vexelStore: 1, version: 4, data: SETTINGS_V4 } },
  ],
  // the M3 legacy raw shapes (v0.3.x stored bare values, no envelope)
  'vexel:locale': [{ fromVersion: 0, raw: 'de' }],
  vexel_onboarded_v1: [{ fromVersion: 0, raw: true }],
  'vexel:recent-files': [
    { fromVersion: 0, raw: [{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }] },
  ],
  'vexel:search-frecency:v1': [
    { fromVersion: 0, raw: { 'src/app.ts': { hits: 3, lastUsed: 42 } } },
  ],
  // the M20 thread cache: v0 plaintext era, v1 envelope era — both
  // deliberately DISCARD to the empty cache (privacy at rest beats cache
  // continuity; the pin lives in the matrix test)
  'vexel:thread-cache:v7': [
    { fromVersion: 0, raw: { turn1: { prompt: 'p', answer: 'a' } } },
    {
      fromVersion: 1,
      raw: {
        __vexelStore: 1,
        version: 1,
        updatedAt: 5,
        data: { turn1: { enc: { iv: 'x', ct: 'y' }, turnCount: 2, updatedAt: 5 } },
      },
    },
  ],
  'vexel:prompt-history:v1': [{ fromVersion: 0, raw: { entries: [{ prompt: 'q' }] } }],
  'vexel:code-toolbar-prefs:v1': [
    { fromVersion: 0, raw: { ts: { wrap: true, collapse: false, lineNumbers: true } } },
  ],
  'vexel:skill-index:v1': [{ fromVersion: 0, raw: { fetchedAt: 9, skills: [{ id: 's' }] } }],
  // the M197 completion sections: the stores that DEFINE a v0 absorb step
  // (a pre-envelope foreign write is absorbed; the def decides whether the
  // absorbed value is the empty state or a filtered list). The stores with
  // NO v0 step (session-modes, security-lint, workflow-runs — one released
  // schema, never a raw shape) deliberately fail closed and are pinned as
  // such in the matrix test, not here.
  'vexel:memory-notes:v1': [{ fromVersion: 0, raw: { n1: 'keep the checklist' } }],
  'vexel:personalization:v1': [{ fromVersion: 0, raw: { rule1: { weight: 2 } } }],
  'vexel:skill-suggest:v1': [{ fromVersion: 0, raw: { mutedSkills: ['skill-a'] } }],
  'vexel:tutorials:v1': [{ fromVersion: 0, raw: { t1: { done: true } } }],
  'vexel:context-packs:v1': [
    {
      fromVersion: 0,
      raw: [
        {
          version: 1,
          id: 'pack-1',
          name: 'review-kit',
          selections: ['src/app.ts'],
          includeGlobs: [],
          excludeGlobs: ['dist/**'],
          createdAt: '2026-12-10T00:00:00.000Z',
          updatedAt: '2026-12-10T00:00:00.000Z',
        },
      ],
    },
  ],
  'vexel:imported-workflows:v1': [{ fromVersion: 0, raw: [] }],
}
