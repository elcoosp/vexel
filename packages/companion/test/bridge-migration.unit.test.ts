/**
 * M104 (milestones/M104.md) — the bridge→companion migration tool.
 *
 * M104.md scope lines pinned here (quoted verbatim):
 *   "Migration tool from bridge config and skills to companion."
 *   "Upgrade matrix for stored data."
 *
 * ROADMAP.md §5 P3 acceptance criteria pinned here (quoted verbatim):
 *   - "Migration succeeds on the fixture profiles."  (the testkit matrix
 *     test runs the real planner over the historical fixture profiles)
 *   - "Rollback drill passes."  (pinned here: apply → rollback restores
 *     the pre-migration bytes, exercised once per the DoD)
 *
 * Design: a pure planner over injected ports (the M17 write-pipeline
 * discipline). It inventories the bridge-era state — the SHARED
 * `~/.config/vexel/workspaces.json` registry (M16, consumed by BOTH
 * transports), the 0600 credential + paired-key state files, and the
 * SHARED skills root (`defaultSkillsDir()`) with its M23 receipts — and
 * plans the companion-side moves: bridge state files are ARCHIVED (kept,
 * never deleted — the rollback path; the transport serves until the v2.2.0
 * sunset), skills entries are decided against the M88 v2 layout (keep-v2 /
 * migrate-layout / keep-quarantined), and nothing is auto-trusted (the
 * product's human-in-the-loop principle): workspaces migrate as verified
 * registry entries, the trust decision stays a user action.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  applyBridgeMigration,
  planBridgeMigration,
  rollbackBridgeMigration,
  type BridgeMigrationFs,
} from '../src/bridge-migration.ts'

/** In-memory fs port: unique immediate-child listing, overwrite-on-write. */
function memFs(
  files: Record<string, string>
): BridgeMigrationFs & { written: Map<string, string> } {
  const written = new Map<string, string>()
  const all = (): Record<string, string> => ({ ...files, ...Object.fromEntries(written) })
  return {
    written,
    exists: (p) => files[p] !== undefined || written.has(p),
    read: (p) => files[p] ?? written.get(p) ?? null,
    listDir: (p) => {
      const prefix = p.endsWith('/') ? p : p + '/'
      const out = new Set<string>()
      for (const key of Object.keys(all())) {
        if (!key.startsWith(prefix)) continue
        const rest = key.slice(prefix.length)
        out.add(rest.split('/')[0]!)
      }
      return [...out]
    },
    write: (p, data) => {
      written.set(p, data)
    },
    move: (from, to) => {
      const data = files[from] ?? written.get(from)
      if (data === undefined) return false
      written.set(to, data)
      return true
    },
  }
}

const WORKSPACES = JSON.stringify([{ id: 'default', name: 'project', path: '/home/vexel/project' }])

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

function seedTree(root: string): void {
  fs.mkdirSync(path.join(root, 'config', 'vexel'), { recursive: true })
  fs.mkdirSync(path.join(root, 'state', 'vexel'), { recursive: true })
  fs.mkdirSync(path.join(root, 'skills', 'demo-skill'), { recursive: true })
  fs.writeFileSync(path.join(root, 'config', 'vexel', 'workspaces.json'), WORKSPACES)
  fs.writeFileSync(
    path.join(root, 'state', 'vexel', 'bridge.json'),
    JSON.stringify(
      { version: 1, secret: 's'.repeat(40), createdAt: '2029-01-01T00:00:00.000Z' },
      null,
      2
    )
  )
  fs.writeFileSync(
    path.join(root, 'state', 'vexel', 'bridge-auth.json'),
    JSON.stringify({ version: 1, keys: [] }, null, 2)
  )
  fs.writeFileSync(path.join(root, 'skills', 'demo-skill', 'SKILL.md'), V2_SKILL)
}

function ports(root: string): BridgeMigrationFs {
  const raw: BridgeMigrationFs = {
    exists: (p) => fs.existsSync(root + p),
    read: (p) => (fs.existsSync(root + p) ? fs.readFileSync(root + p, 'utf8') : null),
    listDir: (p) => (fs.existsSync(root + p) ? fs.readdirSync(root + p) : []),
    write: (p, data) => {
      fs.mkdirSync(path.join(root, path.dirname(p)), { recursive: true })
      fs.writeFileSync(root + p, data, { mode: 0o600 })
    },
    move: (from, to) => {
      fs.mkdirSync(path.join(root, path.dirname(to)), { recursive: true })
      fs.renameSync(root + from, root + to)
      return true
    },
  }
  return raw
}

