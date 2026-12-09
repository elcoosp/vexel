/**
 * pii-restore — the M116 reversible-redaction restore layer (pure core).
 *
 *   M116 (milestones/M116.md): "Re-substitute placeholders with original
 *   values when rendering answers locally, so conversations stay readable
 *   while sent content stays redacted."
 *   Acceptance criteria pinned here (and in the unit suite):
 *   - "Original values never leave the device." → the persisted ledger is
 *     ONE sealed envelope ({enc: {iv, ct}, updatedAt} — AES-GCM through the
 *     offscreen vault, the M94/M108 discipline). Plaintext raw values live
 *     only in this module's memory and never in a log, a finding or a
 *     finding-adjacent string (the M115 masking discipline carries over).
 *   - "Copy/export honor the chosen mode." → applyPiiRestorePolicy answers
 *     the placeholders verbatim under 'keep-placeholders' (what was sent
 *     stays what is copied) and re-substitutes the original values under
 *     'restore-values'.
 *   - "Overlay never alters Google's DOM text permanently." lives in the
 *     wiring (pii-restore-overlay.ts) and its DOM suite — this module only
 *     plans the segments (planPiiOverlay) so the DOM layer never regexes.
 *
 * Design (ADR 0042):
 * - The thread map is the M115 PiiPlaceholderMap, untouched. The M115
 *   detector publishes every fold through the module-level registry here
 *   (publishPiiRestoreMap) — ONE map per content-script session, the same
 *   value-keyed, idempotent, thread-stable scheme the redaction wrote.
 * - Persistence is a per-thread ledger of sealed records with a TTL (the
 *   "Secure local map stored per thread (encrypted) with TTL" task) and a
 *   newest-first cap, so a reload restores readability without ever
 *   widening what is at rest beyond one AES-GCM envelope.
 * - Seal/open ride INJECTED ports shaped exactly like the vault client's
 *   vaultEncrypt/vaultDecrypt (null on failure) — fail CLOSED with an empty
 *   ledger, never a plaintext fallback (the ADR 0013 rule).
 *
 * Pure logic only (no chrome.*, no DOM, no logging) — the wiring, the bench
 * and the tests share one seam (the module-budget rule of the M34
 * decomposition).
 */
import { restorePii, PII_KINDS, type PiiKind, type PiiPlaceholderMap } from './pii-redact.ts'

// ---------------------------------------------------------------------------
// Vocabulary
// ---------------------------------------------------------------------------

/** The M116 export/copy behavior ("Export behavior options."). */
export type PiiExportMode = 'keep-placeholders' | 'restore-values'

export const PII_EXPORT_MODES: readonly PiiExportMode[] = ['keep-placeholders', 'restore-values']

/** One persisted per-thread record of the placeholder ↔ value map. */
export interface PiiRestoreRecord {
  /** Opaque thread identity (the wiring's thread/session key). */
  readonly threadKey: string
  readonly map: PiiPlaceholderMap
  readonly updatedAt: number
}

/** The sealed envelope shape (the M94 prompt-history envelope, verbatim). */
export interface PiiSealedEnvelope {
  readonly enc: { readonly iv: string; readonly ct: string }
  readonly updatedAt: number
}

/** The vault-shaped seal port (vaultEncrypt: null = vault unavailable). */
export type PiiSealPort = (plaintext: string) => Promise<{ iv: string; ct: string } | null>

/** The vault-shaped open port (vaultDecrypt: null = tampered/unavailable). */
export type PiiOpenPort = (envelope: { iv: string; ct: string }) => Promise<string | null>

/** Ledger limits (the M94 retention table shape). */
export interface PiiRestoreLimits {
  readonly ttlMs: number
  readonly maxThreads: number
}

/** The ledger holds at most this many threads (the M94 cap discipline). */
export const PII_RESTORE_MAX_THREADS = 50

// ---------------------------------------------------------------------------
// The thread-map registry (the M115 redaction publishes, the M116 consumes)
// ---------------------------------------------------------------------------

const PII_RESTORE_STATE: { map: PiiPlaceholderMap } = { map: { counters: {}, entries: [] } }
const PII_RESTORE_POLICY: { enabled: boolean; mode: PiiExportMode } = {
  enabled: false,
  mode: 'keep-placeholders',
}

/**
 * Publish a folded thread map (the M115 detector's `watch` hook calls this
 * after every redaction so the overlay, the copy and the export paths see
 * the SAME placeholders the composer sent). Notifies the subscribers (the
 * overlay's persistence) after the state lands.
 */
