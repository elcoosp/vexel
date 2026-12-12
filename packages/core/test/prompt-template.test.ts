/**
 * M87 — Prompt template engine with workspace-aware variables (core half:
 * the logic-light parser to AST, the resolver port over the built-in
 * vocabulary, includes and the resource limits, typed inputs, the token
 * preview and the escape rules).
 *
 * milestones/M87.md scope, quoted verbatim:
 *   - "Logic-light syntax (Mustache/Liquid-like) parsed to AST; no code
 *     execution."
 *   - "Built-in variables: `workspace`, `git.branch`, `git.diff.staged`,
 *     `file(path)`, `selection`, `date`, `os`, `lang`."
 *   - "Typed user inputs (text, choice, file) with a form UI at insertion."
 *   - "Include/partials and size/loop limits."
 *   - "Preview with resolved values and token estimate."
 *   - "Escape rules preventing injection of delimiters."
 *
 * The acceptance criteria pinned here (quoted where the test enforces
 * them):
 *   - "Templates render deterministically." — the same template plus the
 *     same resolved context renders byte-identical output on repeated
 *     runs, and an unresolved variable is a typed failure, never a silent
 *     empty (a prompt that silently drops its workspace context is wrong
 *     context).
 *   - "Resource limits prevent runaway expansion." — every bomb (deep
 *     include chain, wide each, giant output, giant source) fails with a
 *     typed LIMIT verdict instead of hanging.
 *   - "Preview equals inserted text." — pinned end to end in the extension
 *     insertion model test; here the core half pins that the preview text
 *     IS renderTemplate's text, byte for byte.
 */
import { describe, expect, it } from 'vitest'
import {
  MAX_AST_NODES,
  MAX_EACH_ITEMS,
  MAX_INCLUDE_DEPTH,
  MAX_OUTPUT_CHARS,
  MAX_TEMPLATE_CHARS,
  escapeTemplateText,
  extractTemplateVariables,
  parseTemplate,
  previewTemplate,
  renderTemplate,
  validateTemplateInputs,
  type TemplateContext,
  type TemplateInput,
} from '../src/prompt-template.ts'
function render(source: string, ctx: Partial<TemplateContext> = {}): string {
  const res = renderTemplate(source, ctx)
  if (!res.ok) throw new Error(res.code + ': ' + res.reason)
  return res.text
}

function renderFail(source: string, ctx: Partial<TemplateContext> = {}): string {
  const res = renderTemplate(source, ctx)
  if (res.ok) throw new Error('expected failure, got: ' + JSON.stringify(res.text))
  return res.code
}

// ---------------------------------------------------------------------------
// The parser — "Logic-light syntax parsed to AST; no code execution"
// ---------------------------------------------------------------------------

describe('parse — the AST', () => {
  it('parses text and variables into a flat AST', () => {
    const res = parseTemplate('Hello {{name}}, review {{file src/app.ts}} now.')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.ast).toHaveLength(5)
    expect(res.ast[0]).toEqual({ kind: 'text', text: 'Hello ' })
    expect(res.ast[1]).toEqual({ kind: 'variable', name: 'name', arg: null })
    expect(res.ast[3]).toEqual({ kind: 'variable', name: 'file', arg: 'src/app.ts' })
  })

  it('parses if/else blocks with nesting', () => {
    const res = parseTemplate('{{#if staged}}A{{else}}B{{/if}}{{#if diff}}C{{/if}}')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.ast[0].kind).toBe('if')
    if (res.ast[0].kind !== 'if') return
    expect(res.ast[0].cond).toBe('staged')
    expect(res.ast[0].then_[0]).toEqual({ kind: 'text', text: 'A' })
    expect(res.ast[0].else_[0]).toEqual({ kind: 'text', text: 'B' })
    expect(res.ast[1].kind).toBe('if')
    if (res.ast[1].kind !== 'if') return
    expect(res.ast[1].else_).toEqual([])
  })

  it('parses each blocks and partials', () => {
    const res = parseTemplate('{{#each files}}{{index}}. {{item}}\n{{/each}}{{> footer}}')
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.ast[0].kind).toBe('each')
    expect(res.ast[1]).toEqual({ kind: 'partial', name: 'footer' })
  })

  it('rejects unclosed tags, stray closes and stray else with line numbers', () => {
    const unclosed = parseTemplate('a {{#if x}} b')
    expect(unclosed.ok).toBe(false)
    if (unclosed.ok) return
    expect(unclosed.code).toBe('PARSE')
    expect(unclosed.line).toBe(1)
    const stray = parseTemplate('a {{/if}}')
    expect(stray.ok).toBe(false)
    const strayElse = parseTemplate('a {{else}}')
    expect(strayElse.ok).toBe(false)
    const mismatch = parseTemplate('{{#if x}}{{/each}}')
    expect(mismatch.ok).toBe(false)
    // The line number points at the offending tag, not the source start.
    const secondLine = parseTemplate('ok line\n{{name')
    expect(secondLine.ok).toBe(false)
    if (secondLine.ok) return
    expect(secondLine.line).toBe(2)
  })

  it('rejects unknown directive syntax (no code execution)', () => {
    // Only variable/if/each/partial tags exist; anything else is a parse
    // error, never an evaluation.
    expect(renderFail('{{js: process.exit(1)}}')).toBe('PARSE')
    expect(renderFail('{{#unless x}}a{{/unless}}')).toBe('PARSE')
    expect(renderFail('{{ fn(alert("x")) }}')).toBe('PARSE')
    // Conditions are bare names too — no expressions anywhere.
    expect(renderFail('{{#if (a || b)}}x{{/if}}')).toBe('PARSE')
  })

  it('lists the variables a template consumes, in first-appearance order', () => {
    expect(extractTemplateVariables('{{a}} {{file b}} {{#if a}}x{{/if}} {{a}}')).toEqual([
      'a',
      'file',
    ])
  })
})

