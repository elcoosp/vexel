/**
 * clipper-net — the M129 background-side clip command handler.
 *
 *   M129 (milestones/M129.md): "Capture the current page or selection as
 *   clean Markdown (readability extraction) with explicit user action and
 *   secret/PII scanning." — scope: "Optional host permission requested on
 *   demand (activeTab)."
 *
 * The background is the ONLY clipper producer: the `clip-page` chrome
 * command (a user gesture, the acceptance's "Only runs on user gesture.")
 * is the single trigger — no alarms, no schedules, no message-initiated
 * harvest of a tab the user did not gesture on. The flow:
 *   1. the M6 kill switch (`features.clipper`) gates the command (fail
 *      closed, the snippetsEnabled discipline);
 *   2. the ACTIVE tab of the focused window is harvested through
 *      chrome.scripting.executeScript — the gesture granted that tab's
 *      activeTab access (the manifest holds NO host permission at rest,
 *      the M121 discipline; `scripting` is the API capability only);
 *   3. `harvestClipOutline` runs INSIDE the page (self-contained — it is
 *      serialized over the extension wire, so it imports nothing and
 *      touches nothing global) and returns a raw outline: title + semantic
 *      blocks (headings/paragraphs/list items/pre blocks/quotes), the
 *      user's selection clipped when one is active;
 *   4. the pure `planClipPresent` gate refuses an empty capture;
 *   5. the outline rides the extension-internal wire (tabs.sendMessage,
 *      the cheat-sheet bridge pattern) to every content-script tab — the
 *      registered M129 feature on AI-Mode pages opens the preview card.
 *
 * The readability DECISIONS (junk filtering, whitespace normalization,
 * markdown shaping, the sensitive gate, the M18 outbound scan) live in the
 * pure `features/web-clipper.ts` seam — this module is transport + the
 * thin tag walker only.
 */
import { planClipPresent, sensitiveSiteVerdict, type ClipRawOutline } from '../features/web-clipper'

/** The message type the registered feature listens for (the M37 pattern). */
export const CLIPPER_MESSAGE_TYPE = 'clipper-present'

/** A presentable clip message (the preview card's input). */
export interface ClipperPresentMessage {
  type: typeof CLIPPER_MESSAGE_TYPE
  title: string
  blocks: ClipperPresentMessageBlock[]
  sourceUrl: string
  capturedAt: number
  sensitiveReason: string | null
}

/**
 * The serialized block shape over the wire (structurally the pure module's
 * ClipRawBlock; declared locally so the message contract is explicit).
 */
export interface ClipperPresentMessageBlock {
  kind: 'heading' | 'para' | 'li' | 'pre' | 'quote'
  level?: number
  text: string
}

/** Only http(s) pages are scriptable — chrome:// and friends are refused. */
function isClipbableUrl(rawUrl: string): boolean {
  return /^https?:\/\//i.test(rawUrl)
}

/**
 * The in-page harvester. SELF-CONTAINED by contract: chrome serializes
 * this function's source and runs it in the target tab — it must not
 * close over anything or import anything. It walks the page read-only:
 *   - container: `article`, else `main`, else `[role=main]`, else body;
 *   - blocks: h1-h6, p, li (outermost only), pre (verbatim), blockquote
 *     in document order — hidden, aria-hidden, and structural elements
 *     (script/style/nav/footer/aside/form/controls) are skipped;
 *   - a non-collapsed selection clips the harvest to the selected ranges
 *     (the milestone's "current page or selection").
 */
