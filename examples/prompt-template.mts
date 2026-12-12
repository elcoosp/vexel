/**
 * M87 example — the prompt template engine end to end, without the
 * extension: the logic-light parser (variables, conditionals, includes),
 * the built-in vocabulary through the resolver port, the typed inputs
 * with defaults, the resource limits refusing the bombs, and the preview
 * that IS the inserted text (plus the M42 token estimate).
 *
 * Run: node examples/prompt-template.mts
 */

import {
  escapeTemplateText,
  parseTemplate,
  previewTemplate,
  renderTemplate,
  validateTemplateInputs,
  type TemplateInput,
} from '../packages/core/src/prompt-template.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The engine: variables, conditionals, includes — no code execution.
section('1. parse and render a review template')
const TEMPLATE = [
  'You are reviewing "{{focus}}" in {{workspace}}.',
  '{{#if git.branch}}Branch: {{git.branch}}{{else}}No branch (detached).{{/if}}',
  '',
  'Staged diff (apply before reviewing):',
  '```',
  '{{git.diff.staged}}',
  '```',
  '{{#each files}}- {{index}}. {{item}}{{/each}}',
  '',
  '{{> style}}',
].join('\n')

const parsed = parseTemplate(TEMPLATE)
if (!parsed.ok) throw new Error(parsed.reason)
console.log('AST kinds:', parsed.ast.map((n) => n.kind).join(', '))

// The declared inputs are collected first (the form) — their values ride
// `vars` ahead of the workspace resolver.
const INPUTS: TemplateInput[] = [
  { id: 'focus', kind: 'text', required: true, prompt: 'What should the review focus on?' },
  { id: 'tone', kind: 'choice', required: true, options: ['terse', 'detailed'] },
  { id: 'includeTests', kind: 'text', default: 'yes' },
]
const collected = validateTemplateInputs(INPUTS, { focus: 'the public API', tone: 'terse' })
if (!collected.ok) throw new Error(collected.reason)

const ctx = {
  vars: {
    ...collected.values,
    files: ['packages/core/src/prompt-template.ts', 'docs/adr/0079-prompt-template-format.md'],
  },
  partials: { style: 'Style: cite exact paths; be terse; propose the smallest fix.' },
  resolve: (name: string, arg: string | null): unknown => {
    const map: Record<string, string> = {
      workspace: '/home/user/vexel',
      'git.branch': 'feat/prompt-templates',
      'git.diff.staged': '+ export function renderTemplate(...)',
      selection: '',
      date: '2027-01-02',
      os: 'linux',
      lang: 'en',
    }
    if (name === 'file') return arg !== null ? '// contents of ' + arg : null
    return map[name] ?? null
  },
}

const rendered = renderTemplate(TEMPLATE, ctx)
if (!rendered.ok) throw new Error(rendered.code + ': ' + rendered.reason)
console.log('--- rendered ---')
console.log(rendered.text)

// ---------------------------------------------------------------------------
// 2. Determinism + the preview that equals the inserted text.
section('2. preview == inserted text (rendered twice, byte-identical)')
const again = renderTemplate(TEMPLATE, ctx)
if (!again.ok) throw new Error(again.reason)
console.log('deterministic:', again.text === rendered.text)

const preview = previewTemplate(TEMPLATE, ctx)
if (!preview.ok) throw new Error(preview.reason)
console.log('preview text === render text:', preview.text === rendered.text)
console.log('token estimate (M42):', preview.tokens)

// ---------------------------------------------------------------------------
// 3. Typed inputs were collected before the render (the form model
//    validates collected values fail-closed).
section('3. typed inputs (text/choice) with defaults')
console.log('values after defaults:', collected.values)

// ---------------------------------------------------------------------------
// 4. Escape rules: values never re-parse; escapeTemplateText for sources.
section('4. delimiter injection is impossible')
const hostile = '{{#each rows}}{{item}}{{/each}}'
const injected = renderTemplate('user note: {{note}}', { vars: { note: hostile } })
if (!injected.ok) throw new Error(injected.reason)
console.log('value rendered verbatim:', injected.text)

const escaped = escapeTemplateText('literal {{braces}} and a \\ backslash')
const roundTrip = renderTemplate(escaped)
if (!roundTrip.ok) throw new Error(roundTrip.reason)
console.log('escaped round trip:', roundTrip.text)

// ---------------------------------------------------------------------------
// 5. The limits: every bomb fails typed, in bounded time.
section('5. resource limits refuse runaway expansion')
const bombs: Array<[string, () => string]> = [
  [
    'deep include chain',
    () => {
      const chain: Record<string, string> = { a: '{{> b}}' }
      let cur = 'b'
      for (let i = 0; i < 20; i++) {
        chain[cur] = '{{> p' + String(i) + '}}'
        cur = 'p' + String(i)
      }
      chain[cur] = 'leaf'
      const res = renderTemplate('x {{> a}}', { partials: chain })
      return res.ok ? 'rendered?!' : res.code
    },
  ],
  [
    'wide each loop',
    () => {
      const rows: string[] = []
      for (let i = 0; i < 500; i++) rows.push('row ' + String(i))
      const res = renderTemplate('{{#each rows}}{{item}}{{/each}}', { vars: { rows } })
      return res.ok ? 'rendered?!' : res.code
    },
  ],
  [
    'self-recursing partial',
    () => {
      const res = renderTemplate('{{> self}}', { partials: { self: '{{> self}}' } })
      return res.ok ? 'rendered?!' : res.code
    },
  ],
]
for (const [name, run] of bombs) {
  console.log(name, '->', run())
}

// ---------------------------------------------------------------------------
// 6. The extension-side insertion model (preview equals inserted text).
section('6. the insertion model: plan once, insert those bytes')
console.log('(pinned by packages/extension/test/unit/prompt-template.test.ts —')
console.log(' planTemplateInsertion returns ONE text and the composer receives exactly it.)')
