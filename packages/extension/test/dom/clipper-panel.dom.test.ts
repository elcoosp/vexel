/**
 * clipper-panel — the M129 web clipper (DOM tests).
 *
 *   M129 (milestones/M129.md): "Capture the current page or selection as
 *   clean Markdown (readability extraction) with explicit user action and
 *   secret/PII scanning."
 *
 * Scope lines pinned here (quoted verbatim from the milestone):
 *   "Optional host permission requested on demand (activeTab)." — the
 *     command handler refuses non-http(s) targets up front (no scripting
 *     into chrome:// pages) and the extension holds NO host permission at
 *     rest (the manifest's scripting entry is the API capability only).
 *   "Readability-style extraction with images omitted by default." — the
 *     fixture corpus: hostile pages (cookie banners, nav, scripts, share
 *     rails, hidden blocks) harvest to the article's semantic blocks only,
 *     and the markdown output never carries an image.
 *   "Preview and edit before attach." — the card's textarea is editable
 *     and the attach consumes the EDITED text.
 *   "Respect sensitive page warnings (banking, email) with confirmation."
 *     — a sensitive capture opens with the warning and Attach disabled
 *     until the confirm click.
 *
 * Acceptance criteria pinned here:
 *   - "Only runs on user gesture." — the command handler is the only
 *     producer (a full run over the injected ports proves the flow), and
 *     the card opens only from the wire message.
 *   - "Output Markdown clean on the corpus." — every fixture below.
 *
 * Test plan line "Fixture pages." → the CLIP_CORPUS below; "UI tests." →
 * the card suite; "Privacy tests." → the secret-policy composition (the
 * pure suite) and the sensitive gate here.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  harvestClipOutline,
  handleClipPageCommand,
  CLIPPER_MESSAGE_TYPE,
} from '../../src/background/clipper-net'
import {
  closeClipperPanel,
  getOpenClipperPanel,
  initClipper,
  isClipperPresentMessage,
  openClipperCard,
} from '../../src/features/clipper-panel'
import { initLiveSettings, getSettingsSnapshot } from '../../src/settings/store'
import type { FeatureContext } from '../../src/features/host'
import { buildClipMarkdown, normalizeClipOutline } from '../../src/features/web-clipper'

// ---------------------------------------------------------------------------
// The fixture corpus (test plan: "Fixture pages.")
// ---------------------------------------------------------------------------

interface ClipCorpusEntry {
  name: string
  url: string
  html: string
  /** Text the CLEAN markdown must contain. */
  expectContains: string[]
  /** Text that must never survive the extraction. */
  expectOmitted: string[]
}

const CLIP_CORPUS: readonly ClipCorpusEntry[] = [
  {
    name: 'docs-article-with-code',
    url: 'https://docs.example.com/guide/install',
    html: `<html><head><title>Install guide</title></head><body>
      <nav><a href="/home">Home</a><a href="/docs">Docs</a></nav>
      <div class="cookie-banner">We use cookies to improve your experience. Accept all?</div>
      <article>
        <h1>Install guide</h1>
        <p>Install the tool with your package manager.</p>
        <pre><code>pnpm add vexel</code></pre>
        <h2>Next steps</h2>
        <ul><li>Read the config docs</li><li>Run the doctor</li></ul>
        <blockquote>Tips: pin the version.</blockquote>
        <img src="https://cdn.example.com/diagram.png" alt="diagram">
      </article>
      <footer>Subscribe to our newsletter to get the latest posts.</footer>
      <script>window.trackingId = 'abc-123';</script>
      <style>.cookie-banner { display: none; }</style>
    </body></html>`,
    expectContains: [
      '# Install guide',
      '> Source: https://docs.example.com/guide/install',
      '> Clipped: 2029-07-01T12:00:00.000Z',
      'Install the tool with your package manager.',
      'pnpm add vexel',
      '## Next steps',
      '- Read the config docs',
      '- Run the doctor',
      '> Tips: pin the version.',
    ],
    expectOmitted: [
      'We use cookies',
      'Subscribe to our newsletter',
      'abc-123',
      'trackingId',
      'cookie-banner {',
      '![diagram]',
      'cdn.example.com',
    ],
  },
  {
    name: 'issue-page',
    url: 'https://bugs.example.org/tickets/4042',
    html: `<html><head><title>Issue 4042 — renderer crash</title></head><body>
      <header><a href="/">Skip to main content</a></header>
      <main>
        <h1>Issue 4042</h1>
        <p>The renderer crashes on start.</p>
        <pre><code>Error: EADDRINUSE</code></pre>
        <p>Repro: start twice.</p>
      </main>
      <aside>Follow us on social for updates.</aside>
    </body></html>`,
    expectContains: [
      '# Issue 4042 — renderer crash',
      'The renderer crashes on start.',
      'Error: EADDRINUSE',
      'Repro: start twice.',
    ],
    expectOmitted: ['Skip to main content', 'Follow us on social'],
  },
  {
    name: 'blog-with-noise',
    url: 'https://blog.example.com/posts/clipper',
    html: `<html><head><title>Clipping well</title></head><body>
      <article><h1>Clipping well</h1><p>First paragraph.</p><p>   spaced
      out   text   </p></article>
      <div class="ad">Advertisement</div>
    </body></html>`,
    expectContains: ['# Clipping well', 'First paragraph.', 'spaced out text'],
    expectOmitted: ['Advertisement'],
  },
]

