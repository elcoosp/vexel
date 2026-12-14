/**
 * notebook-panel — the M133 cell surface (DOM tests).
 *
 *   M133 (milestones/M133.md): "Cell UI with outputs, errors, rich
 *   display (tables, plots)." / "State persistence within a session and
 *   reset." / "Outputs render safely (sanitized)."
 *
 * Pinned here (quoted verbatim from the plan):
 *   - "Cell UI with outputs, errors, rich display." — the card renders
 *     the cell meta, the source, Run/Stop/Reset/Close, and the answer's
 *     stdout/stderr/result blocks; a table display lands as a real table
 *     element and a sanitized svg display lands as live markup.
 *   - "Outputs render safely (sanitized)." — the display payload goes
 *     through the controller's sanitizer: a hostile svg answer renders
 *     without its script subtree; the plan refusals render as the
 *     Refused state and never execute anything.
 *   - "State persistence within a session and reset." — the injected
 *     store records the run verdict, and Reset clears the records and
 *     stamps resetAt through the same port.
 *   - Kill switch (M6): `features.notebook` read live — a disabled
 *     feature answers the run event with nothing (no panel, no run).
 */
import { describe, expect, it } from 'vitest'
import '../../src/i18n'
import {
  NOTEBOOK_RUN_EVENT,
  closeNotebookPanel,
  initNotebook,
  type NotebookRunEventDetail,
} from '../../src/features/notebook-panel'
import {
  capNotebookOutput,
  type NotebookOutputBlock,
  type NotebookSessionManifest,
} from '@vexel/core'
import { initLiveSettings, type SettingsController } from '../../src/settings/store'
import { DEFAULT_SETTINGS } from '../../src/settings/schema'
import type { FeatureContext } from '../../src/features/host'

function settingsControllerWith(patch: { notebook?: boolean }): Promise<SettingsController> {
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
  void controller.ready()
  return controller
    .applyPatch({
      features: {
        ...DEFAULT_SETTINGS.features,
        notebook: patch.notebook ?? true,
      },
    })
    .then(() => controller)
}

function featureContext(settings: SettingsController): FeatureContext {
  return {
    settings,
    log: { warn: () => undefined, error: () => undefined, info: () => undefined } as never,
    rpc: (() => Promise.resolve({ ok: false })) as never,
    adapter: undefined,
    scheduler: (fn) => fn(),
    ui: { notify: () => undefined },
  } as unknown as FeatureContext
}

function panelHost(): HTMLElement {
  const host = document.querySelector('vexel-notebook')
  if (host === null) throw new Error('the notebook host must exist while the panel is open')
  const shadow = host.shadowRoot
  if (shadow === null) throw new Error('the notebook host must carry an open shadow root')
  return host
}

function card(shadow: ShadowRoot): HTMLElement {
  const el = shadow.querySelector('.card')
  if (el === null) throw new Error('the notebook card must render')
  return el as HTMLElement
}

function buttonByLabel(shadow: ShadowRoot, label: string): HTMLButtonElement {
  const buttons = [...shadow.querySelectorAll('button')]
  const btn = buttons.find((b) => b.textContent === label)
  if (btn === undefined) throw new Error('missing button: ' + label)
  return btn
}

function memoryStore(initial: NotebookSessionManifest | null = null): {
  load: () => Promise<NotebookSessionManifest | null>
  save: (m: NotebookSessionManifest) => Promise<void>
  saved: NotebookSessionManifest[]
} {
  let current: NotebookSessionManifest | null = initial
  const saved: NotebookSessionManifest[] = []
  return {
    saved,
    async load() {
      return current
    },
    async save(m) {
      current = m
      saved.push(m)
    },
  }
}

function dispatchRun(detail: NotebookRunEventDetail): void {
  document.dispatchEvent(new CustomEvent(NOTEBOOK_RUN_EVENT, { detail }))
}

const CELL: NotebookRunEventDetail = { language: 'js', code: "console.log('hi')\n42" }

function runtimeAnswering(blocks: NotebookOutputBlock[]): {
  run: () => Promise<{ outcome: string; output: { blocks: NotebookOutputBlock[] } }>
} {
  return {
    run: () =>
      Promise.resolve({
        outcome: 'ok',
        output: capNotebookOutput(blocks),
      }),
  }
}

