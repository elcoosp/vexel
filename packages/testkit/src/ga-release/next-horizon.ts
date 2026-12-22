/**
 * M200 (milestones/M200.md) — the next-horizon RFC backlog:
 *
 *   "Next-horizon RFC backlog and priorities."
 *   Acceptance criterion: "Next-horizon RFCs opened."
 *
 * Opened means exactly what it means for a human proposal: each backlog
 * RFC is a committed markdown record that parses through the REAL M192
 * engine (parseRfcFrontmatter → rfcRecordFromDoc) and validates OK
 * against the published rules (the `rfc-NNNN` id shape, the title/authors
 * shape, the draft history) — the same code path RFC-0001 took, never a
 * parallel one. Each record carries a Priority section (P1–P3) seeded by
 * the retrospective's open rows, so the backlog is ranked, not just
 * listed. The drafts are proposals, not commitments: they stay in
 * `draft` until a shepherd walks them through the review floors.
 *
 * The three directions are the plan's honest continuations — the threads
 * the 2027–2030 plan deliberately left open (richer companion tool
 * composition under human gates, multi-device library sync without a
 * cloud, curated local model packs with eval gates).
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import {
  rfcRecordFromDoc,
  renderRfcStatusBoard,
  validateRfc,
  type RfcRecord,
  type RfcVerdict,
} from '../governance/rfc.ts'

/** The committed backlog records, in priority order. */
export const NEXT_HORIZON_RFC_PATHS = [
  'docs/governance/rfc/rfc-0002-companion-tool-composition.md',
  'docs/governance/rfc/rfc-0003-multi-device-library-sync.md',
  'docs/governance/rfc/rfc-0004-local-model-packs.md',
] as const

export interface OpenedRfc {
  readonly path: string
  readonly record: RfcRecord
  readonly verdict: RfcVerdict
}

export interface NextHorizonReport {
  readonly opened: readonly OpenedRfc[]
  readonly board: string
  /** Every record validates OK and carries a priority line. */
  readonly ok: boolean
}

/** The P1–P3 priority line each backlog record must carry. */
const PRIORITY_RULE = /## Priority\n\n- \*\*P([123])\*\* — (.+)/

/** Open the backlog: parse + validate every committed record. */
export function openNextHorizonRfcs(root: string): NextHorizonReport {
  const opened: OpenedRfc[] = []
  let ok = true
  for (const rel of NEXT_HORIZON_RFC_PATHS) {
    const file = path.join(root, rel)
    if (!readExists(file)) {
      ok = false
      continue
    }
    const body = readFileSync(file, 'utf8')
    const record = rfcRecordFromDoc(body)
    const verdict = validateRfc(record)
    if (!verdict.ok || !PRIORITY_RULE.test(body)) ok = false
    opened.push({ path: rel, record, verdict })
  }
  return { opened, board: renderRfcStatusBoard(opened.map((o) => o.record)), ok }
}

function readExists(file: string): boolean {
  try {
    return readFileSync(file, 'utf8').length > 0
  } catch {
    return false
  }
}
