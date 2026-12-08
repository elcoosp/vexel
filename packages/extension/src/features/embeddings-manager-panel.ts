import { t } from '@lingui/core/macro'
import '../i18n'
import { announce, saveFocus } from '@vexel/ui'
import { rpc } from '@vexel/protocol'

/**
 * embeddings-manager-panel — the M106 embedding model manager surface.
 *
 *   M106 scope: "Embedding store with model-version tagging and re-embed
 *   migration." Acceptance criterion pinned here (quoted verbatim):
 *   "Model upgrade triggers background re-embed with progress." → the
 *   panel renders the store's model version against the engine's (an
 *   upgrade renders the typed `needs upgrade` badge), the Re-embed action
 *   drives `embeddings.reembed` until `complete`, and every turn renders
 *   the done/total progress line (pinned by the DOM suite).
 *
 * Privacy statement: vectors are DERIVED user content — the panel states
 * they are sealed at rest (one AES-GCM envelope through the vault) and
 * never leave the device; the store stats row carries the byte estimate.
 *
 * A11y (M31 seam): role="dialog", focus save/restore, Escape closes,
 * polite live-region announcements; the wrapper carries
 * `data-vexel-ui="true"` in an open ShadowRoot (AGENTS.md §3B).
 */

export interface EmbeddingsManagerPanelHandle {
  close(): void
}

const PANEL_CSS = `
.panel {
  position: fixed;
  top: 16px;
  right: 16px;
  z-index: 2147483646;
  width: min(460px, calc(100vw - 32px));
  max-height: min(80vh, 620px);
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
.body { overflow-y: auto; padding: 0 12px 12px; display: flex; flex-direction: column; gap: 6px; }
.sub { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; padding: 2px 0 2px; text-transform: uppercase; letter-spacing: 0.04em; }
.row { display: flex; flex-direction: column; gap: 3px; padding: 8px 10px; border: 1px solid var(--vx-border-subtle, #eceff1); border-radius: 10px; }
.row-top { display: flex; align-items: center; gap: 6px; }
.label { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; font-weight: 500; }
.badge { font-size: 10.5px; font-weight: 600; padding: 1px 8px; border-radius: 999px; border: 1px solid var(--vx-border, #dadce0); color: var(--vx-on-surface-muted, #80868b); white-space: nowrap; }
.badge[data-state='ready'] { color: var(--vx-success, #188038); border-color: var(--vx-success, #188038); }
.badge[data-state='upgrade'] { color: var(--vx-accent, #1a73e8); border-color: var(--vx-accent, #1a73e8); }
.badge[data-state='off'] { color: var(--vx-on-surface-muted, #80868b); }
.meta { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.size { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; }
.btns { display: flex; gap: 2px; flex-wrap: wrap; align-items: center; }
.btns button, .close {
  appearance: none; border: none; background: transparent; color: var(--vx-accent, #1a73e8);
  font: inherit; font-size: 11.5px; font-weight: 600; padding: 3px 6px; border-radius: 999px; cursor: pointer;
}
.btns button[data-act='clear'] { color: var(--vx-danger, #d93025); }
.btns button:disabled { color: var(--vx-on-surface-muted, #80868b); cursor: default; }
.progress { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; min-height: 14px; }
.privacy { color: var(--vx-on-surface-muted, #80868b); font-size: 11px; border-top: 1px solid var(--vx-border-subtle, #eceff1); padding: 8px 12px; }
.empty { color: var(--vx-on-surface-muted, #80868b); padding: 4px 2px 12px; }
`

let openHandle: EmbeddingsManagerPanelHandle | null = null

export function getOpenEmbeddingsManagerPanel(): EmbeddingsManagerPanelHandle | null {
  return openHandle
}

export function closeEmbeddingsManagerPanel(): void {
  openHandle?.close()
}

/** Human size line: vectors are bundled arithmetic — no download, ever. */
export function embeddingSizeLabel(bytes: number): string {
  if (bytes < 1024) return t`${String(bytes)} B of vectors`
  if (bytes < 1024 * 1024) return t`${String(Math.round(bytes / 1024))} kB of vectors`
  return t`${String((bytes / (1024 * 1024)).toFixed(1))} MB of vectors`
}

