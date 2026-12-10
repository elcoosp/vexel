/**
 * capability-matrix-surface — the M161 per-site feature matrix UI (options
 * page, DOM tests).
 *
 * ROADMAP.md §14 pins the milestone (see thread-library-sites.test.ts for
 * the verbatim ROADMAP row). Acceptance criterion pinned here (quoted
 * verbatim from milestones/M161.md):
 *   - "Matrix accurate (generated from adapters)." → the options surface
 *     renders EXACTLY the output of `buildAdapterFeatureMatrix` over the
 *     registered adapters — no hand-written capability claims. The rows
 *     carry the M7/M155 adapter ids and the five capability flags; the
 *     minimal M160 sets and the generic fallback's composer-only row
 *     render as generated.
 * Scope pinned here (quoted verbatim):
 *   - "Capability matrix UI in options." → one section, generated rows,
 *     a caption naming the generator (the docs-match-code discipline, in
 *     the UI too).
 */
import { describe, expect, it } from 'vitest'

import { renderCapabilityMatrix } from '../../src/adapters/capability-matrix-surface.ts'

async function mount(): Promise<ShadowRoot> {
  const root = document.createElement('div')
  root.id = 'matrix-root'
  document.body.append(root)
  await renderCapabilityMatrix(root)
  const host = document.querySelector('vexel-capability-matrix') as unknown as {
    shadowRoot: ShadowRoot
  }
  expect(host, 'matrix host mounted').toBeTruthy()
  return host.shadowRoot
}

describe('M161 — the capability matrix surface (options)', () => {
  it('renders one generated row per registered adapter (10 sites)', async () => {
    const shadow = await mount()
    const rows = [...shadow.querySelectorAll('tbody tr')]
    expect(rows).toHaveLength(10)
    const ids = rows.map((row) => row.querySelector('.adapter-id')?.textContent)
    expect(ids).toEqual([
      'google-ai-mode',
      'gemini',
      'chatgpt',
      'claude',
      'perplexity',
      'copilot',
      'mistral',
      'deepseek',
      'grok',
      'generic',
    ])
  })

  it('renders the capability cells from the generator, not hand-written claims', async () => {
    const shadow = await mount()
    const rows = [...shadow.querySelectorAll('tbody tr')]
    // The M160 minimal sets: copilot/mistral/deepseek/grok answer composer
    // + streaming only; the generic fallback answers composer only.
    const minimal = rows.find((row) => row.querySelector('.adapter-id')?.textContent === 'copilot')
    expect(minimal?.querySelectorAll('.cap.yes')).toHaveLength(2)
    expect(minimal?.querySelectorAll('.cap.no')).toHaveLength(3)
    const generic = rows.find((row) => row.querySelector('.adapter-id')?.textContent === 'generic')
    expect(generic?.querySelectorAll('.cap.yes')).toHaveLength(1)
    expect(generic?.querySelectorAll('.cap.no')).toHaveLength(4)
    // The full sets (M156–M159): composer + attachments + streaming +
    // code model, history honest-no.
    const chatgpt = rows.find((row) => row.querySelector('.adapter-id')?.textContent === 'chatgpt')
    expect(chatgpt?.querySelectorAll('.cap.yes')).toHaveLength(4)
  })

  it('names the generator in the caption (docs-match-code, in the UI)', async () => {
    const shadow = await mount()
    const caption = shadow.querySelector('.matrix-caption')
    expect(caption?.textContent).toContain('buildAdapterFeatureMatrix')
  })
})
