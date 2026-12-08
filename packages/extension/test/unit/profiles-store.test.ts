/**
 * M63 (milestones/M63.md) — the profiles store over the M3 facade: the
 * controller is the single writer of `vexel:settings-profiles:v1`
 * (PRIV-01 inventory entry added in this milestone), validates every write
 * through `validateProfilesDoc`, and resolves per-origin settings through
 * the pure precedence engine. The M63 acceptance criteria quoted in
 * settings-profiles.test.ts drive the pure layer; this file pins the
 * storage contract (persistence, single-writer caps, dangling-reference
 * cleanup).
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { memoryAreaPort, promisifyChromeArea } from '../../src/storage/store'
import { STORAGE_KEYS } from '../../src/storage/namespaces'
import { createProfilesController } from '../../src/settings/profiles-store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'

function freshController() {
  return createProfilesController({ area: memoryAreaPort() })
}

const workPatch = { features: { palette: false }, context: { tokenBudget: 30000 } }
const sitePatch = { context: { tokenBudget: 12000 } }

beforeEach(() => {
  // Each controller gets its own memory area, so no cross-test bleed.
})

describe('M63 — the profiles store controller', () => {
  it('persists profiles across controllers over the same area', async () => {
    const area = memoryAreaPort()
    const first = createProfilesController({ area })
    await first.ready()
    const saved = await first.saveProfile('Work', workPatch)
    expect(saved.ok).toBe(true)
    if (!saved.ok) return
    await first.setActive(saved.id)
    // A second controller over the SAME area sees the same doc.
    const second = createProfilesController({ area })
    const doc = await second.ready()
    expect(doc.profiles.length).toBe(1)
    expect(doc.profiles[0]?.name).toBe('Work')
    expect(doc.activeProfileId).toBe(saved.id)
  })

  it('caps the profile list (PROFILES_MAX) instead of unbounded growth', async () => {
    const controller = freshController()
    await controller.ready()
    for (let i = 0; i < 17; i++) {
      const res = await controller.saveProfile('P' + String(i), {})
      if (i < 16) expect(res.ok).toBe(true)
      else expect(res.ok).toBe(false)
    }
  })

  it('removing a profile clears the active pointer and its site overrides', async () => {
    const controller = freshController()
    await controller.ready()
    const saved = await controller.saveProfile('Work', workPatch)
    if (!saved.ok) throw new Error('save regression')
    await controller.setActive(saved.id)
    await controller.setOverride('*.google.com', saved.id)
    expect(controller.doc().siteOverrides.length).toBe(1)
    await controller.removeProfile(saved.id)
    expect(controller.doc().profiles.length).toBe(0)
    expect(controller.doc().activeProfileId).toBeNull()
    expect(controller.doc().siteOverrides.length).toBe(0)
  })

  it('rejects invalid override patterns and unknown profile ids', async () => {
    const controller = freshController()
    await controller.ready()
    const badPattern = await controller.setOverride('https://x.com/*', 'nope')
    expect(badPattern.ok).toBe(false)
    const saved = await controller.saveProfile('Work', workPatch)
    if (!saved.ok) throw new Error('save regression')
    const unknownProfile = await controller.setOverride('*.google.com', 'missing')
    expect(unknownProfile.ok).toBe(false)
    const ok = await controller.setOverride('*.google.com', saved.id)
    expect(ok.ok).toBe(true)
  })

  it('resolveForOrigin applies the override profile over the active profile', async () => {
    const controller = freshController()
    await controller.ready()
    const active = await controller.saveProfile('Work', workPatch)
    if (!active.ok) throw new Error('save regression')
    const site = await controller.saveProfile('Site', sitePatch)
    if (!site.ok) throw new Error('save regression')
    await controller.setActive(active.id)
    await controller.setOverride('*.google.com', site.id)
    const resolved = controller.resolveForOrigin(
      'https://www.google.com/search?udm=50',
      JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    )
    expect(resolved.ok).toBe(true)
    if (resolved.ok) {
      expect(resolved.value.features.palette).toBe(false) // active profile
      expect(resolved.value.context.tokenBudget).toBe(12000) // site override
    }
    // A non-matching origin resolves only the active profile.
    const elsewhere = controller.resolveForOrigin(
      'https://example.com/page',
      JSON.parse(JSON.stringify(DEFAULT_SETTINGS))
    )
    if (!elsewhere.ok) throw new Error('resolve regression')
    expect(elsewhere.value.context.tokenBudget).toBe(30000)
  })

  it('the store key is the inventory-listed profiles key', () => {
    expect(STORAGE_KEYS.settingsProfiles).toBe('vexel:settings-profiles:v1')
  })

  it('the facade still answers when the area is a chrome-shaped port', async () => {
    // promisifyChromeArea over a minimal callback area — the real shape
    // chrome.storage.local presents.
    const backing = new Map<string, unknown>()
    const chromeLike = {
      get: (key: string, cb: (items: Record<string, unknown>) => void) =>
        cb(backing.has(key) ? { [key]: backing.get(key) } : {}),
      set: (items: Record<string, unknown>, cb?: () => void) => {
        for (const [k, v] of Object.entries(items)) backing.set(k, v)
        cb?.()
      },
    }
    const area = promisifyChromeArea(chromeLike, 'local')
    const controller = createProfilesController({ area })
    const doc = await controller.ready()
    expect(doc.version).toBe(1)
    const saved = await controller.saveProfile('Work', workPatch)
    expect(saved.ok).toBe(true)
  })
})
