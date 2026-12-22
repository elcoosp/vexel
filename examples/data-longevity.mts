/**
 * M197 example — data longevity: the open-format export archive, the
 * migration matrix and the corruption tools.
 *
 * The same pure engine the extension's options page rides: gather
 * sections → sealed archive → verify → import plan → salvage. The
 * migration matrix runs the REAL store defs over their historical
 * fixtures.
 *
 * Run: node examples/data-longevity.mts
 */
import {
  SECTION_SCHEMAS,
  buildDataExport,
  deserializeDataExport,
  planDataImport,
  salvageDataExport,
  serializeDataExport,
  verifyDataExport,
} from '../packages/core/src/index.ts'
import {
  CODE_TOOLBAR_PREFS_STORE_DEF,
  CONTEXT_PACKS_STORE_DEF,
  IMPORTED_WORKFLOWS_STORE_DEF,
  LOCALE_STORE_DEF,
  MEMORY_NOTES_STORE_DEF,
  PERSONALIZATION_STORE_DEF,
  PROMPT_HISTORY_STORE_DEF,
  RECENT_FILES_STORE_DEF,
  SESSION_MODES_STORE_DEF,
  SKILL_SUGGEST_STORE_DEF,
  THREAD_CACHE_STORE_DEF,
  TUTORIAL_PROGRESS_STORE_DEF,
} from '../packages/extension/src/storage/namespaces.ts'
import { SETTINGS_STORE_DEF } from '../packages/extension/src/settings/store.ts'
import { MIGRATION_MATRIX_FIXTURES } from '../packages/testkit/src/data-longevity/fixtures.ts'
import { runMigrationMatrix } from '../packages/testkit/src/data-longevity/migration-matrix.ts'

console.log('== M197 data longevity ==')

// 1. The migration matrix: every historical fixture through the real chains.
const report = await runMigrationMatrix(
  [
    SETTINGS_STORE_DEF,
    LOCALE_STORE_DEF,
    RECENT_FILES_STORE_DEF,
    THREAD_CACHE_STORE_DEF,
    PROMPT_HISTORY_STORE_DEF,
    CODE_TOOLBAR_PREFS_STORE_DEF,
    MEMORY_NOTES_STORE_DEF,
    PERSONALIZATION_STORE_DEF,
    SKILL_SUGGEST_STORE_DEF,
    TUTORIAL_PROGRESS_STORE_DEF,
    CONTEXT_PACKS_STORE_DEF,
    IMPORTED_WORKFLOWS_STORE_DEF,
    SESSION_MODES_STORE_DEF,
  ],
  MIGRATION_MATRIX_FIXTURES
)
console.log(
  'migration matrix: ' + report.passed + '/' + report.rows.length + ' fixtures migrated cleanly'
)
for (const row of report.rows.filter((r) => !r.ok)) {
  console.log('  FAIL ' + row.store + ' v' + row.fromVersion + ': ' + row.error)
}

// 2. The archive: documented open format, checksummed, canonical bytes.
const archive = await buildDataExport(
  {
    settings: { schema: SECTION_SCHEMAS.settings, data: { locale: 'de', onboarded: true } },
    recents: {
      schema: SECTION_SCHEMAS.recents,
      data: [{ name: 'app.ts', relPath: 'src/app.ts', isDir: false }],
    },
    snippets: {
      schema: SECTION_SCHEMAS.snippets,
      data: { snippets: [{ id: 'snip-1', title: 'retry loop', content: 'for(;;){}' }] },
    },
    'memory-notes': {
      schema: SECTION_SCHEMAS['memory-notes'],
      data: { facts: [{ id: 'n1', note: 'prefers pnpm', scope: 'global' }] },
    },
    'context-packs': {
      schema: SECTION_SCHEMAS['context-packs'],
      data: [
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
  },
  { generator: 'vexel-example/0.3.0', exportedAt: '2026-12-10T00:00:00.000Z' }
)
const text = serializeDataExport(archive)
console.log(
  '\narchive: ' + text.length + ' canonical bytes, checksum ' + archive.checksum.slice(0, 16) + '…'
)
const parsed = deserializeDataExport(text)
if (!parsed.ok) throw new Error(parsed.reason)
const verdict = await verifyDataExport(parsed.value)
console.log('verify: ' + (verdict.ok ? 'ok' : verdict.reason))

// 3. Corruption: flip one byte → the checksum trips; salvage quarantines.
const corrupted = text.replace('"vexel.snippets/v1"', '"vexel.snippets/vX"')
const corruptedVerdict = await verifyDataExport(
  deserializeDataExport(corrupted).ok
    ? (deserializeDataExport(corrupted) as { ok: true; value: typeof archive }).value
    : archive
)
console.log('corrupted verify: ' + (corruptedVerdict.ok ? 'ok (BAD!)' : corruptedVerdict.reason))
const tampered = {
  ...archive,
  sections: { ...archive.sections, snippets: { ...archive.sections.snippets, schema: 42 } },
}
const salvage = salvageDataExport(tampered)
console.log(
  'salvage: kept [' +
    Object.keys(salvage.sections).join(', ') +
    '], quarantined [' +
    salvage.quarantined.map((q) => q.section).join(', ') +
    ']'
)

// 4. The import plan: conflicts honor the policy, unknown schemas skip.
const plan = planDataImport(
  archive,
  { settings: { schema: SECTION_SCHEMAS.settings, data: { locale: 'fr' } } },
  {
    onConflict: 'skip',
  }
)
for (const [name, decision] of Object.entries(plan.sections)) {
  console.log(
    'plan ' + name + ': ' + decision.action + (decision.reason ? ' (' + decision.reason + ')' : '')
  )
}
