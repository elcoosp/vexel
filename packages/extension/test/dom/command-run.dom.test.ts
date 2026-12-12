/**
 * M76 — the drawer Run button and the shared picker (DOM).
 * "UI: run button next to apply and in palette; progress notification."
 * The drawer mount renders the Run affordance; the picker lists the
 * config-defined commands and runs one through the notification seam.
 */
import { describe, expect, it } from 'vitest'
import {
  mountCommandPicker,
  mountCommandRunner,
  runCommandWithProgress,
} from '../../src/features/command-run-surface.ts'
import type { CommandRow } from '../../src/features/command-run.ts'
import type { NotifyFn } from '../../src/features/notify'

const ROW: CommandRow = {
  name: 'test',
  argv: ['node', '--version'],
  envKeys: [],
  timeoutMs: 1000,
  allowlisted: true,
}

function fakeNotify(): {
  fn: NotifyFn
  events: Array<{ kind: string; title?: string; detail?: string; done?: string }>
} {
  const events: Array<{ kind: string; title?: string; detail?: string; done?: string }> = []
  const fn: NotifyFn = ((input: { kind: string; title?: string }) => {
    events.push({ kind: input.kind, title: input.title })
    return {
      id: 1,
      update: (patch: { title?: string; detail?: string }) => {
        events.push({ kind: 'update', ...patch })
      },
      complete: (patch?: { title?: string; detail?: string }) => {
        events.push({ kind: 'complete', ...patch })
      },
      fail: (detail?: string) => {
        events.push({ kind: 'fail', detail })
      },
      dismiss: () => {},
    }
  }) as unknown as NotifyFn
  return { fn, events }
}

describe('M76 — the drawer runner surface', () => {
  it('mounts the Run button into the drawer row', () => {
    const drawer = document.createElement('div')
    const { fn } = fakeNotify()
    const btn = mountCommandRunner(drawer, { notify: fn })
    drawer.appendChild(btn)
    expect(drawer.querySelector('[data-vexel-command-run]')).not.toBeNull()
  })

  it('runs a command through the progress notification contract', async () => {
    const { fn, events } = fakeNotify()
    await runCommandWithProgress(ROW, fn, {})
    expect(events[0]?.kind).toBe('progress')
    expect(events.some((e) => e.kind === 'complete' || e.kind === 'fail')).toBe(true)
  })

  it('the picker toggles inside its container', () => {
    const host = document.createElement('div')
    const { fn } = fakeNotify()
    const toggle = mountCommandPicker(host, { notify: fn })
    toggle()
    expect(host.querySelector('[data-vexel-command-picker]')).not.toBeNull()
    toggle()
    expect(host.querySelector('[data-vexel-command-picker]')).toBeNull()
  })
})