export function publishPiiRestoreMap(map: PiiPlaceholderMap): void {
  PII_RESTORE_STATE.map = map
  for (const cb of PII_RESTORE_SUBSCRIBERS) cb(map)
}

type PiiRestoreMapCallback = (map: PiiPlaceholderMap) => void

const PII_RESTORE_SUBSCRIBERS = new Set<PiiRestoreMapCallback>()

/** Subscribe to thread-map folds (the overlay's persistence seam). */
export function subscribePiiRestoreMap(cb: PiiRestoreMapCallback): () => void {
  PII_RESTORE_SUBSCRIBERS.add(cb)
  return () => {
    PII_RESTORE_SUBSCRIBERS.delete(cb)
  }
}

/** Drop the in-memory map (the thread-reset wipe). */
export function clearPiiRestoreMap(): void {
  publishPiiRestoreMap(emptyMap())
}

function emptyMap(): PiiPlaceholderMap {
  return { counters: {}, entries: [] }
}

/** The current thread map (memory-only; a fresh session starts empty). */
export function currentPiiRestoreMap(): PiiPlaceholderMap {
  return PII_RESTORE_STATE.map
}

/**
 * The copy/export policy state — the wiring publishes it from the
 * `piiRestore.*` settings; the default is DISABLED so a fresh install
 * copies exactly what was sent (opt-in, the M94 SEC-14 rule).
 */
export function setPiiRestorePolicy(policy: { enabled: boolean; mode: PiiExportMode }): void {
  PII_RESTORE_POLICY.enabled = policy.enabled
  PII_RESTORE_POLICY.mode = policy.mode
}

// ---------------------------------------------------------------------------
// The copy/export policy (acceptance: "Copy/export honor the chosen mode.")
// ---------------------------------------------------------------------------

/**
 * The ONE transform every outbound copy/export path applies. Disabled ⇒ the
 * text verbatim; 'keep-placeholders' ⇒ verbatim; 'restore-values' ⇒ the
 * M115 restore. Unknown placeholders survive untouched in both modes (the
 * map never fabricates a value). PURE — the module-state gate lives in
 * `applyCurrentPiiRestorePolicy` (the wiring's seam).
 */
export function applyPiiRestorePolicy(
  text: string,
  map: PiiPlaceholderMap,
  mode: PiiExportMode
): string {
  if (mode === 'keep-placeholders') return text
  return restorePii(text, map)
}

/**
 * The registry-state transform the copy/export callers use: a no-op while
 * the feature is disabled (default off), the chosen mode's behavior once
 * the wiring publishes the `piiRestore.*` settings.
 */
export function applyCurrentPiiRestorePolicy(text: string): string {
  if (!PII_RESTORE_POLICY.enabled) return text
  return applyPiiRestorePolicy(text, PII_RESTORE_STATE.map, PII_RESTORE_POLICY.mode)
}

// ---------------------------------------------------------------------------
// The overlay plan (pure — the DOM layer renders segments, never regex)
// ---------------------------------------------------------------------------

export interface PiiOverlaySegment {
  readonly text: string
  /** True when `text` is a RESTORED original value (needs the indicator). */
  readonly restored: boolean
  /** The PII kind (restored segments only) — the indicator's label. */
  readonly kind?: PiiKind
  /**
   * The placeholder this value was restored from (restored segments only):
   * the "show raw placeholders" toggle renders the token instead of the
   * value while keeping the indicator.
   */
  readonly token?: string
}

export interface PiiOverlayPlan {
  readonly segments: readonly PiiOverlaySegment[]
  /** How many placeholders were re-substituted in this plan. */
  readonly restoredCount: number
}

const PLACEHOLDER_FINDER = new RegExp(
  '<(?:' + PII_KINDS.map((k) => k.toUpperCase()).join('|') + ')_\\d+>',
  'g'
)

/**
 * Split `text` into render segments: plain runs and restored values. The
 * DOM overlay renders these segments directly — no regex over live nodes —
 * and marks every `restored` segment with the visual indicator. Unknown
 * placeholder tokens stay plain text (never fabricated, never hidden).
 */
