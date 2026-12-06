/**
 * M26 (milestones/M26.md, ROADMAP §5 P1: "Property, fuzz and mutation
 * testing programme") — scope item 1, quoted:
 *
 *   "fast-check models for ignore matcher, fence, frontmatter, path policy,
 *    diff/patch, secret scanner."
 *
 * `fence` already carries its round-trip property (core/test/fence.test.ts);
 * this suite adds the missing models. Every property states a documented
 * invariant of the module (the quoted claims in each describe block), not a
 * re-implementation of the code. The fence meta-test that proves the suite
 * catches an injected bug lives with the harness tests
 * (testkit/test/fuzz-harness.test.ts).
 */
import { describe, expect, it } from 'vitest'
import fc from 'fast-check'

import { DEFAULT_IGNORED_DIRS, compileGitignore, isIgnoredDirName } from '../src/ignore.ts'
import { parseFrontmatter } from '../src/frontmatter.ts'
import {
  isInside,
  checkRelativePath,
  checkWritePath,
  normalizeRelPath,
} from '../src/path-policy.ts'
import { applySecretPolicy, redactSecrets, scanSecrets } from '../src/secrets.ts'
import {
  buildGitDiffDocument,
  dirtySummary,
  parseGitStatusZ,
  parseNameStatusZ,
  type GitStatusEntry,
} from '../src/git-diff.ts'

// Alphabets that keep generated documents inside the documented grammar
// (no NULs, no ' #' comment markers, no quote pairs, no glob metacharacters).
const WORD = fc.constantFrom(...'abcdefghijklmnopqrstuvwxyz0123456789_-'.split(''))
const word = (max = 8) => fc.string({ unit: WORD, minLength: 1, maxLength: max })

describe('core/ignore — compileGitignore (gitignore(5) subset)', () => {
  it('a literal pattern matches its name as file and dir, and everything under it', () => {
    fc.assert(
      fc.property(
        word(),
        word().filter((w) => w.length > 0),
        (pat, probe) => {
          fc.pre(pat !== probe)
          const m = compileGitignore([pat])
          expect(m.matches(pat, false)).toBe(true)
          expect(m.matches(pat, true)).toBe(true)
          expect(m.matches(probe, false)).toBe(false)
          expect(m.matches(pat + '/' + probe, false)).toBe(true)
        }
      ),
      { numRuns: 300 }
    )
  })

  it("'*.log' + '!keep.log': every generated .log name is ignored except keep.log", () => {
    fc.assert(
      fc.property(word(6), (n) => {
        const m = compileGitignore(['*.log', '!keep.log'])
        expect(m.matches(n + '.log', false)).toBe(n !== 'keep')
      }),
      { numRuns: 200 }
    )
  })

  it("a leading slash anchors: '/build' matches the root dir and its children only", () => {
    fc.assert(
      fc.property(word(6), word(6), (a, b) => {
        const m = compileGitignore(['/' + a])
        expect(m.matches(a, true)).toBe(true)
        // Children under the excluded name are ignored; paths under a
        // sibling name are not.
        expect(m.matches(b + '/' + a, false)).toBe(b === a)
        expect(m.matches(a + '/' + b, false)).toBe(true)
      }),
      { numRuns: 200 }
    )
  })

  it('a directory-only rule ignores children but not the plain file name', () => {
    fc.assert(
      fc.property(word(6), word(6), (dir, child) => {
        const m = compileGitignore([dir + '/'])
        expect(m.matches(dir, true)).toBe(true)
        expect(m.matches(dir, false)).toBe(false)
        expect(m.matches(dir + '/' + child, false)).toBe(true)
      }),
      { numRuns: 200 }
    )
  })

  it('normalizes away leading separators and backslashes before matching', () => {
    fc.assert(
      fc.property(word(), word(6), (a, b) => {
        const m = compileGitignore([a + '/' + b])
        const rel = a + '/' + b
        expect(m.matches(rel)).toBe(true)
        expect(m.matches('/' + rel)).toBe(true)
        expect(m.matches(a + '\\' + b)).toBe(true)
        expect(m.matches('')).toBe(false)
      }),
      { numRuns: 200 }
    )
  })

  it('isIgnoredDirName: dotfiles and the default set, nothing else', () => {
    fc.assert(
      fc.property(word(8), (name) => {
        const expected = name.startsWith('.') || DEFAULT_IGNORED_DIRS.has(name)
        expect(isIgnoredDirName(name)).toBe(expected)
      }),
      { numRuns: 200 }
    )
  })
})