// ---------------------------------------------------------------------------
// The built-in vocabulary — "Built-in variables: workspace, git.branch, ..."
// ---------------------------------------------------------------------------

describe('render — built-in variables via the resolver port', () => {
  const BUILTINS: TemplateContext = {
    resolve: (name, arg) => {
      const map: Record<string, string> = {
        workspace: '/home/user/project',
        'git.branch': 'feat/prompt-templates',
        'git.diff.staged': '+ const x = 1',
        selection: 'the selected lines',
        date: '2027-01-02',
        os: 'linux',
        lang: 'en',
      }
      if (name === 'file') return arg !== null ? 'contents of ' + arg : null
      return map[name] ?? null
    },
  }

  it('renders every built-in the milestone names', () => {
    const src = [
      'Repo: {{workspace}}',
      'Branch: {{git.branch}}',
      'OS: {{os}} / lang: {{lang}} / date: {{date}}',
      'Staged: {{git.diff.staged}}',
      'Selection: {{selection}}',
      'File: {{file packages/core/src/prompt-template.ts}}',
    ].join('\n')
    expect(render(src, BUILTINS)).toBe(
      [
        'Repo: /home/user/project',
        'Branch: feat/prompt-templates',
        'OS: linux / lang: en / date: 2027-01-02',
        'Staged: + const x = 1',
        'Selection: the selected lines',
        'File: contents of packages/core/src/prompt-template.ts',
      ].join('\n')
    )
  })

  it('fails UNRESOLVED naming the missing variable (fail-closed, no silent empty)', () => {
    const code = renderFail('branch: {{git.branch}}', { resolve: () => null })
    expect(code).toBe('UNRESOLVED')
  })

  it('reads plain values from vars without a resolver', () => {
    expect(render('hi {{who}}', { vars: { who: 'there' } })).toBe('hi there')
  })

  it('renders if/else on truthiness and each with index and item', () => {
    const src =
      '{{#if git.branch}}on {{git.branch}}{{else}}no branch{{/if}}\n' +
      '{{#each files}}{{index}}. {{item}}\n{{/each}}'
    const text = render(src, {
      vars: { files: ['a.ts', 'b.ts'] },
      resolve: (name) => (name === 'git.branch' ? 'main' : null),
    })
    expect(text).toBe('on main\n1. a.ts\n2. b.ts\n')
    const empty = render(src, {
      vars: { files: [] },
      resolve: () => null,
    })
    // Unresolved `git.branch` in the if-cond flips to the else arm; the
    // each over an empty list renders nothing.
    expect(empty).toBe('no branch\n')
  })

  it('includes partials from the context map', () => {
    const text = render('start {{> style}} end', {
      vars: {},
      partials: { style: '## Style\n- be brief' },
    })
    expect(text).toBe('start ## Style\n- be brief end')
  })
})

// ---------------------------------------------------------------------------
// "Templates render deterministically."
// ---------------------------------------------------------------------------

describe('determinism', () => {
  const SRC = '{{#if git.branch}}Branch {{git.branch}}{{/if}}\n{{#each files}}- {{item}}\n{{/each}}'
  const CTX: TemplateContext = {
    vars: { files: ['a', 'b'] },
    partials: {},
    resolve: (name) => (name === 'git.branch' ? 'main' : null),
  }

  it('renders byte-identical output across repeated runs', () => {
    const first = render(SRC, CTX)
    for (let i = 0; i < 5; i++) {
      expect(render(SRC, CTX)).toBe(first)
    }
  })

  it('preview text IS the render text, byte for byte, plus the token estimate', () => {
    const preview = previewTemplate(SRC, CTX)
    expect(preview.ok).toBe(true)
    if (!preview.ok) return
    expect(preview.text).toBe(render(SRC, CTX))
    expect(preview.tokens).toBeGreaterThan(0)
  })
})

// ---------------------------------------------------------------------------
// "Resource limits prevent runaway expansion."
// ---------------------------------------------------------------------------

