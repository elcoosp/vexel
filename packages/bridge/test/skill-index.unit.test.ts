/**
 * M24 (milestones/M24.md) — Skill index and cache: mtime-keyed, lazy
 * references.
 *
 * The first test pins the ROADMAP/M24 acceptance criteria verbatim:
 *   "Warm list of 200 skills < 50 ms and < 200 kB."
 *   "Cold start < 500 ms for 500 skills."
 * and the scope line:
 *   "Index file with per-skill mtime/size/hash; invalidate by stat only."
 *   "List endpoint returns metadata + lengths; content and references
 *    fetched on demand (`/v1/skills/:id`, `/refs/:path`)."
 *   "Concurrency pool (8), abort support."
 *   "File watcher invalidation where available."
 *
 * The expensive parts of the old `listLocalSkills()` (every file re-read,
 * frontmatter re-parse, warning re-scan, enrichment) move behind a
 * persistent index keyed by stat signatures; content rides the wire only
 * when one skill / one reference is fetched on demand.
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  getSkillContent,
  getSkillRef,
  listSkillSummaries,
  mapPool,
  refreshSkillIndex,
  skillIndexPath,
  watchSkillIndex,
  type SkillSummary,
} from '../src/skill-index.ts'

const FRONTMATTER = (name: string, description: string, bodyLines: number): string => {
  return (
    '---\nname: ' +
    name +
    '\ndescription: ' +
    description +
    '\n---\n# ' +
    name +
    '\n' +
    Array.from({ length: bodyLines }, (_, i) => 'Step ' + i + ' of ' + name + '.').join('\n')
  )
}

function refContent(skill: string, ref: string, lines: number): string {
  return (
    '# ' +
    ref +
    ' of ' +
    skill +
    '\n' +
    Array.from({ length: lines }, (_, i) => 'Reference detail line ' + i + '.').join('\n')
  )
}

/** A synthetic skills library: `count` skills, each with SKILL.md + `refs` reference files. */
function makeLibrary(
  skillsDir: string,
  count: number,
  opts: { refs?: number; bodyLines?: number; refLines?: number } = {}
): void {
  const refs = opts.refs ?? 2
  const bodyLines = opts.bodyLines ?? 30
  const refLines = opts.refLines ?? 20
  for (let i = 0; i < count; i++) {
    const id = 'skill-' + String(i).padStart(4, '0')
    const dir = path.join(skillsDir, id)
    fs.mkdirSync(path.join(dir, 'references'), { recursive: true })
    fs.writeFileSync(
      path.join(dir, 'SKILL.md'),
      FRONTMATTER('Skill ' + i, 'Synthetic skill number ' + i, bodyLines)
    )
    for (let r = 0; r < refs; r++) {
      fs.writeFileSync(
        path.join(dir, 'references', 'ref-' + r + '.md'),
        refContent(id, 'ref-' + r, refLines)
      )
    }
    // M23 trust model: without a trusted (reviewed) receipt every skill is
    // quarantined and carries no content — synthetic libraries are born
    // trusted so the content paths are exercisable.
    writeTrustedReceipt(dir, 'acme/' + id, [
      'SKILL.md',
      'references/ref-0.md',
      'references/ref-1.md',
    ])
  }
}

function writeTrustedReceipt(skillDir: string, repo: string, files: string[]): void {
  const receipt = {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo,
    commit: 'a'.repeat(40),
    treeHash: 'b'.repeat(64),
    installedAt: new Date().toISOString(),
    reviewedAt: new Date().toISOString(),
    files,
  }
  fs.writeFileSync(path.join(skillDir, '.vexel-receipt.json'), JSON.stringify(receipt))
}

function payloadBytes(summaries: SkillSummary[]): number {
  return Buffer.byteLength(JSON.stringify({ count: summaries.length, skills: summaries }))
}