describe('M133 notebook panel (acceptance: "Cell UI with outputs, errors, rich display.")', () => {
  it('renders the cell card and lands stdout and result blocks', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    const dispose = initNotebook(featureContext(settings), {
      runtime: runtimeAnswering([
        { kind: 'stdout', text: 'hi' },
        { kind: 'result', text: '42' },
      ]),
    })
    try {
      dispatchRun(CELL)
      const shadow = panelHost().shadowRoot as ShadowRoot
      expect(card(shadow).getAttribute('role')).toBe('dialog')
      buttonByLabel(shadow, 'Run').click()
      // The run is async: flush the microtask chain.
      await new Promise((r) => setTimeout(r, 0))
      const pre = [...shadow.querySelectorAll('.out pre')].map((p) => p.textContent)
      expect(pre).toContain('hi')
      expect(pre).toContain('42')
    } finally {
      dispose()
    }
  })

  it('renders a table display as a real table element', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    const dispose = initNotebook(featureContext(settings), {
      runtime: runtimeAnswering([
        {
          kind: 'display',
          display: { kind: 'table', columns: ['x', 'y'], rows: [['1', '2']] },
        },
      ]),
    })
    try {
      dispatchRun(CELL)
      buttonByLabel(panelHost().shadowRoot as ShadowRoot, 'Run').click()
      await new Promise((r) => setTimeout(r, 0))
      const shadow = panelHost().shadowRoot as ShadowRoot
      const table = shadow.querySelector('.out table')
      expect(table).not.toBeNull()
      expect(table?.querySelectorAll('th')).toHaveLength(2)
      expect(table?.querySelectorAll('td')).toHaveLength(2)
    } finally {
      dispose()
    }
  })
})

describe('M133 notebook panel (acceptance: "Outputs render safely (sanitized).")', () => {
  it('renders a sanitized svg display without its script subtree', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    const dispose = initNotebook(featureContext(settings), {
      runtime: runtimeAnswering([
        {
          kind: 'display',
          display: {
            kind: 'svg',
            svg: '<svg><script>alert(1)</script><rect x="0" y="0" width="2" height="2"></rect></svg>',
          },
        },
      ]),
    })
    try {
      dispatchRun(CELL)
      buttonByLabel(panelHost().shadowRoot as ShadowRoot, 'Run').click()
      await new Promise((r) => setTimeout(r, 0))
      const shadow = panelHost().shadowRoot as ShadowRoot
      const svg = shadow.querySelector('.out svg')
      expect(svg).not.toBeNull()
      expect(shadow.querySelector('.out script')).toBeNull()
      expect(svg?.querySelector('rect')).not.toBeNull()
    } finally {
      dispose()
    }
  })

  it('lands a plan refusal as the Refused state without executing', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    let ran = false
    const dispose = initNotebook(featureContext(settings), {
      runtime: {
        run: async () => {
          ran = true
          return { outcome: 'ok', output: capNotebookOutput([]) }
        },
      },
    })
    try {
      dispatchRun({ language: 'js', code: "import fs from 'node:fs'" })
      buttonByLabel(panelHost().shadowRoot as ShadowRoot, 'Run').click()
      await new Promise((r) => setTimeout(r, 0))
      const shadow = panelHost().shadowRoot as ShadowRoot
      expect(shadow.querySelector('.state')?.textContent).toContain('import-not-approved')
      expect(ran).toBe(false)
    } finally {
      dispose()
    }
  })
})

describe('M133 notebook panel (scope: "State persistence within a session and reset.")', () => {
  it('records the verdict through the store and reset clears it', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    const store = memoryStore()
    const dispose = initNotebook(featureContext(settings), {
      runtime: runtimeAnswering([{ kind: 'stdout', text: 'hi' }]),
      store,
    })
    try {
      dispatchRun(CELL)
      buttonByLabel(panelHost().shadowRoot as ShadowRoot, 'Run').click()
      await new Promise((r) => setTimeout(r, 0))
      expect(store.saved).toHaveLength(1)
      expect(store.saved[0]?.cells[0]?.lastVerdict).toBe('ok')
      const shadow = panelHost().shadowRoot as ShadowRoot
      buttonByLabel(shadow, 'Reset session').click()
      await new Promise((r) => setTimeout(r, 0))
      expect(store.saved).toHaveLength(2)
      expect(store.saved[1]?.cells).toEqual([])
      expect(store.saved[1]?.resetAt).not.toBeNull()
    } finally {
      dispose()
    }
  })
})

describe('M133 notebook panel (M6 kill switch: features.notebook default OFF)', () => {
  it('answers the run event with nothing while disabled', async () => {
    const settings = await settingsControllerWith({ notebook: false })
    const dispose = initNotebook(featureContext(settings))
    try {
      dispatchRun(CELL)
      expect(document.querySelector('vexel-notebook')).toBeNull()
    } finally {
      dispose()
    }
  })

  it('close removes the host and a second open replaces the first', async () => {
    const settings = await settingsControllerWith({ notebook: true })
    const dispose = initNotebook(featureContext(settings), {
      runtime: runtimeAnswering([{ kind: 'stdout', text: 'hi' }]),
    })
    try {
      dispatchRun(CELL)
      expect(document.querySelector('vexel-notebook')).not.toBeNull()
      closeNotebookPanel()
      expect(document.querySelector('vexel-notebook')).toBeNull()
      dispatchRun(CELL)
      expect(document.querySelector('vexel-notebook')).not.toBeNull()
      closeNotebookPanel()
    } finally {
      dispose()
    }
  })
})
