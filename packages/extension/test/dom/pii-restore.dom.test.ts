/**
 * pii-restore-overlay — the M116 answer overlay (DOM tests).
 *
 *   M116 (milestones/M116.md): "DOM overlay replacing placeholders in
 *   rendered answers and in copy actions (optional)." / "Visual indicator
 *   and toggle to show raw placeholders."
 *
 * Acceptance criteria pinned here (quoted verbatim from M116.md):
 *   - "Overlay never alters Google's DOM text permanently." → with the
 *     overlay live the placeholders render as the restored values inside
 *     indicator elements; after dispose (the kill switch, the feature
 *     unload) the host DOM is restored BYTE-EXACT — text nodes carry their
 *     original values again and no vexel-* element or style remains.
 *   - "Visual indicator and toggle to show raw placeholders." → every
 *     restored span is marked (role="note" + the aria label), and with
 *     `piiRestore.showRawPlaceholders` the indicator shows the raw
 *     <KIND_N> token instead of the value.
 *
 * The persistence rides injected fakes (an in-memory area + hex seal
 * ports) and the REAL settings controller over an in-memory storage port
 * (the settings-virtualization.test.ts seam); the pass runs through
 * initPiiRestoreWith — the same wiring initPiiRestore builds in content.
 */
import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import type { SiteAdapter } from '../../src/adapters/types'
import {
  PII_RESTORE_STORAGE_KEY,
  initPiiRestoreWith,
  type PiiRestoreDeps,
} from '../../src/features/pii-restore-overlay'
import { redactPii, emptyPiiMap } from '../../src/features/pii-redact'
import { currentPiiRestoreMap, publishPiiRestoreMap } from '../../src/features/pii-restore'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

const EMAIL = 'maria.torres@firma-madrid.es'

