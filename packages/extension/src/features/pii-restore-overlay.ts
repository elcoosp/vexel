/**
 * pii-restore-overlay — the M116 answer-side wiring (the DOM layer).
 *
 *   M116 (milestones/M116.md): "Re-substitute placeholders with original
 *   values when rendering answers locally" — "DOM overlay replacing
 *   placeholders in rendered answers", "Visual indicator and toggle to
 *   show raw placeholders", "Export behavior options", "Wipe on thread
 *   deletion", "Secure local map stored per thread (encrypted) with TTL".
 *   Acceptance criteria pinned here (and in the DOM suite):
 *   - "Overlay never alters Google's DOM text permanently." → every text
 *     node the overlay touches keeps its original value and the dispose
 *     path (kill switch, feature unload) restores the host DOM byte-exact
 *     before removing the indicators.
 *   - "Original values never leave the device." → the map persists ONLY as
 *     ONE sealed envelope (AES-GCM through the offscreen vault, the M94
 *     discipline); a null seal SKIPS the write (no plaintext fallback, the
 *     ADR 0013 rule).
 *
 * The pure core (pii-restore.ts) plans the segments; this module only
 * renders them, rides the M10 observer hub for refreshes (the M60 rail's
 * seam — no extra MutationObserver, the ROADMAP's one-observer rule) and
 * publishes the copy/export policy the M62 copy model and the M52 export
 * collector consult through the pii-restore.ts registry.
 */
import { t } from '@lingui/core/macro'
import '../i18n'
import { getSettingsSnapshot } from '../settings/store.ts'
import type { SettingsController } from '../settings/store.ts'
import { promisifyChromeArea, type StorageAreaPort } from '../storage/store.ts'
import { vaultDecrypt, vaultEncrypt } from '../privacy/vault-client.ts'
import type { SiteAdapter } from '../adapters/types'
import { getSharedObserverHub } from './observer-hub'
import {
  applyCurrentPiiRestorePolicy,
  clearPiiRestoreMap,
  currentPiiRestoreMap,
  openPiiRestoreLedger,
  planPiiOverlay,
  prunePiiRestoreRecords,
  publishPiiRestoreMap,
  sealPiiRestoreLedger,
  setPiiRestorePolicy,
  subscribePiiRestoreMap,
  wipePiiRestoreRecord,
  type PiiRestoreRecord,
  type PiiSealedEnvelope,
} from './pii-restore.ts'

/** The storage key — the privacy inventory (docs/privacy/inventory.yml) is its registry. */
export const PII_RESTORE_STORAGE_KEY = 'vexel:pii-restore:v1'
/** One record per content-script session thread (the ledger is multi-thread-ready). */
const THREAD_KEY = 'active'

/** The injectable ports (the unit/DOM suites run this over fakes). */
export interface PiiRestoreDeps {
  adapter?: SiteAdapter
  area: StorageAreaPort | null
  seal: (plaintext: string) => Promise<{ iv: string; ct: string } | null>
  open: (envelope: { iv: string; ct: string }) => Promise<string | null>
  now: () => number
}

// ---------------------------------------------------------------------------
// The indicator element (a custom element: never a Google class, never a
// jsname — the host page cannot confuse it with its own DOM)
// ---------------------------------------------------------------------------

const INDICATOR_CSS = `
.vexel-pii-value {
  background: rgba(26, 115, 232, 0.08);
  border-bottom: 1px dotted currentColor;
  border-radius: 3px;
  padding: 0 2px;
  cursor: help;
}
`

let styleMounted = false

function mountIndicatorStyle(): void {
  if (styleMounted) return
  const style = document.createElement('style')
  style.setAttribute('data-vexel-pii-restore', 'true')
  style.textContent = INDICATOR_CSS
  document.head.append(style)
  styleMounted = true
}

function unmountIndicatorStyle(): void {
  document.head.querySelector('style[data-vexel-pii-restore]')?.remove()
  styleMounted = false
}

// ---------------------------------------------------------------------------
// The overlay pass (plan segments → render; restore originals on teardown)
// ---------------------------------------------------------------------------

/** Every text node the overlay touched, with its ORIGINAL value. */
const OVERLAY_TOUCHED = new Map<Text, string>()

/** The plain text runs the overlay inserted (dispose removes them). */
const OVERLAY_INSERTED = new Set<Text>()

/** The indicator elements this session created (dispose removes them). */
const OVERLAY_HOSTS = new Set<HTMLElement>()

const PLACEHOLDER_TOKEN = /<(?:EMAIL|PHONE|IBAN|IP|NATIONAL-ID|NAME|ADDRESS)_\d+>/

