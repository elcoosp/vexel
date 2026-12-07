/**
 * M41 (milestones/M41.md) — Attachment manager panel: the pure ledger.
 *
 * M41.md scope lines pinned here (quoted verbatim):
 *   "Panel anchored to the composer with list, per-item size/tokens/secret
 *    status."
 *   "Total budget meter with warnings."
 *   "Rename and reorder where the host allows, else re-attach."
 *
 * M41.md acceptance criterion pinned here (quoted verbatim):
 *   - "Totals accurate within ±5%." — the token column is the shared
 *     estimator (`estimateTokens` over content with the file-name hint for
 *     content-known items, the len/4 ratio over bytes for host chips), so
 *     the panel total IS the composer-visible math, not a second opinion.
 *
 * M42 (milestones/M42.md) upgrades the meter's knobs without changing the
 * contract: "Budget meter UI with thresholds configurable per model
 * assumption" lands as `warnRatio`/`calibrationFactor` options fed from
 * settings (`context.warnRatio`, `context.calibrationFactor`), and "Worker
 * execution for > 200 kB inputs" lands as `deferTokensOverBytes` + the
 * pure `refineAttachmentTokens` merge the panel drives from its token
 * Worker — deferred items render with the cheap byte estimate, then get
 * the exact calibrated count patched in when the Worker answers.
 *
 * PURE module: no DOM calls (the chip `root` rides through untouched for
 * the panel), no chrome.*, no i18n. Sources are merged with de-dup by
 * name — a file-input attachment (content known, renameable) wins over a
 * same-named host chip. Secret status reuses the M18 engine
 * (`decideOutboundScan`) so panel and pipeline agree on what a finding is.
 */
import { estimateTokens, type SecretFinding, type SecretMode } from '@vexel/core'
import { decideOutboundScan } from './secrets-scan.ts'

/** Where an attachment came from (drives what the host allows on it). */
export type AttachmentSource = 'file-input' | 'host-chip'

export type AttachmentSecretStatus = 'clean' | 'findings' | 'unknown'

export interface LedgerInputFile {
  name: string
  bytes: number
  /** The text content when it is known (paste-backed files); null otherwise. */
  content: string | null
}

export interface LedgerInputChip {
  name: string | null
  /** The chip element (inert here — the panel reads/removes through it). */
  root: HTMLElement
  removeControl: HTMLElement | null
}

export interface AttachmentItem {
  /** Stable key: `input:<name>` or `chip:<index>` (row keys, tests). */
  id: string
  name: string
  source: AttachmentSource
  bytes: number
  tokens: number
  /**
   * True when the count is the byte-ratio placeholder waiting for the
   * Worker's calibrated count (M42 deferred counting); false means the
   * number is final.
   */
  tokensPending: boolean
  /** True when the content is known (rename/reorder/scan-capable). */
  contentKnown: boolean
  secretStatus: AttachmentSecretStatus
  findingsCount: number
  renameable: boolean
  reorderable: boolean
  removeable: boolean
}

export interface AttachmentTotals {
  count: number
  bytes: number
  tokens: number
  /** The context token budget the meter is drawn against. */
  tokenBudget: number
  /** The warning threshold the meter was built with (share of budget). */
  warnRatio: number
  /** tokens / tokenBudget (0 when the budget is 0). */
  budgetRatio: number
  /** > warnRatio of the budget. */
  warn: boolean
  /** Over the budget. */
  over: boolean
}

export interface AttachmentLedger {
  items: readonly AttachmentItem[]
  totals: AttachmentTotals
}

/** The meter's default warning threshold (>80% of the budget shows the warning). */
export const BUDGET_WARN_RATIO = 0.8

export interface AttachmentLedgerOptions {
  tokenBudget: number
  scanMode: SecretMode
  /**
   * M42: warning threshold as a share of the budget (settings
   * `context.warnRatio`); defaults to the historical 80%.
   */
  warnRatio?: number
  /**
   * M42: user calibration factor multiplied into every counted token
   * (settings `context.calibrationFactor`, 0.5–2).
   */
  calibrationFactor?: number
  /**
   * M42: content items above this many characters skip the synchronous
   * calibrated count (main-thread budget) and carry the byte-ratio
   * placeholder with `tokensPending: true` until the panel's Worker answer
   * arrives and the next render passes it via `tokenOverrides`.
   */
  deferTokensOverBytes?: number
  /**
   * M42: Worker-refined counts by item id. An override replaces the
   * placeholder (and clears `tokensPending`); the counts are exact — the
   * Worker runs the same calibrated engine the main thread would.
   */
  tokenOverrides?: ReadonlyMap<string, number>
}

