/**
 * M26 (milestones/M26.md) — mutation-killer tests.
 *
 * "Stryker mutation testing on core ... with score threshold ≥ 75% and
 * survivors reviewed." The survivors review produced this suite: every test
 * here kills mutants the original suites let survive, focused on the
 * fail-closed branches the plan cares about — receipt validation (M23),
 * write-plan denials and diff edge cases (M17), the workspace registry
 * parser (M16), and the bridge-auth encoding/pairing primitives (M15).
 * `core/test/property-models.test.ts` (the M26 property models) killed the
 * rest of the previously-surviving policy/diff/redaction mutants.
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import {
  parseSkillReceipt,
  isQuarantined,
  SKILL_RECEIPT_VERSION,
  type SkillReceipt,
} from '../src/skill-trust.ts'
import {
  makeWritePlan,
  validateWritePlan,
  unifiedDiff,
  type WritePlanPolicy,
} from '../src/write-plan.ts'
import {
  parseWorkspaceConfig,
  serializeWorkspaceConfig,
  workspaceIdFromName,
} from '../src/workspace.ts'
import { compileGitignore } from '../src/ignore.ts'
import {
  parseGitStatusZ,
  parseNameStatusZ,
  dirtySummary,
  buildGitDiffDocument,
} from '../src/git-diff.ts'
import { orderPackCandidates, planFolderPack, type PackIo } from '../src/pack.ts'
import { parseFrontmatter } from '../src/frontmatter.ts'
import {
  b64urlEncode,
  b64urlDecode,
  generatePairingCode,
  normalizePairingCode,
  sha256Hex,
  timingSafeEqualBytes,
} from '../src/bridge-auth.ts'

// --- fixtures ---------------------------------------------------------------

const goodReceipt = {
  receiptVersion: SKILL_RECEIPT_VERSION,
  installedBy: 'vexel-bridge',
  repo: 'elcoosp/skill-review-checklist',
  commit: 'a'.repeat(40),
  treeHash: 'b'.repeat(64),
  installedAt: '2027-01-02T03:04:05.000Z',
  reviewedAt: null,
  files: ['SKILL.md'],
} satisfies SkillReceipt

// --- skill-trust: receipt validation branches (M23 fail-closed) -------------

describe('M26 mutation killers — skill-trust receipt validation (M23)', () => {
  it('accepts a fully well-formed v2 receipt and quarantines only unreviewed ones', () => {
    const parsed = parseSkillReceipt(goodReceipt)
    expect(parsed).not.toBeNull()
    expect(isQuarantined(parsed)).toBe(true)
    expect(isQuarantined({ ...goodReceipt, reviewedAt: '2027-01-02T04:00:00.000Z' })).toBe(false)
    expect(isQuarantined(parseSkillReceipt({ ...goodReceipt, reviewedAt: 'not-a-date' }))).toBe(
      true
    )
    expect(isQuarantined(null)).toBe(true)
  })

  it('rejects every malformed shape (fail closed to null → quarantine)', () => {
    expect(parseSkillReceipt(null)).toBeNull()
    expect(parseSkillReceipt(undefined)).toBeNull()
    expect(parseSkillReceipt(42)).toBeNull()
    expect(parseSkillReceipt([goodReceipt])).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, receiptVersion: 1 })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, installedBy: 'someone-else' })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, repo: '../escape' })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, repo: 'ok-name-but-no-slash' })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, commit: 'ZZ'.repeat(20) })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, commit: 'a'.repeat(39) })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, treeHash: 'b'.repeat(63) })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, installedAt: 'nope' })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, reviewedAt: 17 })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, files: 'SKILL.md' })).toBeNull()
    expect(parseSkillReceipt({ ...goodReceipt, files: [42] })).toBeNull()
  })
})

// --- write-plan: denials, big-file trimming, no-newline markers (M17) -------

describe('M26 mutation killers — write-plan verdicts and diff edges (M17)', () => {
  it('denies content over the max_file_size cap with the byte count', () => {
    const plan = makeWritePlan('src/big.ts', 'x'.repeat(100), null)
    const policy: WritePlanPolicy = { maxFileBytes: 10 }
    const result = validateWritePlan(plan, policy)
    expect(result.verdict).toBe('deny')
    expect(result.reasons.join(' ')).toContain('bytes')
    expect(result.reasons.join(' ')).toContain('max_file_size')
  })

  it('readonly policy denies every write', () => {
    const result = validateWritePlan(makeWritePlan('src/x.ts', 'body', null), { readonly: true })
    expect(result.verdict).toBe('deny')
  })

  it('trims >2000-line inputs so the hunk stays local and correct', () => {
    const before = Array.from({ length: 2100 }, (_, i) => 'b' + i).join('\n')
    const afterLines = Array.from({ length: 2100 }, (_, i) => (i === 1049 ? 'CHANGED' : 'b' + i))
    const after = afterLines.join('\n')
    const diff = unifiedDiff(before, after)
    expect(diff).toContain('-b1049')
    expect(diff).toContain('+CHANGED')
    expect(diff).toMatch(/@@ -10[345][0-9],/)
    expect(diff.split('\n').length).toBeLessThan(30)
  })

  it('a fully replaced giant file falls back to whole-file delete/insert', () => {
    const before = Array.from({ length: 2200 }, (_, i) => 'old' + i).join('\n')
    const after = Array.from({ length: 2200 }, (_, i) => 'new' + i).join('\n')
    const diff = unifiedDiff(before, after)
    expect(diff).toContain('-old0')
    expect(diff).toContain('+new2199')
  })

  it('emits no-newline markers when the file lacks a trailing newline', () => {
    const diff = unifiedDiff('a\nb', 'a\nc')
    expect(diff).toContain('\\ No newline at end of file')
    expect(diff).toContain('-b')
    expect(diff).toContain('+c')
  })

  it('an empty before-side is pure insertion; an empty after-side pure deletion', () => {
    expect(unifiedDiff('', 'one\ntwo')).toBe(
      '--- a/before\n+++ b/after\n@@ -1,0 +1,2 @@\n+one\n+two\n\\ No newline at end of file'
    )
    expect(unifiedDiff('one\ntwo', '')).toBe(
      '--- a/before\n+++ b/after\n@@ -1,2 +1,0 @@\n-one\n-two\n\\ No newline at end of file'
    )
  })
})

// --- workspace registry parser branches (M16) -------------------------------

describe('M26 mutation killers — workspace registry parser (M16)', () => {
  const valid = {
    version: 1,
    workspaces: [{ id: 'w-alpha', name: 'Alpha', path: '/tmp/alpha' }],
  }

  it('round-trips serialize → parse and keeps readonly', () => {
    const file = serializeWorkspaceConfig([
      { id: 'w-alpha', name: 'Alpha', path: '/tmp/alpha', readonly: true },
    ])
    const parsed = parseWorkspaceConfig(file)
    expect(parsed).toEqual([{ id: 'w-alpha', name: 'Alpha', path: '/tmp/alpha', readonly: true }])
  })

  it('rejects every malformed envelope with a named reason', () => {
    expect(() => parseWorkspaceConfig('not json')).toThrow(/invalid JSON/)
    expect(() => parseWorkspaceConfig('[1,2]')).toThrow(/envelope/)
    expect(() => parseWorkspaceConfig('{"version":2,"workspaces":[]}')).toThrow(/version/)
    expect(() => parseWorkspaceConfig('{"version":1}')).toThrow(/array/)
    expect(() => parseWorkspaceConfig('{"version":1,"workspaces":[3]}')).toThrow(/object/)
    expect(() =>
      parseWorkspaceConfig(
        JSON.stringify({ ...valid, workspaces: [{ ...valid.workspaces[0], id: 'bad_id' }] })
      )
    ).toThrow(/w-<kebab>/)
    expect(() =>
      parseWorkspaceConfig(
        JSON.stringify({ ...valid, workspaces: [{ ...valid.workspaces[0], name: '  ' }] })
      )
    ).toThrow(/name/)
    expect(() =>
      parseWorkspaceConfig(
        JSON.stringify({
          ...valid,
          workspaces: [{ ...valid.workspaces[0], path: 'relative/path' }],
        })
      )
    ).toThrow(/absolute/)
    const dupId = { version: 1, workspaces: [valid.workspaces[0], valid.workspaces[0]] }
    expect(() => parseWorkspaceConfig(JSON.stringify(dupId))).toThrow(/duplicate workspace id/)
    const dupPath = {
      version: 1,
      workspaces: [valid.workspaces[0], { ...valid.workspaces[0], id: 'w-beta' }],
    }
    expect(() => parseWorkspaceConfig(JSON.stringify(dupPath))).toThrow(/duplicate workspace path/)
    expect(() =>
      parseWorkspaceConfig(
        '{"version":1,"workspaces":[{"id":"w-x","name":"x","path":"/t"}],"extra":true}'
      )
    ).not.toThrow()
  })

  it('derives kebab ids from names', () => {
    expect(workspaceIdFromName('My Cool Skill')).toBe('w-my-cool-skill')
    expect(workspaceIdFromName('')).toBe('w-workspace')
  })
})

// --- bridge-auth primitives (M15) --------------------------------------------

describe('M26 mutation killers — bridge-auth encoding and pairing (M15)', () => {
  it('base64url round-trips arbitrary bytes (property)', () => {
    const bytes = fc.uint8Array({ minLength: 0, maxLength: 120 })
    fc.assert(
      fc.property(bytes, (b) => {
        expect(b64urlDecode(b64urlEncode(b))).toEqual(b)
      }),
      { numRuns: 200 }
    )
  })

  it('decodes the unpadded and padded forms to the same bytes', () => {
    const raw = new TextEncoder().encode('hello vexel')
    const padded = b64urlEncode(raw)
    expect(b64urlDecode(padded)).toEqual(raw)
    expect(b64urlDecode(padded.replaceAll('=', ''))).toEqual(raw)
  })

  it('sha256Hex matches the well-known empty-string digest', async () => {
    expect(await sha256Hex('')).toBe(
      'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
    )
  })

  it('timing-safe comparison differs on unequal inputs of any length', () => {
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 3]))).toBe(true)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2, 4]))).toBe(false)
    expect(timingSafeEqualBytes(new Uint8Array([1, 2, 3]), new Uint8Array([1, 2]))).toBe(false)
  })

  it('pairing codes are grouped XXXX-XXXX over the unambiguous alphabet', () => {
    const code = generatePairingCode(
      (n) => new Uint8Array(Array.from({ length: n }, (_, i) => (i * 37 + 11) % 256))
    )
    expect(code).toMatch(/^[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4})+$/)
    // Ambiguous glyphs (I, L, O, 0, 1) are stripped by normalization.
    expect(normalizePairingCode('abcd-efgh jkmn')).toBe('ABCD-EFGH-JKMN')
    expect(normalizePairingCode('i1l0o')).toBe('')
    expect(normalizePairingCode(code)).toBe(code)
  })
})

// --- batch #2: survivors review follow-ups (frontmatter, git-diff, pack, ignore) ---

describe('M26 mutation killers — frontmatter scalar grammar (M1)', () => {
  it('double-quoted scalars unescape \\t \\n \\r and any other char literally', () => {
    expect(parseFrontmatter('---\nname: "a\\tb\\nc"\n---\nbody').data['name']).toBe('a\tb\nc')
    expect(parseFrontmatter('---\nname: "a\\rb"\n---\nbody').data['name']).toBe('a\rb')
    expect(parseFrontmatter('---\nname: "a\\zb"\n---\nbody').data['name']).toBe('azb')
    expect(parseFrontmatter('---\nname: "a\\\\b"\n---\nbody').data['name']).toBe('a\\b')
  })

  it("single-quoted scalars double the quote ('') and length-2 quoted pairs parse", () => {
    expect(parseFrontmatter("---\nname: 'it''s'\n---\nbody").data['name']).toBe("it's")
    expect(parseFrontmatter('---\nname: ""\n---\nbody').data['name']).toBe('')
  })

  it('unquoted scalars cut at the " #" comment marker and trim', () => {
    expect(parseFrontmatter('---\nname: value # comment\n---\nbody').data['name']).toBe('value')
    expect(parseFrontmatter('---\nname: #all-comment\n---\nbody').data['name']).toBe('#all-comment')
  })

  it('inline lists parse items and empty lists', () => {
    expect(parseFrontmatter('---\ntags: [x, y]\n---\nbody').data['tags']).toEqual(['x', 'y'])
    expect(parseFrontmatter('---\ntags: []\n---\nbody').data['tags']).toEqual([])
  })

  it('literal blocks join with newlines, folded blocks with spaces, chomp + appends', () => {
    expect(parseFrontmatter('---\ntext: |\n  l1\n  l2\n---\nbody').data['text']).toBe('l1\nl2')
    expect(parseFrontmatter('---\ntext: >\n  f1\n  f2\n---\nbody').data['text']).toBe('f1 f2')
    expect(parseFrontmatter('---\ntext: |+\n  l1\n---\nbody').data['text']).toBe('l1\n')
  })

  it('more-indented continuation lines fold into the scalar', () => {
    expect(parseFrontmatter('---\nname: x\n  cont\n---\nbody').data['name']).toBe('x cont')
  })
})

describe('M26 mutation killers — -z parser edge records (M19)', () => {
  it('a rename record whose orig-path field is empty degrades to plain records', () => {
    expect(parseGitStatusZ('R  a\0\0b\0')).toEqual([
      { xy: 'R ', path: 'a' },
      { xy: 'b', path: '' },
    ])
  })

  it('R in the worktree position still counts as a rename/copy record', () => {
    expect(parseGitStatusZ('AR\0p\0')).toEqual([{ xy: 'AR', path: '', origPath: 'p' }])
  })

  it('trailing empty fields are dropped', () => {
    expect(parseGitStatusZ('M  a\0\0\0')).toEqual([{ xy: 'M ', path: 'a' }])
    expect(parseNameStatusZ('M\0a\0\0\0')).toEqual([{ xy: 'M', path: 'a' }])
  })

  it('a name-status rename with no new path falls back to the old path', () => {
    expect(parseNameStatusZ('R100\0old\0')).toEqual([{ xy: 'R100', path: 'old' }])
  })

  it('dirtySummary classifies T as modified, worktree M as modified, ?? as untracked', () => {
    expect(dirtySummary([{ xy: 'T ', path: 'x' }])).toBe('1 modified')
    expect(dirtySummary([{ xy: ' M', path: 'x' }])).toBe('1 modified')
    expect(dirtySummary([{ xy: '??', path: 'x' }])).toBe('1 untracked')
    expect(dirtySummary([{ xy: 'RC', path: 'x' }])).toBe('1 renamed')
  })

  it('per-file cap truncates with a marker; clean state fences (clean)', () => {
    const big = Array.from({ length: 80 }, (_, i) => 'line' + i).join('\n')
    const doc = buildGitDiffDocument(
      {
        relDir: '',
        branch: 'main',
        head: null,
        status: [{ xy: 'M ', path: 'a.ts' }],
        diffText: 'diff --git a/a.ts b/a.ts\n' + big,
      },
      { perFileCap: 50 }
    )
    expect(doc.truncated).toBe(true)
    expect(doc.content).toContain('truncated at 50')
    const clean = buildGitDiffDocument(
      { relDir: '', branch: null, head: null, status: [], diffText: '' },
      {}
    )
    expect(clean.content).toContain('(clean)')
    expect(clean.dirtySummary).toBe('clean')
    expect(clean.changedFiles).toBe(0)
  })
})

describe('M26 mutation killers — pack planner filters and caps (M1)', () => {
  const FILES: Record<string, string> = {
    '.env': 'secret',
    '.env.example': 'safe',
    'node_modules/x.js': 'dep',
    'vendor/lib.min.js': 'min',
    'pnpm-lock.yaml': 'lock',
    'a.ts': 'export const a = 1',
    'README.md': '# doc',
    'notes.txt': 'notes',
  }
  const io: PackIo = {
    stat: async (rel) => ({ size: (FILES[rel] ?? '').length, isFile: true }),
    read: async (rel) => FILES[rel] ?? null,
  }

  it('orders code first, others alphabetically, docs last', () => {
    expect(orderPackCandidates(Object.keys(FILES))).toEqual([
      'a.ts',
      'node_modules/x.js',
      'vendor/lib.min.js',
      '.env',
      '.env.example',
      'pnpm-lock.yaml',
      'notes.txt',
      'README.md',
    ])
  })

  it('packs dotfile carve-out and plain files; skips ignored dirs, minified, lockfiles and dotfiles', async () => {
    const res = await planFolderPack(Object.keys(FILES), { folderName: 'w', rootLabel: 'w' }, io)
    expect(res.fileCount).toBe(4)
    expect(res.content).toContain('.env.example')
    expect(res.content).toContain('a.ts')
    expect(res.content).not.toContain('.env\n')
    expect(res.content).not.toContain('node_modules')
    expect(res.content).not.toContain('lib.min.js')
    expect(res.content).not.toContain('pnpm-lock.yaml')
  })

  it('truncates over-cap files with the char marker', async () => {
    const res = await planFolderPack(
      ['src/big.ts'],
      { folderName: 'w', rootLabel: 'w', maxFileChars: 20 },
      { stat: async () => ({ size: 100, isFile: true }), read: async () => 'x'.repeat(100) }
    )
    expect(res.content).toContain('truncated at 20 chars')
  })

  it('never reads a file over the read cap (BUG-34) and skips NUL content', async () => {
    const overCap = await planFolderPack(
      ['src/huge.ts'],
      { folderName: 'w', rootLabel: 'w', maxReadBytes: 10 },
      { stat: async () => ({ size: 1000, isFile: true }), read: async () => 'x'.repeat(1000) }
    )
    expect(overCap.fileCount).toBe(0)
    const nul = await planFolderPack(
      ['src/nul.ts'],
      { folderName: 'w', rootLabel: 'w' },
      {
        stat: async () => ({ size: 4, isFile: true }),
        read: async () => 'a\0b',
      }
    )
    expect(nul.fileCount).toBe(0)
  })

  it('inlines markdown containing fences with the BT4 out-running rule', async () => {
    const res = await planFolderPack(
      ['fenced.md', 'plain.md'],
      { folderName: 'w', rootLabel: 'w' },
      {
        stat: async () => ({ size: 6, isFile: true }),
        read: async (rel) => (rel === 'fenced.md' ? 'intro\n```py\ncode\n```\nout' : 'plain'),
      }
    )
    expect(res.content).toContain('````')
  })
})

describe('M26 mutation killers — gitignore glob grammar (M1)', () => {
  const m = compileGitignore(['\\*literal', '[a-c].md', 'logs/**', '**/build', '?.tmp'])

  it('escapes a literal glob metacharacter', () => {
    expect(m.matches('*literal')).toBe(true)
    expect(m.matches('xliteral')).toBe(false)
  })

  it('supports [...] character classes', () => {
    expect(m.matches('a.md')).toBe(true)
    expect(m.matches('d.md')).toBe(false)
  })

  it('a trailing /** covers children but not the dir itself; **/build spans', () => {
    expect(m.matches('logs', false)).toBe(false)
    expect(m.matches('logs/x', false)).toBe(true)
    expect(m.matches('a/build', false)).toBe(true)
    expect(m.matches('build', false)).toBe(true)
  })

  it('? matches exactly one character', () => {
    expect(m.matches('a.tmp')).toBe(true)
    expect(m.matches('ab.tmp')).toBe(false)
  })
})
