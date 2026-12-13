/**
 * M4 (milestones/M4.md) — the settings store on top of the M3 facade.
 *
 * M4.md scope pins:
 *   "Live propagation: content features read via `settings.watch` and apply
 *   without reload (toggle virtualization mid-session must restore pruned
 *   turns)."
 *   "Settings import/export JSON with schema validation and diff preview
 *   before apply."
 *   "Add `chrome.storage.managed` read path (read-only keys) so M149
 *   enterprise policy needs no refactor."
 *
 * Acceptance criterion pinned here and in the bench:
 *   - "Changing a setting in the options page changes behavior in an open AI
 *     Mode tab within 200 ms without reload." (watch -> subscriber latency)
 */
import { describe, expect, it, vi } from 'vitest'
import { DEFAULT_SETTINGS, type VexelSettings } from '../../src/settings/schema'
import {
  SETTINGS_KEY,
  createSettingsController,
  type SettingsControllerPorts,
} from '../../src/settings/store'

/**
 * The controller speaks `StorageAreaPort`, not chrome.*; tests build the
 * ports from plain objects (same pattern as the M3 facade suite).
 */
function controllerWith(
  initial: Record<string, unknown>,
  managed: Record<string, unknown> = {},
  now: () => number = () => 1
): { controller: ReturnType<typeof createSettingsController>; raw: Record<string, unknown> } {
  const raw = initial
  const ports: SettingsControllerPorts = {
    area: {
      async get(key) {
        return raw[key]
      },
      async set(key, value) {
        raw[key] = value
      },
      async remove(key) {
        delete raw[key]
      },
      onChange() {
        return () => undefined
      },
    },
    managedArea: {
      async get(key) {
        return managed[key]
      },
      async set() {},
      async remove() {},
    },
    now,
  }
  return { controller: createSettingsController(ports), raw }
}