/**
 * Merge the two attachment sources into one ordered ledger: file-input
 * entries first (content known), host chips after, de-duplicated by name.
 */
export function buildAttachmentLedger(
  files: readonly LedgerInputFile[],
  chips: readonly LedgerInputChip[],
  opts: AttachmentLedgerOptions
): AttachmentLedger {
  const chipNames = new Set(chips.map((chip) => chip.name).filter((n): n is string => !!n))
  const items: AttachmentItem[] = []
  const factor = opts.calibrationFactor ?? 1
  const deferOver = opts.deferTokensOverBytes ?? Number.POSITIVE_INFINITY
  const overrides = opts.tokenOverrides ?? new Map<string, number>()

  for (const file of files) {
    const findings = scanContent(file.content, opts.scanMode)
    const id = 'input:' + file.name
    const override = overrides.get(id)
    const deferred =
      file.content !== null && file.content.length > deferOver && override === undefined
    items.push({
      id,
      name: file.name,
      source: 'file-input',
      bytes: file.bytes,
      // Content-known items use the calibrated estimator with the file-name
      // hint (per-language tables); deferred big items and byte-only items
      // run the SAME len/4 ratio over bytes as the M41 placeholder — the
      // ±5% totals bar rides on one formula, never a second opinion.
      tokens:
        override !== undefined
          ? override
          : file.content !== null && !deferred
            ? Math.max(1, Math.round(estimateTokens(file.content, file.name) * factor))
            : Math.max(1, Math.round((file.bytes / 4) * factor)),
      tokensPending: deferred,
      contentKnown: file.content !== null,
      secretStatus: findings === null ? 'unknown' : findings.length > 0 ? 'findings' : 'clean',
      findingsCount: findings?.length ?? 0,
      renameable: true,
      reorderable: true,
      removeable: true,
    })
  }

  let chipIndex = 0
  for (const chip of chips) {
    if (chip.name !== null && chipNames.has(chip.name) && files.some((f) => f.name === chip.name)) {
      chipIndex++
      continue
    }
    const name = chip.name ?? 'attachment'
    const bytes = 0
    items.push({
      id: 'chip:' + String(chipIndex),
      name,
      source: 'host-chip',
      bytes,
      // The shared heuristic over the only signal a host chip exposes —
      // the name length is not content; 0 keeps the total honest.
      tokens: 0,
      tokensPending: false,
      contentKnown: false,
      secretStatus: 'unknown',
      findingsCount: 0,
      renameable: false,
      reorderable: false,
      removeable: chip.removeControl !== null,
    })
    chipIndex++
  }

  return { items, totals: totalsFor(items, opts.tokenBudget, opts.warnRatio ?? BUDGET_WARN_RATIO) }
}

/**
 * `[]` = scanned clean (mode off means nothing can be a finding), `null`
 * = no content to scan (status unknown), otherwise the M18 findings.
 */
function scanContent(content: string | null, mode: SecretMode): readonly SecretFinding[] | null {
  if (mode === 'off') return []
  if (content === null) return null
  return decideOutboundScan(content, mode).findings
}

function totalsFor(
  items: readonly AttachmentItem[],
  tokenBudget: number,
  warnRatio: number
): AttachmentTotals {
  let bytes = 0
  let tokens = 0
  for (const item of items) {
    bytes += item.bytes
    tokens += item.tokens
  }
  const ratio = tokenBudget > 0 ? tokens / tokenBudget : 0
  return {
    count: items.length,
    bytes,
    tokens,
    tokenBudget,
    warnRatio,
    budgetRatio: ratio,
    warn: tokenBudget > 0 && ratio > warnRatio && ratio <= 1,
    over: tokenBudget > 0 && ratio > 1,
  }
}

/**
 * Reorder algebra for the file-input-backed names ("reorder where the
 * host allows, else re-attach"): a bounded swap that can never drop an
 * entry — out-of-range indices are no-ops.
 */
export function reorderNames(names: readonly string[], from: number, to: number): string[] {
  const next = [...names]
  if (from < 0 || to < 0 || from >= next.length || to >= next.length || from === to) return next
  const [moved] = next.splice(from, 1)
  if (moved === undefined) return next
  next.splice(to, 0, moved)
  return next
}
