/**
 * M104 (milestones/M104.md) — the bridge→companion upgrade matrix.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Upgrade matrix for stored data."
 * ROADMAP.md §5 P3 acceptance criterion pinned here (quoted verbatim):
 *   "Migration succeeds on the fixture profiles."
 *
 * The harness runs the REAL `planBridgeMigration` (the same module the
 * `vexel-companion migrate-from-bridge` CLI rides) over the historical
 * bridge-era fixture profiles and reports one typed row per (profile,
 * section): ok, or the typed error. Never throws — failures are rows.
 * The profiles mirror the M197 data-longevity discipline: every released
 * bridge era has a fixture, and the matrix must stay green.
 */
import {
  planBridgeMigration,
  type BridgeMigrationFs,
  type BridgeMigrationInput,
} from '../../../companion/src/bridge-migration.ts'

export interface MigrationFixtureProfile {
  id: 'empty-machine' | 'm01-paired' | 'm15-paired-with-skills' | 'hostile-entries'
  /** Why this era exists (the released bridge state it models). */
  label: string
  files: Record<string, string>
}

const V2_SKILL = [
  '---',
  'name: demo-skill',
  'description: A v2 skill.',
  'version: 1.0.0',
  '---',
  '',
  'Body.',
  '',
].join('\n')
const LEGACY_SKILL = [
  '---',
  'name: old-skill',
  'description: A legacy flat skill.',
  'version: 1.0.0',
  '---',
  '',
  'Body.',
  '',
].join('\n')
const WORKSPACES = JSON.stringify([{ id: 'default', name: 'project', path: '/home/vexel/project' }])
const CREDENTIAL = JSON.stringify(
  { version: 1, secret: 's'.repeat(40), createdAt: '2027-06-01T00:00:00.000Z' },
  null,
  2
)

/** The historical profiles — one per released bridge-era state. */
export const BRIDGE_MIGRATION_PROFILES: readonly MigrationFixtureProfile[] = [
  {
    id: 'empty-machine',
    label: 'never ran the bridge — the plan answers honestly empty',
    files: {},
  },
  {
    id: 'm01-paired',
    label: 'M0.1-era: credential state file only (pre-M15 pairing)',
    files: {
      '/state/vexel/bridge.json': CREDENTIAL,
    },
  },
  {
    id: 'm15-paired-with-skills',
    label: 'M15+ era: credential + paired keys + workspaces + v2 and legacy skills',
    files: {
      '/config/vexel/workspaces.json': WORKSPACES,
      '/state/vexel/bridge.json': CREDENTIAL,
      '/state/vexel/bridge-auth.json': JSON.stringify({ version: 1, keys: [] }),
      '/skills/demo-skill/SKILL.md': V2_SKILL,
      '/skills/old-skill.md': LEGACY_SKILL,
    },
  },
  {
    id: 'hostile-entries',
    label: 'hostile skills-root entries — refused, never migrated',
    files: {
      '/config/vexel/workspaces.json': WORKSPACES,
      '/skills/../escape/SKILL.md': V2_SKILL,
    },
  },
]

export interface MigrationMatrixRow {
  profile: MigrationFixtureProfile['id']
  section: 'workspaces' | 'archive' | 'skills'
  ok: boolean
  /** The count behind the verdict (workspaces / archive / skills entries). */
  count: number
  /** Extra contract detail (e.g. the refused count on the hostile profile). */
  detail: string
  error?: string
}

export interface MigrationMatrixReport {
  rows: MigrationMatrixRow[]
  passed: number
  failed: number
}

function profileFs(files: Record<string, string>): BridgeMigrationFs {
  return {
    exists: (p) => files[p] !== undefined,
    read: (p) => files[p] ?? null,
    listDir: (p) => {
      const prefix = p.endsWith('/') ? p : p + '/'
      const out = new Set<string>()
      for (const key of Object.keys(files)) {
        if (!key.startsWith(prefix)) continue
        out.add(key.slice(prefix.length).split('/')[0]!)
      }
      return [...out]
    },
    write: () => undefined,
    move: () => false,
  }
}

/** Run every profile through the real planner; one row per (profile, section). */
export function runBridgeMigrationMatrix(): MigrationMatrixReport {
  const rows: MigrationMatrixRow[] = []
  for (const profile of BRIDGE_MIGRATION_PROFILES) {
    const input: BridgeMigrationInput = {
      configDir: '/config/vexel',
      stateDir: '/state/vexel',
      skillsDir: '/skills',
      companionStateDir: '/companion',
      fs: profileFs(profile.files),
    }
    try {
      const plan = planBridgeMigration(input)
      rows.push({
        profile: profile.id,
        section: 'workspaces',
        ok: true,
        count: plan.workspaces.count,
        detail: 'registry shared: ' + String(plan.workspaces.registryShared),
      })
      rows.push({
        profile: profile.id,
        section: 'archive',
        ok: plan.archive.every((a) => a.to.startsWith('/companion/legacy/')),
        count: plan.archive.length,
        detail: plan.archive.map((a) => a.from).join(', '),
      })
      const refused = plan.skills.filter((s) => s.decision === 'refused').length
      rows.push({
        profile: profile.id,
        section: 'skills',
        ok: plan.layoutMoves.every((m) => !m.to.includes('..') && !m.from.includes('..')),
        count: plan.skills.length,
        detail:
          'decisions: ' +
          plan.skills.map((s) => s.decision).join(', ') +
          (refused > 0 ? ` — ${refused} refused` : ''),
      })
    } catch (err) {
      rows.push({
        profile: profile.id,
        section: 'workspaces',
        ok: false,
        count: 0,
        detail: '',
        error: String(err instanceof Error ? err.message : err),
      })
    }
  }
  return {
    rows,
    passed: rows.filter((row) => row.ok).length,
    failed: rows.filter((row) => !row.ok).length,
  }
}
