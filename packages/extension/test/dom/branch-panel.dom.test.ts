/**
 * branch-panel — the M123 conversation-branch-tree panel (DOM tests).
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Tree view with labels and previews." — the ARIA tree renders the
 *   `branches.tree` projection with roles/levels and the previews.
 *   "Jump to branch and mark favorites." — the favorite action routes
 *   through `library.act` pin (persistence = the library).
 *   "Prune and annotate." — prune arms (announce) before it fires the
 *   `library.act` delete; the annotate input routes the rename.
 *   "Navigation correct." — ArrowDown/ArrowRight move the roving
 *   aria-selected node through the pure decision table.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import {
  closeBranchPanel,
  getOpenBranchPanel,
  openBranchPanel,
} from '../../src/features/branch-panel'

type SendHandler = (msg: Record<string, unknown>, cb: (res: unknown) => void) => void

let sent: Array<Record<string, unknown>> = []
let handler: SendHandler = () => undefined

function setChrome(fn: SendHandler): void {
  handler = fn
  ;(globalThis as Record<string, unknown>).chrome = {
    runtime: {
      id: 'vexel-test',
      lastError: null,
      sendMessage: vi.fn((msg: Record<string, unknown>, cb?: (res: unknown) => void) => {
        sent.push(msg)
        handler(msg, (res) => cb?.(res))
      }),
    },
  }
}

const TREE = {
  nodes: [
    {
      id: 'br-0-r',
      parentId: null,
      depth: 0,
      kind: 'root',
      label: 'https://www.google.com/search?udm=50&q=locks',
      preview: '',
      threadId: null,
      turnCount: 0,
      capturedAt: 1_700_000_000_000,
      sourceUrl: null,
      favorite: false,
      childCount: 2,
    },
    {
      id: 'br-0-f1',
      parentId: 'br-0-r',
      depth: 1,
      kind: 'fork',
      label: 'Compare mutex and spinlock.',
      preview: '',
      threadId: null,
      turnCount: 0,
      capturedAt: 1_700_000_000_000,
      sourceUrl: null,
      favorite: false,
      childCount: 2,
    },
    {
      id: 'br-0-l1',
      parentId: 'br-0-f1',
      depth: 2,
      kind: 'leaf',
      label: 'Variant A',
      preview: 'The spinlock variant answers with a CAS loop.',
      threadId: 'cap-a',
      turnCount: 3,
      capturedAt: 1_700_000_000_000,
      sourceUrl: 'https://www.google.com/search?udm=50&q=locks',
      favorite: true,
      childCount: 0,
    },
    {
      id: 'br-0-l2',
      parentId: 'br-0-f1',
      depth: 2,
      kind: 'leaf',
      label: 'Variant B',
      preview: 'The mutex variant answers with a lock table.',
      threadId: 'cap-b',
      turnCount: 3,
      capturedAt: 1_700_000_100_000,
      sourceUrl: 'https://www.google.com/search?udm=50&q=locks',
      favorite: false,
      childCount: 0,
    },
  ],
  familyCount: 1,
  leafCount: 2,
}

beforeEach(() => {
  sent = []
  document.body.innerHTML = ''
  setChrome((msg, cb) => {
    const type = msg.type as string
    if (type === 'BRANCHES_TREE') cb({ ok: true, data: TREE })
    else if (type === 'LIBRARY_ACT') cb({ ok: true, data: { ok: true, tag: undefined } })
    else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected ' + type } })
  })
})

afterEach(() => {
  closeBranchPanel()
  ;(globalThis as Record<string, unknown>).chrome = undefined
  sent = []
  document.body.innerHTML = ''
})

function panelShadow(): ShadowRoot {
  const host = document.querySelector('vexel-branches')
  expect(host, 'panel host mounted').toBeTruthy()
  expect(host!.getAttribute('data-vexel-ui')).toBe('true')
  return (host as unknown as { shadowRoot: ShadowRoot }).shadowRoot as ShadowRoot
}

async function flushRpc(): Promise<void> {
  await new Promise((r) => setTimeout(r, 20))
}

function buttonByText(shadow: ShadowRoot, label: string): HTMLButtonElement {
  const found = [...shadow.querySelectorAll<HTMLButtonElement>('button')].find(
    (b) => b.textContent === label
  )
  expect(found, 'button ' + label).toBeTruthy()
  return found!
}

describe('M123 — the conversation branch tree panel', () => {
  it('renders the ARIA tree with levels, roles, labels and previews', async () => {
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    const tree = shadow.querySelector('[role="tree"]')
    expect(tree, 'tree role').toBeTruthy()
    const items = [...shadow.querySelectorAll<HTMLElement>('.row')]
    expect(items).toHaveLength(4)
    for (const item of items) {
      expect(item.getAttribute('role')).toBe('treeitem')
      expect(item.getAttribute('aria-level')).toBeTruthy()
    }
    // The fork carries the shared prompt; the leaves carry the previews.
    const fork = items.find((item) => item.dataset.kind === 'fork')!
    expect(fork.textContent).toContain('Compare mutex and spinlock.')
    expect(fork.getAttribute('aria-expanded')).toBe('true')
    const leafA = items.find((item) => item.textContent!.includes('Variant A'))!
    expect(leafA.textContent).toContain('CAS loop')
    expect(leafA.querySelector('.star')).toBeTruthy()
    // The first node is selected (the roving default).
    expect(items[0]!.getAttribute('data-active')).toBe('true')
  })

  it('moves the roving selection with the arrow keys (into/out)', async () => {
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    const items = [...shadow.querySelectorAll<HTMLElement>('.row')]
    const host = document.querySelector('vexel-branches')!
    const fire = (key: string): void => {
      host.dispatchEvent(
        new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
          'keydown',
          { key, bubbles: true }
        )
      )
    }
    fire('ArrowDown')
    expect(items[1]!.getAttribute('data-active')).toBe('true')
    fire('ArrowRight')
    // Into the fork's first child (leaf Variant A).
    expect(items[2]!.getAttribute('data-active')).toBe('true')
    fire('ArrowLeft')
    expect(items[1]!.getAttribute('data-active')).toBe('true')
    fire('ArrowUp')
    expect(items[0]!.getAttribute('data-active')).toBe('true')
  })

  it('routes the favorite through library.act pin (persistence = the library)', async () => {
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    sent = []
    const leafB = [...shadow.querySelectorAll<HTMLElement>('.row')].find((row) =>
      row.textContent!.includes('Variant B')
    )!
    const favoriteBtn = [...leafB.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Favorite'
    )!
    favoriteBtn.click()
    await flushRpc()
    const act = sent.find((msg) => msg.type === 'LIBRARY_ACT')
    expect(act).toBeTruthy()
    expect(act!.id).toBe('cap-b')
    expect(act!.action).toBe('pin')
    expect(act!.value).toBe('true')
  })

  it('arms prune before it fires the delete (the double-press)', async () => {
    const notifications: Array<{ kind: string; title: string }> = []
    openBranchPanel({
      notify: (input) => {
        notifications.push({ kind: input.kind, title: input.title })
        return { close() {} }
      },
    })
    await flushRpc()
    const shadow = panelShadow()
    sent = []
    const leafA = [...shadow.querySelectorAll<HTMLElement>('.row')].find((row) =>
      row.textContent!.includes('Variant A')
    )!
    const pruneBtn = [...leafA.querySelectorAll<HTMLButtonElement>('button')].find(
      (b) => b.textContent === 'Prune'
    )!
    pruneBtn.click()
    await new Promise((r) => setTimeout(r, 20))
    expect(sent.some((msg) => msg.type === 'LIBRARY_ACT')).toBe(false)
    // The second press fires the delete through the pure plan.
    pruneBtn.click()
    await flushRpc()
    const act = sent.find((msg) => msg.type === 'LIBRARY_ACT')
    expect(act).toBeTruthy()
    expect(act!.id).toBe('cap-a')
    expect(act!.action).toBe('delete')
  })

  it('routes the annotate input through library.act rename', async () => {
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    // Navigate to a leaf first — roots and forks are projections, not
    // records, and the panel refuses to annotate them.
    const host = document.querySelector('vexel-branches')!
    const fire = (key: string): void => {
      host.dispatchEvent(
        new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
          'keydown',
          { key, bubbles: true }
        )
      )
    }
    fire('ArrowDown')
    fire('ArrowRight')
    sent = []
    const input = shadow.querySelector<HTMLInputElement>('.annotate input')!
    input.value = 'The spinlock rewrite'
    buttonByText(shadow, 'Annotate').click()
    await flushRpc()
    const act = sent.find((msg) => msg.type === 'LIBRARY_ACT')
    expect(act).toBeTruthy()
    expect(act!.id).toBe('cap-a')
    expect(act!.action).toBe('rename')
    expect(act!.value).toBe('The spinlock rewrite')
  })

  it('shows the honest empty state when the tree is empty', async () => {
    setChrome((msg, cb) => {
      if (msg.type === 'BRANCHES_TREE')
        cb({ ok: true, data: { nodes: [], familyCount: 0, leafCount: 0 } })
      else cb({ ok: false, error: { code: 'INVALID', message: 'unexpected' } })
    })
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const shadow = panelShadow()
    expect(shadow.querySelector('.tree')!.textContent).toContain('Nothing captured yet')
  })

  it('closes on Escape and disposes cleanly', async () => {
    openBranchPanel({ notify: () => ({ close() {} }) })
    await flushRpc()
    const host = document.querySelector('vexel-branches')!
    expect(getOpenBranchPanel()).not.toBeNull()
    host.dispatchEvent(
      new (globalThis as unknown as { KeyboardEvent: typeof KeyboardEvent }).KeyboardEvent(
        'keydown',
        { key: 'Escape', bubbles: true }
      )
    )
    expect(document.querySelector('vexel-branches')).toBeNull()
    expect(getOpenBranchPanel()).toBeNull()
  })
})
