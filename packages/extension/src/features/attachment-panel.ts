import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, restoreFocus, saveFocus } from '@vexel/ui'
import type { SecretMode } from '@vexel/core'
import { AI_MODE_ANCHORS as A } from '../adapters/google-ai-mode/selectors.ts'
import type { SiteAdapter } from '../adapters/types'
import { createLucideIcon } from './icons.ts'
import {
  TOKEN_WORKER_THRESHOLD,
  createTokenCounterService,
  type TokenCounterService,
} from './token-counter'
import {
  buildAttachmentLedger,
  reorderNames,
  type AttachmentLedger,
  type LedgerInputChip,
  type LedgerInputFile,
} from './attachment-ledger'
import { formatBytes } from './paste-chip'
import { removeAttachedFile, renameAttachedFile } from './file-upload'
import { noteAutomationUserIntent, planHostMutation } from './automation-guardrails'
import type { NotifyFn } from './notify-queue'
import type { FeatureContext } from './host'

/**
 * M41 (milestones/M41.md) — the attachment manager panel.
 *
 * M41.md scope lines pinned here (quoted verbatim):
 *   "Adapter API to list composer attachments and remove them."
 *   "Panel anchored to the composer with list, per-item size/tokens/secret
 *    status."
 *   "Rename and reorder where the host allows, else re-attach."
 *   "Total budget meter with warnings."
 *   "Keyboard operability and announcements."
 *
 * Acceptance criteria (quoted verbatim):
 *   - "Panel always reflects host state within 300 ms." — a scoped
 *     MutationObserver + input change events push re-renders (rAF-batched,
 *     no polling — the M10 rule); a host mutation lands in the panel in
 *     one frame, far inside the window (pinned in the DOM test).
 *   - "Removing in the panel removes the real attachment." — Remove goes
 *     through `removeAttachedFile` (the M40 file seam) for input-backed
 *     items and through `adapter.removeAttachment` (click + verify) for
 *     host chips; both are the REAL attachment, never a copy.
 *
 * Design:
 * - The ledger (`features/attachment-ledger.ts`) is pure; this module is
 *   the thin shell (AGENTS.md "boring, testable core").
 * - The trigger is a dock button in the composer toolbar row (the palette
 *   dock's anchors), falling back to a fixed position next to the plate.
 * - A11y (M31 seam): role="dialog" + aria-label, focus save/restore from
 *   @vexel/ui, Escape closes, a polite live region announces the totals.
 * - The wrapper carries data-vexel-ui="true" and renders in an open
 *   ShadowRoot (AGENTS.md §3B), so page observers ignore it.
 */

export interface AttachmentPanelDeps {
  /** The composer the panel is anchored to (scopes the attachment search). */
  composer: HTMLElement
  adapter?: SiteAdapter | undefined
  notify: NotifyFn
  /** The context token budget the meter draws against. */
  tokenBudget: number
  scanMode: SecretMode
  /** M42: warning threshold share (settings context.warnRatio). */
  warnRatio?: number
  /** M42: user calibration factor (settings context.calibrationFactor). */
  calibrationFactor?: number
  /** M42: the token Worker service; defaults to a lazily created instance. */
  tokenCounter?: TokenCounterService
}

export interface AttachmentPanelHandle {
  close(): void
}