describe('core/frontmatter — SKILL.md frontmatter parser', () => {
  it('scalar keys round-trip into data and the body passes through verbatim', () => {
    fc.assert(
      fc.property(
        fc
          .tuple(fc.uniqueArray(word(), { minLength: 1, maxLength: 6 }), fc.array(word(12)))
          .map(([keys, values]) => keys.map((k, i) => k + ': ' + (values[i] ?? 'v'))),
        word(),
        (kvLines, body) => {
          const raw = '---\n' + kvLines.join('\n') + '\n---\n' + body
          const parsed = parseFrontmatter(raw, 'fallback')
          for (const kv of kvLines) {
            const [k, v] = kv.split(': ')
            expect(parsed.data[k]).toBe(v)
          }
          expect(parsed.body).toBe(body)
          const rawName = parsed.data['name']
          expect(parsed.name).toBe(
            typeof rawName === 'string' && rawName !== '' ? rawName : 'fallback'
          )
          expect(parsed.description).toBe(
            typeof parsed.data['description'] === 'string' ? parsed.data['description'] : ''
          )
        }
      ),
      { numRuns: 400 }
    )
  })

  it("'- item' blocks parse as string arrays", () => {
    fc.assert(
      fc.property(fc.array(word(6), { minLength: 1, maxLength: 4 }), (items) => {
        const raw = '---\ntags:\n' + items.map((i) => '  - ' + i).join('\n') + '\n---\nbody'
        const parsed = parseFrontmatter(raw)
        expect(parsed.data['tags']).toEqual(items)
      }),
      { numRuns: 200 }
    )
  })

  it('input without a --- block returns the trimmed raw text as body with empty data', () => {
    fc.assert(
      fc.property(
        fc.string({ minLength: 1, maxLength: 60 }).filter((s) => !s.includes('---')),
        (raw) => {
          const parsed = parseFrontmatter(raw, 'fallback')
          expect(parsed.data).toEqual({})
          expect(parsed.body).toBe(raw.trim())
          expect(parsed.name).toBe('fallback')
        }
      ),
      { numRuns: 200 }
    )
  })
})

describe('core/path-policy — normalizeRelPath', () => {
  it('is idempotent and yields no empty segments, backslashes or leading separators', () => {
    fc.assert(
      fc.property(
        fc.array(
          fc
            .constantFrom(...['a', 'b', '..', '.', '', '/', '\\\\', 'c/d'])
            .filter((s) => s !== 'zz'),
          { maxLength: 6, minLength: 0 }
        ),
        (parts) => {
          const raw = parts.join('/') + '/leaf'
          const once = normalizeRelPath(raw)
          const twice = normalizeRelPath(once)
          expect(twice).toBe(once)
          expect(once.startsWith('/')).toBe(false)
          expect(once.includes('\\')).toBe(false)
          expect(once.split('//').length).toBe(1)
          for (const seg of once.split('/')) expect(seg).not.toBe('')
        }
      ),
      { numRuns: 400 }
    )
  })

  it('leading separators never change the normalized path', () => {
    fc.assert(
      fc.property(word(), word(6), (a, b) => {
        const rel = a + '/' + b
        expect(normalizeRelPath(rel)).toBe(normalizeRelPath('/' + rel))
        expect(normalizeRelPath(rel)).toBe(normalizeRelPath('\\\\' + rel))
        expect(normalizeRelPath(rel)).toBe(a + '/' + b)
      }),
      { numRuns: 200 }
    )
  })
})

