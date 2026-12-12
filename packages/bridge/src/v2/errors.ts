/**
 * M14 (milestones/M14.md) — the v2 error taxonomy.
 *
 * "Middleware: ... error → stable codes (`E_DENIED`, `E_NOT_FOUND`,
 * `E_TOO_LARGE`, `E_INVALID`, `E_INTERNAL`) with correct HTTP statuses."
 *
 * The gate codes from the M0.1 lockdown keep their wire identity
 * (E_HOST 421, E_ORIGIN 403, E_AUTH 401 — the probe script, the M13
 * harness and the popup all assert them). Policy and path denials fold
 * into E_DENIED; malformed requests fold into E_INVALID. The legacy v1
 * adapters translate back via `legacyCode` so the M0 curl probe and the
 * M13 harness keep passing unchanged during the one-minor shim window.
 *
 * M70 adds `E_TRUST` (403): the workspace trust gate — "Untrusted
 * workspaces cannot run commands or write until trusted"
 * (milestones/M70.md) answers a specific code, never a generic E_DENIED,
 * so the client can render the trust prompt as the fix.
 *
 * M74 adds the capability-grant codes (milestones/M74.md): `E_GRANT` (403)
 * — "No capability executes without a matching grant" — the companion
 * policy gate answers the specific code so the client renders the grant
 * prompt as the fix, and `E_LOCKED` (423) — the managed-policy lock (the
 * M74 "Enterprise lock" placeholder) refuses new decisions.
 */
export type BridgeErrorCodeV2 =
  | 'E_AUTH'
  | 'E_ORIGIN'
  | 'E_HOST'
  | 'E_DENIED'
  | 'E_NOT_FOUND'
  | 'E_TOO_LARGE'
  | 'E_INVALID'
  | 'E_INTERNAL'
  | 'E_TRUST'
  | 'E_GRANT'
  | 'E_LOCKED'

const STATUS_BY_CODE: Record<BridgeErrorCodeV2, number> = {
  E_AUTH: 401,
  E_ORIGIN: 403,
  E_HOST: 421,
  E_DENIED: 403,
  E_NOT_FOUND: 404,
  E_TOO_LARGE: 413,
  E_INVALID: 400,
  E_INTERNAL: 500,
  E_TRUST: 403,
  E_GRANT: 403,
  E_LOCKED: 423,
}

/** A route failure with its v2 wire code, HTTP status and optional detail. */
export class BridgeError extends Error {
  readonly code: BridgeErrorCodeV2
  readonly status: number
  /** v1-compat wire code (E_PATH / E_POLICY / E_BAD_REQUEST) when set. */
  readonly legacyCode?: string

  constructor(code: BridgeErrorCodeV2, status?: number, message?: string, legacyCode?: string) {
    super(message)
    this.name = 'BridgeError'
    this.code = code
    this.status = status ?? STATUS_BY_CODE[code]
    this.legacyCode = legacyCode
  }
}

export function errorStatus(code: BridgeErrorCodeV2): number {
  return STATUS_BY_CODE[code]
}