const PANEL_CSS = `
.panel {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(420px, calc(100vw - 32px));
  max-height: min(70vh, 520px);
  display: flex;
  flex-direction: column;
  background: var(--vx-surface, #fff);
  color: var(--vx-on-surface, #1f1f1f);
  border: 1px solid var(--vx-border, #dadce0);
  border-radius: 14px;
  box-shadow: var(--vx-shadow-floating, 0 12px 32px rgba(15, 23, 42, 0.14));
  font-family: var(--vx-font-sans, "Google Sans", -apple-system, sans-serif);
  font-size: 12.5px;
  overflow: hidden;
}
.head { display: flex; align-items: center; justify-content: space-between; padding: 10px 12px 6px; font-weight: 600; }
.meter { padding: 0 12px 8px; color: var(--vx-on-surface-muted, #80868b); font-size: 11.5px; font-variant-numeric: tabular-nums; }
.meter.warn { color: var(--vx-warning, #b45309); font-weight: 600; }
.meter.over { color: var(--vx-danger, #d93025); font-weight: 600; }
.rows { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.row { display: flex; gap: 6px; align-items: center; padding: 6px 8px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; }
.meta { display: flex; flex-direction: column; min-width: 0; flex: 1; gap: 2px; }
.name { font-weight: 600; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; direction: rtl; text-align: left; }
.name-input { font: inherit; padding: 1px 6px; border: 1px solid var(--vx-border, #dadce0); border-radius: 6px; min-width: 0; }
.stats { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.stats.findings { color: var(--vx-warning, #b45309); font-weight: 600; }
.src { color: var(--vx-on-surface-muted, #80868b); font-size: 10px; text-transform: uppercase; letter-spacing: 0.04em; flex-shrink: 0; }
.btns { display: flex; gap: 2px; flex-shrink: 0; }
.btns button, .close {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer;
}
.btns button[data-act='remove'] { color: var(--vx-danger, #d93025); }
.btns button:disabled { color: var(--vx-on-surface-muted, #bdc1c6); cursor: default; }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 4px 2px 12px; }
`

let openHandle: AttachmentPanelHandle | null = null

export function getOpenAttachmentPanel(): AttachmentPanelHandle | null {
  return openHandle
}

export function closeAttachmentPanel(): void {
  openHandle?.close()
}

// ---------------------------------------------------------------------------
// source collection — the adapter seam first, the generic scan as fallback
// ---------------------------------------------------------------------------

interface CollectedSources {
  files: LedgerInputFile[]
  chips: LedgerInputChip[]
  fileInputs: HTMLInputElement[]
}

function composerScope(composer: HTMLElement, adapter?: SiteAdapter | undefined): ParentNode {
  if (adapter && typeof adapter.composer === 'function') {
    const plate = adapter.composer().value
    if (plate) return plate.closest('form') ?? plate
  }
  return composer.closest('form') ?? composer
}

function collectSources(
  composer: HTMLElement,
  adapter?: SiteAdapter | undefined
): CollectedSources {
  const files: LedgerInputFile[] = []
  const chips: LedgerInputChip[] = []
  const fileInputs: HTMLInputElement[] = []

  if (adapter?.attachments) {
    // The M41 adapter seam is the single truth: chips plus input files.
    for (const att of adapter.attachments()) {
      if (att.file) {
        fileInputs.push(att.root as HTMLInputElement)
        files.push({ name: att.file.name, bytes: att.file.size, content: null })
      } else {
        chips.push({ name: att.name, root: att.root, removeControl: att.removeControl })
      }
    }
    return { files, chips, fileInputs }
  }

  // Generic scan (no adapter or a pre-M41 adapter): the composer form's
  // file inputs and chip rows, read structurally.
  const scope = composerScope(composer, adapter)
  for (const root of Array.from(scope.querySelectorAll<HTMLElement>(A.composerAttachmentChips))) {
    const controls = Array.from(root.querySelectorAll<HTMLElement>(A.attachmentRemoveControl))
    chips.push({
      name:
        root.getAttribute('title') ??
        root.getAttribute('aria-label') ??
        ((root.textContent ?? '').trim() || null),
      root,
      removeControl: controls[controls.length - 1] ?? null,
    })
  }
  for (const input of Array.from(scope.querySelectorAll<HTMLInputElement>(A.composerFileInput))) {
    if (input.disabled) continue
    fileInputs.push(input)
    for (const file of Array.from(input.files ?? [])) {
      files.push({ name: file.name, bytes: file.size, content: null })
    }
  }
  return { files, chips, fileInputs }
}

// ---------------------------------------------------------------------------
// the panel
// ---------------------------------------------------------------------------