/** NodeFilter.SHOW_TEXT (4) as a constant — the linkedom DOM suite has no NodeFilter global. */
const SHOW_TEXT = 4

function isEditable(node: Text): boolean {
  let cur: Node | null = node
  while (cur !== null) {
    if (cur.nodeType === 1) {
      const el = cur as HTMLElement
      if (el.tagName === 'TEXTAREA' || el.tagName === 'INPUT') return true
      if (el.isContentEditable) return true
    }
    cur = cur.parentNode
  }
  return false
}

/** Restore EVERY touched text node byte-exact, drop the indicators. */
function restoreHostDom(): void {
  for (const inserted of OVERLAY_INSERTED) inserted.remove()
  OVERLAY_INSERTED.clear()
  for (const [node, original] of OVERLAY_TOUCHED) node.nodeValue = original
  OVERLAY_TOUCHED.clear()
  for (const host of OVERLAY_HOSTS) host.remove()
  OVERLAY_HOSTS.clear()
  unmountIndicatorStyle()
}

/** Render one text node's segments (raw tokens when the toggle says so). */
function overlayTextNode(node: Text, showRaw: boolean, kindLabel: string): boolean {
  const original = node.nodeValue ?? ''
  if (!PLACEHOLDER_TOKEN.test(original)) return false
  const plan = planPiiOverlay(original, currentPiiRestoreMap())
  if (plan.restoredCount === 0) return false
  const fragment = document.createDocumentFragment()
  for (const segment of plan.segments) {
    if (!segment.restored) {
      const plain = document.createTextNode(segment.text)
      OVERLAY_INSERTED.add(plain)
      fragment.append(plain)
      continue
    }
    const host = document.createElement('vexel-pii-value')
    host.setAttribute('data-vexel-ui', 'true')
    host.className = 'vexel-pii-value'
    host.setAttribute('role', 'note')
    host.setAttribute('aria-label', kindLabel)
    host.title = kindLabel
    // The toggle ("show raw placeholders"): the raw <KIND_N> token instead
    // of the restored value — the indicator stays either way.
    host.textContent = showRaw && segment.token !== undefined ? segment.token : segment.text
    OVERLAY_HOSTS.add(host)
    fragment.append(host)
  }
  node.nodeValue = ''
  OVERLAY_TOUCHED.set(node, original)
  node.parentNode?.insertBefore(fragment, node)
  return true
}

/**
 * One overlay sweep over the adapter's rendered answer turns. Idempotent:
 * touched nodes are skipped (their content moved into indicator elements).
 */
function overlayPass(
  adapter: SiteAdapter | undefined,
  showRaw: boolean,
  kindLabel: string
): number {
  if (currentPiiRestoreMap().entries.length === 0) return 0
  const turns = adapter?.responseModel?.().turns ?? []
  let applied = 0
  for (const turn of turns) {
    const walker = document.createTreeWalker(turn.root, SHOW_TEXT)
    for (let cur = walker.nextNode(); cur !== null; cur = walker.nextNode()) {
      const node = cur as Text
      if (OVERLAY_TOUCHED.has(node)) continue
      if (node.nodeValue === null || node.nodeValue === '') continue
      if (isEditable(node)) continue
      if (overlayTextNode(node, showRaw, kindLabel)) applied += 1
    }
  }
  return applied
}

// ---------------------------------------------------------------------------
// Persistence (the sealed ledger) + the copy/export policy state
// ---------------------------------------------------------------------------

/** Publish the piiRestore.* settings into the copy/export policy seam. */
export function syncPiiRestorePolicy(): void {
  const settings = getSettingsSnapshot()
  setPiiRestorePolicy({
    enabled: settings.piiRestore.enabled,
    mode: settings.piiRestore.exportMode,
  })
}

async function persistLedger(deps: PiiRestoreDeps): Promise<void> {
  if (!deps.area) return
  const map = currentPiiRestoreMap()
  if (map.entries.length === 0) return
  const record: PiiRestoreRecord = { threadKey: THREAD_KEY, map, updatedAt: deps.now() }
  const sealed = await sealPiiRestoreLedger([record], deps.seal)
  // A null seal (vault unavailable) SKIPS the write — never plaintext.
  if (!sealed) return
  await deps.area.set(PII_RESTORE_STORAGE_KEY, sealed)
}

async function loadLedger(deps: PiiRestoreDeps, ttlMs: number): Promise<void> {
  if (!deps.area) return
  const sealed = (await deps.area.get(PII_RESTORE_STORAGE_KEY)) as PiiSealedEnvelope | undefined
  const records = await openPiiRestoreLedger(sealed ?? null, deps.open)
  const fresh = prunePiiRestoreRecords(records, deps.now(), ttlMs)
  const mine = fresh.find((r) => r.threadKey === THREAD_KEY)
  if (mine) publishPiiRestoreMap(mine.map)
}