describe('limits — the bombs', () => {
  it('rejects oversized template sources before parsing', () => {
    expect(MAX_TEMPLATE_CHARS).toBe(100_000)
    expect(renderFail('x'.repeat(MAX_TEMPLATE_CHARS + 1))).toBe('LIMIT')
  })

  it('rejects include chains deeper than MAX_INCLUDE_DEPTH', () => {
    expect(MAX_INCLUDE_DEPTH).toBe(8)
    const chain: Record<string, string> = { a: '{{> b}}' }
    let cur = 'b'
    for (let i = 0; i < 20; i++) {
      const next = 'p' + String(i)
      chain[cur] = '{{> ' + next + '}}'
      cur = next
    }
    chain[cur] = 'leaf'
    expect(renderFail('x {{> a}}', { partials: chain })).toBe('LIMIT')
  })

  it('rejects each over more than MAX_EACH_ITEMS iterations', () => {
    expect(MAX_EACH_ITEMS).toBe(100)
    const big: string[] = []
    for (let i = 0; i < MAX_EACH_ITEMS + 1; i++) big.push(String(i))
    expect(renderFail('{{#each rows}}{{item}}{{/each}}', { vars: { rows: big } })).toBe('LIMIT')
  })

  it('rejects output beyond MAX_OUTPUT_CHARS', () => {
    expect(MAX_OUTPUT_CHARS).toBe(200_000)
    const filler = 'y'.repeat(1000)
    const rows: string[] = []
    for (let i = 0; i < 250; i++) rows.push(filler)
    expect(renderFail('{{#each rows}}{{item}}{{/each}}', { vars: { rows } })).toBe('LIMIT')
  })

  it('rejects ASTs beyond MAX_AST_NODES', () => {
    // MAX_OUTPUT_CHARS caps the rendered bytes; the node cap stops a wide
    // source from being walked at all. 11000 single-char variable tags stay
    // under the source cap while tripping the node budget at parse time.
    expect(MAX_AST_NODES).toBe(10_000)
    let src = ''
    for (let i = 0; i < 11_000; i++) src += '{{a}}'
    expect(src.length).toBeLessThan(MAX_TEMPLATE_CHARS)
    const res = parseTemplate(src)
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('LIMIT')
  })

  it('aborts include-self recursion immediately', () => {
    expect(renderFail('{{> self}}', { partials: { self: '{{> self}}' } })).toBe('LIMIT')
  })
})

// ---------------------------------------------------------------------------
// "Escape rules preventing injection of delimiters."
// ---------------------------------------------------------------------------

describe('escape rules', () => {
  it('never re-parses resolved values (delimiter injection cannot recurse)', () => {
    const hostile = '{{#each rows}}{{item}}{{/each}}'
    const text = render('user said: {{note}}', { vars: { note: hostile } })
    // The variable's VALUE lands verbatim — it is not expanded as syntax.
    expect(text).toBe('user said: ' + hostile)
  })

  it('escapeTemplateText neutralizes delimiters for static template text', () => {
    const escaped = escapeTemplateText('normal {{x}} and {{#if y}} bits')
    // The escaped source parses to pure text — no tags survive the escape.
    const parsed = parseTemplate(escaped)
    expect(parsed.ok).toBe(true)
    if (!parsed.ok) return
    expect(parsed.ast.every((node) => node.kind === 'text')).toBe(true)
    // Round trip: the escaped source renders back to the original text.
    expect(render(escaped, { vars: { x: '1' } })).toBe('normal {{x}} and {{#if y}} bits')
  })

  it('escapes lone closing delimiters and backslashes too', () => {
    const escaped = escapeTemplateText('a }} b \\ c')
    expect(render(escaped)).toBe('a }} b \\ c')
  })
})

// ---------------------------------------------------------------------------
// "Typed user inputs (text, choice, file) with a form UI at insertion."
// (the core half: declared inputs + the fail-closed value validation the
//  insertion form collects against)
// ---------------------------------------------------------------------------

describe('typed inputs', () => {
  const INPUTS: TemplateInput[] = [
    { id: 'tone', kind: 'choice', required: true, options: ['terse', 'detailed'] },
    { id: 'focus', kind: 'text', required: false, default: 'the public API' },
    { id: 'spec', kind: 'file', required: true },
  ]

  it('accepts valid values and fills declared defaults', () => {
    const res = validateTemplateInputs(INPUTS, { tone: 'terse', spec: 'docs/skills-v2.md' })
    expect(res.ok).toBe(true)
    if (!res.ok) return
    expect(res.values.focus).toBe('the public API')
  })

  it('rejects missing required inputs, naming them', () => {
    const res = validateTemplateInputs(INPUTS, { spec: 'x.md' })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.code).toBe('INPUT')
    expect(res.missing).toEqual(['tone'])
  })

  it('rejects choice values outside the declared options', () => {
    const res = validateTemplateInputs(INPUTS, { tone: 'shouty', spec: 'x.md' })
    expect(res.ok).toBe(false)
  })

  it('rejects unknown value ids and non-string values (fail-closed)', () => {
    expect(validateTemplateInputs(INPUTS, { tone: 'terse', spec: 'x', nope: '1' }).ok).toBe(false)
    expect(validateTemplateInputs(INPUTS, { tone: 3, spec: 'x' }).ok).toBe(false)
  })

  it('rejects an empty string for a required input', () => {
    expect(validateTemplateInputs(INPUTS, { tone: '', spec: 'x.md' }).ok).toBe(false)
  })
})
