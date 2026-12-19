/**
 * M184 (milestones/M184.md) — the side-panel workspace surface (DOM tests).
 *
 * Scope pinned here (quoted verbatim from milestones/M184.md):
 *   - "Side panel UI using the component library." → the workspace mounts
 *     ONE host element (`data-vexel-ui`, open ShadowRoot — the AGENTS.md
 *     isolation rule) styled with the @vexel/ui design tokens (the
 *     `--vx-*` variables) and a tablist built on the M183 registry order;
 *     the page shell renders in the side panel AND as the fallback tab.
 *   - "Views: files/context, packs, library, tasks, checkpoints, audit."
 *     → every view renders a real section: files rows, pack rows, the
 *     library envelope summary (sealed metadata only — the M20
 *     discipline), task checklist rows over the M85 capture model, the
 *     M81 checkpoint timeline panel and the M75 audit surface through
 *     their real ports; wire views without a companion answer honestly
 *     (empty state, no fake rows).
 *   - "Keyboard access." → the guarded decision table drives the tablist:
 *     brackets and arrows move views, digits jump, editable/IME targets
 *     never fire, and focus moves with the selection (roving tabindex).
 */
import { describe, expect, it } from 'vitest'

import { mountWorkspacePanel, type WorkspacePanelDeps } from '../../src/side-panel/panel-surface.ts'
import { memorySyncPort, createWorkspaceSyncController } from '../../src/side-panel/sync.ts'
import type { AuditPort } from '../../src/audit/audit-surface.ts'

function deps(overrides: Partial<WorkspacePanelDeps> = {}): WorkspacePanelDeps {
  const sync = createWorkspaceSyncController(memorySyncPort(), 'tab-test')
  return {
    sync,
    loadFiles: async () => [
      { name: 'parser.ts', relPath: 'src/parser.ts', isDir: false },
      { name: 'assets', relPath: 'src/assets', isDir: true },
    ],
    loadPacks: async () => [
      {
        pack: {
          version: 1,
          id: 'auth-review',
          name: 'Auth review pack',
          selections: ['src/auth.ts', 'src/token.ts'],
          includeGlobs: [],
          excludeGlobs: [],
          createdAt: '2026-12-01T00:00:00.000Z',
          updatedAt: '2026-12-02T00:00:00.000Z',
        },
        sourceCount: 2,
      },
    ],
    loadLibrary: async () => ({ state: 'ready', threads: 7, updatedAt: 1_700_000_000_000 }),
    loadTasks: async () => [
      { text: 'rename the flag', checked: false },
      { text: 'update the test', checked: true },
    ],
    checkpointPort: null,
    auditPort: null,
    ...overrides,
  }
}

async function mount(extra: Partial<WorkspacePanelDeps> = {}): Promise<{ shadow: ShadowRoot }> {
  const host = document.createElement('div')
  document.body.append(host)
  mountWorkspacePanel(host, deps(extra))
  // The storage-backed loaders resolve on a microtask; one macrotask tick
  // lets the async renders land before the assertions run.
  await new Promise((resolve) => setTimeout(resolve, 0))
  const inner = host.querySelector('[data-vexel-ui="true"]')
  expect(inner, 'the isolated Vexel host element').not.toBeNull()
  const shadow = (inner as HTMLElement).shadowRoot as ShadowRoot
  expect(shadow, 'open shadow root (the AGENTS.md isolation rule)').not.toBeNull()
  return { shadow }
}

describe('M184 — "Side panel UI using the component library."', () => {
  it('mounts one isolated host with the token stylesheet and a tablist', async () => {
    const { shadow } = await mount()
    const style = shadow.querySelector('style')
    expect(style?.textContent).toContain('--vx-')
    const tablist = shadow.querySelector('[role="tablist"]')
    expect(tablist, 'the view tablist').not.toBeNull()
    const tabs = shadow.querySelectorAll('[role="tab"]')
    expect(tabs.length).toBe(6)
    const selected = shadow.querySelector('[role="tab"][aria-selected="true"]')
    expect(selected?.getAttribute('data-view')).toBe('files')
    const status = shadow.querySelector('[role="status"]')
    expect(status, 'the sync status line').not.toBeNull()
  })

  it('renders the six milestone views as real sections with panels', async () => {
    const { shadow } = await mount()
    for (const id of ['files', 'packs', 'library', 'tasks', 'checkpoints', 'audit']) {
      expect(shadow.querySelector('[data-panel="' + id + '"]'), id).not.toBeNull()
    }
    expect(shadow.querySelector('[data-panel="packs"]')?.hasAttribute('hidden')).toBe(true)
    expect(shadow.querySelector('[data-panel="files"]')?.hasAttribute('hidden')).toBe(false)
  })
})

