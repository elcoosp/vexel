/**
 * M73 — the companion log viewer engine: the sanitized crash journal plus
 * the filtered/redacted tail for `vexel-companion logs`. Filtering is
 * substring/kind over JSONL records; redaction rides the core M18 scanner
 * so a message that smuggled a secret never prints.
 */
import { redactSecrets } from '@vexel/core'

export interface JournalRecord {
  ts: string
  kind: string
  message: string
  stack?: string
}

export interface LogTailOptions {
  /** Maximum records (default 200). */
  limit?: number
  /** Substring filter (message + kind, case-insensitive). */
  filter?: string
  /** Exact kind filter. */
  kind?: string
  /** Redact secret candidates (default true). */
  redact?: boolean
}

export function parseJournalLine(line: string): JournalRecord | null {
  try {
    const v = JSON.parse(line) as Record<string, unknown>
    if (typeof v.ts !== 'string' || typeof v.kind !== 'string' || typeof v.message !== 'string') {
      return null
    }
    return {
      ts: v.ts,
      kind: v.kind,
      message: v.message,
      ...(typeof v.stack === 'string' ? { stack: v.stack } : {}),
    }
  } catch {
    return null // a torn tail line never fails the viewer
  }
}

export function tailJournal(content: string, opts: LogTailOptions = {}): JournalRecord[] {
  const limit = Math.max(1, Math.min(10_000, Math.floor(opts.limit ?? 200)))
  const needle = opts.filter?.toLowerCase() ?? null
  const out: JournalRecord[] = []
  for (const line of content.split('\n')) {
    if (!line.trim()) continue
    const rec = parseJournalLine(line)
    if (!rec) continue
    if (opts.kind && rec.kind !== opts.kind) continue
    if (
      needle &&
      !(rec.message.toLowerCase().includes(needle) || rec.kind.toLowerCase().includes(needle))
    ) {
      continue
    }
    out.push(rec)
  }
  const tail = out.slice(-limit)
  if (opts.redact === false) return tail
  return tail.map((r) => ({
    ...r,
    message: redactSecrets(r.message).content,
    ...(r.stack ? { stack: redactSecrets(r.stack).content } : {}),
  }))
}
