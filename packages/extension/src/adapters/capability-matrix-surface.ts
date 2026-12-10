/**
 * capability-matrix-surface — the M161 per-site feature matrix UI.
 *
 *   M161 (milestones/M161.md): "Capability matrix UI in options." with
 *   the acceptance criterion "Matrix accurate (generated from adapters)."
 *
 * The surface renders EXACTLY the output of `buildAdapterFeatureMatrix`
 * (the M155 generator) over the registered adapters — every row and cell
 * is constructed from the adapter objects themselves, never hand-written:
 * the M156–M159 full sets infer through `toV2`'s structural check, the
 * M160 minimal sets infer the same way (the M41/M49 seams absent), and
 * the generic fallback carries its explicit composer-only declaration.
 * The same docs-match-code discipline that pins docs/adapters.md runs in
 * the UI: a capability change that forgets either the docs or this
 * surface fails a suite.
 *
 * Construction note: capability flags are STRUCTURAL (method presence),
 * so the adapters construct with no document — the options page never
 * touches a site DOM for this (the M7 rule). The lazy-chunk adapters
 * resolve through `import()` (the M11 pattern — the options page pays
 * the chunk fetches once, not the content script).
 */
import { toV2, type AdapterV2 } from './v2/contract.ts'
import { ADAPTER_CAPABILITY_IDS, ADAPTER_CAPABILITY_LABELS } from './v2/contract.ts'
import { buildAdapterFeatureMatrix, type AdapterMatrixRow } from './v2/matrix.ts'
import { createChatGptAdapter } from './chatgpt/index.ts'
import { createGeminiAdapter } from './gemini/index.ts'
import { createGenericAdapterV2 } from './generic/index.ts'
import { createGoogleAiModeAdapter } from './google-ai-mode/index.ts'

/**
 * Every registered adapter, in the registry's order (the M7 default
 * first, then the M156–M160 bootstraps). The lazy modules resolve through
 * `import()`; the metas are the truth the matrix renders.
 */
export async function collectAdapterMatrix(): Promise<AdapterV2[]> {
  const { createClaudeAdapter } = await import('./claude/index.ts')
  const { createPerplexityAdapter } = await import('./perplexity/index.ts')
  const { createCopilotAdapter } = await import('./copilot/index.ts')
  const { createMistralAdapter } = await import('./mistral/index.ts')
  const { createDeepseekAdapter } = await import('./deepseek/index.ts')
  const { createGrokAdapter } = await import('./grok/index.ts')
  const wrapped: AdapterV2[] = [
    toV2(createGoogleAiModeAdapter({})),
    toV2(createGeminiAdapter({})),
    toV2(createChatGptAdapter({})),
    toV2(createClaudeAdapter({})),
    toV2(createPerplexityAdapter({})),
    toV2(createCopilotAdapter({})),
    toV2(createMistralAdapter({})),
    toV2(createDeepseekAdapter({})),
    toV2(createGrokAdapter({})),
    createGenericAdapterV2({}),
  ]
  // The metas are read before disposal (the ledger reset does not touch
  // the frozen capability flags).
  const metas = wrapped.map((adapter) => adapter)
  for (const adapter of wrapped) adapter.impl.dispose()
  return metas
}

const MATRIX_CSS = `
  :host { display: block; font-family: inherit; color: inherit; }
  table { border-collapse: collapse; width: 100%; font-size: 12.5px; }
  th, td { border: 1px solid #eceff3; padding: 4px 8px; text-align: left; }
  th { font-weight: 600; color: #5f6368; text-transform: uppercase;
       font-size: 11px; letter-spacing: 0.05em; }
  .cap { text-align: center; }
  .cap.yes { color: #188038; }
  .cap.no { color: #9aa0a6; }
  .caption { margin-top: 6px; font-size: 11.5px; color: #5f6368; }
`

/**
 * Render the generated matrix into `root` (the options-page container).
 * One `vexel-capability-matrix` shadow host, one table: a row per
 * adapter (`.adapter-id`), a cell per capability flag (`.cap.yes` /
 * `.cap.no`), the caption naming the generator.
 */
export async function renderCapabilityMatrix(root: HTMLElement): Promise<void> {
  const adapters = await collectAdapterMatrix()
  const rows: AdapterMatrixRow[] = buildAdapterFeatureMatrix(adapters)

  const host = document.createElement('vexel-capability-matrix')
  host.setAttribute('data-vexel-ui', 'true')
  const shadow = host.attachShadow({ mode: 'open' })
  const style = document.createElement('style')
  style.textContent = MATRIX_CSS

  const table = document.createElement('table')
  const thead = document.createElement('thead')
  const headRow = document.createElement('tr')
  const adapterHead = document.createElement('th')
  adapterHead.scope = 'col'
  adapterHead.textContent = 'Adapter'
  headRow.append(adapterHead)
  for (const id of ADAPTER_CAPABILITY_IDS) {
    const th = document.createElement('th')
    th.scope = 'col'
    th.textContent = ADAPTER_CAPABILITY_LABELS[id] ?? id
    headRow.append(th)
  }
  thead.append(headRow)
  table.append(thead)

  const tbody = document.createElement('tbody')
  for (const row of rows) {
    const tr = document.createElement('tr')
    const idCell = document.createElement('td')
    idCell.className = 'adapter-id'
    idCell.textContent = row.id
    tr.append(idCell)
    for (const id of ADAPTER_CAPABILITY_IDS) {
      const cell = document.createElement('td')
      const yes = row.capabilities[id] === true
      cell.className = 'cap ' + (yes ? 'yes' : 'no')
      cell.textContent = yes ? 'yes' : 'no'
      tr.append(cell)
    }
    tbody.append(tr)
  }
  table.append(tbody)

  const caption = document.createElement('p')
  caption.className = 'matrix-caption'
  caption.textContent =
    'Generated by buildAdapterFeatureMatrix over the registered adapters — the same rows docs/adapters.md pins.'
  shadow.append(style, table, caption)
  root.replaceChildren(host)
}
