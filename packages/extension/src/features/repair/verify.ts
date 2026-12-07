/**
 * M51 (milestones/M51.md) — the validity oracle.
 *
 *   Scope task 2: "Validity oracle: parse success, balanced delimiters,
 *   formatter idempotence; flag disagreement."
 *   Scope task 5: "Badge on pill (`verified-syntax`) when parse passes."
 *
 * Two engines behind one seam:
 * - `heuristic` — pure, dependency-free: the same invariants the repair
 *   pipeline itself uses (delimiter closure over the M50 classifiers +
 *   brace balance). Available everywhere (tests, no-bridge pages, the
 *   corpus runner); it is a PROXY for parse success, never claimed to be a
 *   real parser.
 * - `bridge` — parser-backed validity over the companion: POST
 *   /v1/repair/verify runs a real tree-sitter parse (the M44 grammar
 *   loader, 16 bundled grammars) and reports syntax errors with
 *   positions; when the language has no bundled grammar the bridge
 *   abstains and the oracle falls back to the heuristic engine. The
 *   formatter-idempotence check rides the same route (opt-in `check`
 *   list) for the corpus report.
 *
 * A verdict records WHICH check disagreed (`reasons`), so the badge, the
 * debug bundle and the corpus report can distinguish an unclosed
 * delimiter from a brace imbalance.
 */
import { rpc } from '@vexel/protocol'
import { countBraces, hasUnclosedCodeDelimiter, type BridgeFormatDiagnostic } from './pure.ts'

export type VerifyEngine = 'bridge' | 'heuristic'

export type VerifyReason = 'empty' | 'delimiter' | 'balance'

export interface VerifySyntaxError {
  line?: number
  column?: number
  message: string
}

export interface RepairVerification {
  /** Real or heuristic parse success (false when the engine abstains). */
  parseOk: boolean
  /** Brace balance over the code (the B4 metric). */
  balanced: boolean
  /** Formatter idempotence (bridge route, opt-in; true when not checked). */
  idempotent: boolean
  /** Which engine produced the verdict. */
  engine: VerifyEngine
  /** The pill badge: parseOk && balanced (zero false positives required). */
  verified: boolean
  /** The checks that refused — 'delimiter' | 'balance' | 'empty'. */
  reasons: VerifyReason[]
  /** Parser errors with positions (bridge engine; heuristic stays empty). */
  errors: VerifySyntaxError[]
}

export interface ValidityOracle {
  readonly id: 'heuristic' | 'bridge'
  verify(code: string, lang: string): Promise<RepairVerification>
}

/**
 * The pure verdict: delimiter closure + brace balance. Shared by the
 * heuristic oracle, the bridge fallback and the sync call sites.
 */
export function verifyRepairedCodeSync(code: string, _lang: string): RepairVerification {
  const reasons: VerifyReason[] = []
  if (!code.trim()) {
    return {
      parseOk: false,
      balanced: false,
      idempotent: true,
      engine: 'heuristic',
      verified: false,
      reasons: ['empty'],
      errors: [],
    }
  }
  const closed = !hasUnclosedCodeDelimiter(code)
  const { open, close } = countBraces(code)
  const balanced = open === close
  if (!closed) reasons.push('delimiter')
  if (!balanced) reasons.push('balance')
  return {
    parseOk: closed,
    balanced,
    idempotent: true,
    engine: 'heuristic',
    verified: closed && balanced,
    reasons,
    errors: [],
  }
}

/**
 * The heuristic oracle: pure, instant, available everywhere. Per the M51
 * risk note, dialect sensitivity is handled by the bridge engine's real
 * parsers; the heuristic verdict is the documented fallback.
 */
export function createHeuristicRepairOracle(): ValidityOracle {
  return {
    id: 'heuristic',
    verify: async (code, lang) => verifyRepairedCodeSync(code, lang),
  }
}

export interface BridgeOracleOptions {
  /** rpc timeout for the verify round-trip (default 3000 ms). */
  timeoutMs?: number
}

/**
 * The bridge oracle: parser-backed verdicts over the companion, falling
 * back to the heuristic engine when the bridge is unavailable, the route
 * times out, or the language has no bundled grammar (the bridge answers
 * `abstained` — a dialect the oracle must not judge).
 */
export function createBridgeRepairOracle(options?: BridgeOracleOptions): ValidityOracle {
  const timeoutMs = options?.timeoutMs ?? 3000
  return {
    id: 'bridge',
    verify: async (code, lang) => {
      try {
        const res = await rpc('repair.verify', { code, lang, check: ['parse'] }, { timeoutMs })
        if (!res.ok) return verifyRepairedCodeSync(code, lang)
        const payload = res.value
        if (payload.engine !== 'tree-sitter') return verifyRepairedCodeSync(code, lang)
        const errors: VerifySyntaxError[] = Array.isArray(payload.errors)
          ? payload.errors.map((e) => ({
              line: typeof e.line === 'number' ? e.line : undefined,
              column: typeof e.column === 'number' ? e.column : undefined,
              message: String(e.message ?? 'syntax error'),
            }))
          : []
        const reasons: VerifyReason[] = []
        if (!payload.parseOk) reasons.push('delimiter')
        if (!payload.balanced) reasons.push('balance')
        return {
          parseOk: Boolean(payload.parseOk),
          balanced: Boolean(payload.balanced),
          idempotent: payload.idempotent !== false,
          engine: 'bridge',
          verified: Boolean(payload.parseOk) && Boolean(payload.balanced),
          reasons,
          errors,
        }
      } catch {
        // The bridge is optional (offline pages, tests): the heuristic
        // verdict is the documented fallback — never an unverified badge.
        return verifyRepairedCodeSync(code, lang)
      }
    },
  }
}

/** Shape shared with the pill: the record field the badge reads. */
export interface RepairVerificationRecord {
  verification?: RepairVerification & { diagnostics?: BridgeFormatDiagnostic[] }
}
