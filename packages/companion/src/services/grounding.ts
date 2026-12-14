/**
 * services/grounding — the M117 answer-grounding port over the M71 index.
 *
 *   M117 (milestones/M117.md): "Check code answers against the workspace
 *   index and flag references to files, symbols and imports that do not
 *   exist." / "Resolve against index and declared dependencies."
 *
 * The resolution port rides the ONE core engine (groundCodeBlock, the
 * same discipline as the M72 search sharing): `hasPath`/`hasSymbol` are
 * the exact M71 lookups (the engine flags only definitive misses, so a
 * partial index degrades to silence, never to false alarms), and the
 * declared dependencies come from the workspace root manifests
 * (package.json, Cargo.toml, go.mod, pyproject.toml) parsed through the
 * core `parseManifestDependencies` — read directly from the trusted,
 * registered workspace root (the same confinement discipline the M71
 * rebuild scan uses), never through a caller-supplied path.
 */
import { existsSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { groundCodeBlock, parseManifestDependencies, type GroundingIndexPort } from '@vexel/core'
import type { WorkspaceIndex } from '../index/workspace-index.ts'

/** The root manifests the dependency parser reads (bounded, deterministic). */
const MANIFEST_FILES = ['package.json', 'Cargo.toml', 'go.mod', 'pyproject.toml'] as const

/** Parse every root manifest that exists; absent files contribute nothing. */
export function readDeclaredDependencies(wsRoot: string): string[] {
  const deps = new Set<string>()
  for (const name of MANIFEST_FILES) {
    const abs = join(wsRoot, name)
    if (!existsSync(abs)) continue
    let content: string
    try {
      content = readFileSync(abs, 'utf8')
    } catch {
      continue
    }
    const parsed = parseManifestDependencies(name, content)
    if (parsed === null) continue
    for (const dep of parsed) deps.add(dep)
  }
  return [...deps]
}

/** Build the M117 GroundingIndexPort over one workspace's index + manifests. */
export function buildGroundingPort(idx: WorkspaceIndex, wsRoot: string): GroundingIndexPort {
  return {
    hasPath: (relPath: string) => (relPath === '' ? null : idx.hasPath(relPath)),
    hasSymbol: (name: string) => (name === '' ? null : idx.hasSymbol(name)),
    knownDependencies: () => readDeclaredDependencies(wsRoot),
    knownSymbols: () => [],
  }
}

export interface GroundingCheckInput {
  wsRoot: string
  index: WorkspaceIndex
  path?: string
  code: string
}

/** Ground one code block over the workspace port (the route handler body). */
export function runGroundingCheck(input: GroundingCheckInput) {
  return groundCodeBlock(
    { code: input.code, path: input.path },
    buildGroundingPort(input.index, input.wsRoot)
  )
}
