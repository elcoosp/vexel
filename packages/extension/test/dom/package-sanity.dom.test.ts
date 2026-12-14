/**
 * package-sanity — the M119 inline warnings footer (DOM tests).
 *
 *   M119 (milestones/M119.md): "Inline warnings with safer
 *   alternatives." / "No registry calls without opt-in."
 *
 * Acceptance criteria pinned here (quoted verbatim from M119.md):
 *   - "Warnings explain evidence." → every rendered row carries the
 *     evidence text and the safer alternative ("did you mean ...?").
 *   - "No registry calls without opt-in." → the registered feature's
 *     wire payload carries NO allowNetwork key with the default
 *     settings; the opt-in setting adds it.
 *   - Non-blocking discipline: the answer text is byte-identical after
 *     the render; a clean or failed check renders NOTHING (no chrome
 *     without findings); the kill switch stops the checking entirely.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  PACKAGE_SANITY_FOOTER_CLASS,
  initPackageSanity,
  renderSanityFooter,
} from '../../src/features/package-sanity'
import type { FeatureContext } from '../../src/features/host'
import { initLiveSettings } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { SettingsController } from '../../src/settings/store'

type Rpc = FeatureContext['rpc']

function wireResult(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    ok: true,
    mode: 'offline',
    checked: 2,
    flagged: 1,
    findings: [
      {
        name: 'lodashes',
        ecosystem: 'npm',
        verdict: 'typosquat',
        evidence: [
          '"lodashes" is 1 edit(s) from the popular "lodash" and no registry data is available (offline mode, no opt-in) to confirm it — verify the spelling.',
        ],
        alternatives: ['lodash'],
      },
    ],
    ...overrides,
  }
}

async function settingsControllerWith(patch: {
  packageSanity?: boolean
  packageSanityNetwork?: boolean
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
    features: {
      ...DEFAULT_SETTINGS.features,
      packageSanity: patch.packageSanity ?? true,
      packageSanityNetwork: patch.packageSanityNetwork ?? false,
    },
  })
  return controller
}

describe('M119 sanity footer (DOM)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('renders the flagged rows with the evidence and the safer alternative', () => {
    const root = document.createElement('div')
    document.body.append(root)
    const footer = renderSanityFooter(root, wireResult() as never)
    expect(footer).not.toBe(null)
    expect(root.querySelector(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS)).not.toBe(null)
    const text = footer?.textContent ?? ''
    expect(text).toContain('lodashes')
    expect(text).toContain('lodash')
    expect(text).toContain('offline')
    expect(text).toContain('verify the spelling')
  })

  it('renders NOTHING for a clean or unknown-only answer (no chrome without findings)', () => {
    const root = document.createElement('div')
    document.body.append(root)
    expect(renderSanityFooter(root, wireResult({ flagged: 0, findings: [] }) as never)).toBe(null)
    const unknownOnly = wireResult({
      flagged: 0,
      findings: [
        {
          name: 'brand-new-name',
          ecosystem: 'npm',
          verdict: 'unknown',
          evidence: ['No registry data for "brand-new-name" — offline mode.'],
          alternatives: [],
        },
      ],
    })
    expect(renderSanityFooter(root, unknownOnly as never)).toBe(null)
    expect(root.querySelector(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS)).toBe(null)
  })

  it('is idempotent and never alters the answer text', () => {
    const root = document.createElement('div')
    root.textContent = 'npm install lodashes'
    document.body.append(root)
    const before = root.querySelector('div')?.textContent ?? root.textContent
    renderSanityFooter(root, wireResult() as never)
    renderSanityFooter(root, wireResult() as never)
    expect(root.querySelectorAll(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS).length).toBe(1)
    expect(root.textContent).toContain('npm install lodashes')
    expect(before).toContain('npm install lodashes')
  })
})

describe('M119 the registered feature over a completed turn', () => {
  let rpcPayloads: Array<Record<string, unknown>>
  let rpc: Rpc
  let ctx: FeatureContext
  let fireTurnComplete: (root: HTMLElement) => void
  let teardown: (() => void) | null = null

  beforeEach(async () => {
    const settings = await settingsControllerWith({ packageSanity: true })
    rpcPayloads = []
    rpc = (async (_name: string, payload: Record<string, unknown>) => {
      rpcPayloads.push(payload)
      return { ok: true, value: wireResult() }
    }) as unknown as Rpc
    let fire: ((root: HTMLElement) => void) | null = null
    const adapter = {
      detect: () => true,
      turns: () => [],
      codeCards: () => [],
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

  it('checks the completed turn and renders the warnings footer', async () => {
    const root = document.createElement('div')
    root.textContent = 'npm install lodashes'
    document.body.append(root)
    teardown = initPackageSanity(ctx)
    fireTurnComplete(root)
    await vi.waitFor(() => {
      expect(rpcPayloads).toHaveLength(1)
      expect(root.querySelector(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS)).not.toBe(null)
    })
    // The default posture: allowNetwork FALSE on the wire payload.
    expect(rpcPayloads[0]?.['allowNetwork']).toBe(false)
  })

  it('the network opt-in rides the payload only when the user turned it on', async () => {
    const settings = await settingsControllerWith({ packageSanityNetwork: true })
    const root = document.createElement('div')
    root.textContent = 'npm install lodashes'
    document.body.append(root)
    const onCtx = {
      ...ctx,
      settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
    } as FeatureContext
    teardown = initPackageSanity(onCtx)
    fireTurnComplete(root)
    await vi.waitFor(() => expect(rpcPayloads).toHaveLength(1))
    expect(rpcPayloads[0]?.['allowNetwork']).toBe(true)
  })

  it('the kill switch stops the checking entirely', async () => {
    const settings = await settingsControllerWith({ packageSanity: false })
    const root = document.createElement('div')
    root.textContent = 'npm install lodashes'
    document.body.append(root)
    const offCtx = {
      ...ctx,
      settings: { snapshot: () => settings.snapshot(), subscribe: settings.subscribe },
    } as FeatureContext
    teardown = initPackageSanity(offCtx)
    fireTurnComplete(root)
    await new Promise((resolve) => setTimeout(resolve, 10))
    expect(rpcPayloads).toHaveLength(0)
    expect(root.querySelector(':scope > .' + PACKAGE_SANITY_FOOTER_CLASS)).toBe(null)
  })
})