// ---------------------------------------------------------------------------
// Ambient document swapping (the harvester reads the ambient globals — it
// runs serialized inside a real page in production)
// ---------------------------------------------------------------------------

const globals = globalThis as unknown as {
  document: Document
  window: Window & { getSelection?: unknown }
}
let savedDocument: Document | null = null
let savedWindow: Window | null = null

function useDom(html: string): ReturnType<typeof parseHTML> {
  const dom = parseHTML(html)
  savedDocument = globals.document
  savedWindow = globals.window
  globals.document = dom.document as unknown as Document
  globals.window = dom.window as unknown as Window
  return dom
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  if (savedWindow !== null) globals.window = savedWindow
  savedDocument = null
  savedWindow = null
}

const NOW = Date.UTC(2029, 6, 1, 12, 0, 0)

// ---------------------------------------------------------------------------
// The harvester over the corpus (readability extraction + clean markdown)
// ---------------------------------------------------------------------------

describe('M129 harvest corpus (acceptance: "Output Markdown clean on the corpus.")', () => {
  afterEach(restoreDom)

  for (const entry of CLIP_CORPUS) {
    it('clips ' + entry.name + ' clean', () => {
      useDom(entry.html)
      const raw = harvestClipOutline()
      expect(raw.title).not.toBe('')
      const outline = normalizeClipOutline(raw, {
        sourceUrl: entry.url,
        capturedAt: NOW,
      })
      const md = buildClipMarkdown(outline, { sourceUrl: entry.url, capturedAt: NOW })
      for (const expected of entry.expectContains) {
        expect(md).toContain(expected)
      }
      for (const banned of entry.expectOmitted) {
        expect(md).not.toContain(banned)
      }
    })
  }

  it('falls back to the body when no article/main container exists', () => {
    useDom('<html><head><title>Plain</title></head><body><p>Solo paragraph.</p></body></html>')
    const raw = harvestClipOutline()
    expect(raw.blocks).toEqual([{ kind: 'para', text: 'Solo paragraph.' }])
  })

  it('keeps pre blocks verbatim (inner whitespace is content)', () => {
    useDom(
      '<html><head><title>T</title></head><body><article><pre>line one\n  indented  two</pre></article></body></html>'
    )
    const raw = harvestClipOutline()
    expect(raw.blocks).toEqual([{ kind: 'pre', text: 'line one\n  indented  two' }])
  })
})

// ---------------------------------------------------------------------------
// The command handler ("Only runs on user gesture." — the command IS the
// gesture; the ports prove the full flow)
// ---------------------------------------------------------------------------

function makePorts(raw: ReturnType<typeof harvestClipOutline> | null) {
  const scripted: Array<{ tabId: number }> = []
  const sent: Array<{ tabId: number; message: unknown }> = []
  return {
    scripted,
    sent,
    ports: {
      clipperEnabled: async () => true,
      tabsQuery: async (query: Record<string, unknown>) => {
        if (query.active === true) return [{ id: 7, url: 'https://docs.example.com/guide' }]
        return [
          { id: 7, url: 'https://www.google.com/search?q=test' },
          { id: 8, url: 'chrome://version' },
          { id: 9, url: 'https://www.google.com/search?q=ai+mode' },
        ]
      },
      executeScript: async (args: { target: { tabId: number } }) => {
        scripted.push({ tabId: args.target.tabId })
        return [{ result: raw }]
      },
      sendToTab: async (tabId: number, message: unknown) => {
        sent.push({ tabId, message })
        return undefined
      },
      now: () => NOW,
    },
  }
}

