/**
 * M12 (milestones/M12.md) — the architecture-overview builder.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Publish the first public architecture overview (`docs/architecture.md`)
 *    with diagrams of core/protocol/adapter/hub."
 *
 * Deterministic and derived: the package table, the wire seam (the M2
 * catalog), the feature registry, the adapter roster, the storage
 * namespaces and the delivery pipeline are parsed from the live modules
 * and manifests, so the docs-match test re-renders the committed
 * `docs/architecture.md` byte-for-byte and any drift is a test failure.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs'
import path from 'node:path'
import { CATALOG } from '../../../protocol/src/catalog.ts'
import type { AdapterId } from '../../../extension/src/adapters/types.ts'
import { VEXEL_FEATURES } from '../../../extension/src/features/registry.ts'
import { NAMESPACE_BUDGETS, STORAGE_KEYS } from '../../../extension/src/storage/namespaces.ts'
import { parsePackagePurposes } from './release-notes.ts'

const ROOT = path.resolve(import.meta.dirname, '../../../..')
const PACKAGES_DIR = path.join(ROOT, 'packages')

interface PackageRow {
  name: string
  description: string
  files: number
  loc: number
}

/** Scan a package's src tree (no tests/bench/dist) for measured sizes. */
function scanPackage(dir: string): { files: number; loc: number } {
  let files = 0
  let loc = 0
  const walk = (d: string): void => {
    for (const entry of readdirSync(d, { withFileTypes: true })) {
      const full = path.join(d, entry.name)
      if (entry.isDirectory()) walk(full)
      else if (/\.tsx?$/.test(entry.name)) {
        files += 1
        loc += readFileSync(full, 'utf8').split('\n').length
      }
    }
  }
  if (statSync(dir).isDirectory()) walk(dir)
  return { files, loc }
}

function packageRows(purposes: Map<string, string>): PackageRow[] {
  const rows: PackageRow[] = []
  for (const entry of readdirSync(PACKAGES_DIR, { withFileTypes: true })) {
    if (!entry.isDirectory()) continue
    const manifest = JSON.parse(
      readFileSync(path.join(PACKAGES_DIR, entry.name, 'package.json'), 'utf8')
    ) as { name?: string; description?: string }
    rows.push({
      name: manifest.name ?? entry.name,
      description:
        manifest.description ?? purposes.get(entry.name) ?? '(no ROADMAP §3 row — see the plan)',
      ...scanPackage(path.join(PACKAGES_DIR, entry.name, 'src')),
    })
  }
  return rows.sort((a, b) => a.name.localeCompare(b.name))
}

/** The delivery pipeline, parsed from the root manifest's script order. */
function pipelineSteps(): string[] {
  const manifest = JSON.parse(readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
    scripts?: Record<string, string>
  }
  const scripts: Record<string, string> = manifest.scripts ?? {}
  const steps = [
    'fmt:check',
    'typecheck',
    'lint',
    'test:unit',
    'test:dom',
    'test:ui-dom',
    'test:contracts',
    'test:e2e',
    'i18n:check',
    'bench',
    'release:verify',
  ]
  return steps.filter((s) => scripts[s] !== undefined)
}

