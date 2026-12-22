/**
 * M194 (milestones/M194.md) — the tutorial-video manifest planner.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Playwright-recorded videos regenerated per release."
 *
 * The pure planner owns the video vocabulary (one video per registered
 * tutorial, steps matching the registry) and the versioned manifest
 * schema (vexel.tutorial-videos/v1); scripts/capture-tutorials.ts
 * executes the tutorials with Playwright (recordVideo) over the built
 * extension loaded against the M8 recorded fixture and writes
 * docs/tutorials/manifest.json plus the per-tutorial videos.
 * `.github/workflows/release.yml` re-runs the capture on every tag so
 * the videos regenerate automatically on release (pinned by
 * packages/testkit/test/tutorial-videos.test.ts).
 */
import { TUTORIALS, type Tutorial } from '../../extension/src/features/tutorial-steps.ts'

export const TUTORIAL_VIDEO_MANIFEST_VERSION = 'vexel.tutorial-videos/v1' as const

/** Per-video size ceiling (MB) the recorder enforces on the artifacts. */
export const TUTORIAL_VIDEO_BUDGET_MB = 8

/** Per-video duration ceiling (s) — a tutorial walkthrough stays short. */
export const TUTORIAL_VIDEO_MAX_DURATION_S = 90

export interface TutorialVideoPlan {
  /** The registry tutorial id. */
  id: string
  /** The registry title msgid (the recorder overlays localized titles). */
  title: string
  /** The recorded step count (matches the registry tutorial). */
  stepCount: number
  /** The committed artifact path, relative to docs/tutorials/. */
  video: string
  /** The recorder's duration ceiling for this walkthrough (seconds). */
  maxDurationS: number
}

export interface TutorialVideoManifest {
  version: typeof TUTORIAL_VIDEO_MANIFEST_VERSION
  /** ISO stamp for a deterministic clock (byte-reproducible manifest). */
  generatedAt: string
  videos: readonly TutorialVideoPlan[]
}

function planFor(tutorial: Tutorial): TutorialVideoPlan {
  return {
    id: tutorial.id,
    title: tutorial.titleKey,
    stepCount: tutorial.steps.length,
    video: 'videos/' + tutorial.id + '.webm',
    maxDurationS: TUTORIAL_VIDEO_MAX_DURATION_S,
  }
}

/** Build the manifest for a deterministic clock (the recorder regenerates only the videos). */
export function buildTutorialVideoManifest(options: { now: number }): TutorialVideoManifest {
  return {
    version: TUTORIAL_VIDEO_MANIFEST_VERSION,
    generatedAt: new Date(options.now).toISOString(),
    videos: TUTORIALS.map(planFor),
  }
}

export function tutorialVideoIds(): string[] {
  return TUTORIALS.map((tutorial) => tutorial.id)
}

export type TutorialVideoVerdict = { ok: boolean; problems: string[] }

/**
 * Fail-closed manifest validation in both drift directions: a manifest
 * that lost a tutorial, drifted from the registry step counts, carries a
 * wrong version or an out-of-budget path refuses.
 */
export function validateTutorialVideoManifest(manifest: unknown): TutorialVideoVerdict {
  const problems: string[] = []
  if (manifest === null || typeof manifest !== 'object') {
    return { ok: false, problems: ['manifest is not an object'] }
  }
  const candidate = manifest as { version?: unknown; videos?: unknown }
  if (candidate.version !== TUTORIAL_VIDEO_MANIFEST_VERSION) {
    problems.push('manifest version must be ' + TUTORIAL_VIDEO_MANIFEST_VERSION)
  }
  if (!Array.isArray(candidate.videos)) {
    problems.push('manifest videos must be an array')
    return { ok: problems.length === 0, problems }
  }
  const byId = new Map<string, TutorialVideoPlan>()
  for (const entry of candidate.videos) {
    if (entry === null || typeof entry !== 'object') {
      problems.push('manifest video entry is not an object')
      continue
    }
    const plan = entry as Partial<TutorialVideoPlan>
    if (typeof plan.id !== 'string') {
      problems.push('manifest video entry lacks an id')
      continue
    }
    byId.set(plan.id, plan as TutorialVideoPlan)
    const tutorial = TUTORIALS.find((candidate2) => candidate2.id === plan.id)
    if (tutorial === undefined) {
      problems.push('unknown tutorial video: ' + plan.id)
      continue
    }
    if (plan.stepCount !== tutorial.steps.length) {
      problems.push(
        'video ' +
          plan.id +
          ': step count ' +
          String(plan.stepCount) +
          ' drifted from the registry (' +
          String(tutorial.steps.length) +
          ')'
      )
    }
    if (typeof plan.video !== 'string' || !/^videos\/[a-z0-9-]+\.webm$/.test(plan.video)) {
      problems.push('video ' + plan.id + ': artifact path outside videos/<id>.webm')
    }
    if (
      typeof plan.maxDurationS !== 'number' ||
      plan.maxDurationS <= 0 ||
      plan.maxDurationS > 120
    ) {
      problems.push('video ' + plan.id + ': duration ceiling outside the 1-120 s band')
    }
  }
  for (const tutorial of TUTORIALS) {
    if (!byId.has(tutorial.id)) {
      problems.push('no video plan for ' + tutorial.id)
    }
  }
  return { ok: problems.length === 0, problems }
}