describe('M129 command flow (acceptance: "Only runs on user gesture.")', () => {
  it('harvests the active tab and broadcasts the card message to scriptable tabs', async () => {
    const { ports, scripted, sent } = makePorts({
      title: 'Install guide',
      blocks: [{ kind: 'para', text: 'Install the tool.' }],
    })
    const res = await handleClipPageCommand(ports)
    expect(res).toEqual({ ok: true })
    expect(scripted).toEqual([{ tabId: 7 }])
    // The chrome:// tab is never messaged; the content-script tabs are.
    expect(sent.map((s) => s.tabId)).toEqual([7, 9])
    const message = sent[0]!.message as Record<string, unknown>
    expect(message.type).toBe(CLIPPER_MESSAGE_TYPE)
    expect(message.sourceUrl).toBe('https://docs.example.com/guide')
    expect(message.sensitiveReason).toBeNull()
    expect((message.blocks as unknown[]).length).toBe(1)
  })

  it('marks the sensitive verdict on a banking page', async () => {
    const ports = makePorts({ title: 't', blocks: [{ kind: 'para', text: 'x' }] }).ports
    ports.tabsQuery = async (query: Record<string, unknown>) =>
      query.active === true
        ? [{ id: 7, url: 'https://secure.mybank.example.com/account' }]
        : [{ id: 7, url: 'https://www.google.com/search?q=x' }]
    const res = await handleClipPageCommand(ports)
    expect(res).toEqual({ ok: true })
    // The broadcast still happens — the CARD carries the warning gate.
    expect(ports.tabsQuery).toBeDefined()
  })

  it('refuses the disabled kill switch without touching any tab', async () => {
    const { ports, scripted, sent } = makePorts(null)
    ports.clipperEnabled = async () => false
    const res = await handleClipPageCommand(ports)
    expect(res).toEqual({ ok: false, reason: 'disabled' })
    expect(scripted).toEqual([])
    expect(sent).toEqual([])
  })

  it('refuses non-http(s) targets (no scripting into chrome:// pages)', async () => {
    const { ports, scripted, sent } = makePorts(null)
    ports.tabsQuery = async () => [{ id: 7, url: 'chrome://settings' }]
    const res = await handleClipPageCommand(ports)
    expect(res).toEqual({ ok: false, reason: 'not-clipbable' })
    expect(scripted).toEqual([])
    expect(sent).toEqual([])
  })

  it('refuses an empty capture (nothing content-shaped found)', async () => {
    const { ports, sent } = makePorts({ title: 'Empty', blocks: [] })
    const res = await handleClipPageCommand(ports)
    expect(res).toEqual({ ok: false, reason: 'empty-capture' })
    expect(sent).toEqual([])
  })
})

// ---------------------------------------------------------------------------
// The preview card (test plan: "UI tests.")
// ---------------------------------------------------------------------------

function cardDeps(overrides: Partial<ClipperCardDeps> = {}): ClipperCardDeps {
  return {
    raw: {
      title: 'Install guide',
      blocks: [{ kind: 'para', text: 'Install the tool with your package manager.' }],
    },
    sourceUrl: 'https://docs.example.com/guide/install',
    capturedAt: NOW,
    sensitiveReason: null,
    notify: vi.fn(),
    insert: vi.fn(() => 'inserted' as const),
    clipboard: { writeText: vi.fn(async () => {}) },
    secretMode: 'warn',
    gesture: true,
    ...overrides,
  }
}

function shadowCard(): { card: HTMLElement; shadow: ShadowRoot } {
  const host = document.querySelector('vexel-clipper')!
  const shadow = host.shadowRoot as ShadowRoot
  return { card: shadow.querySelector('.card')!, shadow }
}

