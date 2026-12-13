/**
 * M103 (milestones/M103.md) — per-OS install docs with copy-paste
 * commands and verification.
 *
 * M103.md scope line pinned here (quoted verbatim):
 *   "Docs for each OS with copy-paste commands and verification."
 *
 * The command sheets are GENERATED from the real M67 registration
 * derivations (`deriveRegistrationTargets` / `buildNativeHostManifest`
 * over `packages/companion/src/install/targets.ts`) — the doc cannot
 * drift from the paths the installer writes. The docs-match pin at the
 * bottom fails when docs/companion/install-os.md drifts from the engine.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { deriveRegistrationTargets } from '../src/install/targets.ts'
import {
  OS_INSTALL_TARGETS,
  manifestPathForTarget,
  renderOsInstallDocs,
  verifyCommandsForOs,
} from '../src/install/os-docs.ts'

describe('M103 per-OS install docs ("Docs for each OS with copy-paste commands and verification.")', () => {
  it('covers every supported OS with install, status and verification commands', () => {
    expect(OS_INSTALL_TARGETS.map((row) => row.platform)).toEqual(['linux', 'darwin', 'win32'])
    for (const row of OS_INSTALL_TARGETS) {
      const commands = verifyCommandsForOs(row.platform).map((entry) => entry.command)
      expect(
        commands.some((c) => c.startsWith('vexel-companion install')),
        row.platform
      ).toBe(true)
      expect(
        commands.some((c) => c.includes('doctor')),
        row.platform
      ).toBe(true)
      expect(
        commands.some((c) => c.startsWith('cat ') || c.startsWith('reg query')),
        row.platform
      ).toBe(true)
    }
  })

  it('renders the real registration paths from the M67 derivations (no invented paths)', () => {
    const doc = renderOsInstallDocs()
    for (const row of OS_INSTALL_TARGETS) {
      const targets = deriveRegistrationTargets({
        platform: row.platform,
        home: row.sampleHome,
        env: {},
      })
      // Every manifest path the derivations answer appears verbatim in the
      // rendered doc for that OS section (win32 rows carry the HKCU key).
      for (const target of targets) {
        const rendered =
          target.platform === 'win32'
            ? target.registryKey!
            : manifestPathForTarget(target, row.sampleHome)
        expect(doc, `${row.platform}: ${rendered}`).toContain(rendered)
      }
      const section = doc.slice(doc.indexOf('## ' + row.label))
      expect(section, row.platform).toContain('$ vexel-companion install')
      expect(section, row.platform).toContain('$ vexel-companion doctor')
    }
  })

  it('pins the committed docs/companion/install-os.md against the engine (docs-match-code)', () => {
    const docsPath = path.resolve(import.meta.dirname, '../../../docs/companion/install-os.md')
    const docs = fs.readFileSync(docsPath, 'utf8')
    expect(docs).toBe(renderOsInstallDocs())
  })
})