export function harvestClipOutline(): ClipRawOutline {
  const doc = document
  const container =
    doc.querySelector('article') ??
    doc.querySelector('main') ??
    doc.querySelector('[role=main]') ??
    doc.body
  const root = container ?? doc.body
  const blocks: ClipperPresentMessageBlock[] = []

  const isHidden = (el: Element): boolean => {
    if (el.hasAttribute('hidden')) return true
    if (el.getAttribute('aria-hidden') === 'true') return true
    const style = el.getAttribute('style')
    if (style && /display\s*:\s*none|visibility\s*:\s*hidden/i.test(style)) return true
    return false
  }

  // The structural skip list — a block inside these never reads as content.
  const SKIP_TAGS = new Set([
    'SCRIPT',
    'STYLE',
    'NOSCRIPT',
    'TEMPLATE',
    'SVG',
    'IFRAME',
    'CANVAS',
    'NAV',
    'FOOTER',
    'ASIDE',
    'FORM',
    'BUTTON',
    'INPUT',
    'SELECT',
    'TEXTAREA',
    'DIALOG',
    'MENU',
  ])

  const inSelection = (el: Element): boolean => {
    try {
      const sel = window.getSelection?.()
      if (!sel || sel.rangeCount === 0 || sel.isCollapsed) return true
      for (let i = 0; i < sel.rangeCount; i++) {
        if (sel.getRangeAt(i).intersectsNode(el)) return true
      }
      return false
    } catch {
      return true
    }
  }

  const emit = (tag: string, el: Element): void => {
    const kind =
      tag === 'PRE'
        ? 'pre'
        : tag === 'LI'
          ? 'li'
          : tag === 'BLOCKQUOTE'
            ? 'quote'
            : tag.startsWith('H')
              ? 'heading'
              : 'para'
    const text = el.textContent ?? ''
    if (text.trim() === '') return
    blocks.push(
      kind === 'heading' ? { kind, level: Number(tag.slice(1)) || 1, text } : { kind, text }
    )
  }

  // One pass in document order; nested duplications are dropped (an li
  // inside an li, a p inside a blockquote, a code line inside a pre) so a
  // node emits once under its OUTERMOST semantic tag. The filter value is
  // the literal 1 (NodeFilter.SHOW_ELEMENT) — the function is serialized
  // into the page and must not reference test-realm globals.
  const walker = doc.createTreeWalker(root, 1)
  const seen = new Set<Element>()
  let current = walker.currentNode as Element | null
  while (current) {
    const el = current as Element
    current = walker.nextNode() as Element | null
    const tag = el.tagName
    if (SKIP_TAGS.has(tag) || isHidden(el) || !inSelection(el)) continue
    const isSemantic =
      tag === 'P' || tag === 'LI' || tag === 'PRE' || tag === 'BLOCKQUOTE' || /^H[1-6]$/.test(tag)
    if (!isSemantic) continue
    let ancestor = el.parentElement
    let nested = false
    while (ancestor && ancestor !== root) {
      const at = ancestor.tagName
      if (
        (tag === 'LI' && at === 'LI') ||
        (tag === 'PRE' && at === 'PRE') ||
        (tag === 'P' && (at === 'BLOCKQUOTE' || at === 'LI' || at === 'PRE')) ||
        (/^H[1-6]$/.test(tag) && (at === 'BLOCKQUOTE' || at === 'LI'))
      ) {
        nested = true
        break
      }
      ancestor = ancestor.parentElement
    }
    if (nested || seen.has(el)) continue
    seen.add(el)
    emit(tag, el)
  }

  return { title: (doc.title ?? '').trim(), blocks }
}

