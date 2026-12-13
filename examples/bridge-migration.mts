/**
 * M104 example — the bridge→companion migration.
 *
 * Walks the seam M104 adds, dependency-free: the deprecation timeline the
 * bridge now announces on every response (Deprecation/Sunset/Link), the
 * pure migration planner over a fixture bridge-era tree (shared workspaces
 * registry verified, credentials archived, skills decided against the M88
 * v2 layout, nothing auto-trusted), the reversible apply, and the rollback
 * drill — "Rollback drill passes."
 *
 * Run: node examples/bridge-migration.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

import {
  BRIDGE_DEPRECATION,
  deprecationHeaders,
  deprecationWarningLine,
} from '../packages/bridge/src/v2/deprecation.ts'
import {
  applyBridgeMigration,
  planBridgeMigration,
  rollbackBridgeMigration,
  type BridgeMigrationFs,
} from '../packages/companion/src/bridge-migration.ts'

// 1. The deprecation timeline — one source for headers, banner and docs.
console.log(
  'announced in',
  BRIDGE_DEPRECATION.announcedIn,
  '(ROADMAP',
  BRIDGE_DEPRECATION.citation + ')'
)
console.log('sunset     ', BRIDGE_DEPRECATION.sunsetDate, '(' + BRIDGE_DEPRECATION.sunsetIn + ')')
console.log('headers    ', JSON.stringify(deprecationHeaders()))
console.log('banner     ', deprecationWarningLine())

// 2. A fixture bridge-era tree on the real filesystem.
const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m104-example-'))
try {
  fs.mkdirSync(path.join(root, 'config/vexel'), { recursive: true })
  fs.mkdirSync(path.join(root, 'state/vexel'), { recursive: true })
  fs.mkdirSync(path.join(root, 'companion'), { recursive: true })
  fs.mkdirSync(path.join(root, 'skills/demo-skill'), { recursive: true })
  fs.writeFileSync(
    path.join(root, 'config/vexel/workspaces.json'),
    JSON.stringify([{ id: 'default', name: 'project', path: '/home/vexel/project' }])
  )
  fs.writeFileSync(
    path.join(root, 'state/vexel/bridge.json'),
    JSON.stringify({ version: 1, secret: 's'.repeat(40), createdAt: '2029-01-01T00:00:00.000Z' })
  )
  fs.writeFileSync(
    path.join(root, 'state/vexel/bridge-auth.json'),
    JSON.stringify({ version: 1, keys: [] })
  )
  fs.writeFileSync(
    path.join(root, 'skills/demo-skill/SKILL.md'),
    [
      '---',
      'name: demo-skill',
      'description: Example skill.',
      'version: 1.0.0',
      '---',
      '',
      'Body.',
    ].join('\n')
  )
  fs.writeFileSync(
    path.join(root, 'skills/old-skill.md'),
    [
      '---',
      'name: old-skill',
      'description: Legacy flat skill.',
      'version: 1.0.0',
      '---',
      '',
      'Body.',
      '',
    ].join('\n')
  )

  const fsPorts: BridgeMigrationFs = {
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

  // 3. The plan — dry-run by default (the CLI's default, too).
  const plan = planBridgeMigration({
    configDir: '/config/vexel',
    stateDir: '/state/vexel',
    skillsDir: '/skills',
    companionStateDir: '/companion',
    fs: fsPorts,
  })
  console.log(
    '\nplan: workspaces',
    plan.workspaces.count,
    '(trust =',
    plan.workspaces.trustDecision + ')'
  )
  for (const a of plan.archive) console.log('  archive:', a.from, '→', a.to)
  for (const s of plan.skills) console.log('  skill:  ', s.name, '→', s.decision)
  for (const m of plan.layoutMoves) console.log('  layout: ', m.from, '→', m.to)

  // 4. The reversible apply, then the rollback drill.
  const beforeBridge = fs.readFileSync(path.join(root, 'state/vexel/bridge.json'), 'utf8')
  const applied = applyBridgeMigration(plan, fsPorts)
  console.log('\napplied:', applied.ok, '— steps:', applied.steps.length)
  console.log(
    'archive carries the bytes:',
    fs.readFileSync(path.join(root, 'companion/legacy/bridge.json'), 'utf8') === beforeBridge
  )

  const drill = rollbackBridgeMigration(applied, fsPorts)
  console.log('rollback drill:', drill.ok, '— reversed:', drill.reversed)
  console.log(
    'bytes restored:',
    fs.readFileSync(path.join(root, 'state/vexel/bridge.json'), 'utf8') === beforeBridge
  )
} finally {
  fs.rmSync(root, { recursive: true, force: true })
}