describe('M24 — acceptance criteria (milestones/M24.md, ROADMAP §14)', () => {
  it('warm list of 200 skills < 50 ms and < 200 kB, metadata + lengths only', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-warm-'))
    try {
      makeLibrary(skillsDir, 200)
      // Cold call builds the persistent index (not part of the budget).
      const cold = await listSkillSummaries(skillsDir)
      expect(cold).toHaveLength(200)

      const started = performance.now()
      const warm = await listSkillSummaries(skillsDir)
      const warmMs = performance.now() - started

      // "Warm list of 200 skills < 50 ms and < 200 kB."
      expect(warm).toHaveLength(200)
      expect(warmMs).toBeLessThan(50)
      expect(payloadBytes(warm)).toBeLessThan(200 * 1024)

      // "List endpoint returns metadata + lengths" — NO content on the list wire.
      for (const s of warm) {
        expect(s.id).toMatch(/^skill-\d{4}$/)
        expect(typeof s.name).toBe('string')
        expect(typeof s.description).toBe('string')
        expect(typeof s.smartLength).toBe('number')
        expect(typeof s.fullLength).toBe('number')
        expect(s.refCount).toBe(2)
        expect(s.refMeta).toHaveLength(2)
        for (const ref of s.refMeta) {
          expect(typeof ref.relPath).toBe('string')
          expect(typeof ref.length).toBe('number')
          expect('content' in ref).toBe(false)
        }
        expect('smartContent' in s).toBe(false)
        expect('fullContent' in s).toBe(false)
        expect('reviewMainContent' in s).toBe(false)
      }
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })

  it('cold start < 500 ms for 500 skills', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-cold-'))
    try {
      makeLibrary(skillsDir, 500, { bodyLines: 20, refLines: 10 })

      const started = performance.now()
      const skills = await listSkillSummaries(skillsDir)
      const coldMs = performance.now() - started

      // "Cold start < 500 ms for 500 skills."
      expect(skills).toHaveLength(500)
      expect(coldMs).toBeLessThan(500)
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })
})

describe('M24 — index file and stat-only invalidation', () => {
  it('persists a per-skill mtime/size/hash index at a hidden path', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-index-'))
    try {
      makeLibrary(skillsDir, 3)
      await refreshSkillIndex(skillsDir)

      const indexFile = skillIndexPath(skillsDir)
      // Hidden, dot-prefixed: the skills scan never treats it as a skill.
      expect(path.basename(indexFile)).toMatch(/^\./)
      expect(fs.existsSync(indexFile)).toBe(true)

      const raw = JSON.parse(fs.readFileSync(indexFile, 'utf8')) as {
        version: number
        skills: Record<
          string,
          {
            files: { relPath: string; mtimeMs: number; size: number; hash: string }[]
          }
        >
      }
      expect(raw.version).toBe(1)
      const entry = raw.skills['skill-0000']
      expect(entry).toBeDefined()
      const main = entry.files.find((f) => f.relPath === 'SKILL.md')
      expect(main).toBeDefined()
      expect(main?.mtimeMs).toBeGreaterThan(0)
      expect(main?.size).toBeGreaterThan(0)
      expect(main?.hash).toMatch(/^[0-9a-f]{64}$/)
      // The stored hash is the real sha256 of the file content.
      const actual = crypto
        .createHash('sha256')
        .update(fs.readFileSync(path.join(skillsDir, 'skill-0000', 'SKILL.md')))
        .digest('hex')
      expect(main?.hash).toBe(actual)
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })

  it('invalidates by stat only: edited skills re-read, unchanged skills hit the index', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-stat-'))
    try {
      makeLibrary(skillsDir, 12)
      await refreshSkillIndex(skillsDir)

      // Edit exactly one skill: append a line to its SKILL.md (mtime+size move).
      const edited = path.join(skillsDir, 'skill-0007', 'SKILL.md')
      fs.writeFileSync(edited, FRONTMATTER('Skill 7 (updated)', 'New description', 99))

      const { rebuilt, removed } = await refreshSkillIndex(skillsDir)
      // Only the stat-changed skill is rebuilt; the other 11 are index hits.
      expect(rebuilt).toEqual(['skill-0007'])
      expect(removed).toEqual([])

      const summaries = await listSkillSummaries(skillsDir)
      const updated = summaries.find((s) => s.id === 'skill-0007')
      expect(updated?.name).toBe('Skill 7 (updated)')
      expect(updated?.description).toBe('New description')
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })

  it('reconciles added and removed skills on the warm path', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-addrm-'))
    try {
      makeLibrary(skillsDir, 5)
      await refreshSkillIndex(skillsDir)

      // Add one new skill, remove one old one.
      fs.rmSync(path.join(skillsDir, 'skill-0002'), { recursive: true, force: true })
      makeLibrary(skillsDir, 1)
      fs.renameSync(path.join(skillsDir, 'skill-0000'), path.join(skillsDir, 'skill-9999'))

      const { rebuilt, removed } = await refreshSkillIndex(skillsDir)
      // A rename is observed as remove(old) + rebuild(new) by a
      // stat-keyed index — the M24 reconciliation contract.
      expect(removed.sort()).toEqual(['skill-0000', 'skill-0002'])
      expect(rebuilt).toEqual(['skill-9999'])

      const summaries = await listSkillSummaries(skillsDir)
      const ids = summaries.map((s) => s.id)
      expect(ids).toContain('skill-9999')
      expect(ids).not.toContain('skill-0002')
      // 5 skills at refresh #1, one directory removed, the rename preserved
      // the count: 4 summaries ride the wire.
      expect(summaries).toHaveLength(4)
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })
})

