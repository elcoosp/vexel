import { buildCopyVariants, commentTokenFor, type CopyVariantId } from './variants.ts'
import { patchPrefs, prefsForLanguage, type ToolbarPrefs, type ToolbarPrefsMap } from './prefs.ts'
import {
  recordSurfaceHeight,
  releaseSurface,
  reservedHeightFor,
  reserveSurface,
} from '../stream-stability.ts'

/**
 * M53 (milestones/M53.md) — the code block toolbar.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Toolbar as one shadow-root component attached per card via adapter."
 *   "Keyboard shortcuts and focus order."
 *   "Wrap/collapse/line numbers persisted per language."
 *   "Respect native copy button behavior without double handling."
 *
 * One open-shadow-root host per repaired card (AGENTS.md §3B:
 * `data-vexel-ui="true"`, so repair walkers, MutationObserver and native
 * copy handling ignore it). The host owns TWO regions: the action bar
 * (role="toolbar", real buttons in DOM order — native keyboard
 * activation, no tabindex shuffling) and, when line numbers are on, a
 * gutter next to the slotted <pre> (scroll-synced, user-select: none).
 * The toolbar never binds the card's `copy` event — the M0 native-copy
 * override keeps handling Ctrl+C/selection, and the toolbar writes its
 * variants straight through the injected clipboard seam.
 *
 * Idempotency is the M53 acceptance criterion "No duplicate toolbars
 * after repair re-render": the attach is guarded on the card attribute,
 * so re-running it after any re-render is a no-op.
 *
 * View-only module: the clipboard writer and the prefs store are
 * injected (the repair feature wires the M53 storage store; tests inject
 * stubs) — attach never throws without them (PAT-04 degradation style).
 * The i18n runtime lives in ./toolbar.ts, which renders this core with
 * the catalog strings; benches and examples import this module directly
 * (plain node cannot run the t macro).
 */

/** Collapsed block height (roughly a screenful of code). */
const COLLAPSED_MAX_HEIGHT = '320px'

const TOOLBAR_CSS = `
:host { display: block; }
.bar {
  display: flex; align-items: center; gap: 4px; flex-wrap: wrap;
  padding: 4px 6px;
  background: var(--vx-surface-header, #fafbfc);
  border: 1px solid var(--vx-border, #dadce0);
  border-bottom: none;
  border-radius: 8px 8px 0 0;
  font-family: var(--vx-font-sans, -apple-system, sans-serif);
  font-size: 11.5px;
}
.bar button {
  appearance: none; border: none; background: transparent;
  color: var(--vx-on-surface-muted, #5f6368);
  font: inherit; padding: 3px 8px; border-radius: 6px;
  cursor: pointer; white-space: nowrap;
}
.bar button:hover, .bar button:focus-visible {
  background: var(--vx-surface-hover, #f1f3f4);
  color: var(--vx-on-surface, #1f1f1f);
  outline: none;
}
.bar button[data-pressed="true"] {
  background: var(--vx-accent-soft, #e8f0fe);
  color: var(--vx-accent-text, #1967d2);
}
.body { display: flex; align-items: stretch; border-radius: 0 0 8px 8px; }
.gutter {
  display: none; overflow: hidden; flex: none;
  padding: 8px 6px 8px 0; text-align: right;
  background: var(--vx-surface-subtle, #f8f9fa);
  border-inline-start: 1px solid var(--vx-border, #dadce0);
  color: var(--vx-on-surface-subtle, #80868b);
  font-family: var(--vx-font-mono, ui-monospace, monospace);
  font-size: 12px; line-height: 1.5;
  user-select: none; -webkit-user-select: none;
  white-space: pre;
}
.body[data-gutter="true"] .gutter { display: block; min-width: 34px; }
`

export interface CodeToolbarDeps {
  /** Registry id the toolbar keys its prefs under (per-language). */
  lang: string
  /** Filename-header target (relative path when known). */
  path?: string
  /** The exact source the copy paths must yield (the M52 seam). */
  getSource(): string
  /** Distinct formatter output, when one exists. */
  getFormatted?(): string | undefined
  /** Clipboard seam (default: navigator.clipboard, silent degradation). */
  writeText?(text: string): void | Promise<void>
  /** Prefs store seam (default: in-memory defaults, no persistence). */
  loadPrefs?(): ToolbarPrefsMap | undefined
  savePrefs?(map: ToolbarPrefsMap): void | Promise<void>
  /**
   * M127 (milestones/M127.md): "Save from toolbar" — the snippet-library
   * save seam (the wired entry routes it through `snippets.save`; the
   * background re-checks the kill switch and flags duplicates). Absent →
   * no button renders (the benches/examples stubs stay label-complete).
   */
  saveSnippet?(content: string, lang: string, path?: string): void
  /**
   * M133 (milestones/M133.md): "Turn code blocks into runnable cells" —
   * the notebook seam the wired entry provides for a runnable language
   * when the kill switch is on: dispatching opens the notebook panel with
   * the card's source. Absent → no button renders (the benches/examples
   * stubs stay label-complete).
   */
  runCell?(): void
}

