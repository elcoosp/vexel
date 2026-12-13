/**
 * M88 — the `skills` CLI commands over real fixture directories: `lint`
 * validates every skill-directory SKILL.md through the same core tables
 * the conformance fixtures pin (exit 0 only when everything is valid),
 * and `migrate` plans the v2 layout moves with a DRY-RUN default
 * (--apply renames).
 *
 * milestones/M88.md scope, quoted verbatim:
 *   - "Validator CLI `vexel skills lint`."
 *   - "Migration tool for old layouts."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Validator catches all spec violations in the fixture set." — the
 *     CLI reports every violation fixture, names its code, and exits 1.
 *   - "Existing user skills load unchanged." — lint answers ok for the
 *     valid and Claude-style fixtures with compat provenance.
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  listLegacySkillEntries,
  runSkillsCommand,
  runSkillsLint,
  runSkillsMigrate,
} from '../src/skills-cli.ts'

const FIXTURES = path.join(import.meta.dirname, '..', '..', 'core', 'test', 'fixtures', 'skills-v2')

function workspace(): string {
  return fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-skills-cli-'))
}

describe('skills lint (M88: "Validator CLI")', () => {
  it('passes the valid and Claude-style fixtures and reports compat provenance', () => {
    const lines: string[] = []
    const report = runSkillsLint(FIXTURES, (l) => lines.push(l))
    const valid = report.findings.filter((f) => f.violations.length === 0)
    expect(valid.map((f) => f.skill)).toEqual(
      expect.arrayContaining(['claude-style', 'valid-full', 'valid-minimal'])
    )
    expect(report.findings.find((f) => f.skill === 'claude-style')?.compat).toBe(true)
    expect(report.findings.find((f) => f.skill === 'valid-full')?.compat).toBe(false)
    // The violation fixtures live one level deeper (violations/<dir>),
    // so the fixtures root as a whole is valid — the CLI exit mirrors it.
    expect(report.ok).toBe(true)
    expect(lines.some((l) => l.includes('all valid'))).toBe(true)
  })

  it('catches every violation fixture with its advertised code (exit 1)', () => {
    const violationsDir = path.join(FIXTURES, 'violations')
    const report = runSkillsLint(violationsDir, () => {})
    expect(report.ok).toBe(false)
    const caught = report.findings.flatMap((f) => f.violations.map((v) => v.code))
    expect(caught).toContain('BAD_NAME')
    expect(caught).toContain('UNKNOWN_FIELD')
    expect(caught).toContain('BAD_REFERENCE')
    expect(runSkillsCommand(['lint', violationsDir], () => {})).toBe(1)
  })

  it('names usage and exits 1 without a directory', () => {
    const lines: string[] = []
    expect(runSkillsCommand(['lint'], (l) => lines.push(l))).toBe(1)
    expect(lines[0]).toContain('usage: skills lint')
  })
})

describe('skills migrate (M88: "Migration tool for old layouts")', () => {
  it('dry-run plans the moves without touching the filesystem', () => {
    const root = workspace()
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
    const before = fsSync.readdirSync(root).sort()

    const lines: string[] = []
    const result = runSkillsMigrate(root, false, (l) => lines.push(l))
    expect(result.applied).toBe(false)
    expect(lines.some((l) => l.startsWith('would move review.md -> skills/review/SKILL.md'))).toBe(
      true
    )
    expect(lines.some((l) => l.includes('refuse old-pack/blob.bin'))).toBe(false)
    // The tree is untouched.
    expect(fsSync.readdirSync(root).sort()).toEqual(before)
    expect(fsSync.existsSync(path.join(root, 'skills', 'review', 'SKILL.md'))).toBe(false)
  })

  it('--apply renames exactly the planned moves (refusals never block)', () => {
    const root = workspace()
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
    const lines: string[] = []
    const result = runSkillsMigrate(root, true, (l) => lines.push(l))
    expect(result.applied).toBe(true)
    expect(result.moved).toBe(3)
    expect(result.refused).toBe(1)
    expect(fsSync.readFileSync(path.join(root, 'skills', 'review', 'SKILL.md'), 'utf8')).toContain(
      'old flat skill'
    )
    expect(fsSync.existsSync(path.join(root, 'review.md'))).toBe(false)
    expect(
      fsSync.readFileSync(path.join(root, 'skills', 'old-pack', 'SKILL.md'), 'utf8')
    ).toContain('old dir skill')
    expect(
      fsSync.readFileSync(path.join(root, 'skills', 'old-pack', 'references', 'notes.txt'), 'utf8')
    ).toContain('side notes')
    // The binary is refused, still in place.
    expect(fsSync.existsSync(path.join(root, 'old-pack', 'blob.bin'))).toBe(true)
    expect(lines.some((l) => l.startsWith('refuse old-pack/blob.bin'))).toBe(true)
  })

  it('is idempotent: an already-v2 layout lists as skipped and moves nothing', () => {
    const root = workspace()
    fsSync.mkdirSync(path.join(root, 'skills', 'review'), { recursive: true })
    fsSync.writeFileSync(
      path.join(root, 'skills', 'review', 'SKILL.md'),
      '---\nname: review\ndescription: v2.\n---\nbody'
    )
    const entries = listLegacySkillEntries(root)
    expect(entries).toEqual([{ path: 'skills/review', kind: 'already-v2', name: 'review' }])
    const result = runSkillsMigrate(root, true, () => {})
    expect(result.applied).toBe(false)
    expect(result.skipped).toBe(1)
    expect(result.moved).toBe(0)
  })
})

// ---------------------------------------------------------------------------
// M89 (milestones/M89.md): "Save to workspace `.vexel/skills` or user dir
// via companion." The save rides the SAME core gate the editor surface
// uses — "Invalid skills cannot be saved without override."
// ---------------------------------------------------------------------------
describe('skills save (M89: "Save to workspace .vexel/skills or user dir via companion")', () => {
  const VALID = '---\nname: saved-skill\ndescription: Saved through the companion.\n---\nbody'

  it('writes a valid skill into skills/<name>/SKILL.md', () => {
    const root = workspace()
    const src = path.join(root, 'draft.md')
    fsSync.writeFileSync(src, VALID)
    const lines: string[] = []
    const exit = runSkillsCommand(['save', root, src], (l) => lines.push(l))
    expect(exit).toBe(0)
    const written = path.join(root, 'skills', 'saved-skill', 'SKILL.md')
    expect(fsSync.readFileSync(written, 'utf8')).toBe(VALID)
    expect(lines.some((l) => l.includes('saved skills/saved-skill/SKILL.md'))).toBe(true)
  })

  it('refuses an invalid skill without --force, writing nothing', () => {
    const root = workspace()
    const src = path.join(root, 'draft.md')
    fsSync.writeFileSync(src, '---\nname: saved-skill\ndescription: \n---\nbody')
    const lines: string[] = []
    const exit = runSkillsCommand(['save', root, src], (l) => lines.push(l))
    expect(exit).toBe(1)
    expect(fsSync.existsSync(path.join(root, 'skills'))).toBe(false)
    expect(lines.some((l) => l.includes('MISSING_DESCRIPTION'))).toBe(true)
    expect(lines.some((l) => l.includes('--force'))).toBe(true)
  })

  it('--force overrides spec violations but never a bad name (path safety)', () => {
    const root = workspace()
    const src = path.join(root, 'draft.md')
    fsSync.writeFileSync(src, '---\nname: ../escape\ndescription: Escape attempt.\n---\nbody')
    const lines: string[] = []
    expect(runSkillsCommand(['save', root, src, '--force'], (l) => lines.push(l))).toBe(1)
    expect(lines.some((l) => l.startsWith('refuse'))).toBe(true)
    expect(fsSync.existsSync(path.join(root, 'skills'))).toBe(false)
  })

  it('refuses a missing or unreadable draft file', () => {
    const root = workspace()
    const lines: string[] = []
    expect(runSkillsCommand(['save', root, path.join(root, 'nope.md')], (l) => lines.push(l))).toBe(
      1
    )
    expect(lines[0]).toContain('cannot read')
  })
})
