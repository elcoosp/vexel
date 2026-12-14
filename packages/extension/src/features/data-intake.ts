/**
 * data-intake — the M134 attach transform (pure half).
 *
 * M134 (milestones/M134.md): "Attach tabular data as schema + sample +
 * statistics instead of raw dumps, with quick local charts to verify
 * data." / "Raw data wastes tokens and risks leaking records."
 *
 * This module is the intake-side decision table the drop/paste surfaces
 * consult BEFORE a text attach: a tabular file (CSV/TSV/JSON/NDJSON)
 * summarizes into the schema+stats+sample payload INSTEAD of the raw dump
 * whenever the raw dump would dominate the context budget (the M42
 * estimator + the caller's budget), and flagged columns ride the
 * redaction plan in EVERY summary payload (the leak mitigation is not
 * optional — "risks leaking records").
 *
 * Charts stay in the core builder (buildDataChart); the attach surface
 * consumes them for the preview. Everything here is deterministic and
 * pure: no DOM, no chrome.*, no I/O.
 */
import {
  estimateTokens,
  planDataAttach,
  planDataRedaction,
  summarizeDataStream,
  type DataSummary,
} from '@vexel/core'

/** The tabular families the summary transform handles. */
const TABULAR_EXTENSIONS = new Set(['csv', 'tsv', 'json', 'ndjson'])

/** Above this raw char count the summary wins even inside the budget. */
export const DATA_INTAKE_RAW_CHARS_MAX = 100_000

export type TabularAttachPlan =
  | { mode: 'raw' }
  | {
      mode: 'summary'
      /** The exact composer payload (schema + stats + redacted sample). */
      payload: string
      summary: DataSummary
      /** The columns the redaction plan covered (already applied). */
      redactedColumns: readonly string[]
      /** The estimated raw payload that was avoided (the honest meter). */
      rawTokens: number
      summaryTokens: number
    }

export interface TabularAttachInput {
  name: string
  text: string
  /** The context token budget the raw dump is measured against. */
  tokenBudget: number
  /** Extra columns to redact beyond the flagged ones. */
  extraRedactColumns?: readonly string[]
}

/**
 * The attach decision: non-tabular files answer raw (the M48 text path
 * unchanged); a tabular file summarizes, the flagged columns redact, and
 * the summary payload wins when the raw dump exceeds the budget or the
 * raw cap. A failed summary degrades to raw — the attach never breaks.
 */
export async function planTabularAttach(input: TabularAttachInput): Promise<TabularAttachPlan> {
  const ext = input.name.includes('.')
    ? input.name.slice(input.name.lastIndexOf('.') + 1).toLowerCase()
    : ''
  if (!TABULAR_EXTENSIONS.has(ext)) return { mode: 'raw' }
  async function* chunks(): AsyncIterable<string> {
    yield input.text
  }
  const summarized = await summarizeDataStream(
    ext === 'tsv' ? 'tsv' : ext === 'json' ? 'json' : ext === 'ndjson' ? 'ndjson' : 'csv',
    chunks(),
    { name: input.name, sampleRows: 100 }
  )
  if (!summarized.ok) return { mode: 'raw' }
  const summary = summarized.summary
  const redaction = planDataRedaction(summary, { columns: input.extraRedactColumns })
  const redactedColumns = redaction.ok ? redaction.columns : []
  const attach = planDataAttach(summary, { redactColumns: redactedColumns })
  if (!attach.ok) return { mode: 'raw' }
  const rawTokens = estimateTokens(input.text)
  const summaryTokens = estimateTokens(attach.block)
  const overBudget = rawTokens > Math.max(1, Math.floor(input.tokenBudget))
  const overRaw = input.text.length > DATA_INTAKE_RAW_CHARS_MAX
  if (!overBudget && !overRaw && redactedColumns.length === 0) return { mode: 'raw' }
  return {
    mode: 'summary',
    payload: attach.block,
    summary,
    redactedColumns,
    rawTokens,
    summaryTokens,
  }
}
