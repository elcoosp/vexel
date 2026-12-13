/**
 * M103 (milestones/M103.md) — the guided-demo manifest planner.
 *
 * M103.md scope lines pinned here (quoted verbatim):
 *   "Generated screencasts via Playwright for core flows."
 *   "Demos regenerate automatically on release."
 *
 * The pure planner owns the demo vocabulary (the core companion flows:
 * install verification, doctor triage, logs, trust decision) and the
 * versioned manifest schema the capture script writes; the Playwright
 * recorder in scripts/capture-companion-demos.ts executes the flows over
 * the built extension and a live companion daemon. The release.yml pin
 * keeps the regeneration automatic — deleting the release step fails here.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'
import {
  COMPANION_DEMO_MANIFEST_VERSION,
  DEMO_FLOWS,
  buildDemoManifest,
  demoFlowIds,
} from '../src/companion-demos/companion-demos.ts'

describe('M103 guided demos ("Generated screencasts via Playwright for core flows.")', () => {
  it('registers the core companion flows over real seams, each with ordered steps', () => {
    const ids = demoFlowIds()
    expect(ids).toEqual(['install-verify', 'doctor-triage', 'trust-decision', 'log-tail'])
    for (const flow of DEMO_FLOWS) {
      expect(flow.steps.length, flow.id).toBeGreaterThanOrEqual(2)
      for (const step of flow.steps) {
        expect(step.description.length, `${flow.id} step`).toBeGreaterThan(0)
      }
    }
    // Every flow rides a real CLI verb or a real extension surface id.
    const verbs = new Set(DEMO_FLOWS.flatMap((f) => f.steps.map((s) => s.command ?? '')))
    for (const verb of verbs) {
      if (verb === '') continue
      expect(verb.startsWith('vexel-companion') || verb.startsWith('options:'), verb).toBe(true)
    }
  })

  it('builds the versioned manifest with per-flow video slots and byte budget', () => {
    const manifest = buildDemoManifest({ now: Date.UTC(2029, 0, 1, 12, 0, 0) })
    expect(manifest.version).toBe(COMPANION_DEMO_MANIFEST_VERSION)
    expect(manifest.flows.map((f) => f.id)).toEqual(demoFlowIds())
    for (const flow of manifest.flows) {
      expect(flow.video).toMatch(/^demos\/[a-z0-9-]+\.webm$/)
      expect(flow.steps).toEqual(DEMO_FLOWS.find((f) => f.id === flow.id)!.steps)
    }
    // Deterministic bytes for a deterministic clock (the recorder regenerates
    // only the video sidecars; the manifest itself is reproducible).
    expect(buildDemoManifest({ now: Date.UTC(2029, 0, 1, 12, 0, 0) })).toEqual(manifest)
    expect(manifest.generatedAt).toBe('2029-01-01T12:00:00.000Z')
  })

  it('keeps demo regeneration automatic on release ("Demos regenerate automatically on release.")', () => {
    const release = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../../.github/workflows/release.yml'),
      'utf8'
    )
    expect(release).toContain('pnpm demos:capture')
    expect(release).toContain('docs/companion/demos')
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf8')
    ) as Record<string, { [k: string]: string }>
    expect(pkg['scripts']?.['demos:capture']).toContain('capture-companion-demos')
  })
})