describe('core/path-policy — checkRelativePath (M0.1 SEC-06 segment rules)', () => {
  const SAFE = fc.constantFrom('src', 'lib', 'docs', 'readme')

  it('any ".." segment is traversal, any "." segment is a dot segment, any dot segment is hidden', () => {
    fc.assert(
      fc.property(
        fc.array(SAFE, { minLength: 0, maxLength: 3 }),
        fc.array(SAFE, { minLength: 0, maxLength: 3 }),
        fc.constantFrom('..', '.'),
        (before, after, dot) => {
          const rel = [...before, dot, ...after, 'file.ts'].join('/')
          const result = checkRelativePath(rel)
          expect(result.ok).toBe(false)
          expect(result.reason).toContain(dot === '..' ? 'traversal' : 'dot')
        }
      ),
      { numRuns: 300 }
    )
  })

  it('dotted segments are hidden unless allowDotfiles, with the .env.example carve-out', () => {
    fc.assert(
      fc.property(fc.array(SAFE, { minLength: 0, maxLength: 3 }), word(6), (dirs, dotName) => {
        fc.pre(!dotName.startsWith('.'))
        const rel = [...dirs, '.' + dotName, 'x.ts'].join('/')
        const strict = checkRelativePath(rel)
        expect(strict.ok).toBe(false)
        const loose = checkRelativePath(rel, { allowDotfiles: true })
        expect(loose.ok).toBe(true)
      }),
      { numRuns: 200 }
    )
    expect(checkRelativePath('.env.example').ok).toBe(true)
    expect(checkRelativePath('a/.env.example').ok).toBe(true)
    expect(checkRelativePath('a/.env').ok).toBe(false)
  })

  it('clean paths pass and carry their normalized segments', () => {
    fc.assert(
      fc.property(fc.array(SAFE, { minLength: 1, maxLength: 4 }), (dirs) => {
        const rel = [...dirs, 'file.ts'].join('/')
        const result = checkRelativePath(rel)
        expect(result.ok).toBe(true)
        expect(result.segments).toEqual(dirs.concat('file.ts'))
      }),
      { numRuns: 200 }
    )
  })

  it('checkWritePath rejects the SEC-06 executable extension matrix', () => {
    fc.assert(
      fc.property(
        fc.array(SAFE, { minLength: 0, maxLength: 3 }),
        fc.constantFrom('.sh', '.exe', '.bat', '.dylib', '.ts', '.md'),
        (dirs, ext) => {
          const rel = [...dirs, 'file' + ext].join('/')
          const result = checkWritePath(rel)
          const executable = ['.sh', '.exe', '.bat', '.dylib'].includes(ext)
          expect(result.ok).toBe(executable ? false : true)
          if (!result.ok) expect(result.reason?.startsWith('write-deny')).toBe(true)
        }
      ),
      { numRuns: 300 }
    )
    expect(checkWritePath('.git/config/hooks').ok).toBe(false)
    expect(checkWritePath('src/x.ts').ok).toBe(true)
  })

  it('isInside uses lexical resolution, never string prefixes', () => {
    fc.assert(
      fc.property(word(6), word(6), (root, child) => {
        fc.pre(root !== child)
        expect(isInside(root, root + '/' + child + '/file.ts')).toBe(true)
        expect(isInside(root, root)).toBe(true)
        expect(isInside(root, child + '/' + root)).toBe(false)
        expect(isInside(root, child)).toBe(false)
      }),
      { numRuns: 200 }
    )
    expect(isInside('work', 'workspace/file.ts')).toBe(false)
    expect(isInside('Work', 'work/a', { caseFold: true })).toBe(true)
  })
})