describe('M104 bridge migration ("Migration tool from bridge config and skills to companion.")', () => {
  it('plans the migration: registry verified, credentials archived, skills decided, nothing auto-trusted', () => {
    const plan = planBridgeMigration({
      configDir: '/config/vexel',
      stateDir: '/state/vexel',
      skillsDir: '/skills',
      companionStateDir: '/companion',
      fs: memFs({
        '/config/vexel/workspaces.json': WORKSPACES,
        '/state/vexel/bridge.json': '{"version":1,"secret":"' + 's'.repeat(40) + '"}',
        '/state/vexel/bridge-auth.json': '{"version":1,"keys":[]}',
        '/skills/demo-skill/SKILL.md': V2_SKILL,
      }),
    })
    // The shared workspace registry is verified consumable, not auto-trusted.
    expect(plan.workspaces.count).toBe(1)
    expect(plan.workspaces.registryShared).toBe(true)
    expect(plan.workspaces.trustDecision).toBe('user-action')
    // The bridge-era state files are archived, never deleted (rollback path).
    expect(plan.archive.map((a) => a.from)).toEqual([
      '/state/vexel/bridge.json',
      '/state/vexel/bridge-auth.json',
    ])
    expect(plan.archive.every((a) => a.to.startsWith('/companion/legacy/'))).toBe(true)
    // The v2 skill keeps its layout (the skills root is shared).
    expect(plan.skills[0]).toEqual({ name: 'demo-skill', decision: 'keep-v2' })
  })

  it('plans the M88 layout upgrade for legacy skills and refuses hostile entry names', () => {
    const plan = planBridgeMigration({
      configDir: '/config/vexel',
      stateDir: '/state/vexel',
      skillsDir: '/skills',
      companionStateDir: '/companion',
      fs: memFs({
        '/skills/old-skill.md': [
          '---',
          'name: old-skill',
          'description: A legacy flat skill.',
          'version: 1.0.0',
          '---',
          '',
          'Body.',
          '',
        ].join('\n'),
        '/skills/../escape/SKILL.md': V2_SKILL,
      }),
    })
    const legacy = plan.skills.find((s) => s.name === 'old-skill.md')
    expect(legacy?.decision).toBe('migrate-layout')
    const move = plan.layoutMoves.find((m) => m.from === '/skills/old-skill.md')
    expect(move?.to).toBe('/skills/old-skill/SKILL.md')
    // The hostile entry name is refused (path-safety refusal), never moved.
    const hostile = plan.skills.find((s) => s.name.includes('..'))
    expect(hostile?.decision).toBe('refused')
    expect(plan.layoutMoves.every((m) => !m.to.includes('..') && !m.from.includes('..'))).toBe(true)
  })

  it('apply archives atomically and the rollback drill restores the pre-migration bytes', () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m104-migration-'))
    try {
      seedTree(root)
      const beforeBridge = fs.readFileSync(path.join(root, 'state', 'vexel', 'bridge.json'), 'utf8')
      const fsPorts = ports(root)
      const plan = planBridgeMigration({
        configDir: '/config/vexel',
        stateDir: '/state/vexel',
        skillsDir: '/skills',
        companionStateDir: '/companion',
        fs: fsPorts,
      })
      const applied = applyBridgeMigration(plan, fsPorts)
      expect(applied.ok).toBe(true)
      // The archive carries the original bytes (rollback path kept).
      expect(fsPorts.read('/companion/legacy/bridge.json')).toBe(beforeBridge)
      expect(fsPorts.exists('/state/vexel/bridge.json')).toBe(false)

      // The rollback drill: every applied step reversed, bytes verified.
      const drill = rollbackBridgeMigration(applied, fsPorts)
      expect(drill.ok).toBe(true)
      expect(fsPorts.read('/state/vexel/bridge.json')).toBe(beforeBridge)
      expect(fsPorts.exists('/companion/legacy/bridge.json')).toBe(false)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('answers an honest empty plan for a machine that never ran the bridge', () => {
    const empty = planBridgeMigration({
      configDir: '/config/vexel',
      stateDir: '/state/vexel',
      skillsDir: '/skills',
      companionStateDir: '/companion',
      fs: memFs({}),
    })
    expect(empty.workspaces.count).toBe(0)
    expect(empty.workspaces.registryShared).toBe(true)
    expect(empty.archive).toEqual([])
    expect(empty.skills).toEqual([])
    expect(empty.layoutMoves).toEqual([])
  })
})
