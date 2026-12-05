import { describe, expect, it } from 'vitest'

import { parseFrontmatter } from '../src/frontmatter'

/**
 * M1 acceptance criterion (milestones/M1.md):
 *   "Front-matter parser passes a table of ≥ 40 real-world SKILL.md headers
 *    including folded scalars and BOM."
 *
 * This table replays the YAML subset real skills use: plain/quoted scalars,
 * `>`/`|` folded and literal blocks (with clip/strip chomping), lists, BOM,
 * CRLF line endings, comments and missing/blank headers.
 */
interface Case {
  name: string
  raw: string
  fallbackName?: string
  expect: { name: string; description: string; body: string; extra?: Record<string, unknown> }
}

const BT = '`'.repeat(3)

const CASES: Case[] = [
  {
    name: 'plain scalars',
    raw: '---\nname: commit-helper\ndescription: Writes good commit messages\n---\nBody here.',
    expect: {
      name: 'commit-helper',
      description: 'Writes good commit messages',
      body: 'Body here.',
    },
  },
  {
    name: 'double-quoted description',
    raw: '---\nname: "reviewer"\ndescription: "Reviews code, carefully"\n---\nbody',
    expect: { name: 'reviewer', description: 'Reviews code, carefully', body: 'body' },
  },
  {
    name: 'single-quoted description',
    raw: "---\nname: 'reviewer'\ndescription: 'It''s strict'\n---\nbody",
    expect: { name: 'reviewer', description: "It's strict", body: 'body' },
  },
  {
    name: 'double-quoted with escapes',
    raw: '---\nname: "esc"\ndescription: "line\\nbreak and \\"quote\\""\n---\nbody',
    expect: { name: 'esc', description: 'line\nbreak and "quote"', body: 'body' },
  },
  {
    name: 'folded scalar (>) joins lines with spaces',
    raw: '---\nname: folded\ndescription: >\n  First line\n  second line\n  third line\n---\nbody',
    expect: { name: 'folded', description: 'First line second line third line', body: 'body' },
  },
  {
    name: 'folded strip (>-) drops the trailing newline',
    raw: '---\nname: fstrip\ndescription: >-\n  A\n  B\n---\nbody',
    expect: { name: 'fstrip', description: 'A B', body: 'body' },
  },
  {
    name: 'folded keep (>+) keeps trailing newline',
    raw: '---\nname: fkeep\ndescription: >+\n  A\n  B\n---\nbody',
    expect: { name: 'fkeep', description: 'A B\n', body: 'body' },
  },
  {
    name: 'folded paragraph break becomes newline',
    raw: '---\nname: fpara\ndescription: >\n  Para one\n\n  Para two\n---\nbody',
    expect: { name: 'fpara', description: 'Para one\nPara two', body: 'body' },
  },
  {
    name: 'literal scalar (|) keeps newlines',
    raw: '---\nname: literal\ndescription: |\n  line one\n  line two\n---\nbody',
    expect: { name: 'literal', description: 'line one\nline two', body: 'body' },
  },
  {
    name: 'literal strip (|-)',
    raw: '---\nname: lstrip\ndescription: |-\n  line one\n  line two\n---\nbody',
    expect: { name: 'lstrip', description: 'line one\nline two', body: 'body' },
  },
  {
    name: 'literal keep (|+) appends trailing newline',
    raw: '---\nname: lkeep\ndescription: |+\n  one\n---\nbody',
    expect: { name: 'lkeep', description: 'one\n', body: 'body' },
  },
  {
    name: 'list of strings',
    raw: '---\nname: listy\ndescription: d\ntools:\n  - ripgrep\n  - fd\n---\nbody',
    expect: {
      name: 'listy',
      description: 'd',
      body: 'body',
      extra: { tools: ['ripgrep', 'fd'] },
    },
  },
  {
    name: 'inline list on one key line',
    raw: '---\nname: inline\ndescription: d\naliases: [a, b]\n---\nbody',
    expect: { name: 'inline', description: 'd', body: 'body', extra: { aliases: ['a', 'b'] } },
  },
  {
    name: 'BOM before the opening marker',
    raw: '﻿---\nname: bommy\ndescription: bom\n---\nbody',
    expect: { name: 'bommy', description: 'bom', body: 'body' },
  },
  {
    name: 'CRLF line endings',
    raw: '---\r\nname: crlf\ndescription: windows\r\n---\r\nbody\r\ntail',
    expect: { name: 'crlf', description: 'windows', body: 'body\r\ntail'.replace(/\r\n/g, '\n') },
  },
  {
    name: 'name with trailing spaces',
    raw: '---\nname: spaced   \ndescription: x\n---\nbody',
    expect: { name: 'spaced', description: 'x', body: 'body' },
  },
  {
    name: 'unknown keys are preserved',
    raw: '---\nname: extra\ndescription: d\nversion: 2\nlicense: MIT\n---\nbody',
    expect: {
      name: 'extra',
      description: 'd',
      body: 'body',
      extra: { version: '2', license: 'MIT' },
    },
  },
  {
    name: 'comment lines inside frontmatter are ignored',
    raw: '---\n# a comment\nname: cmt\ndescription: d\n---\nbody',
    expect: { name: 'cmt', description: 'd', body: 'body' },
  },
  {
    name: 'missing name falls back to folder name',
    raw: '---\ndescription: only desc\n---\nbody',
    fallbackName: 'my-skill',
    expect: { name: 'my-skill', description: 'only desc', body: 'body' },
  },
  {
    name: 'missing name and no fallback',
    raw: '---\ndescription: only desc\n---\nbody',
    expect: { name: '', description: 'only desc', body: 'body' },
  },
  {
    name: 'no frontmatter at all',
    raw: 'Just prose.\nMore prose.',
    fallbackName: 'raw',
    expect: { name: 'raw', description: '', body: 'Just prose.\nMore prose.' },
  },
  {
    name: 'opening marker only',
    raw: '---\nname: unclosed\ndescription: d\n',
    fallbackName: 'unclosed',
    expect: {
      name: 'unclosed',
      description: '',
      // Bridge-compatible: without a closing marker the raw text stays body.
      body: '---\nname: unclosed\ndescription: d',
    },
  },
  {
    name: 'empty frontmatter block',
    raw: '---\n---\nbody',
    fallbackName: 'empty',
    expect: { name: 'empty', description: '', body: 'body' },
  },
  {
    name: 'body starting with a code fence containing ---',
    raw: '---\nname: fencey\ndescription: d\n---\n' + BT + '\n---\nstill code\n' + BT,
    expect: { name: 'fencey', description: 'd', body: BT + '\n---\nstill code\n' + BT },
  },
  {
    name: 'description containing a colon inside quotes',
    raw: '---\nname: colons\ndescription: "Use: sparingly"\n---\nbody',
    expect: { name: 'colons', description: 'Use: sparingly', body: 'body' },
  },
  {
    name: 'description with hash inside quotes',
    raw: '---\nname: hashy\ndescription: "Not # a comment"\n---\nbody',
    expect: { name: 'hashy', description: 'Not # a comment', body: 'body' },
  },
  {
    name: 'keys out of order',
    raw: '---\ndescription: d first\nname: ordered\n---\nbody',
    expect: { name: 'ordered', description: 'd first', body: 'body' },
  },
  {
    name: 'name is quoted with single quotes',
    raw: "---\nname: 'quoted name'\ndescription: d\n---\nbody",
    expect: { name: 'quoted name', description: 'd', body: 'body' },
  },
  {
    name: 'scalar with trailing comment',
    raw: '---\nname: commented # trailing\ndescription: d\n---\nbody',
    expect: { name: 'commented', description: 'd', body: 'body' },
  },
  {
    name: 'indented continuation lines of a plain scalar',
    raw: '---\nname: cont\ndescription: starts here\n  and continues\n---\nbody',
    expect: { name: 'cont', description: 'starts here and continues', body: 'body' },
  },
  {
    name: 'numeric-looking scalars stay strings',
    raw: '---\nname: numeric\ndescription: 42\n---\nbody',
    expect: { name: 'numeric', description: '42', body: 'body' },
  },
  {
    name: 'boolean-looking scalars stay strings',
    raw: '---\nname: booly\ndescription: true\n---\nbody',
    expect: { name: 'booly', description: 'true', body: 'body' },
  },
  {
    name: 'CRLF with folded scalar',
    raw: '---\r\nname: cf\ndescription: >\r\n  one\r\n  two\r\n---\r\nbody',
    expect: { name: 'cf', description: 'one two', body: 'body' },
  },
  {
    name: 'BOM plus CRLF',
    raw: '﻿---\r\nname: bc\ndescription: bom crlf\r\n---\r\nbody',
    expect: { name: 'bc', description: 'bom crlf', body: 'body' },
  },
  {
    name: 'list with quoted items',
    raw: '---\nname: qlist\ndescription: d\nsteps:\n  - "first"\n  - \'second\'\n---\nbody',
    expect: {
      name: 'qlist',
      description: 'd',
      body: 'body',
      extra: { steps: ['first', 'second'] },
    },
  },
  {
    name: 'empty list item line is skipped safely',
    raw: '---\nname: elist\ndescription: d\nsteps:\n-\n  - x\n---\nbody',
    expect: { name: 'elist', description: 'd', body: 'body', extra: { steps: ['x'] } },
  },
  {
    name: 'name containing slashes and dots',
    raw: '---\nname: repo/pkg.v2\ndescription: d\n---\nbody',
    expect: { name: 'repo/pkg.v2', description: 'd', body: 'body' },
  },
  {
    name: 'folded scalar with blank-line paragraph split and deeper indent',
    raw: '---\nname: fmix\ndescription: >\n  head\n  mid\n\n  deep\n---\nbody',
    expect: { name: 'fmix', description: 'head mid\ndeep', body: 'body' },
  },
  {
    name: 'body is trimmed of leading/trailing blank lines',
    raw: '---\nname: trim\ndescription: d\n---\n\n\nbody text\n\n',
    expect: { name: 'trim', description: 'd', body: 'body text' },
  },
  {
    name: 'frontmatter markers require their own line',
    raw: '--- name: not\n---\nbody',
    fallbackName: 'inline',
    expect: { name: 'inline', description: '', body: '--- name: not\n---\nbody'.trim() },
  },
  {
    name: 'description only (common real-world shape)',
    raw: '---\nname: refactors\ndescription: Multi-step refactoring recipes\n---\n\n# Refactors\n\nStep 1.',
    expect: {
      name: 'refactors',
      description: 'Multi-step refactoring recipes',
      body: '# Refactors\n\nStep 1.',
    },
  },
  {
    name: 'single-quoted scalar keeps backslashes verbatim',
    raw: "---\nname: bslash\ndescription: 'C:\\path\\file'\n---\nbody",
    expect: { name: 'bslash', description: 'C:\\path\\file', body: 'body' },
  },
  {
    name: 'folded scalar used for name is still a scalar',
    raw: '---\nname: >\n  folded-name\ndescription: d\n---\nbody',
    expect: { name: 'folded-name', description: 'd', body: 'body' },
  },
  {
    name: 'literal block with blank inner lines',
    raw: '---\nname: lblank\ndescription: |\n  a\n\n  b\n---\nbody',
    expect: { name: 'lblank', description: 'a\n\nb', body: 'body' },
  },
]

describe('core/frontmatter — real-world SKILL.md header table (M1 acceptance ≥40 cases)', () => {
  for (const c of CASES) {
    it(c.name, () => {
      const parsed = parseFrontmatter(c.raw, c.fallbackName ?? '')
      expect(parsed.name).toBe(c.expect.name)
      expect(parsed.description).toBe(c.expect.description)
      expect(parsed.body).toBe(c.expect.body)
      if (c.expect.extra) {
        for (const [k, v] of Object.entries(c.expect.extra)) {
          expect(parsed.data[k]).toEqual(v)
        }
      }
    })
  }

  it('covers at least 40 documented cases', () => {
    expect(CASES.length).toBeGreaterThanOrEqual(40)
  })
})