/**
 * The user-facing labels, injected so the DOM core stays importable from
 * plain node (benches, examples) — the real catalog strings live in
 * ./toolbar.ts (the i18n half, macro-transformed by the build).
 */
export interface ToolbarLabels {
  actions: string
  copyRaw: string
  copyFence: string
  copyPath: string
  wrap: string
  collapse: string
  lineNumbers: string
  /** M127: the snippet-library save action (rendered when the dep exists). */
  saveSnippet: string
  /** M133: the notebook run action (rendered when the dep exists). */
  runCell?: string
}

export interface CodeToolbarCoreDeps extends CodeToolbarDeps {
  labels: ToolbarLabels
}

function variantText(id: CopyVariantId, deps: CodeToolbarDeps): string {
  const variants = buildCopyVariants({
    source: deps.getSource(),
    lang: deps.lang,
    path: deps.path,
    formatted: deps.getFormatted?.(),
  })
  return variants.find((v) => v.id === id)?.text ?? ''
}

function defaultWriteText(text: string): void {
  navigator.clipboard?.writeText(text).catch(() => {})
}

/**
 * Attach the toolbar to a repaired code card (DOM core — labels
 * injected, no i18n runtime import). No-op when the card already
 * carries one (the M53 no-duplicate guarantee) or when the card has no
 * <pre> to control.
 */