describe('M24 — lazy content: one skill and one reference on demand', () => {
  it('getSkillContent returns the full record (smart/full split + refs) for a trusted skill', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-get-'))
    try {
      makeLibrary(skillsDir, 4)
      await refreshSkillIndex(skillsDir)

      const record = await getSkillContent(skillsDir, 'skill-0001')
      expect(record.ok).toBe(true)
      if (!record.ok) throw new Error('expected ok')
      expect(record.skill.id).toBe('skill-0001')
      expect(record.skill.smartContent).toContain('Skill 1')
      // The smart split carries the reference index footer (BUG-31 contract).
      expect(record.skill.smartContent).toContain('References available for this skill')
      expect(record.skill.fullContent.length).toBeGreaterThan(record.skill.smartContent.length)
      expect(record.skill.refs).toHaveLength(2)
      for (const ref of record.skill.refs) {
        expect(ref.content.length).toBeGreaterThan(0)
      }
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })

  it('getSkillContent withholds content for quarantined skills (M23 semantics preserved)', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-quar-'))
    try {
      makeLibrary(skillsDir, 2)
      // Born-quarantined receipt (M23): reviewedAt null.
      const receipt = {
        receiptVersion: 2,
        installedBy: 'vexel-bridge',
        repo: 'acme/unreviewed',
        commit: 'a'.repeat(40),
        treeHash: 'b'.repeat(64),
        installedAt: new Date().toISOString(),
        reviewedAt: null,
        files: ['SKILL.md'],
      }
      fs.writeFileSync(
        path.join(skillsDir, 'skill-0000', '.vexel-receipt.json'),
        JSON.stringify(receipt)
      )
      await refreshSkillIndex(skillsDir)

      const summaries = await listSkillSummaries(skillsDir)
      const q = summaries.find((s) => s.id === 'skill-0000')
      expect(q?.quarantined).toBe(true)

      const record = await getSkillContent(skillsDir, 'skill-0000')
      expect(record.ok).toBe(true)
      if (!record.ok) throw new Error('expected ok')
      expect(record.skill.quarantined).toBe(true)
      expect(record.skill.smartContent).toBe('')
      expect(record.skill.fullContent).toBe('')
      expect(record.skill.refs).toEqual([])
      // The reviewer still gets the verbatim main file (M23).
      expect(record.skill.reviewMainContent?.length ?? 0).toBeGreaterThan(0)
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })

  it('getSkillRef returns one reference; traversal and unknown paths are rejected', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-ref-'))
    try {
      makeLibrary(skillsDir, 3)
      await refreshSkillIndex(skillsDir)

      const hit = await getSkillRef(skillsDir, 'skill-0001', 'references/ref-0.md')
      expect(hit.ok).toBe(true)
      if (!hit.ok) throw new Error('expected ok')
      expect(hit.ref.relPath).toBe('references/ref-0.md')
      expect(hit.ref.content).toContain('Reference detail line')

      // Lexical traversal against the skill dir → E_PATH.
      const escape = await getSkillRef(skillsDir, 'skill-0001', '../../other/SKILL.md')
      expect(escape.ok).toBe(false)
      if (escape.ok) throw new Error('expected rejection')
      expect(escape.code).toBe('E_PATH')

      // Unknown id → E_NOT_FOUND.
      const missing = await getSkillRef(skillsDir, 'skill-nope', 'references/ref-0.md')
      expect(missing.ok).toBe(false)
      if (missing.ok) throw new Error('expected rejection')
      expect(missing.code).toBe('E_NOT_FOUND')

      // Known id, unknown ref path → E_NOT_FOUND (not a read of SKILL.md).
      const absent = await getSkillRef(skillsDir, 'skill-0001', 'SKILL.md')
      expect(absent.ok).toBe(false)
      if (absent.ok) throw new Error('expected rejection')
      expect(absent.code).toBe('E_NOT_FOUND')
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })
})

