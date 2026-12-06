/**
 * M23 (milestones/M23.md) — the native skill installer (tarball seam).
 *
 * Acceptance criteria pinned (quoted from the milestone):
 * - "Native fetcher (GitHub tarball API, no shell) with commit SHA pinning,
 *    size/file-count caps, extension allowlist, no symlinks, no executables."
 * - "Fail rather than substitute when the requested skill is missing."
 * - "Name collisions across repos keep correct provenance."
 * Test plan: "Security: tarball with symlink/zip-slip/oversize."
 *
 * The installer used to shell out to `npx -y skills@…` (SEC-09/BUG-16) —
 * this suite pins its replacement: a fetch-seamed GitHub tarball downloader
 * whose extraction never escapes the skill directory and whose receipts are
 * always born quarantined.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { gzipSync } from 'node:zlib'
import { describe, expect, it } from 'vitest'
import {
  installRemoteSkill,
  reviewRemoteSkill,
  checkSkillUpdate,
  updateRemoteSkill,
  computeTreeHash,
  readReceipt,
  type InstallerDeps,
} from '../src/skill-installer.ts'
import { parseTarEntries } from '../src/tarball.ts'

// ---------------------------------------------------------------------------
// Fixture helpers: build real gzip tarballs in-memory (ustar format).
// ---------------------------------------------------------------------------

function tarHeader(
  name: string,
  size: number,
  opts: { type?: string; mode?: number } = {}
): Uint8Array {
  const block = new Uint8Array(512)
  const enc = new TextEncoder()
  const write = (offset: number, text: string): void => block.set(enc.encode(text), offset)
  const octal = (value: number, len: number): string =>
    value.toString(8).padStart(len - 1, '0') + '\0'
  const type = opts.type ?? '0'
  const mode = opts.mode ?? 0o644
  // ustar: name(100) mode(8) uid(8) gid(8) size(12) mtime(12) chksum(8) type(1) …
  write(0, name.slice(0, 100))
  write(100, octal(mode, 8))
  write(108, octal(0, 8))
  write(116, octal(0, 8))
  write(124, octal(size, 12))
  write(136, octal(0, 12))
  write(148, '        ') // checksum placeholder (spaces)
  block[156] = type.charCodeAt(0)
  write(257, 'ustar\0')
  write(263, '00')
  // GNU long-name type 'L' stores the real name in the body — header name is a placeholder.
  let checksum = 0
  for (const byte of block) checksum += byte
  write(148, octal(checksum, 7) + ' ')
  return block
}

function tarFile(name: string, content: string, opts: { mode?: number } = {}): Uint8Array[] {
  const data = new TextEncoder().encode(content)
  const blocks = [tarHeader(name, data.length, opts), data]
  const pad = (512 - (data.length % 512)) % 512
  if (pad > 0) blocks.push(new Uint8Array(pad))
  return blocks
}

function concat(chunks: Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let cursor = 0
  for (const chunk of chunks) {
    out.set(chunk, cursor)
    cursor += chunk.length
  }
  return out
}

function tarGz(entries: Uint8Array[]): Uint8Array {
  return new Uint8Array(gzipSync(concat(entries)))
}

const ROOT_PREFIX = 'owner-repo-' + 'a'.repeat(12) + '/'

function skillTarball(
  name: string,
  files: Record<string, string>,
  opts: { mode?: number } = {}
): Uint8Array {
  const chunks: Uint8Array[] = []
  for (const [rel, content] of Object.entries(files)) {
    chunks.push(...tarFile(ROOT_PREFIX + 'skills/' + name + '/' + rel, content, opts))
  }
  chunks.push(new Uint8Array(1024)) // two zero blocks terminate the archive
  return tarGz(chunks)
}

// ---------------------------------------------------------------------------
// Fetch seam: resolvePinnedCommit + tarball download.
// ---------------------------------------------------------------------------

function depsWith(
  tarball: Uint8Array,
  commit = 'a'.repeat(40),
  installedRoot?: string
): InstallerDeps {
  const calls: string[] = []
  const fetchImpl: typeof fetch = (async (input: unknown) => {
    const url = String(input)
    calls.push(url)
    if (url.includes('/commits/')) {
      return new Response(JSON.stringify({ sha: commit }), { status: 200 })
    }
    return new Response(new Uint8Array(tarball), { status: 200 })
  }) as typeof fetch
  return {
    fetchImpl,
    skillsRoot: installedRoot,
    now: () => new Date('2027-04-01T10:00:00.000Z'),
  }
}

function tempRoot(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-skill-installer-'))
}

const SKILL_FILES = {
  'SKILL.md': '---\nname: tidy\ndescription: Tidy the workspace\n---\n\nBe tidy.\n',
  'references/rubric.md': '# Rubric\n\nCheck naming.\n',
}

describe('M23 — parseTarEntries (tarball seam security)', () => {
  it('lists plain file entries with their contents', () => {
    const tarball = skillTarball('tidy', SKILL_FILES)
    const entries = parseTarEntries(tarball, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })
    expect(entries.map((e) => e.path.replace(ROOT_PREFIX, ''))).toEqual([
      'skills/tidy/SKILL.md',
      'skills/tidy/references/rubric.md',
    ])
  })

  it('rejects symlink entries (no symlinks)', () => {
    const tarball = tarGz([
      ...tarFile(ROOT_PREFIX + 'SKILL.md', 'ok'),
      tarHeader(ROOT_PREFIX + 'skills/tidy/link.md', 0, { type: '2' }), // typeflag '2' = symlink
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(tarball, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })).toThrow(
      /symlink/i
    )
  })

  it('rejects traversal paths (zip-slip)', () => {
    const tarball = tarGz([
      ...tarFile(ROOT_PREFIX + 'skills/tidy/../../../evil.md', 'gotcha'),
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(tarball, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })).toThrow(
      /traversal|escape/i
    )
  })

  it('rejects absolute paths', () => {
    const tarball = tarGz([...tarFile('/etc/passwd', 'x'), new Uint8Array(1024)])
    expect(() => parseTarEntries(tarball, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })).toThrow(
      /absolute/i
    )
  })

  it('rejects oversized payloads (size cap) and too many files (file-count cap)', () => {
    const big = tarGz([
      ...tarFile(ROOT_PREFIX + 'skills/tidy/SKILL.md', 'x'.repeat(4096)),
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(big, { maxTotalBytes: 2048, maxFiles: 100 })).toThrow(/size/i)
    const many = tarGz([
      ...Array.from({ length: 5 }, (_, i) =>
        tarFile(ROOT_PREFIX + 'skills/tidy/f' + i + '.md', 'x')
      ).flat(),
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(many, { maxTotalBytes: 1024 * 1024, maxFiles: 3 })).toThrow(
      /file count/i
    )
  })

  it('rejects executable files and disallowed extensions (extension allowlist)', () => {
    const exec = tarGz([
      ...tarFile(ROOT_PREFIX + 'skills/tidy/SKILL.md', 'x', { mode: 0o755 }),
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(exec, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })).toThrow(
      /executable/i
    )
    const script = tarGz([
      ...tarFile(ROOT_PREFIX + 'skills/tidy/run.sh', 'x'),
      new Uint8Array(1024),
    ])
    expect(() => parseTarEntries(script, { maxTotalBytes: 1024 * 1024, maxFiles: 100 })).toThrow(
      /extension/i
    )
  })
})

describe('M23 — installRemoteSkill', () => {
  it('installs pinned files with a born-quarantined v2 receipt (explicit review required)', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      const result = await installRemoteSkill('owner/repo', 'tidy', deps)
      expect(result.ok).toBe(true)
      expect(result.review.quarantined).toBe(true)
      expect(result.review.commit).toBe('a'.repeat(40))
      expect(result.review.warnings).toEqual([])

      const dir = path.join(root, 'tidy')
      expect(fs.existsSync(path.join(dir, 'SKILL.md'))).toBe(true)
      const receipt = readReceipt(dir)
      expect(receipt).not.toBeNull()
      expect(receipt).toMatchObject({
        receiptVersion: 2,
        repo: 'owner/repo',
        commit: 'a'.repeat(40),
        reviewedAt: null,
      })
      expect(receipt!.treeHash).toBe(
        computeTreeHash(Object.entries(SKILL_FILES).map(([p, c]) => ({ path: p, content: c })))
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('fails rather than substitutes when the requested skill is missing (BUG-16)', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('other-skill', SKILL_FILES), 'a'.repeat(40), root)
      await expect(installRemoteSkill('owner/repo', 'tidy', deps)).rejects.toThrow(/not found/i)
      expect(fs.readdirSync(root)).toEqual([]) // nothing was written
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('lists the available skills when the requested one is absent', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      await expect(installRemoteSkill('owner/repo', 'nonexistent', deps)).rejects.toThrow(/tidy/)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('rejects invalid repo identifiers up front', async () => {
    await expect(
      installRemoteSkill('../escape', undefined, depsWith(new Uint8Array()))
    ).rejects.toThrow(/Invalid repository/)
  })
})

describe('M23 — reviewRemoteSkill (explicit trust verdict)', () => {
  it('trust sets reviewedAt; the receipt then clears quarantine', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      await installRemoteSkill('owner/repo', 'tidy', deps)
      const dir = path.join(root, 'tidy')
      const reviewed = await reviewRemoteSkill('tidy', { dir, decision: 'trust', deps })
      expect(reviewed.ok).toBe(true)
      const receipt = readReceipt(dir)
      expect(receipt!.reviewedAt).toBe('2027-04-01T10:00:00.000Z')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('reject trashes the skill (undoable removal, no silent delete)', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      await installRemoteSkill('owner/repo', 'tidy', deps)
      const dir = path.join(root, 'tidy')
      const rejected = await reviewRemoteSkill('tidy', { dir, decision: 'reject', deps })
      expect(rejected.ok).toBe(true)
      expect(fs.existsSync(path.join(root, 'tidy'))).toBe(false)
      expect(fs.readdirSync(path.join(root, '.vexel-trash')).length).toBe(1)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M23 — checkSkillUpdate / updateRemoteSkill (diff, never auto)', () => {
  it('shows a diff between pinned and latest and does not touch the files', async () => {
    const root = tempRoot()
    try {
      const oldCommit = 'a'.repeat(40)
      const newCommit = 'b'.repeat(40)
      const oldDeps = depsWith(skillTarball('tidy', SKILL_FILES), oldCommit, root)
      await installRemoteSkill('owner/repo', 'tidy', oldDeps)
      const dir = path.join(root, 'tidy')

      const newDeps = depsWith(
        skillTarball('tidy', {
          ...SKILL_FILES,
          'SKILL.md': SKILL_FILES['SKILL.md']!.replace('Be tidy.', 'Be VERY tidy.'),
        }),
        newCommit,
        root
      )
      const check = await checkSkillUpdate('tidy', { dir, deps: newDeps })
      expect(check).toMatchObject({
        ok: true,
        upToDate: false,
        installedCommit: oldCommit,
        latestCommit: newCommit,
      })
      expect(check.diff).toContain('VERY tidy')
      expect(check.diff).toMatch(/^---/m) // unified diff shape
      // "show diff between pinned and latest" — the files must NOT move.
      expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toContain('Be tidy.')

      const updated = await updateRemoteSkill('tidy', { dir, deps: newDeps })
      expect(updated.ok).toBe(true)
      expect(updated.review.commit).toBe(newCommit)
      expect(updated.review.quarantined).toBe(true) // re-quarantined for re-review
      expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toContain('VERY tidy')
      expect(readReceipt(dir)!.reviewedAt).toBeNull()
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('reports upToDate when the pinned commit is still the latest', async () => {
    const root = tempRoot()
    try {
      const deps = depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      await installRemoteSkill('owner/repo', 'tidy', deps)
      const dir = path.join(root, 'tidy')
      const check = await checkSkillUpdate('tidy', { dir, deps })
      expect(check).toMatchObject({ ok: true, upToDate: true })
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M23 — name collisions across repos keep correct provenance', () => {
  it('reinstalling the same name from another repo rewrites the receipt repo', async () => {
    const root = tempRoot()
    try {
      await installRemoteSkill(
        'owner/one',
        'tidy',
        depsWith(skillTarball('tidy', SKILL_FILES), 'a'.repeat(40), root)
      )
      await installRemoteSkill(
        'owner/two',
        'tidy',
        depsWith(skillTarball('tidy', SKILL_FILES), 'b'.repeat(40), root)
      )
      const receipt = readReceipt(path.join(root, 'tidy'))
      expect(receipt!.repo).toBe('owner/two')
      expect(receipt!.commit).toBe('b'.repeat(40))
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('two skills with the same name in one repo are rejected as ambiguous (no substitution)', async () => {
    const root = tempRoot()
    try {
      const tarball = tarGz([
        ...tarFile(ROOT_PREFIX + 'skills/tidy/SKILL.md', SKILL_FILES['SKILL.md']!),
        ...tarFile(ROOT_PREFIX + '.claude/skills/tidy/SKILL.md', SKILL_FILES['SKILL.md']!),
        new Uint8Array(1024),
      ])
      await expect(
        installRemoteSkill('owner/repo', 'tidy', depsWith(tarball, 'a'.repeat(40), root))
      ).rejects.toThrow(/ambiguous/i)
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})

describe('M23 — no npx execution remains (acceptance criterion)', () => {
  it('the bridge source tree contains no npx invocation', async () => {
    const { readdirSync, readFileSync, existsSync } = await import('node:fs')
    const srcDir = new URL('../src/', import.meta.url).pathname
    // The old execution seams (execNpx / resolveNpxCommand / a spawned `npx`
    // binary) must be gone entirely; prose that mentions the history is fine.
    const execution = /execNpx|resolveNpxCommand|(execFile|spawn)\(\s*['"]npx['"]/
    const offenders: string[] = []
    for (const entry of readdirSync(srcDir)) {
      if (!entry.endsWith('.ts')) continue
      const text = readFileSync(path.join(srcDir, entry), 'utf8')
      if (execution.test(text)) offenders.push(entry)
    }
    expect(existsSync(path.join(srcDir, 'spawn.ts'))).toBe(false)
    expect(offenders).toEqual([])
  })
})
