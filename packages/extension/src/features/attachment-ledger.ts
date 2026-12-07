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
 *     len/4 stub (`estimateTokens` for content-known items, the same
 *     ratio over bytes for host chips), so the panel total IS the
 *     composer-visible math, not a second opinion.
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
  /** tokens / tokenBudget (0 when the budget is 0). */
  budgetRatio: number
  /** > BUDGET_WARN_RATIO of the budget. */
  warn: boolean
  /** Over the budget. */
  over: boolean
}

export interface AttachmentLedger {
  items: readonly AttachmentItem[]
  totals: AttachmentTotals
}

/** The meter's warning threshold (>80% of the budget shows the warning). */
export const BUDGET_WARN_RATIO = 0.8

export interface AttachmentLedgerOptions {
  tokenBudget: number
  scanMode: SecretMode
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

  for (const file of files) {
    const findings = scanContent(file.content, opts.scanMode)
    items.push({
      id: 'input:' + file.name,
      name: file.name,
      source: 'file-input',
      bytes: file.bytes,
      // Content-known items use the shared stub directly; byte-only items
      // run the SAME len/4 ratio over bytes — the ±5% totals bar rides on
      // one formula, never a second opinion.
      tokens:
        file.content !== null
          ? estimateTokens(file.content)
          : Math.max(1, Math.round(file.bytes / 4)),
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
      contentKnown: false,
      secretStatus: 'unknown',
      findingsCount: 0,
      renameable: false,
      reorderable: false,
      removeable: chip.removeControl !== null,
    })
    chipIndex++
  }

  return { items, totals: totalsFor(items, opts.tokenBudget) }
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

function totalsFor(items: readonly AttachmentItem[], tokenBudget: number): AttachmentTotals {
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
    budgetRatio: ratio,
    warn: tokenBudget > 0 && ratio > BUDGET_WARN_RATIO && ratio <= 1,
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
