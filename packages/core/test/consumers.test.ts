import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

/**
 * M1 acceptance criterion (milestones/M1.md):
 *   "Wire both packages to consume core; delete duplicated code" and
 *   "`grep -R IGNORED_DIRS packages/{bridge,extension}/src` finds no local
 *    definitions."
 */
const REPO = path.join(import.meta.dirname, '..', '..', '..')
const CONSUMER_SRC_DIRS = [
  path.join(REPO, 'packages', 'bridge', 'src'),
  path.join(REPO, 'packages', 'extension', 'src'),
]
// The consumer packages live outside @vexel/core, so the Stryker sandbox
// (which copies only the mutated package) cannot see them — the same
// presence probe as a11y-conformance.test.ts keeps the mutation dry run
// honest without weakening the pristine run.
const CONSUMERS_PRESENT = CONSUMER_SRC_DIRS.every((dir) => fs.existsSync(dir))

function listSourceFiles(): string[] {
  const out: string[] = []
  const walk = (dir: string): void => {
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name)
      if (ent.isDirectory()) walk(full)
      else if (ent.isFile() && ent.name.endsWith('.ts')) out.push(full)
    }
  }
  for (const dir of CONSUMER_SRC_DIRS) walk(dir)
  return out
}

describe.skipIf(!CONSUMERS_PRESENT)(
  'M1 consumer migration — one home for the ignore/pack tables',
  () => {
    it('no consumer defines its own IGNORED_DIRS/BINARY_EXT/ALLOWED_CODE_EXT/LOCKFILES tables', () => {
      const violations: string[] = []
      const localTable = /\b(IGNORED_DIRS|BINARY_EXT|ALLOWED_CODE_EXT|LOCKFILES)\s*[:=]\s*new Set/
      for (const file of listSourceFiles()) {
        const src = fs.readFileSync(file, 'utf8')
        if (localTable.test(src)) violations.push(path.relative(REPO, file))
      }
      expect(violations).toEqual([])
    })

    it('both consumers import their tables from @vexel/core', () => {
      // M14 moved the bridge's route logic from server.ts into engine.ts
      // (shared by the v2 route table); the M1 invariant is unchanged — the
      // tables have one home in @vexel/core and the bridge imports them.
      const bridgeEngine = fs.readFileSync(
        path.join(REPO, 'packages', 'bridge', 'src', 'engine.ts'),
        'utf8'
      )
      // M21 (milestones/M21.md) moved the folder packing into the
      // extension-origin fs-host core; the M1 invariant is unchanged — the
      // tables have one home in @vexel/core and the browser consumer (now
      // fs-host/core.ts) imports them. local-fs.ts keeps the write-policy
      // import (the shared verdict engine) as a client-side fast fail.
      const fsHostCore = fs.readFileSync(
        path.join(REPO, 'packages', 'extension', 'src', 'fs-host', 'core.ts'),
        'utf8'
      )
      const localFs = fs.readFileSync(
        path.join(REPO, 'packages', 'extension', 'src', 'features', 'local-fs.ts'),
        'utf8'
      )
      expect(bridgeEngine).toContain("from '@vexel/core'")
      expect(fsHostCore).toContain("from '@vexel/core'")
      expect(bridgeEngine).toContain('planFolderPack')
      expect(fsHostCore).toContain('planContext')
      expect(bridgeEngine).toContain('parseFrontmatter')
      expect(localFs).toContain('makeWritePlan')
    })

    it('both consumers declare the workspace dependency', () => {
      for (const pkg of ['packages/bridge/package.json', 'packages/extension/package.json']) {
        const manifest: { dependencies?: Record<string, string> } = JSON.parse(
          fs.readFileSync(path.join(REPO, pkg), 'utf8')
        )
        expect(manifest.dependencies?.['@vexel/core']).toBe('workspace:*')
      }
    })
  }
)
