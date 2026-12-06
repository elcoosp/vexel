/**
 * M28 (milestones/M28.md) — cross-OS bridge path tests.
 *
 * Test plan pinned (quoted from the milestone): "Cross-OS bridge path tests."
 * Acceptance criterion pinned: "Windows CI green including bridge tests."
 *
 * The FsGuard has a platform seam (FsGuardOptions.platform) so the Windows
 * rules can be exercised on any host, but nothing pinned it: FsGuard handed
 * Node's `process.platform` value (`win32`, `darwin`) straight to
 * @vexel/core's `checkPlatformSegments`, which keys on the spelled-out names
 * (`windows`/`macos`). The result: on real Windows the M16 reserved-name and
 * NTFS-ADS rules never fired. These tests pin the guard-level mapping.
 */
import fsSync from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { FsGuard } from '../src/v2/workspaces.ts'

const tmp = fsSync.mkdtempSync(path.join(os.tmpdir(), 'vexel-crossos-'))

const record = {
  id: 'ws-main',
  name: 'main',
  path: path.join(tmp, 'repo'),
  readonly: false,
}

const guardFor = (platform: NodeJS.Platform): FsGuard =>
  new FsGuard({ workspaces: [record], platform })

beforeAll(() => {
  fsSync.mkdirSync(record.path, { recursive: true })
  fsSync.writeFileSync(path.join(record.path, 'lib.ts'), 'export {}\n')
})

afterAll(() => {
  fsSync.rmSync(tmp, { recursive: true, force: true })
})

describe('M28 — FsGuard enforces the Windows rules under platform: win32', () => {
  it.each(['con.ts', 'COM1', 'nul', 'aux.js', 'src/com1.txt'])(
    'rejects reserved device name "%s" with E_PLATFORM',
    async (rel) => {
      const res = await guardFor('win32').resolve('main', rel, 'write')
      expect(res.ok).toBe(false)
      if (!res.ok) {
        expect(res.code).toBe('E_PLATFORM')
        expect(res.detail).toContain('reserved Windows device name')
      }
    }
  )

  it('rejects NTFS alternate data streams with E_PLATFORM', async () => {
    const res = await guardFor('win32').resolve('main', 'report.txt:hidden', 'write')
    expect(res.ok).toBe(false)
    if (!res.ok) {
      expect(res.code).toBe('E_PLATFORM')
      expect(res.detail).toContain('ADS')
    }
  })

  it('still resolves ordinary paths (the rules only narrow reserved shapes)', async () => {
    const res = await guardFor('win32').resolve('main', 'lib.ts', 'read')
    expect(res.ok).toBe(true)
  })
})

describe('M28 — the platform mapping is exact, not a catch-all', () => {
  it('darwin maps to the macOS rules: reserved names are legal there', async () => {
    const res = await guardFor('darwin').resolve('main', 'con.ts', 'write')
    expect(res.ok).toBe(true)
  })

  it('linux keeps reserved names legal too (they are only reserved on Windows)', async () => {
    const res = await guardFor('linux').resolve('main', 'con.ts', 'write')
    expect(res.ok).toBe(true)
  })
})
