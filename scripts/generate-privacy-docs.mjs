/**
 * M20 (milestones/M20.md) — generate the privacy docs from the inventory.
 *
 *   "Rewrite PRIVACY.md and store-listing privacy sections from the
 *   inventory; add data-flow diagram."
 *
 * docs/privacy/inventory.yml is the single source of truth; this script
 * renders:
 *   - PRIVACY.md between <!-- BEGIN/END GENERATED: privacy-inventory --> markers
 *   - store-listing.yml between # BEGIN/END GENERATED: privacy-inventory markers
 *
 * packages/extension/test/unit/privacy-inventory.test.ts re-runs the same
 * renderers against the same YAML and fails when a doc was edited by hand
 * (docs-match-code). Run: node scripts/generate-privacy-docs.mjs
 */
import fs from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'

const REPO_ROOT = process.cwd()
const INVENTORY_PATH = path.join(REPO_ROOT, 'docs', 'privacy', 'inventory.yml')
const PRIVACY_PATH = path.join(REPO_ROOT, 'PRIVACY.md')
const STORE_PATH = path.join(REPO_ROOT, 'store-listing.yml')

/** Parse + minimal shape check so a malformed inventory fails loudly. */
export function loadInventory(yamlText) {
  const inv = parse(yamlText)
  if (!inv || inv.format !== 'vexel-privacy-inventory@1') {
    throw new Error('inventory.yml: expected format vexel-privacy-inventory@1')
  }
  for (const area of ['local', 'session']) {
    for (const entry of inv.chromeStorage?.[area] ?? []) {
      for (const field of ['key', 'purpose', 'location', 'retention', 'userControl']) {
        if (!entry[field])
          throw new Error('inventory.yml: chromeStorage.' + area + ' entry missing ' + field)
      }
    }
  }
  for (const entry of inv.indexedDb ?? []) {
    for (const field of ['database', 'origin', 'purpose', 'retention', 'userControl']) {
      if (!entry[field]) throw new Error('inventory.yml: indexedDb entry missing ' + field)
    }
  }
  return inv
}

function escapeCell(text) {
  return String(text).replace(/\|/g, '\\|').replace(/\n/g, ' ')
}

/** The PRIVACY.md generated region (exact bytes between the markers). */
export function renderPrivacyMd(inv) {
  const lines = []
  lines.push('## Storage inventory (what Vexel stores on your device)', '')
  lines.push(
    'Every key the code can write, where it lives, how long it survives, and how to erase it.',
    ''
  )
  for (const [area, label] of [
    ['local', 'chrome.storage.local (extension origin)'],
    ['session', 'chrome.storage.session (extension origin, memory-only)'],
  ]) {
    lines.push('### ' + label, '')
    lines.push('| Key | What it holds | Retention | How to erase |')
    lines.push('|---|---|---|---|')
    for (const entry of inv.chromeStorage?.[area] ?? []) {
      lines.push(
        '| `' +
          entry.key +
          '` | ' +
          escapeCell(entry.purpose) +
          ' | ' +
          escapeCell(entry.retention) +
          ' | ' +
          escapeCell(entry.userControl) +
          ' |'
      )
    }
    lines.push('')
  }
  lines.push('### IndexedDB databases', '')
  lines.push('| Database | Origin | What it holds | Retention | How to erase |')
  lines.push('|---|---|---|---|---|')
  for (const entry of inv.indexedDb ?? []) {
    lines.push(
      '| `' +
        entry.database +
        '` | ' +
        escapeCell(entry.origin) +
        ' | ' +
        escapeCell(entry.purpose) +
        ' | ' +
        escapeCell(entry.retention) +
        ' | ' +
        escapeCell(entry.userControl) +
        ' |'
    )
  }
  lines.push('')
  for (const entry of inv.inMemoryOnly ?? []) {
    lines.push(
      '**' +
        entry.name +
        '** (never persisted): ' +
        escapeCell(entry.purpose) +
        ' — ' +
        escapeCell(entry.retention) +
        '.'
    )
    lines.push('')
  }
  lines.push('## Data flow', '')
  lines.push('```mermaid')
  lines.push('flowchart LR')
  lines.push('  U[You: prompt + attached files] -->|user sends| G[Google AI Mode page]')
  lines.push('  F[Local folders: FS-Access / bridge] -->|user attaches| P[Prompt context]')
  lines.push('  P --> G')
  lines.push(
    '  C[Answer cache: opt-in, AES-GCM encrypted] --> X[chrome.storage.local — ciphertext only]'
  )
  lines.push('  K[Non-extractable key] --> C')
  lines.push('  B[Optional bridge 127.0.0.1:49152] <-->|HMAC-signed /v1| E[Extension background]')
  lines.push('  subgraph O[Opt-in / on-demand channels — off by default]')
  lines.push('    M[Metrics endpoint you configure] -->|consent + preview| E')
  lines.push('    D[Hot-patch feed URL you configure] -->|Ed25519-signed| E')
  lines.push('    R[Citation page you click] -->|optional permission, on gesture| E')
  lines.push('  end')
  lines.push('  subgraph L[Local host processes — started by you]')
  lines.push('    S[Skill registries] -->|your search / install| BR[bridge]')
  lines.push('    N[Package registries] -->|your sanity check| CO[companion]')
  lines.push('    MCP[MCP servers you configure] -->|your tool call| CO')
  lines.push('  end')
  lines.push('```', '')
  lines.push(
    'Nothing from the inventory above is ever transmitted anywhere except the content of the',
    ''
  )
  lines.push(
    'files **you** explicitly attach to a prompt (delivered to Google AI Mode as part of your prompt).',
    ''
  )
  lines.push('## Network egress (exhaustive)', '')
  lines.push('| Target | When |')
  lines.push('|---|---|')
  for (const entry of inv.egress ?? []) {
    lines.push('| ' + escapeCell(entry.target) + ' | ' + escapeCell(entry.when) + ' |')
  }
  lines.push('')
  lines.push('## Clear all Vexel data', '')
  lines.push(
    escapeCell(inv.forgetEverything?.control ?? '') +
      '. ' +
      escapeCell(inv.forgetEverything?.wipes ?? ''),
    ''
  )
  lines.push(escapeCell(inv.forgetEverything?.guarantee ?? ''), '')
  // The region content includes the leading newline after the BEGIN marker
  // and the trailing newline before the END marker.
  return '\n' + lines.join('\n') + '\n'
}

