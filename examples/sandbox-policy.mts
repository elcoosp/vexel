/**
 * M77 example — the sandbox decision table: profiles, backend selection
 * per platform, the honest unsandboxed degradation with the consent gate,
 * and the prlimit/bwrap/seatbelt argv builders. Run: `node examples/sandbox-policy.mts`
 */
import {
  planSandbox,
  landlockAvailable,
  SANDBOX_DEFAULT_LIMITS,
  type SandboxProbe,
} from '../packages/core/src/index.ts'

const PROBES: Array<[string, SandboxProbe]> = [
  [
    'linux (bwrap available)',
    { platform: 'linux', kernelRelease: '6.6.0', bwrap: true, sandboxExec: false, prlimit: true },
  ],
  [
    'linux (no backend, 5.10 kernel)',
    {
      platform: 'linux',
      kernelRelease: '5.10.134',
      bwrap: false,
      sandboxExec: false,
      prlimit: true,
    },
  ],
  [
    'macOS (sandbox-exec)',
    {
      platform: 'darwin',
      kernelRelease: '24.0.0',
      bwrap: false,
      sandboxExec: true,
      prlimit: false,
    },
  ],
  [
    'Windows (no backend)',
    {
      platform: 'win32',
      kernelRelease: '10.0.19045',
      bwrap: false,
      sandboxExec: false,
      prlimit: false,
    },
  ],
]

for (const [label, probe] of PROBES) {
  for (const consent of [false, true]) {
    const d = planSandbox({ profile: 'no-network', probe, consent })
    console.log(
      label,
      '| consent=' + consent,
      '→',
      d.mode,
      '| consent required:',
      d.requiresConsent,
      '|',
      d.warnings[0] ?? 'no warnings'
    )
  }
}
console.log(
  'Landlock on 5.10.134:',
  landlockAvailable('5.10.134'),
  '— on 6.6.0:',
  landlockAvailable('6.6.0')
)
console.log('default rlimits:', SANDBOX_DEFAULT_LIMITS)
