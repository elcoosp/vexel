/**
 * companion/tails — the M80 tail file reader: rotation-safe, backpressured
 * reads of workspace log files for the `logs.tail` / `logs.attach`
 * services.
 *
 * M80 (milestones/M80.md): "Tail service with rotation handling and
 * backpressure" — the reader is the only `node:fs` half; everything
 * downstream (filters, redaction, the snapshot compose) is the pure core
 * engine (core/log-tails.ts, ADR 0071).
 *
 * Invariants:
 * - Complete lines only: a chunk whose last line lacks its newline is a
 *   still-growing tail — the partial line is carried over (the cursor
 *   rewinds to its start) so a line is never emitted torn and never lost.
 * - Rotation: a file that shrank under the cursor (truncated/rewritten or
 *   rotated) is re-read from the START with `rotated: true` — no line
 *   written after the rotation is skipped (the core `planTailRead`
 *   decision; the companion just executes it).
 * - Backpressure: one bounded read per call (`maxBytes` ≤ 4 MiB), the
 *   KEPT window is the newest lines (`maxLines`), and an overflowing
 *   window reports `truncated` honestly instead of hiding the cut.
 */
import fs from 'node:fs/promises'
import { parseTailLine, planTailRead, type TailRecord } from '@vexel/core'

/** Hard read cap per call (the backpressure ceiling — 4 MiB). */
export const TAIL_MAX_READ_BYTES = 4 * 1024 * 1024
/** Hard window cap per call (lines). */
export const TAIL_MAX_LINES = 5000

const DEFAULT_MAX_BYTES = 256 * 1024
const DEFAULT_MAX_LINES = 200

export interface TailFileRead {
  /** The kept records (window-relative 1-based `line` numbers). */
  readonly records: readonly TailRecord[]
  /** The byte offset the NEXT read must pass as its cursor. */
  readonly cursor: number
  /** The file size this read observed. */
  readonly size: number
  /** True when the file shrank under the cursor (rotated/truncated). */
  readonly rotated: boolean
  /** True when a still-growing partial last line was carried over. */
  readonly healedPartial: boolean
  /** True when complete lines existed beyond the maxLines window. */
  readonly truncated: boolean
}

/**
 * Read the next tail window of `absPath` from `cursorOffset` (0 = the
 * whole file). The returned cursor is where the next read continues; the
 * records are parsed with the core M80 parser (levels + timestamps).
 */
export async function readTailWindow(
  absPath: string,
  cursorOffset: number,
  opts?: { maxBytes?: number; maxLines?: number }
): Promise<TailFileRead> {
  const stat = await fs.stat(absPath)
  const maxBytes = Math.min(
    Math.max(1, Math.floor(opts?.maxBytes ?? DEFAULT_MAX_BYTES)),
    TAIL_MAX_READ_BYTES
  )
  const maxLines = Math.min(
    Math.max(1, Math.floor(opts?.maxLines ?? DEFAULT_MAX_LINES)),
    TAIL_MAX_LINES
  )
  const plan = planTailRead(cursorOffset, stat.size, maxBytes)
  if (plan.end <= plan.start) {
    return {
      records: [],
      cursor: plan.end,
      size: stat.size,
      rotated: plan.rotated,
      healedPartial: false,
      truncated: false,
    }
  }
  const fh = await fs.open(absPath, 'r')
  let text: string
  let cursor: number
  let healed = false
  try {
    const length = plan.end - plan.start
    const buf = Buffer.allocUnsafe(length)
    await fh.read(buf, 0, length, plan.start)
    text = buf.toString('utf8')
    if (!text.endsWith('\n') && plan.end === stat.size) {
      // Still-growing tail: only complete lines cross the wire; the
      // partial one is carried over by rewinding the cursor to its start.
      const cut = text.lastIndexOf('\n')
      if (cut >= 0) {
        text = text.slice(0, cut + 1)
      } else {
        text = ''
      }
      healed = true
    }
    cursor = plan.start + Buffer.byteLength(text, 'utf8')
  } finally {
    await fh.close()
  }
  const all = text.split('\n')
  if (all.length > 0 && all[all.length - 1] === '') all.pop()
  const startIdx = Math.max(0, all.length - maxLines)
  const kept = all.slice(startIdx)
  const records = kept.map((line, i) => parseTailLine(line, i + 1))
  const emptyChunk = kept.length === 1 && kept[0] === ''
  return {
    records: emptyChunk ? [] : records,
    cursor,
    size: stat.size,
    rotated: plan.rotated,
    healedPartial: healed,
    truncated: startIdx > 0 || plan.end - plan.start === maxBytes,
  }
}
