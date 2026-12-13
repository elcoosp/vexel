/**
 * M104 (milestones/M104.md) — the bridge deprecation timeline.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Deprecation timeline and runtime warnings for the bridge."
 *
 * The legacy loopback HTTP bridge (M0.1-era, upgraded through M14/M15)
 * hands its role to the Native-Messaging companion (M65–M67). v2.0.0
 * announces the retirement — "legacy bridge deprecated" — and the M104
 * mitigation "keep legacy path for two minors and provide revert
 * instructions" fixes the sunset at v2.2.0: the transport keeps serving
 * until then, every response carries the timeline headers
 * (Deprecation + Sunset + Link), and the startup log warns the operator.
 * Nothing is removed by this milestone.
 *
 * The M196 deprecation registry (packages/testkit/src/maintenance/lts.ts)
 * flips `dep-legacy-http-bridge` from `scheduled` to `deprecated` with the
 * same facts; docs/maintenance.md publishes the row.
 */

/** The announcement, citation and sunset facts — one source for code and docs. */
export const BRIDGE_DEPRECATION = {
  /** The release that announces the deprecation (M104, v2.0.0). */
  announcedIn: 'v2.0.0',
  /** The last release the transport serves ("keep legacy path for two minors"). */
  sunsetIn: 'v2.2.0',
  /** The RFC-3339 date the sunset takes effect (two minors after v2.0.0). */
  sunsetDate: '2029-04-01',
  /** The plan citation the registry and docs carry. */
  citation: 'M104',
  /** The migration path the runtime warnings point at. */
  migration: 'docs/companion/bridge-migration.md',
  /** What replaces the transport. */
  replacedBy: 'the companion Native Messaging transport (packages/protocol/src/companion.ts seam)',
} as const

/**
 * The response headers every bridge answer carries from v2.0.0 on:
 * `Deprecation: v2.0.0` (the announcing release), `Sunset: <date>` and a
 * `Link` to the migration doc.
 */
export function deprecationHeaders(): Record<string, string> {
  return {
    Deprecation: BRIDGE_DEPRECATION.announcedIn,
    Sunset: BRIDGE_DEPRECATION.sunsetDate,
    Link: '<' + BRIDGE_DEPRECATION.migration + '>; rel="deprecation"',
  }
}

/** The startup warning line — the "runtime warning" for the operator. */
export function deprecationWarningLine(): string {
  return (
    '[Vexel Bridge] DEPRECATED since ' +
    BRIDGE_DEPRECATION.announcedIn +
    ' (ROADMAP ' +
    BRIDGE_DEPRECATION.citation +
    '): the legacy HTTP bridge serves until ' +
    BRIDGE_DEPRECATION.sunsetDate +
    ' (' +
    BRIDGE_DEPRECATION.sunsetIn +
    '); migrate to the companion — ' +
    BRIDGE_DEPRECATION.migration
  )
}