/** An in-memory storage port so the sealed ledger persists without Chrome. */
function memoryArea(): {
  area: NonNullable<PiiRestoreDeps['area']>
  dump: () => Record<string, unknown>
} {
  const raw: Record<string, unknown> = {}
  return {
    area: {
      async get(key: string) {
        return raw[key]
      },
      async set(key: string, value: unknown) {
        raw[key] = value
      },
      async remove(key: string) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
    dump: () => raw,
  }
}

/** A reversible hex codec standing in for the AES-GCM vault ports. */
function hexPorts(): { seal: PiiRestoreDeps['seal']; open: PiiRestoreDeps['open'] } {
  const hex = (plain: string): string =>
    Array.from(new TextEncoder().encode(plain))
      .map((b) => b.toString(16).padStart(2, '0'))
      .join('')
  const unhex = (ct: string): string => {
    const bytes = new Uint8Array(ct.length / 2)
    for (let i = 0; i < bytes.length; i++) bytes[i] = parseInt(ct.slice(i * 2, i * 2 + 2), 16)
    return new TextDecoder().decode(bytes)
  }
  return {
    seal: async (plain: string) => ({ iv: 'aiv', ct: hex(plain) }),
    open: async (env: { iv: string; ct: string }) => unhex(env.ct),
  }
}

/** A rendered answer turn carrying the placeholder the composer redacted. */
function adapterWithAnswer(answer: string): SiteAdapter {
  const root = document.createElement('div')
  root.className = 'vexel-test-turn'
  const text = document.createElement('p')
  text.textContent = answer
  root.append(text)
  document.body.append(root)
  return {
    detect: () => true,
    responseModel: () => ({
      adapter: 'google-ai-mode',
      turns: [
        {
          root,
          complete: true,
          userText: 'draft with the placeholder',
          blocks: [{ kind: 'text', provenance: 'reconstructed', text: answer }],
          anchors: [text],
        },
      ],
      coverage: { turns: 1, withBlocks: 1, detached: 0 },
    }),
  } as unknown as SiteAdapter
}

function depsWith(adapter: SiteAdapter, area: NonNullable<PiiRestoreDeps['area']>): PiiRestoreDeps {
  const ports = hexPorts()
  return {
    adapter,
    area,
    seal: ports.seal,
    open: ports.open,
    now: () => 1_750_000_000_000,
  }
}

async function settingsWith(patch: Partial<typeof DEFAULT_SETTINGS.piiRestore>): Promise<void> {
  const controller = initLiveSettings({ ports: memoryArea().area })
  await controller.ready()
  await controller.applyPatch({
    piiRestore: { ...DEFAULT_SETTINGS.piiRestore, ...patch },
  })
}

/** The fold→persist path is coalesced through the microtask queue. */
async function settle(): Promise<void> {
  await new Promise((resolve) => setTimeout(resolve, 0))
  await new Promise((resolve) => setTimeout(resolve, 0))
}

describe('M116 — "Overlay never alters Google\'s DOM text permanently."', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('restores the host DOM byte-exact after dispose', async () => {
    await settingsWith({ enabled: true })
    const answer = 'The report went to <EMAIL_1> last night.'
    const adapter = adapterWithAnswer(answer)
    const { area } = memoryArea()
    publishPiiRestoreMap(redactPii('mail ' + EMAIL, emptyPiiMap()).map)
    const dispose = initPiiRestoreWith(depsWith(adapter, area))

    // Live: the placeholder is replaced by the value inside an indicator.
    const value = document.querySelector('vexel-pii-value')
    expect(value?.textContent).toBe(EMAIL)
    expect(document.querySelector('p')?.textContent).not.toContain('<EMAIL_1>')

    dispose()
    // Byte-exact: the original text node value is back, no vexel DOM left.
    expect(document.querySelector('p')?.textContent).toBe(answer)
    expect(document.querySelector('vexel-pii-value')).toBeNull()
    expect(document.querySelector('style[data-vexel-pii-restore]')).toBeNull()
  })

  it('the visual indicator marks every restored span (role + label)', async () => {
    await settingsWith({ enabled: true })
    const adapter = adapterWithAnswer('sent to <EMAIL_1> and <PHONE_1>.')
    const { area } = memoryArea()
    publishPiiRestoreMap(redactPii('mail ' + EMAIL + ' call +34 611 234 567', emptyPiiMap()).map)
    const dispose = initPiiRestoreWith(depsWith(adapter, area))
    const restored = document.querySelectorAll('vexel-pii-value')
    expect(restored).toHaveLength(2)
    for (const el of restored) {
      expect(el.getAttribute('role')).toBe('note')
      expect(el.getAttribute('aria-label')).not.toBe('')
      expect(el.getAttribute('data-vexel-ui')).toBe('true')
    }
    dispose()
  })

  it('the raw-placeholder toggle shows the <KIND_N> token, not the value', async () => {
    await settingsWith({ enabled: true, showRawPlaceholders: true })
    const adapter = adapterWithAnswer('The report went to <EMAIL_1> last night.')
    const { area } = memoryArea()
    publishPiiRestoreMap(redactPii('mail ' + EMAIL, emptyPiiMap()).map)
    const dispose = initPiiRestoreWith(depsWith(adapter, area))
    const value = document.querySelector('vexel-pii-value')
    expect(value?.textContent).toBe('<EMAIL_1>')
    expect(value?.textContent).not.toBe(EMAIL)
    dispose()
  })

  it('no map → no overlay (the pass leaves the site untouched)', async () => {
    await settingsWith({ enabled: true })
    const answer = 'Nothing redacted here, no placeholders.'
    const adapter = adapterWithAnswer(answer)
    const { area } = memoryArea()
    const dispose = initPiiRestoreWith(depsWith(adapter, area))
    expect(document.querySelector('vexel-pii-value')).toBeNull()
    expect(document.querySelector('p')?.textContent).toBe(answer)
    dispose()
  })
})

describe('M116 — "Original values never leave the device." (persistence)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  afterEach(() => {
    document.body.innerHTML = ''
  })

  it('the sealed envelope in storage carries no plaintext value', async () => {
    await settingsWith({ enabled: true })
    const adapter = adapterWithAnswer('irrelevant for the store')
    const { area, dump } = memoryArea()
    const dispose = initPiiRestoreWith(depsWith(adapter, area))
    // The fold (published AFTER init — the detector's watch seam) lands
    // in the registry and the coalesced persist writes the sealed envelope.
    publishPiiRestoreMap(redactPii('mail ' + EMAIL, emptyPiiMap()).map)
    await settle()
    const stored = dump()[PII_RESTORE_STORAGE_KEY] as { enc: { ct: string } } | undefined
    expect(stored).toBeDefined()
    expect(JSON.stringify(stored)).not.toContain(EMAIL)
    dispose()
  })

  it('a fresh init loads the ledger back (restore survives a reload)', async () => {
    await settingsWith({ enabled: true })
    const { area } = memoryArea()
    const adapter = adapterWithAnswer('no-op')
    const first = initPiiRestoreWith(depsWith(adapter, area))
    publishPiiRestoreMap(redactPii('mail ' + EMAIL, emptyPiiMap()).map)
    await settle()
    first()
    // The dispose cleared the memory map; the NEW instance restores it
    // from the sealed envelope.
    expect(getSettingsSnapshot().piiRestore.enabled).toBe(true)
    const second = initPiiRestoreWith(depsWith(adapter, area))
    await settle()
    expect(currentPiiRestoreMap().entries.length).toBeGreaterThan(0)
    second()
  })
})
