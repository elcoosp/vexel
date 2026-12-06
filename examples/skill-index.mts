/**
 * M24 example — the skill index and cache (mtime-keyed, lazy references).
 *
 * Walks the seam M24 adds, dependency-free: a synthetic library is indexed
 * into a persistent mtime/size/hash file, the warm list revalidates by
 * stat only and carries metadata + lengths (never content), an edit
 * re-reads just the touched skill, and one skill / one reference are
 * fetched on demand. Quarantined skills keep the M23 semantics on every
 * path (searchable, not injectable).
 *
 * Run: node examples/skill-index.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  getSkillContent,
  getSkillRef,
  listSkillSummaries,
  refreshSkillIndex,
  skillIndexPath,
} from '../packages/bridge/src/skill-index.ts'

// 1. A synthetic managed library (trusted receipts — without one, M23's
//    fail-closed verdict quarantines every skill and withholds content).
const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-example-'))
for (const id of ['review-checklist', 'commit-craft']) {
  const dir = path.join(skillsDir, id)
  fs.mkdirSync(path.join(dir, 'references'), { recursive: true })
  fs.writeFileSync(
    path.join(dir, 'SKILL.md'),
    '---\nname: ' +
      id +
      '\ndescription: The ' +
      id +
      ' skill\n---\n# ' +
      id +
      '\nBody of ' +
      id +
      '.'
  )
  fs.writeFileSync(path.join(dir, 'references', 'rubric.md'), 'Rubric lines for ' + id + '.')
  const receipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo: 'acme/' + id,
    commit: 'a'.repeat(40),
    treeHash: 'b'.repeat(64),
    installedAt: new Date().toISOString(),
    reviewedAt: new Date().toISOString(),
    files: ['SKILL.md', 'references/rubric.md'],
  }
  fs.writeFileSync(path.join(dir, '.vexel-receipt.json'), JSON.stringify(receipt))
}

// 2. Cold refresh builds the persistent index (per-skill mtime/size/hash).
const cold = await refreshSkillIndex(skillsDir)
console.log('cold rebuild:', cold.rebuilt, '→ persisted:', cold.persisted)
const index = JSON.parse(fs.readFileSync(skillIndexPath(skillsDir), 'utf8')) as {
  skills: Record<
    string,
    { files: { relPath: string; mtimeMs: number; size: number; hash: string }[] }
  >
}
console.log(
  'index files for review-checklist:',
  index.skills['review-checklist']?.files.map((f) => f.relPath)
)

// 3. The warm list: stat-only revalidation, metadata + lengths only.
const started = performance.now()
const summaries = await listSkillSummaries(skillsDir)
const warmMs = performance.now() - started
console.log(
  'warm list:',
  summaries.map((s) => s.id),
  'in',
  warmMs.toFixed(2),
  'ms'
)
console.log('list payload keys:', Object.keys(summaries[0] ?? {}).join(', '))

// 4. Stat-only invalidation: editing one skill re-reads exactly that one.
fs.writeFileSync(
  path.join(skillsDir, 'commit-craft', 'SKILL.md'),
  '---\nname: commit-craft v2\ndescription: updated\n---\nnew body'
)
const after = await refreshSkillIndex(skillsDir)
console.log('after edit — rebuilt:', after.rebuilt, '(unchanged skills were index hits)')

// 5. Content and references are fetched on demand, one skill at a time.
const record = await getSkillContent(skillsDir, 'commit-craft')
if (record.ok) {
  console.log('skills.get name:', record.skill.name, '| smart length:', record.skill.smartLength)
}
const ref = await getSkillRef(skillsDir, 'review-checklist', 'references/rubric.md')
console.log('skills.ref ok:', ref.ok, ref.ok ? ref.ref.relPath : ref.code)
const escape = await getSkillRef(skillsDir, 'review-checklist', '../../outside.md')
console.log('traversal rejected:', !escape.ok && escape.code === 'E_PATH')

fs.rmSync(skillsDir, { recursive: true, force: true })