interface WireStatus {
  enabled: boolean
  engine: { id: string; label: string; tier: string; dim: number; bundled: boolean }
  entries: number
  model: string
  dim: number
  bytesEstimate: number
  updatedAt: number
}

interface PanelSnapshot {
  status?: WireStatus
  error?: string
}

/** The store's version badge: current, or the typed upgrade verdict. */
export function storeVersionLabel(status: WireStatus): string {
  if (!status.enabled) return t`off`
  return status.model === status.engine.id ? t`up to date` : t`needs re-embed`
}

export function openEmbeddingsManagerPanel(): EmbeddingsManagerPanelHandle {
  closeEmbeddingsManagerPanel()
  const restore = saveFocus(document)

  const host = document.createElement('vexel-embeddings-manager')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = PANEL_CSS
  const panel = document.createElement('div')
  panel.className = 'panel'
  panel.setAttribute('role', 'dialog')
  panel.setAttribute('aria-label', t`Embedding models`)

  const head = document.createElement('div')
  head.className = 'head'
  const title = document.createElement('span')
  title.textContent = t`Embedding models`
  const closeBtn = document.createElement('button')
  closeBtn.type = 'button'
  closeBtn.className = 'close'
  closeBtn.setAttribute('aria-label', t`Close embedding model manager`)
  closeBtn.textContent = '×'
  head.append(title, closeBtn)

  const body = document.createElement('div')
  body.className = 'body'

  const engineHead = document.createElement('div')
  engineHead.className = 'sub'
  engineHead.textContent = t`Engine`

  const engineBox = document.createElement('div')
  engineBox.style.display = 'flex'
  engineBox.style.flexDirection = 'column'
  engineBox.style.gap = '6px'

  const storeHead = document.createElement('div')
  storeHead.className = 'sub'
  storeHead.textContent = t`Vector store`

  const storeBox = document.createElement('div')
  storeBox.style.display = 'flex'
  storeBox.style.flexDirection = 'column'
  storeBox.style.gap = '6px'

  const progress = document.createElement('div')
  progress.className = 'progress'
  progress.setAttribute('role', 'status')
  progress.setAttribute('aria-live', 'polite')

  const privacy = document.createElement('div')
  privacy.className = 'privacy'
  privacy.textContent = t`Vectors are derived locally from your library and sealed at rest — nothing leaves this device.`

  body.append(engineHead, engineBox, storeHead, storeBox, progress)
  panel.append(head, body, privacy)
  shadow.append(style, panel)
  document.body.append(host)
  announce(t`Embedding model manager opened`)

  let closed = false
  let reembedding = false

  const close = (): void => {
    if (closed) return
    closed = true
    openHandle = null
    host.remove()
    restore()
  }
  closeBtn.addEventListener('click', close)
  const onKeyDown = (ev: Event): void => {
    if ((ev as KeyboardEvent).key === 'Escape') {
      ev.stopPropagation()
      close()
    }
  }
  host.addEventListener('keydown', onKeyDown, true)

  const render = (snapshot: PanelSnapshot): void => {
    engineBox.textContent = ''
    storeBox.textContent = ''
    if (snapshot.error) {
      const empty = document.createElement('div')
      empty.className = 'empty'
      empty.textContent = t`Embedding layer is unavailable` + ' (' + snapshot.error + ').'
      engineBox.append(empty)
      progress.textContent = ''
      return
    }
    const status = snapshot.status
    if (!status) return

    // The engine row (the bundled engine ships in the package — the size
    // line is ALWAYS rendered, mirroring the model manager's gate).
    const engineRow = document.createElement('div')
    engineRow.className = 'row'
    engineRow.dataset.engine = status.engine.id
    const engineTop = document.createElement('div')
    engineTop.className = 'row-top'
    const engineLabel = document.createElement('span')
    engineLabel.className = 'label'
    engineLabel.textContent = status.engine.label
    const tierBadge = document.createElement('span')
    tierBadge.className = 'badge'
    tierBadge.dataset.state = 'ready'
    tierBadge.textContent = status.engine.tier
    engineTop.append(engineLabel, tierBadge)
    const engineSize = document.createElement('div')
    engineSize.className = 'size'
    engineSize.dataset.size = 'true'
    engineSize.textContent = t`Bundled in the extension package — no download.`
    const engineMeta = document.createElement('div')
    engineMeta.className = 'meta'
    engineMeta.textContent = t`Dimension ${String(status.engine.dim)} · hashed word and character features`
    engineRow.append(engineTop, engineSize, engineMeta)
    engineBox.append(engineRow)

    // The vector store row: entries, the model version badge, the byte
    // estimate, and the actions.
    const storeRow = document.createElement('div')
    storeRow.className = 'row'
    storeRow.dataset.store = 'vectors'
    const storeTop = document.createElement('div')
    storeTop.className = 'row-top'
    const storeLabel = document.createElement('span')
    storeLabel.className = 'label'
    storeLabel.textContent = t`Library thread vectors`
    const versionBadge = document.createElement('span')
    versionBadge.className = 'badge'
    versionBadge.dataset.state = status.enabled
      ? status.model === status.engine.id
        ? 'ready'
        : 'upgrade'
      : 'off'
    versionBadge.textContent = storeVersionLabel(status)
    storeTop.append(storeLabel, versionBadge)
    const storeSize = document.createElement('div')
    storeSize.className = 'size'
    storeSize.dataset.size = 'true'
    storeSize.textContent = embeddingSizeLabel(status.bytesEstimate)
    const storeMeta = document.createElement('div')
    storeMeta.className = 'meta'
    storeMeta.textContent =
      status.entries === 1
        ? t`${String(status.entries)} thread indexed · model ${status.model}`
        : t`${String(status.entries)} threads indexed · model ${status.model}`
    storeRow.append(storeTop, storeSize, storeMeta)

    const btns = document.createElement('div')
    btns.className = 'btns'
    const reembedBtn = document.createElement('button')
    reembedBtn.type = 'button'
    reembedBtn.textContent = t`Re-embed`
    reembedBtn.disabled = !status.enabled || reembedding
    reembedBtn.addEventListener('click', () => {
      reembedding = true
      reembedBtn.disabled = true
      void runReEmbed()
    })
    btns.append(reembedBtn)
    const clearBtn = document.createElement('button')
    clearBtn.type = 'button'
    clearBtn.dataset.act = 'clear'
    clearBtn.textContent = t`Clear vectors`
    clearBtn.addEventListener('click', () => {
      void rpc('embeddings.clear', {}).then(() => {
        announce(t`Vectors cleared`)
        void refresh()
      })
    })
    btns.append(clearBtn)
    storeRow.append(btns)
    storeBox.append(storeRow)
    if (!status.enabled) {
      const off = document.createElement('div')
      off.className = 'empty'
      off.textContent = t`Local embeddings are opt-in — enable them in the settings below.`
      storeBox.append(off)
    }
  }

  /**
   * The re-embed loop: drive `embeddings.reembed` batch by batch, render
   * the progress line each turn (acceptance: "with progress"), stop at
   * `complete` or on the typed refusal.
   */
  const runReEmbed = async (): Promise<void> => {
    try {
      for (;;) {
        const res = await rpc('embeddings.reembed', { limit: 16 })
        if (!res.ok) {
          progress.textContent = t`Re-embed refused` + ' (' + res.error.code + ').'
          announce(t`Re-embed refused`)
          return
        }
        const value = res.value
        const percent = Math.round(value.percent * 100)
        progress.textContent = t`Re-embedding ${String(value.done)} of ${String(value.total)} (${String(percent)}%)`
        announce(progress.textContent)
        if (value.complete) {
          progress.textContent = t`Vectors up to date (${String(value.done)} threads).`
          announce(t`Vectors up to date`)
          return
        }
        if (!value.ok) {
          progress.textContent = t`Re-embed paused` + ' (' + (value.reason ?? '') + ').'
          return
        }
      }
    } finally {
      reembedding = false
      void refresh()
    }
  }

  const refresh = async (): Promise<void> => {
    if (closed) return
    const snapshot: PanelSnapshot = {}
    const status = await rpc('embeddings.status', {})
    if (!status.ok) snapshot.error = status.error.code
    else snapshot.status = status.value
    render(snapshot)
  }

  void refresh()

  const handle: EmbeddingsManagerPanelHandle = { close: () => close() }
  openHandle = handle
  return handle
}