/** The "Wipe on thread deletion" task: the ledger record AND the memory. */
export async function wipePiiRestoreThread(deps: PiiRestoreDeps): Promise<void> {
  clearPiiRestoreMap()
  if (!deps.area) return
  const sealed = (await deps.area.get(PII_RESTORE_STORAGE_KEY)) as PiiSealedEnvelope | undefined
  const records = await openPiiRestoreLedger(sealed ?? null, deps.open)
  const kept = wipePiiRestoreRecord(records, THREAD_KEY)
  const next = await sealPiiRestoreLedger(kept, deps.seal)
  if (next) await deps.area.set(PII_RESTORE_STORAGE_KEY, next)
  else await deps.area.remove(PII_RESTORE_STORAGE_KEY)
}

// ---------------------------------------------------------------------------
// The feature init
// ---------------------------------------------------------------------------

/** The chrome-backed deps (the content-script reality); null when absent. */
function chromeDeps(adapter: SiteAdapter | undefined): PiiRestoreDeps | null {
  const chromeLike = (globalThis as unknown as { chrome?: { storage?: { local?: unknown } } })
    .chrome
  const local = chromeLike?.storage?.local
  if (!local) return null
  return {
    adapter,
    area: promisifyChromeArea(local as Parameters<typeof promisifyChromeArea>[0], 'local'),
    seal: vaultEncrypt,
    open: vaultDecrypt,
    now: Date.now,
  }
}

/**
 * The registry entry's init (FeatureContext-shaped). The DOM suite runs
 * `initPiiRestoreWith` over injected fakes instead.
 */
export function initPiiRestore(ctx: {
  adapter?: SiteAdapter
  settings: Pick<SettingsController, 'snapshot' | 'subscribe'>
  log: { warn: (scope: string, message: string) => void }
}): () => void {
  const deps = chromeDeps(ctx.adapter)
  return initPiiRestoreWith(
    deps ?? {
      adapter: ctx.adapter,
      area: null,
      seal: async () => null,
      open: async () => null,
      now: Date.now,
    },
    ctx
  )
}

export function initPiiRestoreWith(
  deps: PiiRestoreDeps,
  ctx?: { settings?: Pick<SettingsController, 'snapshot' | 'subscribe'> }
): () => void {
  mountIndicatorStyle()
  syncPiiRestorePolicy()
  const ttlMs = getSettingsSnapshot().piiRestore.ttlDays * 24 * 60 * 60 * 1000
  void loadLedger(deps, ttlMs)

  const kindLabel = t`Restored personal data (kept on this device)`
  const showRaw = (): boolean => getSettingsSnapshot().piiRestore.showRawPlaceholders

  // The boot pass: answers already on the page get the overlay without
  // waiting for the next hub delivery.
  try {
    overlayPass(deps.adapter, showRaw(), kindLabel)
  } catch {
    // Same fail-open contract as the hub path below.
  }

  // The M10 hub rides the SAME deliveries the M60 rail uses — no second
  // MutationObserver on the page (the ROADMAP's one-observer rule).
  const hub = getSharedObserverHub()
  const unsubHub = hub?.subscribe({ priority: 'idle', label: 'pii-restore' }, () => {
    try {
      overlayPass(deps.adapter, showRaw(), kindLabel)
    } catch {
      // The overlay is a readability aid: a failed pass degrades to the
      // placeholders the site already renders (fail-open, the M114 bar).
    }
  })

  // Persist on every fold (coalesced through the microtask queue — a
  // multi-finding redaction folds once per fix, not per keystroke).
  let persistQueued = false
  const unsubMap = subscribePiiRestoreMap(() => {
    if (persistQueued) return
    persistQueued = true
    queueMicrotask(() => {
      persistQueued = false
      void persistLedger(deps)
    })
  })

  // The kill switch / the raw toggle re-render live (the M6 dispose
  // contract): a disabled feature restores the host DOM before teardown.
  const unsubSettings = ctx?.settings?.subscribe(() => {
    syncPiiRestorePolicy()
    restoreHostDom()
    overlayPass(deps.adapter, showRaw(), kindLabel)
  })

  return () => {
    unsubHub?.()
    unsubMap()
    unsubSettings?.()
    clearPiiRestoreMap()
    restoreHostDom()
  }
}

/**
 * The copy/export seam: the M62 copy model and the M52 export collector
 * call this per text run. A no-op while the feature is disabled (the
 * default) — the registry policy carries `enabled` + `exportMode`.
 */
export function piiRestoreTransform(text: string): string {
  return applyCurrentPiiRestorePolicy(text)
}