describe('core/git-diff — -z record parsers (M19, BUG-14: byte-verbatim paths)', () => {
  const XY = fc.constantFrom('M ', 'A ', 'D ', '??', 'R ') as fc.Arbitrary<string>
  const VERBATIM = fc.string({
    // Accented/CJK filenames survive verbatim; NUL is the record delimiter so
    // it stays out of the alphabet, and spaces are safe in -z mode.
    unit: fc.constantFrom(...'aAЯ字 9.-_'.split('')),
    minLength: 1,
    maxLength: 12,
  })

  const genEntries: fc.Arbitrary<GitStatusEntry[]> = fc
    .array(fc.record({ xy: XY, path: VERBATIM }), { maxLength: 8 })
    .map((rows) =>
      rows.map((r) => {
        const rename = r.xy.includes('R') || r.xy.includes('C')
        return rename ? { ...r, origPath: 'old-' + r.path } : r
      })
    )

  function serializeStatusZ(entries: readonly GitStatusEntry[]): string {
    let out = ''
    for (const e of entries) {
      out += e.xy + ' ' + e.path + '\0'
      if (e.origPath !== undefined) out += e.origPath + '\0'
    }
    return out
  }

  it('parseGitStatusZ round-trips serialized -z records byte-verbatim', () => {
    fc.assert(
      fc.property(genEntries, (entries) => {
        expect(parseGitStatusZ(serializeStatusZ(entries))).toEqual(entries)
      }),
      { numRuns: 400 }
    )
  })

  it('parseNameStatusZ round-trips the CODE\\0path grammar (R/C: old first, new second)', () => {
    fc.assert(
      fc.property(genEntries, (entries) => {
        let out = ''
        const expected: GitStatusEntry[] = []
        for (const e of entries) {
          const rename = e.xy.includes('R') || e.xy.includes('C')
          if (rename) {
            out += e.xy + '\0' + e.origPath + '\0' + e.path + '\0'
            expected.push({ xy: e.xy, path: e.path, origPath: e.origPath })
          } else {
            out += e.xy + '\0' + e.path + '\0'
            expected.push({ xy: e.xy, path: e.path })
          }
        }
        expect(parseNameStatusZ(out)).toEqual(expected)
      }),
      { numRuns: 400 }
    )
  })

  it('dirtySummary classifies every entry exactly once ("N clean" ↔ entries)', () => {
    fc.assert(
      fc.property(genEntries, (entries) => {
        const summary = dirtySummary(entries)
        if (entries.length === 0) {
          expect(summary).toBe('clean')
          return
        }
        const counted = summary
          .split(', ')
          .map((phrase) => Number.parseInt(phrase, 10))
          .reduce((a, b) => a + b, 0)
        expect(counted).toBe(entries.length)
      }),
      { numRuns: 300 }
    )
  })

  it('buildGitDiffDocument: denied paths never appear — not in files, body or binary list', () => {
    fc.assert(
      fc.property(
        fc.array(fc.record({ xy: XY, path: VERBATIM }), { minLength: 1, maxLength: 6 }),
        fc.uniqueArray(VERBATIM, { maxLength: 3 }),
        (rows, deniedList) => {
          const entries: GitStatusEntry[] = rows.map((r) => {
            const rename = r.xy.includes('R') || r.xy.includes('C')
            return rename ? { ...r, origPath: 'old-' + r.path } : r
          })
          // Deny paths that actually occur, keeping names substring-distinct
          // by prefixing a disjoint marker.
          const present = new Set<string>()
          for (const e of entries) {
            present.add(e.path)
            if (e.origPath !== undefined) present.add(e.origPath)
          }
          const denied = [...deniedList].filter((p) => present.has(p)).map((p) => 'deny:' + p)
          const deniedOrig: GitStatusEntry[] = entries.map((e) => {
            if (e.origPath !== undefined && deniedList.includes(e.origPath)) {
              return { ...e, origPath: 'deny:' + e.origPath }
            }
            if (deniedList.includes(e.path)) return { ...e, path: 'deny:' + e.path }
            return e
          })
          const diffText = deniedOrig
            .map((e) => 'diff --git a/' + e.path + ' b/' + e.path + '\n@@ -1 +1 @@\n-x\n+y')
            .join('\n')
          const result = buildGitDiffDocument(
            {
              relDir: '',
              branch: 'main',
              head: null,
              status: deniedOrig,
              changed: deniedOrig,
              diffText,
            },
            { deniedPaths: denied }
          )
          for (const d of denied) expect(result.content.includes(d)).toBe(false)
          expect(result.changedFiles).toBe(
            deniedOrig.filter((e) => !denied.includes(e.path) && !denied.includes(e.origPath ?? ''))
              .length
          )
        }
      ),
      { numRuns: 200 }
    )
  })
})

