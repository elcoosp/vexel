/**
 * M22 (milestones/M22.md) — CycloneDX SBOM generator.
 *
 * Scope pinned: "CycloneDX SBOM per artifact". The SBOM covers the prod
 * dependency graph reachable from the workspace importers plus every
 * workspace package, with SPDX licenses resolved through
 * `pnpm licenses list --prod --json`.
 *
 * Output: release/vexel-sbom.cdx.json (deterministic bytes — fixed timestamp,
 * uuidv5 serialNumber derived from the component list).
 *
 * Run: pnpm sbom
 */
import fs from 'node:fs'
import path from 'node:path'
import { execFileSync } from 'node:child_process'
import {
  buildCycloneDxSbom,
  parsePnpmLockV9,
  type WorkspaceComponent,
} from '../packages/testkit/src/supply-chain/sbom.ts'

interface PnpmLicenseRow {
  name: string
  versions?: string[]
  repository?: string
}

const ROOT = process.cwd()
const RELEASE_DIR = path.join(ROOT, 'release')

const rootPkg = JSON.parse(fs.readFileSync(path.join(ROOT, 'package.json'), 'utf8')) as {
  name: string
  version: string
}

// Workspace packages: every packages/* manifest.
const workspace: WorkspaceComponent[] = []
const pkgsDir = path.join(ROOT, 'packages')
for (const entry of fs.readdirSync(pkgsDir, { withFileTypes: true })) {
  if (!entry.isDirectory()) continue
  const manifestPath = path.join(pkgsDir, entry.name, 'package.json')
  if (!fs.existsSync(manifestPath)) continue
  const manifest = JSON.parse(fs.readFileSync(manifestPath, 'utf8')) as {
    name?: string
    version?: string
  }
  if (!manifest.name || !manifest.version) continue
  workspace.push({
    name: manifest.name,
    version: manifest.version,
    path: 'packages/' + entry.name,
  })
}

// Locked prod graph.
const lockText = fs.readFileSync(path.join(ROOT, 'pnpm-lock.yaml'), 'utf8')
const lock = parsePnpmLockV9(lockText)

// Licenses from `pnpm licenses list --prod --json`: { "<SPDX>": [{name, versions: [...]}] }.
const licenses: Record<string, string> = {}
try {
  const raw = execFileSync('pnpm', ['licenses', 'list', '--prod', '--json'], {
    cwd: ROOT,
    encoding: 'utf8',
    maxBuffer: 64 * 1024 * 1024,
    timeout: 120000,
  })
  const byLicense = JSON.parse(raw) as Record<string, PnpmLicenseRow[]>
  for (const [license, pkgs] of Object.entries(byLicense)) {
    for (const pkg of pkgs) {
      for (const version of pkg.versions ?? []) {
        licenses[`${pkg.name}@${version}`] = license
      }
    }
  }
} catch (err: unknown) {
  console.error(
    'sbom: `pnpm licenses list` failed (' +
      (err instanceof Error ? err.message.split('\n')[0] : String(err)) +
      ') — emitting components without license blocks'
  )
}

const doc = buildCycloneDxSbom({
  root: { name: rootPkg.name, version: rootPkg.version },
  workspace,
  lock,
  licenses,
})

fs.mkdirSync(RELEASE_DIR, { recursive: true })
const out = path.join(RELEASE_DIR, 'vexel-sbom.cdx.json')
fs.writeFileSync(out, JSON.stringify(doc, null, 2) + '\n')
console.log(`✓ SBOM written to ${path.relative(ROOT, out)}`)
console.log(`  serialNumber: ${doc.serialNumber}`)
console.log(
  `  components:   ${doc.components.length} (workspace ${workspace.length}, locked reachable ${doc.components.length - workspace.length})`
)
console.log(`  dependencies: ${doc.dependencies.length} graph nodes`)
