/**
 * M88 example — the Skills v2 spec end to end, without a browser: the
 * compatibility layer loading existing skills unchanged, the validator
 * catching the conformance violations, the asset policy (references
 * lazy, scripts never executed), and the migration planner over a real
 * legacy layout — plus the `skills lint`/`skills migrate` CLI commands
 * it backs.
 *
 * Run: node examples/skills-v2.mts
 */

import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  SKILLS_SPEC_VERSION,
  SKILL_V2_ASSET_POLICY,
  mapLegacySkillFields,
  parseSkillV2,
  planSkillsV2Migration,
  type LegacySkillEntry,
} from '../packages/core/src/skills-v2.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. Existing skills load unchanged ("Existing user skills load
//    unchanged.") — a Claude-style file and a minimal agents-style file.
section('1. the compatibility layer')
const CLAUDE_STYLE = [
  '---',
  'name: claude-style',
  'description: A third-party Claude-style skill that must load without any edit.',
  'allowed-tools: Bash(git diff:*), Read',
  'metadata:',
  '  source: community',
  '---',
  'Use the two-step workflow described below.',
].join('\n')
const claude = parseSkillV2(CLAUDE_STYLE, 'claude-style')
if (!claude.ok) throw new Error(JSON.stringify(claude.violations))
const mapped = mapLegacySkillFields({
  'allowed-tools': 'Bash(git diff:*), Read',
  metadata: 'source: community',
})
console.log(
  'loaded:',
  claude.meta.name,
  '| compat:',
  claude.compat,
  '| body intact:',
  claude.body.includes('two-step')
)
console.log('absorbed legacy fields:', mapped.absorbed.join(', '))

const MINIMAL = [
  '---',
  'name: minimal-skill',
  'description: The minimal agents-style skill.',
  '---',
  'Do the minimal thing.',
].join('\n')
const minimal = parseSkillV2(MINIMAL, 'minimal-skill')
if (!minimal.ok) throw new Error(JSON.stringify(minimal.violations))
console.log(
  'loaded:',
  minimal.meta.name,
  '| compat:',
  minimal.compat,
  '| warnings:',
  minimal.warnings.length
)

// ---------------------------------------------------------------------------
// 2. A full v2 skill: every schema field, validated.
section('2. the v2 schema (spec-version ' + SKILLS_SPEC_VERSION + ')')
const FULL = [
  '---',
  'name: review-skill',
  'description: Reviews code against a rubric with typed inputs.',
  'version: 1.2.0',
  'tags:',
  '  - review',
  'triggers:',
  '  - /review-skill',
  'license: MIT',
  'requires:',
  '  - fs.read',
  'references:',
  '  - references/rubric.md',
  'inputs:',
  '  - id: tone',
  '    kind: choice',
  '    required: true',
  '    options:',
  '      - terse',
  '      - detailed',
  '---',
  'Review the requested code.',
].join('\n')
const full = parseSkillV2(FULL, 'review-skill')
if (!full.ok) throw new Error(JSON.stringify(full.violations))
console.log(
  'compat:',
  full.compat,
  '| inputs:',
  full.meta.inputs?.map((i) => i.id + ':' + i.kind).join(', ')
)
console.log('asset policy: references =', SKILL_V2_ASSET_POLICY.references)
console.log('              scripts    =', SKILL_V2_ASSET_POLICY.scripts)

// ---------------------------------------------------------------------------
// 3. The validator catches the spec violations (the `skills lint` CLI
//    runs exactly this over a directory).
section('3. the validator')
const BAD = [
  '---',
  'name: Bad Name',
  'description: fine',
  'vendor: private-data',
  'references:',
  '  - ../escape.md',
  '---',
  'body',
].join('\n')
const bad = parseSkillV2(BAD, 'bad')
if (!bad.ok) {
  for (const v of bad.violations) console.log('  ' + v.code + ' [' + v.field + ']: ' + v.reason)
}

// ---------------------------------------------------------------------------
// 4. The migration planner over a legacy layout ("Migration tool for old
//    layouts.") — the CLI applies the moves with --apply after a dry-run.
section('4. the migration plan')
const root = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-example-skills-'))
fsSync.writeFileSync(
  path.join(root, 'review.md'),
  '---\nname: review\ndescription: old flat skill.\n---\nbody'
)
fsSync.mkdirSync(path.join(root, 'old-pack'))
fsSync.writeFileSync(
  path.join(root, 'old-pack', 'old-pack.md'),
  '---\nname: old-pack\ndescription: old dir skill.\n---\nbody'
)
fsSync.writeFileSync(path.join(root, 'old-pack', 'notes.txt'), 'side notes')
fsSync.writeFileSync(path.join(root, 'old-pack', 'blob.bin'), '\u0000data')

const entries: LegacySkillEntry[] = [
  { path: 'review.md', kind: 'flat-file', name: 'review' },
  {
    path: 'old-pack',
    kind: 'directory',
    name: 'old-pack',
    files: ['old-pack.md', 'notes.txt', 'blob.bin'],
  },
]
const plan = planSkillsV2Migration(entries)
if (!plan.ok) throw new Error(plan.reason)
for (const move of plan.moves) console.log('  would move', move.from, '->', move.to)
for (const skip of plan.skipped) console.log('  skip (already v2)', skip)
for (const r of plan.refused) console.log('  refuse', r.path, ':', r.reason)

// The apply half is `vexel-companion skills migrate <dir> --apply`
// (packages/companion/src/skills-cli.ts) — the dry-run shows this exact
// plan first.
console.log('\nspec doc: docs/skills-v2.md | schema: docs/skills-v2.schema.json')