describe('core/secrets — scanner contract (M18)', () => {
  // High-signal synthetic tokens per verified rule class; entropy is maximal
  // by construction so the generic false-positive gates cannot drop them.
  // Alphabets follow each rule's class grammar (AWS: A-Z2-7 base32-ish,
  // GitHub/Stripe: mixed alnum).
  const UPPER = fc.constantFrom(...'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.split(''))
  const ALNUM = fc.constantFrom(
    ...'abcdefghijklmnopqrstuvwxyzABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789'.split('')
  )
  const token = fc.constantFrom('ghp_', 'AKIA', 'sk_live_').chain((kind) => {
    const body =
      kind === 'ghp_'
        ? fc.array(ALNUM, { minLength: 36, maxLength: 36 }).map((a) => a.join(''))
        : kind === 'AKIA'
          ? fc.array(UPPER, { minLength: 16, maxLength: 16 }).map((a) => a.join(''))
          : fc.array(ALNUM, { minLength: 24, maxLength: 24 }).map((a) => a.join(''))
    return body.map((b) => kind + b)
  })
  const benign = fc
    .array(fc.constantFrom(...'the quick brown fox jumps\n'.split('')), { maxLength: 40 })
    .map((a) => a.join(''))
  const doc = fc
    .tuple(benign, fc.array(token, { minLength: 1, maxLength: 2 }), benign)
    .map(([a, ts, b]) => ({ content: a + '\n' + ts.join('\n') + '\n' + b, tokens: ts }))

  it('finds injected high-signal tokens and never leaks the raw token through a finding', () => {
    fc.assert(
      fc.property(doc, ({ content, tokens }) => {
        const { findings } = scanSecrets(content)
        expect(findings.length).toBeGreaterThanOrEqual(1)
        for (const f of findings) {
          for (const t of tokens) {
            expect(f.preview.includes(t)).toBe(false)
          }
        }
      }),
      { numRuns: 300 }
    )
  })

  it('mode off passes content through untouched; mode block empties it when findings exist', () => {
    fc.assert(
      fc.property(doc, ({ content, tokens }) => {
        const off = applySecretPolicy(content, 'off')
        expect(off).toEqual({ action: 'pass', content, findings: [] })
        const blocked = applySecretPolicy(content, 'block')
        expect(blocked.action).toBe('blocked')
        expect(blocked.content).toBe('')
        const warned = applySecretPolicy(content, 'warn')
        expect(warned.action).toBe('warn')
        expect(warned.content).toBe(content)
        expect(tokens.length).toBeGreaterThan(0)
      }),
      { numRuns: 200 }
    )
  })

  it('redaction is idempotent: a redacted document rescans clean', () => {
    fc.assert(
      fc.property(doc, ({ content }) => {
        const redacted = redactSecrets(content)
        expect(redacted.count).toBeGreaterThanOrEqual(1)
        expect(redacted.content).toContain('<REDACTED:')
        const rescan = scanSecrets(redacted.content)
        expect(rescan.findings.length).toBe(0)
      }),
      { numRuns: 200 }
    )
  })
})