describe('M24 — concurrency pool (8) and abort support', () => {
  it('mapPool never runs more than `limit` tasks at once and preserves results', async () => {
    let running = 0
    let peak = 0
    const results = await mapPool(
      Array.from({ length: 50 }, (_, i) => i),
      8,
      async (n) => {
        running++
        peak = Math.max(peak, running)
        await new Promise((resolve) => setTimeout(resolve, 5))
        running--
        return n * 2
      }
    )
    expect(peak).toBeLessThanOrEqual(8)
    expect(results).toEqual(Array.from({ length: 50 }, (_, i) => i * 2))
  })

  it('mapPool stops scheduling new tasks once the signal aborts', async () => {
    const controller = new AbortController()
    let started = 0
    const promise = mapPool(
      Array.from({ length: 40 }, (_, i) => i),
      2,
      async (n) => {
        started++
        if (n === 3) controller.abort()
        await new Promise((resolve) => setTimeout(resolve, 2))
        return n
      },
      { signal: controller.signal }
    )
    await expect(promise).rejects.toThrow()
    expect(started).toBeLessThan(40)
  })
})

describe('M24 — file watcher invalidation (where available)', () => {
  it('watchSkillIndex fires on skill-dir mutations; close() stops it', async () => {
    const skillsDir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m24-watch-'))
    try {
      makeLibrary(skillsDir, 2)
      const watcher = watchSkillIndex(skillsDir, () => {})
      if (watcher === null) {
        // "where available": platforms without fs.watch skip this assertion.
        return
      }
      let fired = 0
      const watcher2 = watchSkillIndex(skillsDir, () => {
        fired++
      })
      expect(watcher2).not.toBeNull()
      fs.writeFileSync(
        path.join(skillsDir, 'skill-0000', 'SKILL.md'),
        FRONTMATTER('touched', 'd', 2)
      )
      await new Promise((resolve) => setTimeout(resolve, 250))
      watcher2?.close()
      watcher.close()
      expect(fired).toBeGreaterThan(0)
    } finally {
      fs.rmSync(skillsDir, { recursive: true, force: true })
    }
  })
})