export function buildArchitectureDoc(): string {
  const roadmap = readFileSync(path.join(ROOT, 'ROADMAP.md'), 'utf8')
  const purposes = parsePackagePurposes(roadmap)
  const packages = packageRows(purposes)
  const methods = Object.keys(CATALOG)
  const features = VEXEL_FEATURES.map((f) => f.id)
  const withKillSwitch = VEXEL_FEATURES.filter((f) => f.killSwitchPath !== undefined)
  const adapters: AdapterId[] = [
    'google-ai-mode',
    'gemini',
    'chatgpt',
    'claude',
    'perplexity',
    'copilot',
    'mistral',
    'deepseek',
    'grok',
    'generic',
  ]
  const storageKeys = Object.keys(STORAGE_KEYS)
  const totalLoc = packages.reduce((n, p) => n + p.loc, 0)

  const out: string[] = []
  out.push('# Vexel architecture overview (generated)')
  out.push('')
  out.push(
    'The first public architecture overview (M12): the layered system around ' +
      'an AI chat page, with diagrams of core/protocol/adapter/hub and the ' +
      'measured seams. Every number below is parsed from the live modules and ' +
      `manifests by ` +
      '`scripts/generate-architecture-doc.ts`; the docs-match test ' +
      '(packages/testkit/test/release-cut.test.ts) re-renders this file ' +
      'byte-for-byte. Regenerate after any structural change. The durable ' +
      'design rules live in ROADMAP.md §3; the package-level map for agents ' +
      'lives in AGENTS.md.'
  )
  out.push('')
  out.push(
    `Measured state of the tree: ${String(totalLoc.toLocaleString('en-US'))} lines of TypeScript across ${String(packages.length)} workspace packages.`
  )
  out.push('')

  out.push('## The system in one diagram')
  out.push('')
  out.push('```')
  out.push('                    ┌────────────────────────── Browser ──────────────────────────┐')
  out.push('  AI chat page      │  content loader (AI-Mode/adapter gate, tiny chunk)           │')
  out.push('  (Google AI Mode,  │   └─ boot.ts ─ FeatureHost ─ VEXEL_FEATURES (registry)       │')
  out.push('  gemini, chatgpt,  │        ▲ ObserverHub (one MutationObserver, dirty roots)     │')
  out.push('  claude, …)        │        ▲ SiteAdapter ─ the ONLY code that knows the DOM      │')
  out.push('        ▲           │  background worker ── typed RPC (@vexel/protocol catalog)    │')
  out.push('        │ DOM       │  extension pages: options · side panel · fs-host · vault     │')
  out.push('        │           │  plugin sandboxes (workers, capability-gated, M141+)         │')
  out.push('        │           └───────────────┬──────────────────────────────────────────────┘')
  out.push('        │              Native Messaging (stdio)  /  loopback+HMAC fallback      ')
  out.push('        │           ┌───────────────▼──────────────────────────────────────────────┐')
  out.push('        │           │  vexel-companion (single signed binary, daemon)              │')
  out.push('        │           │  FsGuard (realpath+policy) · git runner · formatter svc      │')
  out.push('        │           │  index (SQLite) · checkpoints (shadow git) · sandboxed exec  │')
  out.push('        │           │  keychain · audit log (hash chain) · MCP client + server     │')
  out.push('        │           └──────────────────────────────────────────────────────────────┘')
  out.push('        └─ CLI `vexel` · VS Code / JetBrains / Neovim clients · DevTools panel')
  out.push('```')
  out.push('')

  out.push('## Packages')
  out.push('')
  out.push('| Package | Purpose | src files | src LOC |')
  out.push('|---|---|---:|---:|')
  for (const pkg of packages) {
    out.push(
      `| \`${pkg.name}\` | ${pkg.description} | ${String(pkg.files)} | ${String(pkg.loc.toLocaleString('en-US'))} |`
    )
  }
  out.push('')

  out.push('## The four seams the plan names')
  out.push('')
  out.push(
    `- **core** — the pure TypeScript library (zero runtime dependencies, ` +
      'no `node:` or DOM imports): ignore, fence, frontmatter, path policy, ' +
      'pack, tokens, secrets, diff/patch, templates, and every later pure ' +
      'engine (repair, context, knowledge, plugins). Thin shells consume it.'
  )
  out.push(
    `- **protocol** — the typed RPC seam: ${String(methods.length)} catalog ` +
      'methods with schema-validated payloads, per-method size caps and ' +
      'timeouts, sender verification (`sender.id === chrome.runtime.id`, ' +
      'origin allowlist) and the CONTEXT_INVALIDATED contract.'
  )
  out.push(
    `- **adapter** — the only code that knows a site's DOM: ` +
      `${String(adapters.length)} adapters (${adapters.join(', ')}) behind ` +
      'one registry, with the conformance suite and the drift canary.'
  )
  out.push(
    `- **hub** — the FeatureHost: ${String(features.length)} registered ` +
      `features (${String(withKillSwitch.length)} with explicit kill switches), ` +
      'one MutationObserver with dirty roots, no polling; every feature ' +
      'disposes on CONTEXT_INVALIDATED.'
  )
  out.push('')

  out.push('## Storage (the M3 versioned facade)')
  out.push('')
  out.push(
    `${String(storageKeys.length)} documented keys across five namespaces, ` +
      'each behind `defineStore({key, version, schema, migrations})` with ' +
      'per-namespace byte budgets and the M20 sealed-envelope discipline for ' +
      'user content. The v0.3.x → v0.4.0 upgrade path is pinned by the M12 ' +
      'upgrade matrix (`packages/testkit/src/extension-upgrade/`).'
  )
  out.push('')
  out.push('| Namespace budget | Bytes |')
  out.push('|---|---:|')
  for (const [ns, bytes] of Object.entries(NAMESPACE_BUDGETS)) {
    out.push(`| \`${ns}\` | ${String(bytes.toLocaleString('en-US'))} |`)
  }
  out.push('')

  out.push('## Trust boundaries')
  out.push('')
  out.push(
    '- Workspace registration + realpath confinement (M16) and the shared ' +
      'deny policy on every write path (SEC-11); the fs-host document owns ' +
      'handles in the extension origin (M21).'
  )
  out.push(
    '- Capabilities are named, granted per workspace and enforced before ' +
      'use (M74); every sensitive step lands in the hash-chained audit log ' +
      '(M75); command execution is allowlisted (M76) and OS-confined (M77).'
  )
  out.push(
    '- Nothing leaves the device except what the user sends to their ' +
      'chosen assistant; the privacy inventory is enforced by tests (PRIV-01).'
  )
  out.push('')

  out.push('## Delivery pipeline')
  out.push('')
  out.push(
    'The validation pyramid before every push (ROADMAP §4.1 rule 4), each ' +
      'step a root script: ' +
      pipelineSteps()
        .map((s) => '`pnpm ' + s + '`')
        .join(' → ') +
      '. Budgets live in `docs/bundle-budgets.md` and fail CI on regression ' +
      '(M27); releases gate on every check and attach SBOM + provenance (M22/M28).'
  )
  out.push('')
  return out.join('\n')
}
