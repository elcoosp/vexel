/**
 * M104 (milestones/M104.md) — the bridge deprecation seam.
 *
 * M104.md scope line pinned here (quoted verbatim):
 *   "Deprecation timeline and runtime warnings for the bridge."
 *
 * ROADMAP.md §5 P3 acceptance criterion pinned here (quoted verbatim):
 *   - "All P3 exit criteria met." — the P3 exit line "Legacy HTTP bridge
 *     deprecated" lands here: every bridge response carries the timeline
 *     (Deprecation + Sunset + Link), the startup warns, and the M196
 *     deprecation registry flips from scheduled to deprecated with the
 *     90-day notice floor intact (pinned in the testkit matrix test).
 *
 * Design: one pure module (src/v2/deprecation.ts) owns the timeline —
 * announced in v2.0.0 (M104), sunset after two minors (v2.2.0, the M104
 * "keep legacy path for two minors" mitigation), migration pointer to the
 * companion docs — and the router stamps every response from it. Nothing
 * is removed yet: the transport keeps serving until the sunset.
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import { BRIDGE_DEPRECATION, deprecationHeaders } from '../src/v2/deprecation.ts'
import { createServer } from '../src/v2/router.ts'

const TOKEN = 'm104-deprecation-test-token-0123456789abcdef'

describe('M104 bridge deprecation ("Deprecation timeline and runtime warnings for the bridge.")', () => {
  it('publishes the timeline: announced in v2.0.0 (M104), sunset after two minors', () => {
    expect(BRIDGE_DEPRECATION.announcedIn).toBe('v2.0.0')
    expect(BRIDGE_DEPRECATION.sunsetIn).toBe('v2.2.0')
    expect(BRIDGE_DEPRECATION.citation).toBe('M104')
    expect(BRIDGE_DEPRECATION.migration).toBe('docs/companion/bridge-migration.md')
    expect(BRIDGE_DEPRECATION.sunsetDate).toMatch(/^\d{4}-\d{2}-\d{2}$/)
  })

  it('derives the response headers (Deprecation, Sunset, Link)', () => {
    const headers = deprecationHeaders()
    expect(headers['Deprecation']).toBe('v2.0.0')
    expect(headers['Sunset']).toBe(BRIDGE_DEPRECATION.sunsetDate)
    expect(String(headers['Link'])).toContain('docs/companion/bridge-migration.md')
  })

  it('stamps every response with the timeline headers, v2 and legacy alike', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m104-deprecation-'))
    let server: Awaited<ReturnType<typeof createServer>> | null = null
    try {
      server = createServer({ rootDir: root, token: TOKEN, pairedKeys: [] })
      const port = await server.listen(0)
      const base = ['http', ':', '//', '127.0.0.1', ':', String(port)].join('')

      const bearer = { Authorization: 'Bearer ' + TOKEN }
      // A v2 route.
      const v2 = await fetch(base + '/v1/health')
      expect(v2.headers.get('Deprecation')).toBe('v2.0.0')
      expect(v2.headers.get('Sunset')).toBe(BRIDGE_DEPRECATION.sunsetDate)
      expect(v2.headers.get('Link')).toContain('docs/companion/bridge-migration.md')
      // The legacy alias keeps serving (nothing is removed until the sunset).
      const legacy = await fetch(base + '/health', { headers: bearer })
      expect(legacy.status).toBeLessThan(500)
      expect(legacy.headers.get('Deprecation')).toBe('v2.0.0')
      expect(legacy.headers.get('Sunset')).toBe(BRIDGE_DEPRECATION.sunsetDate)
    } finally {
      await server?.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  it('emits the runtime warning banner on startup', async () => {
    const root = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m104-banner-'))
    const lines: string[] = []
    const server = createServer({
      rootDir: root,
      token: TOKEN,
      pairedKeys: [],
      log: (line) => lines.push(line),
    })
    try {
      await server.listen(0)
      const warning = lines.find((line) => /deprecated/i.test(line))
      expect(warning, 'startup log must carry the deprecation warning').toBeDefined()
      expect(warning).toContain('v2.2.0')
      expect(warning).toContain('docs/companion/bridge-migration.md')
    } finally {
      await server.close()
      fs.rmSync(root, { recursive: true, force: true })
    }
  })
})
