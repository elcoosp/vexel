/**
 * Adapter SDK v2 — the generated feature matrix (M155).
 *
 *   M155 scope (quoted verbatim): "Adapter-level feature matrix
 *   generated." and "Docs, templates and a fixture capture workflow."
 *
 * buildAdapterFeatureMatrix projects one row per adapter from the frozen
 * capability flags; renderMatrixMarkdown renders the docs table. The
 * committed docs/adapters.md section is pinned against this generator by
 * the unit suite (docs-match-code — the same discipline as the settings
 * doc and the language-coverage matrix), so a capability change that
 * forgets the docs fails the suite instead of drifting.
 */
import type { AdapterV2 } from './contract.ts'
import { ADAPTER_CAPABILITY_IDS, ADAPTER_CAPABILITY_LABELS } from './contract.ts'

export interface AdapterMatrixRow {
  id: string
  label: string
  capabilities: Readonly<Record<string, boolean>>
}

/** One row per adapter, in the order given (the caller owns the order). */
export function buildAdapterFeatureMatrix(adapters: readonly AdapterV2[]): AdapterMatrixRow[] {
  return adapters.map((adapter) => ({
    id: adapter.meta.id,
    label: adapter.meta.label,
    capabilities: { ...adapter.meta.capabilities },
  }))
}

const YES = 'yes'
const NO = 'no'

/**
 * The Markdown table for docs/adapters.md. Capability columns follow the
 * ADAPTER_CAPABILITY_IDS order (composer, attachments, streaming, code
 * model, history) with the human labels as headers.
 */
export function renderMatrixMarkdown(rows: readonly AdapterMatrixRow[]): string {
  const headers = [
    'Adapter',
    ...ADAPTER_CAPABILITY_IDS.map((id) => ADAPTER_CAPABILITY_LABELS[id] ?? id),
  ]
  const lines: string[] = []
  lines.push('| ' + headers.join(' | ') + ' |')
  lines.push('|' + headers.map(() => '---').join('|') + '|')
  for (const row of rows) {
    const cells = [
      '`' + row.id + '`',
      ...ADAPTER_CAPABILITY_IDS.map((id) => (row.capabilities[id] === true ? YES : NO)),
    ]
    lines.push('| ' + cells.join(' | ') + ' |')
  }
  return lines.join('\n')
}