describe('M4 — settings controller: defaults, patch, import, watch', () => {
  it('serves defaults when nothing is stored and writes the versioned envelope on first save', async () => {
    const { controller, raw } = controllerWith({})
    const settings = await controller.ready()
    expect(settings.input.pasteThreshold).toBe(8000)

    const res = await controller.applyPatch({ repair: { enabled: false } })
    expect(res.ok).toBe(true)
    if (res.ok) expect(res.value.repair.enabled).toBe(false)

    const envelope = raw[SETTINGS_KEY] as {
      __vexelStore: number
      version: number
      data: VexelSettings
    }
    expect(envelope.__vexelStore).toBe(1)
    // v5 (M132): the voice (M131) and audio (M132) sections joined the doc;
    // v6 (M96): the automation section (the global kill switch) joined it;
    // every additive bump rides the same backfill migration.
    expect(envelope.version).toBe(6)
    expect(envelope.data.repair.enabled).toBe(false)
  })

  it('migrates a v1 envelope missing the M60 shortcut leaves without resetting the user doc', async () => {
    // M60 added four remappable rail shortcuts. A pre-M60 stored doc lacks
    // those leaves; migration 1 backfills their defaults and preserves
    // everything the user set (the facade answers schema-mismatch with a
    // full reset — the backfill is what keeps the upgrade lossless).
    const stored = JSON.parse(JSON.stringify(DEFAULT_SETTINGS)) as Record<string, unknown>
    const shortcuts = stored.shortcuts as Record<string, unknown>
    delete shortcuts.nextPrompt
    delete shortcuts.prevPrompt
    delete shortcuts.nextCodeBlock
    delete shortcuts.prevCodeBlock
    shortcuts.scrollLastPrompt = 'Alt+ArrowUp' // the user's own remap survives
    const envelope = { __vexelStore: 1, version: 1, updatedAt: 1, data: stored }
    const { controller } = controllerWith({ [SETTINGS_KEY]: envelope })
    const settings = await controller.ready()
    expect(settings.shortcuts.scrollLastPrompt).toBe('Alt+ArrowUp')
    expect(settings.shortcuts.nextPrompt).toBe('Ctrl+Alt+ArrowDown')
    expect(settings.shortcuts.prevPrompt).toBe('Ctrl+Alt+ArrowUp')
    expect(settings.shortcuts.nextCodeBlock).toBe('Ctrl+Alt+ArrowRight')
    expect(settings.shortcuts.prevCodeBlock).toBe('Ctrl+Alt+ArrowLeft')
    expect(settings.general.language).toBe('auto')
  })

  it('migrates a v0.3.x profile: legacy locale / cache flag / paired token seed the settings doc', async () => {
    const { controller, raw } = controllerWith({
      'vexel:locale': 'fr',
      'vexel:thread-cache-enabled': true,
      bridgeToken: 'pair-me',
    })
    const settings = await controller.ready()
    expect(settings.general.language).toBe('fr')
    expect(settings.privacy.threadCacheOptIn).toBe(true)
    expect(settings.bridge.pairingStatus).toBe('paired')
    // Hydration persists the seeded doc (the facade envelope format).
    const envelope = raw[SETTINGS_KEY] as { data: VexelSettings }
    expect(envelope.data.general.language).toBe('fr')
  })

  it('normalizeSettingsLocale stays in lockstep with i18n.normalizeLocale (BUG-32 matrix)', async () => {
    const { normalizeLocale } = await import('../../src/i18n')
    const { normalizeSettingsLocale } = await import('../../src/settings/store')
    const samples = [
      'fr',
      'fr-FR',
      'es',
      'es-419',
      'de-DE',
      'pt',
      'pt-PT',
      'pt-BR',
      'ja',
      'zh',
      'zh-CN',
      'zh-TW',
      'zh-HK',
      'zh-Hant',
      'ko-KR',
      'en-GB',
      'it',
      'sv',
    ]
    for (const sample of samples) {
      expect(
        normalizeSettingsLocale(sample),
        `settings seed mapping diverges from i18n for ${sample}`
      ).toBe(normalizeLocale(sample))
    }
  })

  it('rejects an invalid patch with the precise issue list and does not write', async () => {
    const { controller, raw } = controllerWith({})
    await controller.ready()
    const res = await controller.applyPatch({ input: { pasteThreshold: -1 } })
    expect(res.ok).toBe(false)
    if (res.ok) return
    expect(res.issues[0]?.path).toBe('input.pasteThreshold')
    expect(raw[SETTINGS_KEY]).toBeUndefined()
  })

  it('rejects an invalid import atomically; a valid import applies with the diff preview', async () => {
    const { controller } = controllerWith({})
    await controller.ready()

    const bad = await controller.applyImport({ repair: { enabled: 'sometimes' } })
    expect(bad.ok).toBe(false)

    const good = await controller.applyImport({
      input: { pasteThreshold: 20000 },
      privacy: { threadCacheOptIn: true },
    })
    expect(good.ok).toBe(true)
    if (good.ok) {
      expect(good.diff.map((d) => d.path).sort()).toEqual([
        'input.pasteThreshold',
        'privacy.threadCacheOptIn',
      ])
    }
    const snapshot = await controller.getEffective()
    expect(snapshot.input.pasteThreshold).toBe(20000)
  })

  it('exports JSON that round-trips through applyImport', async () => {
    const { controller } = controllerWith({})
    await controller.ready()
    await controller.applyPatch({ virtualization: { keepRecentTurns: 20 } })
    const json = await controller.exportJson()
    const fresh = controllerWith({})
    await fresh.controller.ready()
    const res = await fresh.controller.applyImport(JSON.parse(json))
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.value.virtualization.keepRecentTurns).toBe(20)
    }
  })

  it('managed policy overrides the stored doc on read and is reported as pinned paths', async () => {
    const stored = {
      __vexelStore: 1,
      version: 1,
      updatedAt: 1,
      data: { ...DEFAULT_SETTINGS, advanced: { debugLogging: false } },
    }
    const { controller } = controllerWith(
      { [SETTINGS_KEY]: stored },
      {
        [SETTINGS_KEY]: { 'advanced.debugLogging': true, 'input.triggerMode': 'bogus' },
      }
    )
    const effective = await controller.getEffective()
    expect(effective.advanced.debugLogging).toBe(true)
    expect(effective.input.triggerMode).toBe('newline-slash')
    expect(await controller.managedPaths()).toEqual(['advanced.debugLogging'])
  })

  it('notifies subscribers within the 200 ms budget on local writes (live propagation seam)', async () => {
    const { controller } = controllerWith({})
    await controller.ready()
    const seen: VexelSettings[] = []
    controller.subscribe((next) => seen.push(next))
    const t0 = Date.now()
    await controller.applyPatch({ repair: { autoFormat: false } })
    // The local write notifies synchronously with the apply — well under the
    // 200 ms acceptance budget (the bench pins the p95 number).
    expect(seen.length).toBeGreaterThan(0)
    expect(seen[0].repair.autoFormat).toBe(false)
    expect(Date.now() - t0).toBeLessThan(200)
  })

  it('subscribe returns an unsubscribe that stops notifications', async () => {
    const { controller } = controllerWith({})
    await controller.ready()
    const seen = vi.fn()
    const off = controller.subscribe(seen)
    off()
    await controller.applyPatch({ advanced: { debugLogging: true } })
    expect(seen).not.toHaveBeenCalled()
  })

  it('resetAll restores the defaults doc', async () => {
    const { controller } = controllerWith({})
    await controller.ready()
    await controller.applyPatch({ input: { pasteThreshold: 40000 } })
    const reset = await controller.resetAll()
    expect(reset.input.pasteThreshold).toBe(8000)
    expect((await controller.getEffective()).input.pasteThreshold).toBe(8000)
  })
})

describe('M4 — the module-level live snapshot powers feature reads without chrome', () => {
  it('getSettingsSnapshot returns defaults before any init and updates after ready/applyPatch', async () => {
    // The live snapshot must be readable synchronously by hot-path features
    // (paste interception, trigger matcher) before chrome.storage resolves.
    const live = await import('../../src/settings/store')
    expect(live.getSettingsSnapshot().input.pasteThreshold).toBe(8000)
    const { controller } = controllerWith({})
    live.initLiveSettings({ ports: undefined, controller })
    await controller.ready()
    await controller.applyPatch({ repair: { enabled: false } })
    expect(live.getSettingsSnapshot().repair.enabled).toBe(false)
    expect(live.getSettingsSnapshot().input.pasteThreshold).toBe(8000)
  })
})