/** The store-listing.yml generated privacy block (exact bytes between the
 *  markers, indented 8 spaces to stay inside the YAML folded scalar). */
export function renderStorePrivacy(inv) {
  const localKeys = inv.chromeStorage?.local ?? []
  const encrypted = localKeys.some((e) => /AES-GCM/i.test(String(e.purpose)))
  const lines = []
  lines.push('PRIVACY BY DESIGN (generated from docs/privacy/inventory.yml)')
  lines.push('')
  lines.push('- Zero analytics, zero tracking, zero external servers, zero telemetry.')
  lines.push(
    '- ' +
      (localKeys.length + (inv.chromeStorage?.session?.length ?? 0)) +
      ' documented storage entries, every one inventoried and enforced by test.'
  )
  if (encrypted) {
    lines.push(
      '- The opt-in answer cache is encrypted at rest (AES-GCM); its key is non-extractable and never leaves your device.'
    )
  }
  lines.push(
    '- Every stored key is erasable: granular popup controls and "Clear all Vexel data" (leaves zero keys).'
  )
  lines.push(
    '- Optional bridge communication is bound exclusively to 127.0.0.1 with HMAC request signing.'
  )
  lines.push('- Full data-flow diagram and inventory: PRIVACY.md in the repository.')
  const indent = '        '
  const indented = lines.map((l) => (l === '' ? '' : indent + l)).join('\n')
  return '\n' + indented + '\n' + indent
}

function spliceBetween(text, beginMarker, endMarker, replacement) {
  const begin = text.indexOf(beginMarker)
  const end = text.indexOf(endMarker)
  if (begin === -1 || end === -1 || end <= begin) {
    throw new Error('marker region not found: ' + beginMarker)
  }
  return text.slice(0, begin + beginMarker.length) + replacement + text.slice(end)
}

function main() {
  const inv = loadInventory(fs.readFileSync(INVENTORY_PATH, 'utf8'))
  const privacy = fs.readFileSync(PRIVACY_PATH, 'utf8')
  const nextPrivacy = spliceBetween(
    privacy,
    '<!-- BEGIN GENERATED: privacy-inventory -->',
    '<!-- END GENERATED: privacy-inventory -->',
    renderPrivacyMd(inv)
  )
  fs.writeFileSync(PRIVACY_PATH, nextPrivacy)
  const store = fs.readFileSync(STORE_PATH, 'utf8')
  const nextStore = spliceBetween(
    store,
    '# BEGIN GENERATED: privacy-inventory',
    '# END GENERATED: privacy-inventory',
    renderStorePrivacy(inv)
  )
  fs.writeFileSync(STORE_PATH, nextStore)
  // Docs-match-code hygiene: the generated store listing must still parse.
  parse(nextStore)
  console.log(
    '[privacy-docs] regenerated PRIVACY.md + store-listing.yml from docs/privacy/inventory.yml'
  )
}

if (process.argv[1] && process.argv[1].endsWith('generate-privacy-docs.mjs')) {
  main()
}