export function attachCodeToolbarCore(card: Element, deps: CodeToolbarCoreDeps): void {
  if (card.getAttribute('data-vexel-code-toolbar') === '1') return
  const pre = card.querySelector<HTMLElement>('pre')
  if (!pre || typeof (card as HTMLElement).attachShadow !== 'function') return

  const doc = card.ownerDocument || document
  card.setAttribute('data-vexel-code-toolbar', '1')
  const host = doc.createElement('div')
  host.setAttribute('data-vexel-code-toolbar', '1')
  host.setAttribute('data-vexel-ui', 'true')

  const prefs = prefsForLanguage(deps.loadPrefs?.(), deps.lang)
  const persist = (patch: Partial<ToolbarPrefs>): void => {
    const map = deps.loadPrefs?.() ?? {}
    deps.savePrefs?.(patchPrefs(map, deps.lang, patch))
  }

  const shadow = host.attachShadow({ mode: 'open' })
  const style = doc.createElement('style')
  style.textContent = TOOLBAR_CSS

  const bar = doc.createElement('div')
  bar.setAttribute('role', 'toolbar')
  bar.setAttribute('aria-label', deps.labels.actions)

  const makeButton = (action: string, label: string): HTMLButtonElement => {
    const btn = doc.createElement('button')
    btn.type = 'button'
    btn.setAttribute('data-act', action)
    btn.setAttribute('aria-label', label)
    btn.textContent = label
    return btn
  }

  const copyRaw = makeButton('copy-raw', deps.labels.copyRaw)
  const copyFence = makeButton('copy-fence', deps.labels.copyFence)
  const hasPathVariant = deps.path !== undefined && commentTokenFor(deps.lang) !== null
  const copyPath = hasPathVariant ? makeButton('copy-path', deps.labels.copyPath) : null
  const wrapBtn = makeButton('wrap', deps.labels.wrap)
  const collapseBtn = makeButton('collapse', deps.labels.collapse)
  const lineNumbersBtn = makeButton('line-numbers', deps.labels.lineNumbers)
  // M127: the snippet save renders ONLY when the dep exists — a toolbar
  // without the library seam stays honest (the wired entry always passes
  // it; the benches/examples stubs omit it).
  const saveSnippetBtn =
    typeof deps.saveSnippet === 'function'
      ? makeButton('save-snippet', deps.labels.saveSnippet)
      : null
  // M133: the notebook run renders ONLY when the dep exists — a toolbar
  // without the notebook seam stays honest (the wired entry passes it for
  // a runnable language with the kill switch on; the benches/examples
  // stubs omit it).
  const runCellBtn =
    typeof deps.runCell === 'function' && deps.labels.runCell !== undefined
      ? makeButton('run-cell', deps.labels.runCell)
      : null

  bar.append(copyRaw, copyFence)
  if (copyPath) bar.appendChild(copyPath)
  if (runCellBtn) bar.appendChild(runCellBtn)
  if (saveSnippetBtn) bar.appendChild(saveSnippetBtn)
  bar.append(wrapBtn, collapseBtn, lineNumbersBtn)

  // The slotted block: the pre moves inside the host so the gutter can
  // sit beside it inside the same shadow root.
  const body = doc.createElement('div')
  body.className = 'body'
  const gutter = doc.createElement('div')
  gutter.setAttribute('data-vx-gutter', 'true')
  const slot = doc.createElement('slot')
  body.append(gutter, slot)

  const rebuildGutter = (): void => {
    gutter.replaceChildren()
    const total = deps.getSource().split('\n').length
    for (let i = 1; i <= total; i += 1) {
      gutter.appendChild(doc.createTextNode(String(i) + '\n'))
    }
  }

  const applyWrap = (on: boolean): void => {
    pre.style.whiteSpace = on ? 'pre-wrap' : ''
    wrapBtn.setAttribute('aria-pressed', String(on))
    wrapBtn.setAttribute('data-pressed', String(on))
  }
  const applyCollapse = (on: boolean): void => {
    pre.style.maxHeight = on ? COLLAPSED_MAX_HEIGHT : ''
    pre.style.overflowY = on ? 'auto' : ''
    collapseBtn.setAttribute('aria-pressed', String(on))
    collapseBtn.setAttribute('data-pressed', String(on))
    collapseBtn.setAttribute('aria-expanded', String(on))
  }
  const applyLineNumbers = (on: boolean): void => {
    body.setAttribute('data-gutter', String(on))
    lineNumbersBtn.setAttribute('aria-pressed', String(on))
    lineNumbersBtn.setAttribute('data-pressed', String(on))
    if (on) rebuildGutter()
    else gutter.replaceChildren()
  }

  // Hydrate from the per-language prefs (no save on attach).
  applyWrap(prefs.wrap)
  applyCollapse(prefs.collapse)
  applyLineNumbers(prefs.lineNumbers)

  const onCopy = (id: CopyVariantId) => (): void => {
    const text = variantText(id, deps)
    if (text.length === 0) return
    ;(deps.writeText ?? defaultWriteText)(text)
  }
  copyRaw.addEventListener('click', onCopy('raw'))
  copyFence.addEventListener('click', onCopy('fence'))
  if (copyPath) copyPath.addEventListener('click', onCopy('path-header'))
  // M127: the save rides the injected seam (exact source bytes — the same
  // getSource() the copy variants read; insertions never rewrite them).
  if (saveSnippetBtn) {
    saveSnippetBtn.addEventListener('click', () => {
      deps.saveSnippet?.(deps.getSource(), deps.lang, deps.path)
    })
  }

  if (runCellBtn) {
    runCellBtn.addEventListener('click', () => {
      deps.runCell?.()
    })
  }

  wrapBtn.addEventListener('click', () => {
    const on = wrapBtn.getAttribute('aria-pressed') !== 'true'
    applyWrap(on)
    persist({ wrap: on })
  })
  collapseBtn.addEventListener('click', () => {
    const on = collapseBtn.getAttribute('aria-pressed') !== 'true'
    applyCollapse(on)
    persist({ collapse: on })
  })
  lineNumbersBtn.addEventListener('click', () => {
    const on = lineNumbersBtn.getAttribute('aria-pressed') !== 'true'
    applyLineNumbers(on)
    persist({ lineNumbers: on })
  })

  // Gutter scroll sync (the pre is the scroll container; the gutter is a
  // shadow-side mirror that never participates in selection).
  pre.addEventListener('scroll', () => {
    gutter.scrollTop = pre.scrollTop
  })

  shadow.append(style, bar, body)
  // M180 (milestones/M180.md) scope task 2: "Reserve space for
  // toolbars/pills; swap atomically." The mount reserves the bar height
  // recorded from a prior mount (a streaming wave renders many
  // near-identical bars — every mount after the first is shift-free) and
  // releases it in the SAME synchronous pass as the insertion, so the two
  // writes land in one layout pass. The FIRST mount reserves nothing — an
  // unknown height never guesses. The measured bar height feeds the next
  // reservation; linkedom/degenerate DOMs measure 0 and record nothing.
  const reserved = reservedHeightFor('code-toolbar')
  if (reserved !== null) reserveSurface(host, reserved)
  card.insertBefore(host, pre)
  host.appendChild(pre)
  const barHeight = bar.getBoundingClientRect?.().height ?? bar.offsetHeight ?? 0
  if (barHeight > 0) recordSurfaceHeight('code-toolbar', barHeight)
  if (reserved !== null) releaseSurface(host)
}
