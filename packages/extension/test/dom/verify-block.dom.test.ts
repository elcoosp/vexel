/**
 * verify-block — the M118 Verify action footer (DOM tests).
 *
 *   M118 (milestones/M118.md): "Result badge and expandable output; link
 *   to apply." / "Verification never modifies the real workspace."
 *
 * Acceptance criteria pinned here (quoted verbatim from M118.md):
 *   - "Result badge and expandable output" → the badge renders the
 *     honest status vocabulary with the duration and the cache
 *     provenance; the diagnostics render as an expandable body only
 *     when there are findings; a pass answers a badge with no
 *     diagnostics chrome.
 *   - "link to apply" → the footer's apply link forwards the click to
 *     the card's existing save-to-file trigger (the write path stays
 *     behind code-save's pipeline); without a save trigger the link
 *     renders disabled with the honest title.
 *   - "Verification never modifies the real workspace" → the card's
 *     code text is byte-identical after the render; the surface never
 *     writes anything outside its own footer/trigger nodes.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  VERIFY_FOOTER_CLASS,
  VERIFY_TRIGGER_CLASS,
  initVerifyBlock,
  renderVerifyFooter,
  verifyBadgeLabel,
} from '../../src/features/verify-block'
import type { FeatureContext } from '../../src/features/host'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { SettingsController } from '../../src/settings/store'

type Rpc = FeatureContext['rpc']

function wireResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    language: 'ts',
    status: 'fail',
    exitCode: 2,
    findings: [
      'src/index.ts(1,7): error TS2322: Type "string" is not assignable to type "number".',
    ],
    truncated: false,
    cached: false,
    durationMs: 5120,
    elapsedMs: 5200,
    toolchain: 'tsc',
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
  verifyBlock?: boolean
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
    features: { ...DEFAULT_SETTINGS.features, verifyBlock: patch.verifyBlock ?? true },
  })
  return controller
}

describe('M118 verify badge (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the badge with the honest status and the duration', () => {
    const { root } = cardWithCode('const x: number = "1"')
    const footer = renderVerifyFooter(root, wireResult() as never)
    expect(footer).not.toBe(null)
    expect(root.querySelector(':scope > .' + VERIFY_FOOTER_CLASS)).not.toBe(null)
    const badge = root.querySelector('.vexel-verify-badge')
    expect(badge?.getAttribute('data-verify-status')).toBe('fail')
    expect(badge?.textContent).toContain(verifyBadgeLabel('fail'))
    expect(badge?.textContent).toContain('5.1s')
  })

  it('a pass answers a badge with the cache provenance and no diagnostics', () => {
    const { root } = cardWithCode('const x = 1')
    renderVerifyFooter(
      root,
      wireResult({ status: 'pass', exitCode: 0, findings: [], durationMs: 4210 }) as never
    )
    const badge = root.querySelector('.vexel-verify-badge')
    expect(badge?.textContent).toContain(verifyBadgeLabel('pass'))
    expect(root.querySelector('.vexel-verify-diagnostics')).toBe(null)
    renderVerifyFooter(
      root,
      wireResult({
        status: 'pass',
        exitCode: 0,
        findings: [],
        durationMs: 12,
        cached: true,
      }) as never
    )
    expect(root.querySelector('.vexel-verify-badge')?.textContent).toContain('cached')
  })

  it('findings render as an expandable diagnostics body', () => {
    const { root } = cardWithCode('const x: number = "1"')
    renderVerifyFooter(root, wireResult() as never)
    const details = root.querySelector('.vexel-verify-diagnostics')
    expect(details).not.toBe(null)
    expect(details?.querySelector('summary')?.textContent).toBeTruthy()
    expect(details?.textContent).toContain('TS2322')
  })

  it('the apply link forwards to the card save trigger when mounted', () => {
    const { root } = cardWithCode('const x = 1')
    // A fake code-save trigger: the light container + the open shadow
    // root with one vx-button inside (the code-save mount shape).
    const container = document.createElement('div')
    container.setAttribute('data-vexel-save', 'true')
    const shadow = container.attachShadow({ mode: 'open' })
    const saveBtn = document.createElement('vx-button')
    let clicks = 0
    saveBtn.addEventListener('click', () => {
      clicks += 1
    })
    shadow.append(saveBtn)
    root.append(container)
    renderVerifyFooter(root, wireResult() as never)
    const apply = root.querySelector('.vexel-verify-apply') as HTMLAnchorElement | null
    expect(apply).not.toBe(null)
    expect(apply?.getAttribute('aria-disabled')).toBe(null)
    apply?.click()
    expect(clicks).toBe(1)
    // The save trigger itself decides what happens next — the verify
    // surface never writes.
    expect(root.querySelector('[data-vexel-written]')).toBe(null)
  })

  it('without a save trigger the apply link renders disabled with a title', () => {
    const { root } = cardWithCode('const x = 1')
    renderVerifyFooter(root, wireResult() as never)
    const apply = root.querySelector('.vexel-verify-apply') as HTMLAnchorElement | null
    expect(apply?.getAttribute('aria-disabled')).toBe('true')
    expect(apply?.title).toContain('Save flow unavailable')
  })

  it('the card code text is untouched (AC: the real workspace is never modified)', () => {
    const { root, codeEl } = cardWithCode('const x: number = "1"')
    const before = codeEl.textContent
    renderVerifyFooter(root, wireResult() as never)
    expect(codeEl.textContent).toBe(before)
  })

  it('is idempotent: a re-render replaces the existing footer', () => {
    const { root } = cardWithCode('const x = 1')
    renderVerifyFooter(root, wireResult() as never)
    renderVerifyFooter(root, wireResult() as never)
    expect(root.querySelectorAll(':scope > .' + VERIFY_FOOTER_CLASS).length).toBe(1)
  })
})

describe('M118 the registered feature over a completed turn', () => {
  let rpcCalls: number
  let rpc: Rpc
  let ctx: FeatureContext
  let fireTurnComplete: (root: HTMLElement) => void
  let teardown: (() => void) | null = null

  beforeEach(async () => {
    const settings = await settingsControllerWith({ verifyBlock: true })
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
        return [
          { root, pre: root.querySelector('pre'), code: codeEl, lang: codeEl.className || null },
        ]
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

  it('mounts one Verify trigger per fresh supported card on turn completion', async () => {
    const { root } = cardWithCode('const x = 1')
    teardown = initVerifyBlock(ctx)
    fireTurnComplete(root)
    await vi.waitFor(() => {
      expect(root.querySelector('.' + VERIFY_TRIGGER_CLASS)).not.toBe(null)
      // The vx-button rides the open shadow root (the M30 primitive).
      expect(
        root.querySelector('.' + VERIFY_TRIGGER_CLASS)?.shadowRoot?.querySelector('vx-button')
      ).not.toBe(null)
    })
    // The spawn is user-initiated: no wire call until the click.
    expect(rpcCalls).toBe(0)
    const trigger = root.querySelector('.' + VERIFY_TRIGGER_CLASS)
    const btn = trigger?.shadowRoot?.querySelector('vx-button')
    btn?.click()
    await vi.waitFor(() => {
      expect(rpcCalls).toBe(1)
      expect(root.querySelector(':scope > .' + VERIFY_FOOTER_CLASS)).not.toBe(null)
    })
  })

  it('mounts a card only once (re-completions do not grow triggers)', async () => {
    const { root } = cardWithCode('const a = 1')
    teardown = initVerifyBlock(ctx)
    fireTurnComplete(root)
    await vi.waitFor(() => expect(root.querySelectorAll('.' + VERIFY_TRIGGER_CLASS).length).toBe(1))
    fireTurnComplete(root)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(root.querySelectorAll('.' + VERIFY_TRIGGER_CLASS).length).toBe(1)
  })

  it('the kill switch stops the mounting entirely', async () => {
    const settings = await settingsControllerWith({ verifyBlock: false })
    const { root } = cardWithCode('const a = 1')
    const offCtx = {
      ...ctx,
      settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
    } as FeatureContext
    teardown = initVerifyBlock(offCtx)
    fireTurnComplete(root)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(root.querySelector('.' + VERIFY_TRIGGER_CLASS)).toBe(null)
    expect(rpcCalls).toBe(0)
  })

  it('unsupported languages mount no trigger (no recipe, no spawn)', async () => {
    const { root } = cardWithCode('# just text', 'language-markdown')
    teardown = initVerifyBlock(ctx)
    fireTurnComplete(root)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(root.querySelector('.' + VERIFY_TRIGGER_CLASS)).toBe(null)
    expect(rpcCalls).toBe(0)
  })
})
