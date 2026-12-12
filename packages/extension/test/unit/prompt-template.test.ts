/**
 * M87 — the extension-side template insertion model (the pure half of the
 * prompt template feature: the form model, the workspace resolver port,
 * and the insertion plan whose preview IS the payload).
 *
 * milestones/M87.md scope, quoted verbatim:
 *   - "Typed user inputs (text, choice, file) with a form UI at insertion."
 *   - "Preview with resolved values and token estimate."
 *
 * The acceptance criterion pinned here (quoted where the test enforces
 * it):
 *   - "Preview equals inserted text." — planTemplateInsertion returns ONE
 *     text and the surface inserts exactly that string; the test pins the
 *     equality structurally (the plan carries no second rendering) and
 *     behaviorally (the insert path writes the same bytes the preview
 *     returned, for both the composer and the clipboard fallback).
 */
import { describe, expect, it } from 'vitest'
import {
  buildTemplateForm,
  insertRenderedTemplate,
  planTemplateInsertion,
  templateValueSourceResolver,
  TEMPLATE_INSERT_EVENT,
  type TemplateValueSource,
} from '../../src/features/prompt-template.ts'
import { renderTemplate } from '@vexel/core'

const VALUE_SOURCE: TemplateValueSource = {
  workspace: '/home/user/project',
  gitBranch: 'feat/prompt-templates',
  gitDiffStaged: '+ const x = 1',
  selection: 'the selected lines',
  date: '2027-01-02',
  os: 'linux',
  lang: 'en',
  readFile: (p) => (p === 'docs/spec.md' ? '# The spec' : null),
}

const INPUTS = [
  { id: 'tone', kind: 'choice' as const, required: true, options: ['terse', 'detailed'] },
  { id: 'focus', kind: 'text' as const, default: 'the public API' },
]

const TEMPLATE = [
  'Review {{focus}} on branch {{git.branch}}.',
  '{{#if selection}}Selected: {{selection}}{{/if}}',
  'Tone: {{tone}}.',
  'Spec: {{file docs/spec.md}}',
].join('\n')

describe('template insertion model (M87)', () => {
  it('plans an insertion whose text is the preview render, byte for byte', () => {
    const plan = planTemplateInsertion({
      source: TEMPLATE,
      inputs: INPUTS,
      values: { tone: 'terse', focus: '' },
      valueSource: VALUE_SOURCE,
    })
    expect(plan.ok).toBe(true)
    if (!plan.ok) return
    // The plan's text equals an independent core render over the same
    // context — the preview and the payload are one rendering.
    const independent = renderTemplate(TEMPLATE, {
      ...templateValueSourceResolver(VALUE_SOURCE),
      vars: { tone: 'terse', focus: 'the public API' },
    })
    expect(independent.ok).toBe(true)
    if (!independent.ok) return
    expect(plan.text).toBe(independent.text)
    expect(plan.tokens).toBeGreaterThan(0)
    expect(plan.text).toContain('feat/prompt-templates')
    expect(plan.text).toContain('Spec: # The spec')
    expect(plan.text).toContain('the public API')
  })

  it('routes INPUT failures with the missing required ids', () => {
    const plan = planTemplateInsertion({
      source: TEMPLATE,
      inputs: INPUTS,
      values: {},
      valueSource: VALUE_SOURCE,
    })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('INPUT')
    expect(plan.missing).toEqual(['tone'])
  })

  it('routes UNRESOLVED when the workspace value is unavailable', () => {
    const plan = planTemplateInsertion({
      source: TEMPLATE,
      inputs: INPUTS,
      values: { tone: 'terse', focus: '' },
      valueSource: { ...VALUE_SOURCE, gitBranch: null },
    })
    expect(plan.ok).toBe(false)
    if (plan.ok) return
    expect(plan.code).toBe('UNRESOLVED')
    expect(plan.reason).toContain('git.branch')
  })

  it('builds the form model with defaults prefilled and choice options', () => {
    const form = buildTemplateForm(INPUTS)
    expect(form).toHaveLength(2)
    expect(form[0]).toEqual({
      id: 'tone',
      kind: 'choice',
      label: 'tone',
      required: true,
      initial: '',
      options: ['terse', 'detailed'],
    })
    expect(form[1].initial).toBe('the public API')
    expect(form[1].required).toBe(false)
  })
})

describe('the insert path (M87: "Preview equals inserted text")', () => {
  const RENDERED = 'Review the public API on branch main.'

  function fakeComposer(): { el: HTMLTextAreaElement; dispatched: string[] } {
    // The unit project is node-environment: a minimal TEXTAREA-shaped
    // object stands in for the composer (no document needed).
    const dispatched: string[] = []
    const el = {
      tagName: 'TEXTAREA',
      value: 'existing prompt',
      dispatchEvent: (e: Event) => {
        dispatched.push(e.type)
        return true
      },
    } as unknown as HTMLTextAreaElement
    return { el, dispatched }
  }

  it('inserts exactly the planned text into the composer', () => {
    const { el, dispatched } = fakeComposer()
    const notified: Array<{ title: string; kind: string }> = []
    const outcome = insertRenderedTemplate(RENDERED, {
      activeInput: () => el,
      notify: (title, kind) => notified.push({ title, kind }),
      clipboard: { writeText: () => Promise.resolve() },
    })
    expect(outcome).toBe('inserted')
    expect(el.value).toBe('existing prompt\n\n' + RENDERED)
    expect(dispatched).toEqual(['input'])
    expect(notified[0].kind).toBe('success')
  })

  it('falls back to the clipboard with the SAME text when no composer is reachable', async () => {
    const written: string[] = []
    const notified: Array<{ title: string; kind: string }> = []
    const outcome = insertRenderedTemplate(RENDERED, {
      activeInput: () => null,
      notify: (title, kind) => notified.push({ title, kind }),
      clipboard: {
        writeText: (t) => {
          written.push(t)
          return Promise.resolve()
        },
      },
    })
    expect(outcome).toBe('copied')
    expect(written).toEqual([RENDERED])
    expect(notified[0].kind).toBe('success')
  })

  it('exposes the insert event name for the surface dispatch', () => {
    expect(TEMPLATE_INSERT_EVENT).toBe('vexel-template-insert')
  })
})