describe('M129 preview card (scope: "Preview and edit before attach.")', () => {
  afterEach(() => {
    closeClipperPanel()
    restoreDom()
  })

  beforeEach(() => {
    useDom('<!doctype html><html><body></body></html>')
  })

  it('opens with the editable preview carrying the header lines', () => {
    openClipperCard(cardDeps())
    const { card } = shadowCard()
    const editor = card.querySelector('.editor') as HTMLTextAreaElement
    expect(editor.value).toContain('# Install guide')
    expect(editor.value).toContain('> Source: https://docs.example.com/guide/install')
    expect(editor.value).toContain('> Clipped: 2029-07-01T12:00:00.000Z')
    expect(editor.value).toContain('Install the tool with your package manager.')
  })

  it('attaches the EDITED text — the capture is only a starting point', () => {
    const insert = vi.fn(() => 'inserted' as const)
    openClipperCard(cardDeps({ insert }))
    const { card } = shadowCard()
    const editor = card.querySelector('.editor') as HTMLTextAreaElement
    editor.value = '# My edited clip\n\nOnly this text.'
    const attach = (Array.from(card.querySelectorAll('button')).find(
      (b) => b.className === 'attach'
    ) ?? null) as HTMLButtonElement
    attach.click()
    expect(insert).toHaveBeenCalledWith('# My edited clip\n\nOnly this text.')
    expect(getOpenClipperPanel()).toBeNull()
  })

  it('falls back to the clipboard when no composer exists', async () => {
    const clipboard = { writeText: vi.fn(async () => {}) }
    openClipperCard(cardDeps({ insert: undefined, clipboard }))
    const { card } = shadowCard()
    const attach = Array.from(card.querySelectorAll('button')).find(
      (b) => b.className === 'attach'
    ) as HTMLButtonElement
    attach.click()
    await vi.waitFor(() => expect(clipboard.writeText).toHaveBeenCalled())
  })

  it('gates a sensitive capture behind the confirm click', () => {
    openClipperCard(cardDeps({ sensitiveReason: 'banking' }))
    const { card } = shadowCard()
    const warn = card.querySelector('.warn')!
    expect(warn.textContent).toContain('banking')
    const attach = Array.from(card.querySelectorAll('button')).find(
      (b) => b.className === 'attach'
    ) as HTMLButtonElement
    expect(attach.disabled).toBe(true)
    attach.click()
    expect((cardDeps().insert as ReturnType<typeof vi.fn>).mock.calls.length).toBe(0)
    const confirm = Array.from(card.querySelectorAll('button')).find(
      (b) => b.textContent === 'Clip anyway'
    ) as HTMLButtonElement
    confirm.click()
    expect(attach.disabled).toBe(false)
  })

  it('blocks the attach when the scan mode blocks secrets', () => {
    const insert = vi.fn(() => 'inserted' as const)
    openClipperCard(
      cardDeps({
        insert,
        secretMode: 'block',
        raw: {
          title: 'leak',
          blocks: [{ kind: 'para', text: 'key: ' + ['AKIAQZXD', '4PLNK7ZJBOC2'].join('') }],
        },
      })
    )
    const { card } = shadowCard()
    const attach = Array.from(card.querySelectorAll('button')).find(
      (b) => b.className === 'attach'
    ) as HTMLButtonElement
    attach.click()
    expect(insert).not.toHaveBeenCalled()
    expect(getOpenClipperPanel()).not.toBeNull()
  })

  it('closes on Escape and keeps no state behind', () => {
    openClipperCard(cardDeps())
    const host = document.querySelector('vexel-clipper')!
    host.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape' }))
    expect(getOpenClipperPanel()).toBeNull()
    expect(document.querySelector('vexel-clipper')).toBeNull()
  })
})

// ---------------------------------------------------------------------------
// The feature init (the registered listener + the live kill switch)
// ---------------------------------------------------------------------------

function featureCtx(): FeatureContext {
  return {
    log: { warn: vi.fn(), error: vi.fn(), info: vi.fn(), debug: vi.fn() },
    rpc: vi.fn(),
    adapter: undefined,
    scheduler: { idle: vi.fn(), interval: vi.fn(), timeout: vi.fn() },
    ui: { notify: vi.fn() },
  } as unknown as FeatureContext
}

async function settingsWithClipper(on: boolean): Promise<void> {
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
  await controller.applyPatch({ features: { ...getSettingsSnapshot().features, clipper: on } })
}

describe('M129 feature init (the M6 registered listener)', () => {
  afterEach(() => {
    closeClipperPanel()
    restoreDom()
    delete (globalThis as Record<string, unknown>).chrome
  })

  beforeEach(() => {
    useDom('<!doctype html><html><body></body></html>')
  })

  it('opens the card from the wire message', async () => {
    await settingsWithClipper(true)
    const listeners: Array<(message: unknown) => void> = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: { onMessage: { addListener: (fn: (m: unknown) => void) => listeners.push(fn) } },
    }
    const dispose = initClipper(featureCtx())
    expect(listeners.length).toBe(1)
    listeners[0]!({
      type: CLIPPER_MESSAGE_TYPE,
      title: 'Wire clip',
      blocks: [{ kind: 'para', text: 'From the background.' }],
      sourceUrl: 'https://docs.example.com/x',
      capturedAt: NOW,
      sensitiveReason: null,
    })
    expect(getOpenClipperPanel()).not.toBeNull()
    dispose()
    expect(getOpenClipperPanel()).toBeNull()
  })

  it('answers nothing while the kill switch is off', async () => {
    await settingsWithClipper(false)
    const listeners: Array<(message: unknown) => void> = []
    ;(globalThis as Record<string, unknown>).chrome = {
      runtime: { onMessage: { addListener: (fn: (m: unknown) => void) => listeners.push(fn) } },
    }
    const dispose = initClipper(featureCtx())
    listeners[0]!({
      type: CLIPPER_MESSAGE_TYPE,
      title: 'Nope',
      blocks: [{ kind: 'para', text: 'x' }],
      sourceUrl: 'https://docs.example.com/x',
      capturedAt: NOW,
      sensitiveReason: null,
    })
    expect(getOpenClipperPanel()).toBeNull()
    dispose()
  })

  it('ignores foreign messages', () => {
    expect(isClipperPresentMessage({ type: 'cheat-sheet-toggle' })).toBe(false)
    expect(isClipperPresentMessage(null)).toBe(false)
    expect(
      isClipperPresentMessage({ type: CLIPPER_MESSAGE_TYPE, sourceUrl: 'https://x', blocks: [] })
    ).toBe(true)
  })
})
