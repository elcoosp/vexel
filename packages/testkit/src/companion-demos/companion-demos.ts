/**
 * M103 (milestones/M103.md) — the guided-demo manifest planner.
 *
 * Scope lines pinned here (quoted verbatim):
 *   "Generated screencasts via Playwright for core flows."
 *   "Demos regenerate automatically on release."
 *
 * The pure planner owns the demo vocabulary and the versioned manifest
 * schema; scripts/capture-companion-demos.ts executes the flows with
 * Playwright over the built extension and a live companion daemon and
 * writes docs/companion/demos/manifest.json plus the per-flow videos.
 * `.github/workflows/release.yml` re-runs the capture on every tag so the
 * demos regenerate automatically on release (pinned by
 * packages/testkit/test/companion-demos.test.ts).
 */

export const COMPANION_DEMO_MANIFEST_VERSION = 'vexel.companion-demos/v1' as const

export interface DemoStep {
  /** What the demo shows at this step. */
  description: string
  /**
   * The surface the step drives: a `vexel-companion` CLI verb, or an
   * options-page surface id (`options:<section>`).
   */
  command?: string
}

export interface DemoFlow {
  id: 'install-verify' | 'doctor-triage' | 'trust-decision' | 'log-tail'
  title: string
  steps: readonly DemoStep[]
}

/** The core companion flows, in capture order. */
export const DEMO_FLOWS: readonly DemoFlow[] = [
  {
    id: 'install-verify',
    title: 'Install and verify the native host',
    steps: [
      {
        description: 'register the native host for every installed browser',
        command: 'vexel-companion install',
      },
      {
        description: 'confirm every registration row answers ok',
        command: 'vexel-companion registration-status',
      },
      { description: 'show the generated per-OS verification sheet', command: 'options:doctor' },
    ],
  },
  {
    id: 'doctor-triage',
    title: 'Doctor triage with doc-linked findings',
    steps: [
      {
        description: 'run the 12-check doctor over the live daemon',
        command: 'vexel-companion doctor',
      },
      {
        description: 'open the troubleshooting tree a failure links to',
        command: 'options:doctor',
      },
      {
        description: 're-run the doctor and watch the finding clear',
        command: 'vexel-companion doctor',
      },
    ],
  },
  {
    id: 'trust-decision',
    title: 'Trust a workspace and grant a capability',
    steps: [
      {
        description: 'list the registered workspaces with their trust state',
        command: 'vexel-companion workspaces',
      },
      {
        description: 'record the workspace trust decision in the options surface',
        command: 'options:doctor',
      },
      {
        description: 'show the granted capability in the policy ledger',
        command: 'vexel-companion permissions',
      },
    ],
  },
  {
    id: 'log-tail',
    title: 'Tail the crash journal with filters',
    steps: [
      {
        description: 'tail the sanitized crash journal',
        command: 'vexel-companion logs --lines 50',
      },
      {
        description: 'filter the tail by kind',
        command: 'vexel-companion logs --lines 50 --kind daemon',
      },
    ],
  },
]

export function demoFlowIds(): DemoFlow['id'][] {
  return DEMO_FLOWS.map((flow) => flow.id)
}

export interface DemoManifestFlow {
  id: DemoFlow['id']
  title: string
  steps: readonly DemoStep[]
  /** The video sidecar the recorder writes (relative to docs/companion/). */
  video: string
}

export interface DemoManifest {
  version: typeof COMPANION_DEMO_MANIFEST_VERSION
  generatedAt: string
  recorder: 'scripts/capture-companion-demos.ts'
  flows: DemoManifestFlow[]
}

/** The deterministic manifest for a deterministic clock. */
export function buildDemoManifest(opts: { now: number }): DemoManifest {
  return {
    version: COMPANION_DEMO_MANIFEST_VERSION,
    generatedAt: new Date(opts.now).toISOString(),
    recorder: 'scripts/capture-companion-demos.ts',
    flows: DEMO_FLOWS.map((flow) => ({
      id: flow.id,
      title: flow.title,
      steps: flow.steps,
      video: 'demos/' + flow.id + '.webm',
    })),
  }
}