function orderedInputNames(inputs: HTMLInputElement[]): string[] {
  return inputs.flatMap((input) => Array.from(input.files ?? []).map((file) => file.name))
}

export function openAttachmentPanel(deps: AttachmentPanelDeps): AttachmentPanelHandle {
  closeAttachmentPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-attachment-panel')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`Attachments`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Attachments`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close attachments panel`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const meter = document.createElement('div')
  meter.className = 'meter'

  const rows = document.createElement('div')
  rows.className = 'rows'

  const live = document.createElement('div')
  live.setAttribute('aria-live', 'polite')
  live.setAttribute('role', 'status')
  live.className = 'vx-sr-only'

  panel.append(head, meter, rows, live)
  shadow.append(style, panel)
  document.body.append(host)

  let closed = false
  let renderHandle = 0
  /** M42: Worker-refined counts by item id (stable across re-renders). */
  const refinedCounts = new Map<string, number>()
  const ownsCounter = deps.tokenCounter === undefined
  const tokenCounter = deps.tokenCounter ?? createTokenCounterService()
  const inputs = collectSources(deps.composer, deps.adapter).fileInputs
  const scheduleRender = (): void => {
    if (closed) return
    if (renderHandle) window.clearTimeout(renderHandle)
    // rAF when the realm has one, a macrotask otherwise (linkedom) — both
    // settle far inside the 300 ms acceptance window.
    renderHandle = window.setTimeout(() => {
      renderHandle = 0
      render()
    }, 16)
  }

  const render = (): void => {
    if (closed) return
    const collected = collectSources(deps.composer, deps.adapter)
    const ledger: AttachmentLedger = buildAttachmentLedger(collected.files, collected.chips, {
      tokenBudget: deps.tokenBudget,
      scanMode: deps.scanMode,
      warnRatio: deps.warnRatio,
      calibrationFactor: deps.calibrationFactor,
      // M42: big content items skip the synchronous count (main-thread
      // budget) and carry the byte-ratio placeholder until their Worker
      // answer lands below and the next render passes it as an override.
      deferTokensOverBytes: TOKEN_WORKER_THRESHOLD,
      tokenOverrides: refinedCounts,
    })

    meter.className = 'meter' + (ledger.totals.over ? ' over' : ledger.totals.warn ? ' warn' : '')
    meter.textContent = ledger.totals.over
      ? t`${ledger.totals.tokens} of ${ledger.totals.tokenBudget} tokens — over budget`
      : ledger.totals.warn
        ? t`${ledger.totals.tokens} of ${ledger.totals.tokenBudget} tokens — near budget`
        : t`${ledger.totals.tokens} of ${ledger.totals.tokenBudget} tokens · ${formatBytes(ledger.totals.bytes)}`

    // M42 worker refinement: items still waiting (over threshold, no
    // override yet) are counted off-thread; each answer goes into the map
    // and ONE re-render applies the exact counts (the Worker runs the same
    // calibrated engine, so overrides equal a synchronous count).
    const awaiting = collected.files.filter(
      (file) =>
        file.content !== null &&
        file.content.length > TOKEN_WORKER_THRESHOLD &&
        !refinedCounts.has('input:' + file.name)
    )
    for (const file of awaiting) {
      const id = 'input:' + file.name
      const counted = tokenCounter.count(file.content as string, file.name)
      void Promise.resolve(counted).then((tokens) => {
        if (closed) return
        refinedCounts.set(id, Math.max(1, tokens))
        scheduleRender()
      })
    }

    rows.textContent = ''
    if (ledger.items.length === 0) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Nothing attached yet.`
      rows.append(empty)
    }
    for (const item of ledger.items) {
      const row = document.createElement('div')
      row.className = 'row'
      row.dataset.id = item.id

      const meta = document.createElement('div')
      meta.className = 'meta'
      const name = document.createElement('span')
      name.className = 'name'
      name.textContent = item.name
      const stats = document.createElement('span')
      stats.className = 'stats' + (item.secretStatus === 'findings' ? ' findings' : '')
      const size = item.bytes > 0 ? ' · ' + formatBytes(item.bytes) : ''
      const status =
        item.secretStatus === 'findings'
          ? ' · ' + t`⚠ secrets: ${item.findingsCount}`
          : item.secretStatus === 'clean'
            ? ' · ' + t`secrets: none`
            : ' · ' + t`secrets: unknown`
      stats.textContent = `~${item.tokens} tokens${status}${size}`
      meta.append(name, stats)

      const src = document.createElement('span')
      src.className = 'src'
      src.textContent = item.source === 'file-input' ? t`file` : t`chip`

      const btns = document.createElement('div')
      btns.className = 'btns'
      const button = (act: string, label: string, disabled: boolean): HTMLButtonElement => {
        const btn = document.createElement('button')
        btn.type = 'button'
        btn.dataset.act = act
        btn.textContent = label
        btn.disabled = disabled
        if (disabled) btn.setAttribute('aria-disabled', 'true')
        return btn
      }
      const renameBtn = button('rename', t`Rename`, !item.renameable)
      const upBtn = button('up', '↑', !item.reorderable)
      upBtn.setAttribute('aria-label', t`Move ${item.name} up`)
      const downBtn = button('down', '↓', !item.reorderable)
      downBtn.setAttribute('aria-label', t`Move ${item.name} down`)
      const removeBtn = button('remove', t`Remove`, !item.removeable)
      removeBtn.setAttribute('aria-label', t`Remove ${item.name}`)
      btns.append(renameBtn, upBtn, downBtn, removeBtn)
      if (!item.renameable && !item.reorderable && !item.removeable) btns.textContent = ''

      row.append(meta, src, btns)
      rows.append(row)
    }

    announce(t`${ledger.totals.count} attachments, ${ledger.totals.tokens} tokens`, {
      priority: 'polite',
    })
  }

  const findInputFor = (fileName: string): HTMLInputElement | null =>
    inputs.find((input) => Array.from(input.files ?? []).some((f) => f.name === fileName)) ?? null

  const onRowButton = (btn: HTMLButtonElement): void => {
    const row = btn.closest('.row') as HTMLElement | null
    const id = row?.dataset.id ?? ''
    const item = row ? (row.querySelector('.name')?.textContent ?? '') : ''
    if (!row || !id) return
    if (btn.dataset.act === 'remove') {
      const isInput = id.startsWith('input:')
      const name = id.startsWith('input:') ? id.slice('input:'.length) : item
      if (isInput) {
        if (removeAttachedFile(deps.composer, name, deps.adapter)) {
          deps.notify({ title: t`Attachment removed`, kind: 'info' })
        }
        render()
      } else {
        const chip =
          deps.adapter?.attachments?.().find((att) => att.name === name) ??
          collectSources(deps.composer, deps.adapter).chips.find((c) => c.name === name)
        if (chip) {
          // M96: the chip remove IS an automated click on a HOST control —
          // this handler runs only because the user acted on Vexel's own
          // overlay (the intent evidence), and the guard's verdict (the
          // global kill switch, the gesture freshness) gates the adapter
          // click. A denial is surfaced, never silently skipped.
          noteAutomationUserIntent()
          const guard = planHostMutation()
          if (!guard.ok) {
            deps.notify({
              title: t`Attachment remove blocked by automation guardrails`,
              kind: 'warning',
            })
            scheduleRender()
            return
          }
          // The ledger chip grows the File slot the adapter API expects.
          const attachment = { ...chip, file: null }
          void Promise.resolve(deps.adapter?.removeAttachment?.(attachment) ?? false).then((ok) => {
            if (!ok) {
              // Host refused (or no control) — say so, keep the row honest.
              deps.notify({ title: t`Attachment could not be removed`, kind: 'warning' })
            } else if (chip.root.isConnected) {
              chip.root.remove()
            }
            render()
          })
        }
      }
      scheduleRender()
      return
    }
    if (btn.dataset.act === 'rename') {
      startRename(row, id.slice('input:'.length))
      return
    }
    if (btn.dataset.act === 'up' || btn.dataset.act === 'down') {
      const names = orderedInputNames(inputs)
      const index = names.indexOf(id.slice('input:'.length))
      const target = btn.dataset.act === 'up' ? index - 1 : index + 1
      const next = reorderNames(names, index, target)
      applyOrder(next)
      return
    }
  }

  const startRename = async (row: HTMLElement, fileName: string): Promise<void> => {
    const nameSpan = row.querySelector<HTMLElement>('.name')
    if (!nameSpan || row.querySelector('input.name-input')) return
    const field = document.createElement('input')
    field.type = 'text'
    field.className = 'name-input'
    field.value = nameSpan.textContent ?? ''
    field.setAttribute('aria-label', t`Attachment name`)
    nameSpan.replaceWith(field)
    field.focus()
    field.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault()
        const next = field.value.trim()
        if (next && next !== fileName) {
          // The rename seam needs the ORIGINAL content (the file is
          // rebuilt); read it from the attached File itself.
          const input = findInputFor(fileName)
          const file = input ? Array.from(input.files ?? []).find((f) => f.name === fileName) : null
          void (file ? file.text() : Promise.resolve(''))
            .then((content) =>
              renameAttachedFile(deps.composer, fileName, next, content, deps.adapter)
            )
            .then((renamed) => {
              if (renamed) {
                deps.notify({ title: t`Attachment renamed to ${next}`, kind: 'info' })
              }
              scheduleRender()
            })
        } else {
          scheduleRender()
        }
      }
      if (ev.key === 'Escape') {
        ev.preventDefault()
        scheduleRender()
      }
    })
  }

  const applyOrder = (next: string[]): void => {
    // Reorder every input in the scope to the ledger order: rebuild each
    // DataTransfer in the shared order (only input-backed files reorder —
    // host chips would need re-attach, per the M41 scope line).
    for (const input of inputs) {
      const files = Array.from(input.files ?? [])
      if (files.length <= 1) continue
      const rank = new Map(next.map((name, at) => [name, at]))
      const ordered = [...files].sort((a, b) => (rank.get(a.name) ?? 0) - (rank.get(b.name) ?? 0))
      const dt = new DataTransfer()
      for (const file of ordered) dt.items.add(file)
      try {
        input.files = dt.files
      } catch {
        return
      }
      input.dispatchEvent(new Event('input', { bubbles: true }))
      input.dispatchEvent(new Event('change', { bubbles: true }))
    }
    scheduleRender()
  }

  const onClick = (ev: Event): void => {
    const target = ev.target as HTMLElement | null
    const btn = target?.closest('button[data-act]')
    if (btn) {
      ev.preventDefault()
      onRowButton(btn as HTMLButtonElement)
      return
    }
    if (target === closeBtn) close()
  }
  panel.addEventListener('click', onClick)

  const onKey = (ev: KeyboardEvent): void => {
    if (ev.key === 'Escape') {
      ev.preventDefault()
      close()
    }
  }
  panel.addEventListener('keydown', onKey)

  // --- the ≤300 ms sync seam ----------------------------------------------
  // A scoped MutationObserver + change events (the M39 waitForChipEvidence
  // resolution pattern); rAF-batched re-render, never a poller.
  const realm = globalThis as unknown as { MutationObserver?: typeof MutationObserver }
  const ObserverCtor =
    realm.MutationObserver ??
    (globalThis.window as unknown as { MutationObserver?: typeof MutationObserver } | undefined)
      ?.MutationObserver
  let observer: MutationObserver | null = null
  if (ObserverCtor) {
    observer = new ObserverCtor(() => scheduleRender())
    observer.observe(deps.composer, { childList: true, subtree: true })
  }
  const scope = composerScope(deps.composer, deps.adapter)
  const onChange = (): void => scheduleRender()
  scope.addEventListener('change', onChange)

  const close = (): void => {
    if (closed) return
    closed = true
    if (renderHandle) window.clearTimeout(renderHandle)
    observer?.disconnect()
    scope.removeEventListener('change', onChange)
    if (ownsCounter) tokenCounter.dispose()
    host.remove()
    if (openHandle === handle) openHandle = null
    restoreFocus(restore)
  }
  const handle: AttachmentPanelHandle = { close }
  openHandle = handle

  render()
  return handle
}

// ---------------------------------------------------------------------------
// the feature: dock trigger + composer-follow mounting
// ---------------------------------------------------------------------------

const DOCK_CSS = `
.dock-host { display: inline-flex; }
.dock-btn { align-items: center; gap: 4px; }
`

/**
 * M6 (milestones/M6.md): the attachment manager is a registered feature.
 * The dock rides the palette's toolbar anchors (A.toolbarRow /
 * A.toolbarChips); the panel opens against the live composer and follows
 * host mutations. The composer may not exist at boot — the mount retries
 * on adapter turn changes and the site's render-complete hint, never on a
 * timer.
 */
export function initAttachmentManager(ctx: FeatureContext): () => void {
  let dockHost: HTMLElement | null = null
  let dockBtn: HTMLButtonElement | null = null
  let mountedIn: Element | null = null

  const toggle = (): void => {
    if (openHandle) {
      openHandle.close()
      return
    }
    const composer = ctx.adapter?.composer().value
    if (!composer) return
    const snapshot = ctx.settings.snapshot()
    openAttachmentPanel({
      composer,
      adapter: ctx.adapter,
      notify: ctx.ui.notify,
      tokenBudget: snapshot.context.tokenBudget,
      scanMode: snapshot.secrets.scanMode,
      warnRatio: snapshot.context.warnPercent / 100,
      calibrationFactor: snapshot.context.calibrationPercent / 100,
    })
  }

  const tryMount = (): void => {
    const plate =
      ctx.adapter?.composer().value?.closest(A.composerPlateSelector) ??
      document.querySelector<HTMLElement>(A.composerPlateSelector)
    if (!plate) return
    if (mountedIn && mountedIn.isConnected) return
    if (!dockHost) {
      dockHost = document.createElement('span')
      dockHost.id = 'vexel-attachments-dock-host'
      dockHost.setAttribute('data-vexel-ui', 'true')
      const shadow = dockHost.attachShadow({ mode: 'open' })
      const style = document.createElement('style')
      style.textContent = DOCK_CSS
      dockBtn = document.createElement('button')
      dockBtn.type = 'button'
      dockBtn.className = 'dock-btn'
      dockBtn.setAttribute('aria-label', t`Attachments`)
      dockBtn.append(createLucideIcon('file-text', 13, '#1a73e8'))
      dockBtn.addEventListener('click', (e) => {
        e.preventDefault()
        e.stopPropagation()
        toggle()
      })
      shadow.append(style, dockBtn)
    }
    const toolbarRow = plate.querySelector(A.toolbarRow)
    if (toolbarRow) {
      const chips = toolbarRow.querySelector(A.toolbarChips)
      if (chips) toolbarRow.insertBefore(dockHost, chips)
      else toolbarRow.appendChild(dockHost)
      mountedIn = toolbarRow
      return
    }
    if (dockHost.parentElement !== document.body) document.body.append(dockHost)
    mountedIn = document.body
  }

  tryMount()
  const unsubTurns = ctx.adapter?.onTurnsChanged(() => tryMount()) ?? null
  const onRenderComplete = (): void => tryMount()
  document.addEventListener(A.renderCompleteEvent, onRenderComplete)

  return () => {
    openHandle?.close()
    dockHost?.remove()
    dockHost = null
    mountedIn = null
    unsubTurns?.()
    document.removeEventListener(A.renderCompleteEvent, onRenderComplete)
  }
}