describe('M184 — "Views: files/context, packs, library, tasks, checkpoints, audit."', () => {
  it('renders real file rows (the recent-files store read model)', async () => {
    const { shadow } = await mount()
    const files = shadow.querySelector('[data-panel="files"]')
    const rows = files?.querySelectorAll('[data-file-row]')
    expect(rows?.length).toBe(2)
    expect(files?.textContent).toContain('src/parser.ts')
    expect(files?.querySelector('[data-file-row="src/assets"]')?.getAttribute('data-dir')).toBe(
      'true'
    )
  })

  it('renders pack rows with the selection count', async () => {
    const { shadow } = await mount()
    const packs = shadow.querySelector('[data-panel="packs"]')
    expect(packs?.textContent).toContain('Auth review pack')
    expect(packs?.querySelector('[data-pack-row]')?.getAttribute('data-selections')).toBe('2')
  })

  it('shows the library envelope summary without ever unsealing content', async () => {
    const { shadow } = await mount()
    const library = shadow.querySelector('[data-panel="library"]')
    expect(library?.textContent).toContain('7')
    expect(library?.getAttribute('data-sealed')).toBe('false')
  })

  it('reports a sealed library honestly (no fake count)', async () => {
    const { shadow } = await mount({
      loadLibrary: async () => ({ state: 'sealed', threads: 0, updatedAt: 1_700_000_000_000 }),
    })
    const library = shadow.querySelector('[data-panel="library"]')
    expect(library?.getAttribute('data-sealed')).toBe('true')
    expect(library?.textContent).toContain('sealed at rest')
  })

  it('renders task checklist rows over the M85 capture model', async () => {
    const { shadow } = await mount()
    const tasks = shadow.querySelector('[data-panel="tasks"]')
    const rows = tasks?.querySelectorAll('[data-task-row]')
    expect(rows?.length).toBe(2)
    expect(tasks?.querySelector('[data-task-row][aria-checked="true"]')).not.toBeNull()
  })

  it('mounts the real audit surface through the injected port', async () => {
    const port: AuditPort = {
      async tail() {
        return { entries: [], total: 0 }
      },
      async exportJsonl() {
        return { jsonl: '', count: 0 }
      },
      async verify() {
        return { ok: true }
      },
      async retention() {
        return { maxEntries: 100_000 }
      },
    }
    const { shadow } = await mount({ auditPort: port })
    expect(shadow.querySelector('[data-panel="audit"] vexel-audit-surface')).not.toBeNull()
  })

  it('mounts the real checkpoint timeline through the injected port', async () => {
    const { shadow } = await mount({
      checkpointPort: {
        fetchList: async () => ({ ok: true, value: { ok: true, count: 0, entries: [] } }) as never,
        restore: async () => ({ ok: true }) as never,
        snapshot: async () => ({ ok: true }),
        prune: async () => ({ ok: true }),
      },
    })
    expect(
      shadow.querySelector('[data-panel="checkpoints"] [data-vexel-checkpoint-timeline="true"]')
    ).not.toBeNull()
  })

  it('answers honestly when a wire view has no companion (no fake rows)', async () => {
    const { shadow } = await mount({ auditPort: null, checkpointPort: null })
    const audit = shadow.querySelector('[data-panel="audit"]')
    expect(audit?.querySelector('vexel-audit-surface')).toBeNull()
    expect(audit?.getAttribute('data-unavailable')).toBe('true')
    const checkpoints = shadow.querySelector('[data-panel="checkpoints"]')
    expect(checkpoints?.getAttribute('data-unavailable')).toBe('true')
  })
})

describe('M184 — "Keyboard access."', () => {
  it('moves the selection with brackets and arrows and jumps with digits', async () => {
    const { shadow } = await mount()
    const host = shadow.querySelector('[role="tablist"]') as HTMLElement
    const key = (k: string, init: Record<string, unknown> = {}): void => {
      host.dispatchEvent(
        new KeyboardEvent('keydown', { key: k, bubbles: true, cancelable: true, ...init })
      )
    }
    key(']')
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('packs')
    key('5')
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('checkpoints')
    key('6')
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('audit')
    key('ArrowUp')
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('checkpoints')
    key('1')
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('files')
  })

  it('does not steal keystrokes from editable targets (BUG-07)', async () => {
    const { shadow } = await mount()
    const host = shadow.querySelector('[role="tablist"]') as HTMLElement
    const input = document.createElement('input')
    host.append(input)
    // The keydown originates on the control itself (the realistic browser
    // event path — the listener rides the bubbling event).
    input.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('files')
  })
})

describe('M184 — "Cross-tab state sync."', () => {
  it('publishes view changes to the sync controller and follows incoming sync', async () => {
    const port = memorySyncPort()
    const tabA = createWorkspaceSyncController(port, 'tab-a')
    await tabA.init()
    const { shadow } = await mount({ sync: tabA })
    const host = shadow.querySelector('[role="tablist"]') as HTMLElement
    host.dispatchEvent(new KeyboardEvent('keydown', { key: ']', bubbles: true, cancelable: true }))
    expect(tabA.current()?.view).toBe('packs')

    const tabB = createWorkspaceSyncController(port, 'tab-b')
    await tabB.init()
    await tabB.setView('tasks')
    await new Promise((resolve) => setTimeout(resolve, 5))
    expect(
      shadow.querySelector('[role="tab"][aria-selected="true"]')?.getAttribute('data-view')
    ).toBe('tasks')
    expect(shadow.querySelector('[data-panel="files"]')?.hasAttribute('hidden')).toBe(true)
  })
})
