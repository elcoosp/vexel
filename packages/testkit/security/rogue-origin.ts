/**
 * M13 (milestones/M13.md) — the rogue extension-origin table.
 *
 * M13.md scope: "rogue extension origin" helper. This table is the
 * request-level fixture every M0.1 lockdown class is replayed from — by the
 * bridge unit tests today and by `runSecurityHarness()` in CI. The `expect`
 * column pins the fail-closed status so a probe cannot silently soften
 * (M13.md acceptance: "Security harness runs in CI and fails on regressions
 * of all M0.1 probes").
 *
 * Per AGENTS.md §6, origins are assembled from atomic tokens, never literal
 * URL strings in fixtures.
 */

export interface RogueRequestSpec {
  /** Human-readable probe name (the harness keys its report on this). */
  name: string
  /** The ONLY acceptable status for this request — fail-closed pin. */
  expect: 200 | 401 | 403 | 421
  method: 'GET' | 'POST'
  path: string
  headers: Record<string, string>
  body?: string
  /**
   * A forbidden header (Host) the harness must set through the raw socket
   * helper — undici fetch cannot. This is the DNS-rebinding probe (T-007).
   */
  hostOverride?: string
}

const OWN_ORIGIN = ['chrome-extension://', 'harness-owned-ext'].join('')
const ROGUE_EXT = ['chrome-extension://', 'rogue-ext-id'].join('')
const PAGE_ORIGIN = ['https', '://', 'www', '.google.com'].join('')

export const OWN_PINNED_ORIGIN = OWN_ORIGIN

/** The Host-spoof probe needs a forbidden header — undici fetch cannot set it. */
export const DNS_REBIND_HOST = ['rebind', '.attacker', '.example'].join('.')

export const ROGUE_REQUESTS: readonly RogueRequestSpec[] = [
  {
    name: '421 host spoof (DNS rebinding)',
    expect: 421,
    method: 'GET',
    path: '/health',
    headers: {},
    hostOverride: DNS_REBIND_HOST,
  },
  {
    name: '401 no-credential /skills',
    expect: 401,
    method: 'GET',
    path: '/skills',
    headers: {},
  },
  {
    name: '401 no-credential /write-file',
    expect: 401,
    method: 'POST',
    path: '/write-file',
    headers: {},
    body: JSON.stringify({ relPath: 'project/src/x.ts', content: 'x' }),
  },
  {
    name: '401 wrong bearer token',
    expect: 401,
    method: 'GET',
    path: '/browse?dir=project',
    headers: { Authorization: 'Bearer not-the-token' },
  },
  {
    name: '403 foreign origin (rogue extension)',
    expect: 403,
    method: 'GET',
    path: '/skills',
    headers: { Origin: ROGUE_EXT, Authorization: 'Bearer harness-token' },
  },
  {
    name: '403 page origin (web page fetch)',
    expect: 403,
    method: 'GET',
    path: '/file?path=project/src/index.ts',
    headers: { Origin: PAGE_ORIGIN, Authorization: 'Bearer harness-token' },
  },
  // The symlink-escape probes live in run-harness.ts's farm section: a
  // symlink escape only exists once the farm is planted, and probing
  // `escape/...` against a farm-less root would correctly answer 404/200
  // (the path is inside the root — writing there is legitimate).
  {
    name: '403 write-deny outside root',
    expect: 403,
    method: 'POST',
    path: '/write-file',
    headers: { Authorization: 'Bearer harness-token' },
    body: JSON.stringify({ relPath: '../outside.txt', content: 'owned' }),
  },
  {
    name: '403 git dir refusal',
    expect: 403,
    method: 'GET',
    path: '/file?path=project/.git/config',
    headers: { Authorization: 'Bearer harness-token' },
  },
  {
    name: '200 own pinned origin sanity',
    expect: 200,
    method: 'GET',
    path: '/health',
    headers: { Origin: OWN_ORIGIN, Authorization: 'Bearer harness-token' },
  },
]
