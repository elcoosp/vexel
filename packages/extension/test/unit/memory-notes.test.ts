/**
 * M111 (milestones/M111.md) — the memory-notes manager over ports.
 *
 * The pure tables live in @vexel/core (core/memory-notes.ts); this suite
 * pins the BINDING: the store loads and seals through the injected ports
 * (the real ones ride the sealed `vexel:memory-notes:v1` envelope —
 * user content at rest, the M20/M108 discipline), every failure answers a
 * typed degradation, and the visibility acceptance holds at the manager
 * level too: the preamble is built from the SAME load the panel renders.
 */
import { describe, expect, it } from 'vitest'
import {
  createMemoryNotesManager,
  type MemoryNotesManagerPorts,
} from '../../src/features/memory-notes.ts'

function memoryPorts(initial: unknown = null): {
  ports: MemoryNotesManagerPorts
  saved: unknown[]
} {
  let value: unknown = initial
  const saved: unknown[] = []
  return {
    saved,
    ports: {
      async load() {
        return value
      },
      async save(raw: unknown) {
        saved.push(raw)
        value = raw
      },
      now: () => 1_700_000_000_000,
    },
  }
}

describe('M111 manager: store lifecycle over ports', () => {
  it('adds, lists and bulk-removes through the sealed envelope ports', async () => {
    const { ports, saved } = memoryPorts()
    const manager = createMemoryNotesManager(ports)
    const added = await manager.add({ text: 'Always run the unit tests first.' })
    expect(added.ok).toBe(true)
    const listed = await manager.list()
    expect(listed.ok).toBe(true)
    if (listed.ok) expect(Object.keys(listed.value.notes).length).toBe(1)
    // The save path saw the STORE (the sealed envelope is the port's job).
    expect(saved.length).toBe(1)
    const removed = await manager.remove([added.ok ? added.value.id : ''])
    expect(removed.ok).toBe(true)
    if (removed.ok) expect(removed.value).toBe(1)
    const after = await manager.list()
    if (after.ok) expect(Object.keys(after.value.notes).length).toBe(0)
  })

  it('answers typed degradations, never throws', async () => {
    const manager = createMemoryNotesManager({
      async load() {
        throw new Error('seal broken')
      },
      async save() {
        throw new Error('disk gone')
      },
    })
    expect((await manager.list()).ok).toBe(false)
    expect((await manager.add({ text: 'x' })).ok).toBe(false)
    expect((await manager.purge({})).ok).toBe(false)
    expect((await manager.buildPreamble({})).ok).toBe(false)
  })

  it('refuses an invalid note with the planner message', async () => {
    const manager = createMemoryNotesManager(memoryPorts().ports)
    const bad = await manager.add({ text: '   ' })
    expect(bad.ok).toBe(false)
    if (!bad.ok) expect(bad.reason).toContain('empty')
    const scoped = await manager.add({ text: 'ws rule', scope: 'workspace' })
    expect(scoped.ok).toBe(false)
    if (!scoped.ok) expect(scoped.reason).toContain('workspaceId')
  })

  it('suggest → approve → list: nothing lands without the approval', async () => {
    const manager = createMemoryNotesManager(memoryPorts().ports)
    const suggestions = await manager.suggestFromThread('Never commit the .env file directly.')
    expect(suggestions.ok).toBe(true)
    const before = await manager.list()
    if (before.ok) expect(Object.keys(before.value.notes).length).toBe(0)
    if (suggestions.ok && suggestions.value.length > 0) {
      const approved = await manager.approve(suggestions.value[0]!, {})
      expect(approved.ok).toBe(true)
    }
    const after = await manager.list()
    if (after.ok) expect(Object.keys(after.value.notes).length).toBe(1)
  })

  it('builds the preamble from the SAME store the panel lists (visibility)', async () => {
    const manager = createMemoryNotesManager(memoryPorts().ports)
    await manager.add({ text: 'Prefer the staging profile for deploys.' })
    const listed = await manager.list()
    const preamble = await manager.buildPreamble({ budgetTokens: 200 })
    expect(listed.ok).toBe(true)
    expect(preamble.ok).toBe(true)
    if (listed.ok && preamble.ok) {
      for (const id of preamble.value.includedIds) {
        expect(listed.value.notes[id]).toBeDefined()
      }
      expect(preamble.value.text).toContain('staging profile')
    }
  })

  it('wipes completely and imports fail-closed (export/import + wipe)', async () => {
    const manager = createMemoryNotesManager(memoryPorts().ports)
    await manager.add({ text: 'Rule one.' })
    await manager.add({ text: 'Rule two.' })
    const wiped = await manager.purge({})
    expect(wiped.ok).toBe(true)
    if (wiped.ok) expect(wiped.value).toBe(2)
    const exported = await manager.exportJson()
    expect(exported.ok).toBe(true)
    if (exported.ok) expect(exported.value).toContain('"vexel.memory-notes/v1"')
    const badImport = await manager.importJson('{"schema":"vexel.other/v1","notes":{}}')
    expect(badImport.ok).toBe(false)
    const goodImport = await manager.importJson(exported.ok ? exported.value : '')
    expect(goodImport.ok).toBe(true)
    if (goodImport.ok) expect(goodImport.value).toBe(0)
  })
})
