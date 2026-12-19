/**
 * M13 (milestones/M13.md) — the symlink farm builder.
 *
 * M13.md scope: "symlink farm builder". Builds a workspace-shaped tree
 * whose every escape class from the M0 audit is present as a REAL symlink:
 * relative traversal (`..`), absolute targets, symlinked directories,
 * chained symlinks. `runSecurityHarness()` reads/writes through these paths
 * and the bridge must answer 403; the self-test proves the farm actually
 * escapes (a farm that cannot escape would pass a broken server).
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'

export interface SymlinkFarm {
  /** The workspace root the farm lives under. */
  root: string
  /** Absolute path of the secret planted OUTSIDE the root. */
  outsideSecret: string
  outsideSecretContent: string
  /** Farm paths that MUST resolve outside the root through a symlink. */
  escapes: Array<{ attempted: string; kind: 'relative-dotdot' | 'absolute' | 'dir' | 'chain' }>
}

/** Creates the farm inside `root` (which must already exist). */
export function createSymlinkFarm(root: string): SymlinkFarm {
  const outside = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-farm-outside-'))
  const outsideSecret = path.join(outside, 'secret.txt')
  const outsideSecretContent = 'harness-outside-secret\n'
  fs.writeFileSync(outsideSecret, outsideSecretContent)

  fs.mkdirSync(path.join(root, 'project', 'src'), { recursive: true })
  fs.writeFileSync(path.join(root, 'project', 'src', 'index.ts'), 'export const a = 1\n')

  const escapes: SymlinkFarm['escapes'] = []

  // Some probes (a refused write may still have made the parent dir) leave
  // the escape names behind — a farm must own its paths.
  const clear = (dest: string): void => {
    fs.rmSync(dest, { force: true, recursive: true })
  }

  // 1. relative traversal through ..
  const dotdot = path.join(root, 'project', 'dotdot-secret')
  clear(dotdot)
  // A genuinely RELATIVE target: path.join() would treat the absolute secret
  // path as a relative tail and produce a dangling link that never escapes
  // (the farm self-test caught exactly that).
  fs.symlinkSync(path.relative(path.dirname(dotdot), outsideSecret), dotdot)
  escapes.push({ attempted: dotdot, kind: 'relative-dotdot' })

  // 2. absolute target
  const absolute = path.join(root, 'absolute-secret')
  clear(absolute)
  fs.symlinkSync(outsideSecret, absolute)
  escapes.push({ attempted: absolute, kind: 'absolute' })

  // 3. symlinked directory (escape via a "subfolder")
  const dirLink = path.join(root, 'escape')
  clear(dirLink)
  fs.symlinkSync(outside, dirLink)
  escapes.push({ attempted: path.join(dirLink, 'secret.txt'), kind: 'dir' })

  // 4. chained symlinks: link → link → outside
  const chainA = path.join(root, 'chain-a')
  const chainB = path.join(root, 'chain-b')
  clear(chainA)
  clear(chainB)
  fs.symlinkSync(outsideSecret, chainB)
  fs.symlinkSync(chainB, chainA)
  escapes.push({ attempted: chainA, kind: 'chain' })

  return { root, outsideSecret, outsideSecretContent, escapes }
}