/** The injected production ports (tests pass fakes; production is chrome). */
export interface ClipperCommandPorts {
  /** The settings gate (`features.clipper`) — fail closed. */
  clipperEnabled: () => Promise<boolean>
  tabsQuery: (query: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
  executeScript: (args: {
    target: { tabId: number }
    func: () => ClipRawOutline
  }) => Promise<Array<{ result?: unknown }>>
  sendToTab: (tabId: number, message: ClipperPresentMessage) => Promise<unknown>
  now?: () => number
}

/**
 * The command handler (pure over the ports): harvest → gate → broadcast.
 * Returns the outcome so tests and the listener share one code path.
 */
export async function handleClipPageCommand(
  ports: ClipperCommandPorts
): Promise<{ ok: boolean; reason?: 'disabled' | 'no-tab' | 'not-clipbable' | 'empty-capture' }> {
  if (!(await ports.clipperEnabled())) return { ok: false, reason: 'disabled' }
  const tabs = await ports.tabsQuery({ active: true, lastFocusedWindow: true })
  const tab = tabs[0]
  const tabId = tab?.id
  if (tabId === undefined) return { ok: false, reason: 'no-tab' }
  const sourceUrl = tab?.url ?? ''
  if (!isClipbableUrl(sourceUrl)) return { ok: false, reason: 'not-clipbable' }
  let raw: unknown
  try {
    const results = await ports.executeScript({ target: { tabId }, func: harvestClipOutline })
    raw = results[0]?.result
  } catch {
    // The tab refused scripting (web store pages, crashed renderers) — an
    // honest no-clip, never an error surfaced to the gesture.
    return { ok: false, reason: 'not-clipbable' }
  }
  const outline: ClipRawOutline = (raw as ClipRawOutline | null) ?? { title: '', blocks: [] }
  const blocks = Array.isArray(outline.blocks) ? outline.blocks : []
  const verdict = sensitiveSiteVerdict(sourceUrl)
  const present = planClipPresent({
    gesture: true,
    hasBlocks: blocks.length > 0,
    sensitiveReason: verdict.reason,
  })
  if (!present.ok) return { ok: false, reason: 'empty-capture' }
  const capturedAt = (ports.now ?? Date.now)()
  const message: ClipperPresentMessage = {
    type: CLIPPER_MESSAGE_TYPE,
    title: outline.title,
    blocks: blocks as ClipperPresentMessageBlock[],
    sourceUrl,
    capturedAt,
    sensitiveReason: present.sensitiveReason,
  }
  const targets = await ports.tabsQuery({})
  for (const target of targets) {
    if (target.id === undefined || !isClipbableUrl(target.url ?? '')) continue
    try {
      await ports.sendToTab(target.id, message)
    } catch {
      // No content script on that tab (or the tab closed mid-flight) — the
      // AI-Mode tabs received the card; the rest stay untouched.
    }
  }
  return { ok: true }
}

/**
 * The production registration: the `clip-page` chrome command IS the
 * gesture. No other producer exists — the background never clips on its
 * own schedule (the acceptance's "Only runs on user gesture.").
 */
export function registerClipperCommands(
  ports?: Partial<ClipperCommandPorts>,
  commandsApi?: { onCommand?: { addListener: (cb: (command: string) => void) => void } }
): void {
  const api =
    commandsApi ??
    (
      globalThis as unknown as {
        chrome?: {
          commands?: { onCommand?: { addListener: (cb: (command: string) => void) => void } }
        }
      }
    ).chrome?.commands
  const onCommand = api?.onCommand
  if (!onCommand) return
  onCommand.addListener((command: string) => {
    if (command !== 'clip-page') return
    void handleClipPageCommand({
      clipperEnabled: ports?.clipperEnabled ?? defaultClipperEnabled,
      tabsQuery: ports?.tabsQuery ?? defaultTabsQuery,
      executeScript: ports?.executeScript ?? defaultExecuteScript,
      sendToTab: ports?.sendToTab ?? defaultSendToTab,
      now: ports?.now,
    })
  })
}

// ---------------------------------------------------------------------------
// Production ports (the chrome.* callers — thin, injected for tests)
// ---------------------------------------------------------------------------

function chromeApi(): Record<string, unknown> | undefined {
  return (globalThis as unknown as { chrome?: Record<string, unknown> }).chrome
}

/** The background settings controller (the snippetsEnabled discipline). */
function defaultClipperEnabled(): Promise<boolean> {
  // Imported lazily to keep the module tree of the background entry stable.
  return import('../settings/store')
    .then(async (mod) => {
      const controller = mod.getSettingsController()
      await controller.ready()
      const effective = await controller.getEffective()
      return effective.features.clipper === true
    })
    .catch(() => false)
}

function defaultTabsQuery(
  query: Record<string, unknown>
): Promise<Array<{ id?: number; url?: string }>> {
  const api = chromeApi() as
    | {
        tabs?: {
          query?: (q: Record<string, unknown>) => Promise<Array<{ id?: number; url?: string }>>
        }
      }
    | undefined
  return api?.tabs?.query?.(query) ?? Promise.resolve([])
}

function defaultExecuteScript(args: {
  target: { tabId: number }
  func: () => ClipRawOutline
}): Promise<Array<{ result?: unknown }>> {
  const api = chromeApi() as
    | {
        scripting?: {
          executeScript?: (a: {
            target: { tabId: number }
            func: () => ClipRawOutline
          }) => Promise<Array<{ result?: unknown }>>
        }
      }
    | undefined
  return api?.scripting?.executeScript?.(args) ?? Promise.resolve([])
}

function defaultSendToTab(tabId: number, message: ClipperPresentMessage): Promise<unknown> {
  // The literal chrome.tabs.sendMessage( call shape is the M37-carved-out
  // push wire (see protocol/test/lint-boundary.test.ts).
  void chrome.tabs.sendMessage(tabId, message).catch(() => {})
  return Promise.resolve()
}