export function planPiiOverlay(text: string, map: PiiPlaceholderMap): PiiOverlayPlan {
  if (map.entries.length === 0) {
    return { segments: [{ text, restored: false }], restoredCount: 0 }
  }
  const byPlaceholder = new Map(map.entries.map((entry) => [entry.placeholder, entry]))
  const segments: PiiOverlaySegment[] = []
  let restoredCount = 0
  let cursor = 0
  PLACEHOLDER_FINDER.lastIndex = 0
  for (
    let match = PLACEHOLDER_FINDER.exec(text);
    match !== null;
    match = PLACEHOLDER_FINDER.exec(text)
  ) {
    const entry = byPlaceholder.get(match[0])
    if (!entry) continue
    if (match.index > cursor) {
      segments.push({ text: text.slice(cursor, match.index), restored: false })
    }
    segments.push({ text: entry.value, restored: true, kind: entry.kind, token: entry.placeholder })
    restoredCount += 1
    cursor = match.index + match[0].length
  }
  if (segments.length === 0) {
    return { segments: [{ text, restored: false }], restoredCount: 0 }
  }
  if (cursor < text.length) segments.push({ text: text.slice(cursor), restored: false })
  return { segments, restoredCount }
}

// ---------------------------------------------------------------------------
// The ledger — save (merge + TTL + cap), wipe, seal, open
// ---------------------------------------------------------------------------

/**
 * Merge one record into the ledger: the record's thread is refreshed
 * (last-write-wins), records older than `ttlMs` are dropped, and the rest
 * is capped newest-first at `maxThreads`. Pure — returns a new array.
 */
export function planPiiRestoreSave(
  records: readonly PiiRestoreRecord[],
  record: PiiRestoreRecord,
  limits: { now: number } & PiiRestoreLimits
): readonly PiiRestoreRecord[] {
  const fresh = records
    .filter((r) => r.threadKey !== record.threadKey)
    .filter((r) => limits.now - r.updatedAt < limits.ttlMs)
  const merged = [...fresh, record].sort((a, b) => b.updatedAt - a.updatedAt)
  return merged.slice(0, limits.maxThreads)
}

/** Drop every record past the TTL (the load-path sweep). */
export function prunePiiRestoreRecords(
  records: readonly PiiRestoreRecord[],
  now: number,
  ttlMs: number
): readonly PiiRestoreRecord[] {
  return records.filter((r) => now - r.updatedAt < ttlMs)
}

/**
 * The "Wipe on thread deletion" task: drop the deleted thread's record and
 * keep the rest. Pure — returns a new array.
 */
export function wipePiiRestoreRecord(
  records: readonly PiiRestoreRecord[],
  threadKey: string
): readonly PiiRestoreRecord[] {
  return records.filter((r) => r.threadKey !== threadKey)
}

/**
 * Seal the ledger into ONE envelope (the M94 discipline). A null from the
 * seal port (vault unavailable) answers null — the caller then SKIPS the
 * persist instead of writing plaintext (there is deliberately NO plaintext
 * fallback: privacy at rest beats restore continuity, ADR 0013).
 */
export async function sealPiiRestoreLedger(
  records: readonly PiiRestoreRecord[],
  seal: PiiSealPort
): Promise<PiiSealedEnvelope | null> {
  if (records.length === 0) return null
  const enc = await seal(JSON.stringify(records))
  if (!enc) return null
  return { enc, updatedAt: Math.max(...records.map((r) => r.updatedAt)) }
}

/**
 * Open a sealed ledger. ANY failure (tampered envelope, wrong key, absent
 * port) fails CLOSED: an empty ledger — the restore feature degrades to
 * "no restore", never to unencrypted values.
 */
export async function openPiiRestoreLedger(
  envelope: PiiSealedEnvelope | null | undefined,
  open: PiiOpenPort
): Promise<readonly PiiRestoreRecord[]> {
  if (!envelope || !envelope.enc) return []
  let plain: string | null
  try {
    plain = await open(envelope.enc)
  } catch {
    return []
  }
  if (!plain) return []
  try {
    const parsed: unknown = JSON.parse(plain)
    if (!Array.isArray(parsed)) return []
    return parsed.filter(
      (r): r is PiiRestoreRecord =>
        typeof r === 'object' &&
        r !== null &&
        typeof (r as PiiRestoreRecord).threadKey === 'string' &&
        typeof (r as PiiRestoreRecord).updatedAt === 'number' &&
        typeof (r as PiiRestoreRecord).map === 'object' &&
        Array.isArray((r as PiiRestoreRecord).map?.entries)
    )
  } catch {
    return []
  }
}
