/**
 * M194 (milestones/M194.md) — the tutorial video pipeline.
 *
 * M194.md scope lines pinned here (quoted verbatim):
 *   "Playwright-recorded videos regenerated per release."
 *   "Cookbook recipes tested in CI." (the M194 workflow recipes ride the
 *   M175 cookbook registry — recipes.test.ts executes them; this suite
 *   pins the video half)
 *
 * M194.md acceptance criterion pinned here:
 *   - "Videos auto-update." (the release workflow re-runs the capture on
 *     every tag — deleting the release step fails here)
 *
 * The pure planner owns the versioned manifest schema
 * (vexel.tutorial-videos/v1); scripts/capture-tutorials.ts executes the
 * tutorials with Playwright (recordVideo) over the built extension and
 * writes docs/tutorials/manifest.json plus the per-tutorial videos.
 */
import fs from 'node:fs'
import path from 'node:path'
import { describe, expect, it } from 'vitest'

import {
  TUTORIAL_VIDEO_MANIFEST_VERSION,
  TUTORIAL_VIDEO_BUDGET_MB,
  buildTutorialVideoManifest,
  tutorialVideoIds,
  validateTutorialVideoManifest,
} from '../src/tutorial-videos.ts'
import { TUTORIALS } from '../../extension/src/features/tutorial-steps.ts'

describe('M194 tutorial videos ("Playwright-recorded videos regenerated per release.")', () => {
  it('plans one video per registered tutorial, steps matching the registry', () => {
    expect(tutorialVideoIds()).toEqual(['context-first-prompt', 'run-a-workflow'])
    const manifest = buildTutorialVideoManifest({ now: Date.UTC(2029, 0, 1, 12, 0, 0) })
    expect(manifest.version).toBe(TUTORIAL_VIDEO_MANIFEST_VERSION)
    for (const entry of manifest.videos) {
      const tutorial = TUTORIALS.find((entry2) => entry2.id === entry.id)!
      expect(entry.title).toBe(tutorial.titleKey)
      expect(entry.stepCount).toBe(tutorial.steps.length)
      expect(entry.video).toMatch(/^videos\/[a-z0-9-]+\.webm$/)
    }
    expect(buildTutorialVideoManifest({ now: Date.UTC(2029, 0, 1, 12, 0, 0) })).toEqual(manifest)
  })

  it('validates the manifest fail-closed in both drift directions', () => {
    const manifest = buildTutorialVideoManifest({ now: 0 })
    expect(validateTutorialVideoManifest(manifest).ok).toBe(true)
    const drifted = { ...manifest, videos: manifest.videos.slice(0, 1) }
    const verdict = validateTutorialVideoManifest(drifted)
    expect(verdict.ok).toBe(false)
    expect(verdict.problems[0]).toMatch(/run-a-workflow/)
    const badVersion = { ...manifest, version: 'vexel.tutorial-videos/v2' }
    expect(validateTutorialVideoManifest(badVersion).problems[0]).toMatch(/version/)
  })

  it('keeps video regeneration automatic on release ("Videos auto-update.")', () => {
    const release = fs.readFileSync(
      path.resolve(import.meta.dirname, '../../../.github/workflows/release.yml'),
      'utf8'
    )
    expect(release).toContain('pnpm tutorials:videos')
    expect(release).toContain('docs/tutorials')
    const pkg = JSON.parse(
      fs.readFileSync(path.resolve(import.meta.dirname, '../../../package.json'), 'utf8')
    ) as Record<string, { [k: string]: string }>
    expect(pkg['scripts']?.['tutorials:videos']).toContain('capture-tutorials')
  })

  it('the video budget keeps the committed artifacts bounded', () => {
    expect(TUTORIAL_VIDEO_BUDGET_MB).toBeGreaterThanOrEqual(2)
    const manifest = buildTutorialVideoManifest({ now: 0 })
    for (const entry of manifest.videos) {
      expect(entry.maxDurationS).toBeGreaterThan(0)
      expect(entry.maxDurationS).toBeLessThanOrEqual(120)
    }
  })
})
