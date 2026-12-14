/**
 * answer-grounding — the M117 inline annotation footer (DOM tests).
 *
 *   M117 (milestones/M117.md): "Inline annotations with explanations and
 *   quick-fix suggestions." / "Annotations are non-blocking."
 *
 * Acceptance criteria pinned here (quoted verbatim from M117.md):
 *   - "Annotations are non-blocking." → the footer renders under the card
 *     and the card's code text is byte-identical after the check; the
 *     registered feature over a completed turn grounds every code card
 *     through the wire mock and answers skipped results with NO footer at
 *     all (no chrome without findings).
 *   - Kill switch: with `features.answerGrounding` off, the same turn
 *     produces zero wire calls and zero footers.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  GROUNDING_FOOTER_CLASS,
  initAnswerGrounding,
  renderGroundingFooter,
} from '../../src/features/answer-grounding'
import type { FeatureContext } from '../../src/features/host'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { SettingsController } from '../../src/settings/store'

type Rpc = FeatureContext['rpc']

function wireResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    language: 'ts',
    skipped: false,
    skipReason: null,
    checked: 2,
    annotations: [
      {
        kind: 'unknown-import',
        line: 1,
        text: './ghost-util.ts',
        message: "'./ghost-util.ts' does not resolve to a workspace file.",
        confidence: 'high',
        suggestion: null,
      },
      {
        kind: 'unknown-symbol',
        line: 3,
        text: 'estimateTokenz',
        message: "'estimateTokenz' is not declared in the workspace index.",
        confidence: 'medium',
        suggestion: 'estimateTokens',
      },
    ],
    truncated: false,
    elapsedMs: 1.2,
    ...overrides,
  }
}

function cardWithCode(
  code: string,
  lang = 'language-ts'
): { root: HTMLElement; codeEl: HTMLElement } {
  const root = document.createElement('div')
  const pre = document.createElement('pre')
  const codeEl = document.createElement('code')
  codeEl.className = lang
  codeEl.textContent = code
  pre.append(codeEl)
  root.append(pre)
  document.body.append(root)
  return { root, codeEl }
}

async function settingsControllerWith(patch: {
  answerGrounding?: boolean
}): Promise<SettingsController> {
  const controller = initLiveSettings({
    ports: {
      area: {
        async get() {
          return undefined
        },
        async set() {},
        async remove() {},
        onChange() {
          return () => undefined
        },
      },
    },
  })
  await controller.ready()
  await controller.applyPatch({
    features: { ...DEFAULT_SETTINGS.features, answerGrounding: patch.answerGrounding ?? true },
  })
  return controller
}

describe('M117 grounding footer (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the annotations with explanations, confidence and the suggestion', () => {
    const { root } = cardWithCode("import { ghost } from './ghost-util.ts'\nconst x = 1")
    const footer = renderGroundingFooter(root, wireResult() as never)
    expect(footer).not.toBe(null)
    expect(root.querySelector(':scope > .' + GROUNDING_FOOTER_CLASS)).not.toBe(null)
    const text = footer?.textContent ?? ''
    expect(text).toContain('./ghost-util.ts')
    expect(text).toContain('estimateTokens')
    expect(text).toContain('L1')
    expect(text).toContain('L3')
  })

  it('renders NOTHING for skipped or clean results (no chrome without findings)', () => {
    const { root } = cardWithCode('const clean = 1')
    expect(
      renderGroundingFooter(
        root,
        wireResult({ skipped: true, skipReason: 'no-index', annotations: [] }) as never
      )
    ).toBe(null)
    expect(renderGroundingFooter(root, wireResult({ annotations: [] }) as never)).toBe(null)
    expect(root.querySelector(':scope > .' + GROUNDING_FOOTER_CLASS)).toBe(null)
  })

  it('is idempotent: a re-render replaces the existing footer', () => {
    const { root } = cardWithCode('const x = 1')
    renderGroundingFooter(root, wireResult() as never)
    renderGroundingFooter(root, wireResult() as never)
    expect(root.querySelectorAll(':scope > .' + GROUNDING_FOOTER_CLASS).length).toBe(1)
  })

  it('the card code text is untouched (AC: annotations are non-blocking)', () => {
    const { root, codeEl } = cardWithCode("import { ghost } from './ghost-util.ts'")
    const before = codeEl.textContent
    renderGroundingFooter(root, wireResult() as never)
    expect(codeEl.textContent).toBe(before)
  })

  describe('the registered feature over a completed turn', () => {
    let rpcCalls: number
    let rpc: Rpc
    let ctx: FeatureContext
    let fireTurnComplete: (root: HTMLElement) => void
    let teardown: (() => void) | null = null

    beforeEach(async () => {
      const settings = await settingsControllerWith({ answerGrounding: true })
      rpcCalls = 0
      rpc = (async () => {
        rpcCalls += 1
        return { ok: true, value: wireResult() }
      }) as unknown as Rpc
      let fire: ((root: HTMLElement) => void) | null = null
      const adapter = {
        detect: () => true,
        turns: () => [],
        codeCards: (scope?: ParentNode) => {
          const root = (scope ?? document) as HTMLElement
          const codeEl = root.querySelector('code') as HTMLElement | null
          if (!codeEl) return []
          return [{ root, pre: root.querySelector('pre'), code: codeEl, lang: 'language-ts' }]
        },
        isStreaming: () => false,
        markActivity: () => undefined,
        turnState: () => 'unknown',
        onTurnComplete: (cb: (turn: { root: HTMLElement }) => void) => {
          fire = cb as (turn: { root: HTMLElement }) => void
          return () => {
            fire = null
          }
        },
        scrollRoot: () => ({ ok: false }),
        onTurnsChanged: () => () => undefined,
        composer: () => ({ ok: false }),
        submitButton: () => ({ ok: false }),
        composerAffordance: () => ({ ok: false }),
      } as unknown as SiteAdapter
      fireTurnComplete = (root: HTMLElement) => fire?.({ root } as never)
      ctx = {
        settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
        log: { warn: () => undefined, info: () => undefined, error: () => undefined } as never,
        rpc,
        adapter,
        scheduler: (fn: () => void) => fn(),
        ui: { notify: () => undefined },
      } as unknown as FeatureContext
    })

    afterEach(() => {
      teardown?.()
      teardown = null
      document.body.innerHTML = ''
    })

    it('grounds each fresh code card on turn completion', async () => {
      const { root } = cardWithCode("import { ghost } from './ghost-util.ts'")
      teardown = initAnswerGrounding(ctx)
      fireTurnComplete(root)
      await vi.waitFor(() => {
        expect(rpcCalls).toBe(1)
        expect(root.querySelector(':scope > .' + GROUNDING_FOOTER_CLASS)).not.toBe(null)
      })
    })

    it('checks a card only once (re-completions do not re-send)', async () => {
      const { root } = cardWithCode('const a = 1')
      teardown = initAnswerGrounding(ctx)
      fireTurnComplete(root)
      await vi.waitFor(() => expect(rpcCalls).toBe(1))
      fireTurnComplete(root)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(rpcCalls).toBe(1)
    })

    it('the kill switch stops the checking entirely', async () => {
      const settings = await settingsControllerWith({ answerGrounding: false })
      const { root } = cardWithCode('const a = 1')
      const offCtx = {
        ...ctx,
        settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
      } as FeatureContext
      teardown = initAnswerGrounding(offCtx)
      fireTurnComplete(root)
      await new Promise((resolve) => setTimeout(resolve, 10))
      expect(rpcCalls).toBe(0)
      expect(root.querySelector(':scope > .' + GROUNDING_FOOTER_CLASS)).toBe(null)
    })
  })
})
