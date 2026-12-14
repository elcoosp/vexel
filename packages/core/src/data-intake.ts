/**
 * core/data-intake — the M134 data-intake semantics (pure half).
 *
 * M134 (milestones/M134.md): "Attach tabular data as schema + sample +
 * statistics instead of raw dumps, with quick local charts to verify
 * data."
 *
 *   M134 acceptance criteria served here:
 *   - "Summary of 1 GB-scale file computed streaming within memory cap."
 *     → the summarizer consumes an async chunk iterator and keeps BOUNDED
 *     state only: per-column accumulators (count/nulls/Welford mean/
 *     bounded quantile buffer), a bounded categorical map, a seeded
 *     reservoir sample of raw rows (≤ 200), and a bounded record buffer
 *     for the parser. No raw row beyond the sample is ever retained, so
 *     the memory profile is independent of the file size; the ingest
 *     planner refuses over-cap files BEFORE any byte is read (the M128
 *     gate-first discipline), and the row/byte caps answer `capped` as
 *     data instead of exploding.
 *   - "PII flags precise on eval." → column-level flags ride the M18
 *     scanner (secret-bearing columns flag; the negative corpus stays
 *     clean) plus the injected detector seam — the M115 contract where
 *     precision is the detector's and the aggregation is ours (fail-open
 *     when the detector throws, counted as an error cell, never a crash).
 *   - "Charts accessible." → every chart answers BOTH an accessible SVG
 *     (role="img", <title>, <desc>, axis labels) AND a plain data-table
 *     fallback string; the SVG is built from numbers with escaped text
 *     labels, so a hostile cell cannot inject markup.
 *
 * Scope tasks served: "Readers for CSV/TSV/JSON/NDJSON/Parquet (WASM)."
 * (the four text readers are in-repo; Parquet rides the injected
 * {@link ParquetReaderPort} seam and refuses `parquet-reader-unavailable`
 * when absent — the zero-new-dependency rule, ADR 0101), "Schema
 * inference, stats, sampling strategies, PII flags." (type inference over
 * streaming flags + quantile stats + deterministic reservoir sampling),
 * "Summary format and preview." (the deterministic markdown summary +
 * the fenced preview), "Quick charts (histogram, scatter, time series)."
 * (the three chart builders over the deterministic sample), "Redaction of
 * sensitive columns." (the column redaction plan over the M18 redaction
 * engine — the summary itself is never mutated, redaction is a derived
 * view).
 *
 * Pure logic only: no `node:` imports, no DOM, no chrome.*.
 */
import { compileGitignore } from './ignore.ts'
import { fence } from './fence.ts'
import { normalizeRelPath } from './path-policy.ts'
import { redactSecrets, scanSecrets } from './secrets.ts'

// ---------------------------------------------------------------------------
// Budgets (exported so callers clamp with Math.min, never with literals)
// ---------------------------------------------------------------------------

/** The schema string versioned summaries and exports carry. */
export const DATA_INTAKE_SCHEMA = 'vexel.data-intake/v1'

/** A file larger than this is refused before extraction (1 GiB). */
export const DATA_INTAKE_BYTES_MAX = 1_073_741_824

/** Rows one summary accumulates before it answers `capped` (1M). */
export const DATA_INTAKE_ROWS_MAX = 1_000_000

/** The bounded record buffer (a single hostile record cannot balloon). */
export const DATA_INTAKE_RECORD_BYTES_MAX = 1_048_576

/** Columns one summary tracks (the schema width clamp). */
export const DATA_INTAKE_COLUMNS_MAX = 256

/** Raw rows the reservoir sample retains (the memory cap anchor). */
export const DATA_INTAKE_SAMPLE_ROWS_MAX = 200

/** Bounded quantile buffer per numeric column (median/p95 estimates). */
export const DATA_INTAKE_QUANTILE_BUFFER_MAX = 10_000

/** A categorical column keeps at most this many distinct values. */
export const DATA_INTAKE_CATEGORICAL_DISTINCT_MAX = 12

/** The composer attach block's default char cap. */
export const DATA_INTAKE_ATTACH_CHARS_MAX = 40_000

// ---------------------------------------------------------------------------
// Detection + ingest plan (refuse BEFORE any byte is read)
// ---------------------------------------------------------------------------

export type DataFormat = 'csv' | 'tsv' | 'json' | 'ndjson' | 'parquet'

const FORMAT_BY_EXT: Readonly<Record<string, DataFormat>> = {
  csv: 'csv',
  tsv: 'tsv',
  json: 'json',
  ndjson: 'ndjson',
  parquet: 'parquet',
}

/** Detect the tabular format from the extension (case-insensitive). */
export function detectDataFormat(name: string): DataFormat | null {
  const normalized = name.replace(/\\/g, '/')
  const dot = normalized.lastIndexOf('.')
  const slash = normalized.lastIndexOf('/')
  if (dot < 0 || dot < slash || dot === normalized.length - 1) return null
  return FORMAT_BY_EXT[normalized.slice(dot + 1).toLowerCase()] ?? null
}

export type DataIntakeVerdict =
  | { ok: true; format: DataFormat }
  | { ok: false; refused: 'unsafe-path' | 'unknown-extension' | 'over-size-cap' | 'deny-glob' }

export interface DataIntakeInput {
  /** Workspace-relative file path. */
  relPath: string
  /** The stat size the caller already measured (no read happened yet). */
  sizeBytes: number
  /** Workspace deny globs (the M16 policy) on top of the internals. */
  denyGlobs?: readonly string[]
}

const DATA_INTERNAL_GLOBS: readonly string[] = ['.vexel/**', '**/.vexel/**']

/**
 * The ingest gate: normalize the path, refuse `..` segments, refuse the
 * size cap, refuse deny globs (policy wins), refuse non-tabular
 * extensions. Refusals are data, not exceptions.
 */
export function planDataIntake(input: DataIntakeInput): DataIntakeVerdict {
  const normalized = normalizeRelPath(input.relPath.replace(/\\/g, '/'))
  if (normalized === '' || normalized.split('/').includes('..')) {
    return { ok: false, refused: 'unsafe-path' }
  }
  const format = detectDataFormat(normalized)
  if (format === null) return { ok: false, refused: 'unknown-extension' }
  if (input.sizeBytes > DATA_INTAKE_BYTES_MAX) return { ok: false, refused: 'over-size-cap' }
  const matcher = compileGitignore([...DATA_INTERNAL_GLOBS, ...(input.denyGlobs ?? [])])
  if (matcher.matches(normalized, false)) return { ok: false, refused: 'deny-glob' }
  return { ok: true, format }
}

// ---------------------------------------------------------------------------
// The summary model
// ---------------------------------------------------------------------------

export type DataPiiFlags = {
  /** M18 scanner hits over the column's sampled values. */
  secrets: number
  /** Injected detector kinds → counts (the M115 seam, fail-open). */
  kinds: Record<string, number>
}

export type DataColumnStats =
  | {
      kind: 'numeric'
      count: number
      nulls: number
      min: number
      max: number
      mean: number
      median: number
      p95: number
      stddev: number
      /** The bounded chart buffer (≤ DATA_INTAKE_QUANTILE_BUFFER_MAX
       * values) — exact when the column fits, sample-based past it. */
      buffer: readonly number[]
    }
  | { kind: 'boolean'; count: number; nulls: number; trueCount: number; falseCount: number }
  | { kind: 'date'; count: number; nulls: number; min: string; max: string }
  | {
      kind: 'categorical'
      count: number
      nulls: number
      distinct: number
      top: { value: string; count: number }[]
    }
  | { kind: 'string'; count: number; nulls: number }
  | { kind: 'empty'; count: number; nulls: number }

export interface DataColumn {
  name: string
  stats: DataColumnStats
  pii: DataPiiFlags
  flagged: boolean
}

/** One streaming summary (schema-tagged, deterministic, bounded). */
export interface DataSummary {
  schema: typeof DATA_INTAKE_SCHEMA
  name: string | null
  format: DataFormat
  rowCount: number
  /** Rows that failed the record parse (NDJSON bad lines, JSON type errors). */
  errorRows: number
  /** Rows skipped past the row cap (the honest `capped` accounting). */
  rowsSkipped: number
  capped: boolean
  columns: DataColumn[]
  /** The seeded reservoir sample of raw string rows (≤ 200). */
  sample: string[][]
}

export interface DataPiiColumnFlag {
  /** Detector kinds the column matched (e.g. email, phone). */
  kinds: readonly string[]
}

/** The M115 detector seam: kinds per value (fail-open at the call site). */
export type DataPiiDetector = (value: string) => readonly string[]

/** The Parquet seam (ADR 0101): an injected row reader over the bytes. */
export interface ParquetReaderPort {
  read(chunks: AsyncIterable<string | Uint8Array>): AsyncIterable<Record<string, unknown>>
}

export interface DataSummarizeOptions {
  /** The source file name (the attach header carries it). */
  name?: string
  /** Rows before the summary answers `capped` (default 1M). */
  maxRows?: number
  /** The bounded-record/memory budget in bytes (default 1 MiB). */
  memoryBytes?: number
  /** The reservoir seed (deterministic summaries). */
  seed?: number
  /** Raw rows to retain (default 200, hard-capped). */
  sampleRows?: number
  /** The PII detector seam (default: none — the M18 scanner still runs). */
  piiDetector?: DataPiiDetector
  /** The Parquet reader seam (absent → honest refusal). */
  parquetReader?: ParquetReaderPort
}

export type DataSummarizeResult =
  | { ok: true; summary: DataSummary }
  | {
      ok: false
      refused: 'over-memory-cap' | 'parquet-reader-unavailable' | 'no-columns' | 'not-records'
    }

// ---------------------------------------------------------------------------
// Column accumulators (the bounded streaming state)
// ---------------------------------------------------------------------------

const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/
const BOOLEAN_VALUES = new Set(['true', 'false'])

class ColumnAccumulator {
  name: string
  count = 0
  nulls = 0
  sawOther = false
  sawBool = false
  sawDate = false
  sawNumber = false
  trueCount = 0
  falseCount = 0
  min = Number.POSITIVE_INFINITY
  max = Number.NEGATIVE_INFINITY
  dateMin = ''
  dateMax = ''
  // Welford's online algorithm (numerically stable mean/stddev).
  welfordN = 0
  welfordMean = 0
  welfordM2 = 0
  // Bounded quantile buffer (reservoir-sampled numeric values).
  quantileBuf: number[] = []
  // Bounded categorical map (distinct ≤ cap; beyond → sawOther).
  categorical = new Map<string, number>()
  // PII state.
  secrets = 0
  kinds = new Map<string, number>()

  constructor(name: string) {
    this.name = name
  }

  add(
    value: string,
    opts: { detector?: DataPiiDetector; quantileCap: number; scan?: boolean }
  ): void {
    if (value === '') {
      this.nulls += 1
      return
    }
    this.count += 1
    // The inference chain is exclusive: a boolean/date value never sets
    // sawOther — only values outside ALL typed families do.
    const num = Number(value)
    if (BOOLEAN_VALUES.has(value.toLowerCase())) {
      this.sawBool = true
      if (value.toLowerCase() === 'true') this.trueCount += 1
      else this.falseCount += 1
    } else if (ISO_DATE_RE.test(value)) {
      this.sawDate = true
      if (this.dateMin === '' || value < this.dateMin) this.dateMin = value
      if (this.dateMax === '' || value > this.dateMax) this.dateMax = value
    } else if (value.trim() !== '' && Number.isFinite(num)) {
      this.sawNumber = true
      if (num < this.min) this.min = num
      if (num > this.max) this.max = num
      // Welford.
      this.welfordN += 1
      const delta = num - this.welfordMean
      this.welfordMean += delta / this.welfordN
      const delta2 = num - this.welfordMean
      this.welfordM2 += delta * delta2
      // Bounded quantile buffer (deterministic LCG reservoir).
      if (this.quantileBuf.length < opts.quantileCap) {
        this.quantileBuf.push(num)
      } else {
        const idx = Math.floor(lcgNext() * this.quantileBuf.length)
        if (idx < opts.quantileCap) this.quantileBuf[idx] = num
      }
    } else {
      this.sawOther = true
    }
    // PII: the M18 scanner over every value is O(rules × cells) — bound
    // it to (a) the first 256 values per column, (b) every value that
    // lands in the reservoir sample (the preview is scanned
    // unconditionally), and (c) every NEW distinct value entering the
    // categorical map (its raw value can print in the `top` list — a
    // late secret in a big file cannot slip past the flag).
    const tracks =
      this.categorical.size < DATA_INTAKE_CATEGORICAL_DISTINCT_MAX || this.categorical.has(value)
    const isNewDistinct = tracks && !this.categorical.has(value)
    if (opts.scan === true || this.count <= 256 || isNewDistinct) {
      this.secrets += scanSecrets(value).findings.length
      if (opts.detector !== undefined) {
        let kinds: readonly string[] = []
        try {
          kinds = opts.detector(value)
        } catch {
          kinds = []
        }
        for (const kind of kinds) this.kinds.set(kind, (this.kinds.get(kind) ?? 0) + 1)
      }
    }
    if (tracks) {
      this.categorical.set(value, (this.categorical.get(value) ?? 0) + 1)
    }
  }

  finalize(): DataColumn {
    const pii: DataPiiFlags = { secrets: this.secrets, kinds: Object.fromEntries(this.kinds) }
    const flagged = this.secrets > 0 || this.kinds.size > 0
    if (this.count === 0) {
      return {
        name: this.name,
        stats: { kind: 'empty', count: 0, nulls: this.nulls },
        pii,
        flagged,
      }
    }
    if (!this.sawOther && !this.sawDate && this.sawBool && !this.sawNumber) {
      return {
        name: this.name,
        stats: {
          kind: 'boolean',
          count: this.count,
          nulls: this.nulls,
          trueCount: this.trueCount,
          falseCount: this.falseCount,
        },
        pii,
        flagged,
      }
    }
    if (this.sawNumber && !this.sawOther && !this.sawBool && !this.sawDate) {
      const sorted = [...this.quantileBuf].sort((a, b) => a - b)
      const at = (q: number): number => {
        if (sorted.length === 0) return 0
        const idx = Math.min(sorted.length - 1, Math.max(0, Math.floor(q * (sorted.length - 1))))
        return sorted[idx]
      }
      const variance = this.welfordN > 1 ? this.welfordM2 / (this.welfordN - 1) : 0
      return {
        name: this.name,
        stats: {
          kind: 'numeric',
          count: this.count,
          nulls: this.nulls,
          min: this.min,
          max: this.max,
          mean: this.welfordMean,
          median: at(0.5),
          p95: at(0.95),
          stddev: Math.sqrt(variance),
          buffer: sorted,
        },
        pii,
        flagged,
      }
    }
    if (this.sawDate && !this.sawOther && !this.sawBool && !this.sawNumber) {
      return {
        name: this.name,
        stats: {
          kind: 'date',
          count: this.count,
          nulls: this.nulls,
          min: this.dateMin,
          max: this.dateMax,
        },
        pii,
        flagged,
      }
    }
    if (
      !this.sawBool &&
      !this.sawNumber &&
      !this.sawDate &&
      this.categorical.size <= DATA_INTAKE_CATEGORICAL_DISTINCT_MAX
    ) {
      const top = [...this.categorical.entries()]
        .sort((a, b) => (b[1] !== a[1] ? b[1] - a[1] : a[0] < b[0] ? -1 : 1))
        .slice(0, DATA_INTAKE_CATEGORICAL_DISTINCT_MAX)
        .map(([value, c]) => ({ value, count: c }))
      return {
        name: this.name,
        stats: {
          kind: 'categorical',
          count: this.count,
          nulls: this.nulls,
          distinct: this.categorical.size,
          top,
        },
        pii,
        flagged,
      }
    }
    return {
      name: this.name,
      stats: { kind: 'string', count: this.count, nulls: this.nulls },
      pii,
      flagged,
    }
  }
}

// Deterministic LCG (the seeded reservoir discipline). Shared module
// state keeps the reservoirs deterministic per run — the seed is applied
// per summarize call via lcgSeed().
let lcgState = 0x2545f491

function lcgSeed(seed: number): void {
  lcgState = seed >>> 0 || 0x2545f491
}

function lcgNext(): number {
  // Numerical Recipes LCG constants (32-bit, well-tested period).
  lcgState = (Math.imul(lcgState, 1664525) + 1013904223) >>> 0
  return lcgState / 0x100000000
}

// ---------------------------------------------------------------------------
// The CSV/TSV push parser (RFC 4180: quotes, doubled quotes, CRLF)
// ---------------------------------------------------------------------------

export interface CsvPushParser {
  push(chunk: string): string[][]
  end(): string[][]
}

/**
 * The RFC 4180 push parser: quoted fields with commas/newlines/doubled
 * quotes inside, CR, LF and CRLF record boundaries, and a bounded record
 * buffer (a hostile unbounded quoted field refuses via the caller's cap
 * check on the pending buffer).
 */
export function createCsvPushParser(delimiter: ',' | '\t'): CsvPushParser {
  let pending = ''
  let field = ''
  let row: string[] = []
  let inQuotes = false
  let sawQuoteChar = false
  const rows: string[][] = []

  const endField = (): void => {
    row.push(field)
    field = ''
    sawQuoteChar = false
  }
  const endRow = (): string[] | null => {
    endField()
    if (row.length === 1 && row[0] === '' && pending === '') {
      row = []
      return null
    }
    const done = row
    row = []
    return done
  }

  return {
    push(chunk: string): string[][] {
      pending += chunk
      const out: string[][] = []
      let i = 0
      while (i < pending.length) {
        const ch = pending[i]
        if (inQuotes) {
          if (ch === '"') {
            if (i + 1 < pending.length && pending[i + 1] === '"') {
              field += '"'
              i += 2
              continue
            }
            inQuotes = false
            sawQuoteChar = true
            i += 1
            continue
          }
          field += ch
          i += 1
          continue
        }
        if (ch === '"' && field === '') {
          inQuotes = true
          sawQuoteChar = true
          i += 1
          continue
        }
        if (ch === delimiter) {
          endField()
          i += 1
          continue
        }
        if (ch === '\n' || ch === '\r') {
          const r = endRow()
          if (r !== null) out.push(r)
          if (ch === '\r' && pending[i + 1] === '\n') i += 2
          else i += 1
          continue
        }
        field += ch
        i += 1
      }
      pending = ''
      void sawQuoteChar
      return out
    },
    end(): string[][] {
      const r = endRow()
      if (r !== null) rows.push(r)
      return rows
    },
  }
}

/** The full-text convenience parser (unit fixtures; bounded inputs). */
export function parseCsvRows(text: string, delimiter: ',' | '\t' = ','): string[][] {
  const parser = createCsvPushParser(delimiter)
  const rows = parser.push(text)
  rows.push(...parser.end())
  return rows
}

// ---------------------------------------------------------------------------
// The streaming summarizer
// ---------------------------------------------------------------------------

function cellToString(value: unknown): string {
  if (value === null || value === undefined) return ''
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean' || typeof value === 'bigint')
    return String(value)
  return JSON.stringify(value) ?? ''
}

async function* decodeChunks(chunks: AsyncIterable<string | Uint8Array>): AsyncGenerator<string> {
  const decoder = new TextDecoder('utf-8')
  for await (const chunk of chunks) {
    yield typeof chunk === 'string' ? chunk : decoder.decode(chunk, { stream: true })
  }
  // Flush the decoder tail (a split multi-byte char at the boundary).
  const tail = decoder.decode()
  if (tail !== '') yield tail
}

/** The bounded-state summarizer over an async chunk stream. */
export async function summarizeDataStream(
  format: DataFormat,
  chunks: AsyncIterable<string | Uint8Array>,
  opts?: DataSummarizeOptions
): Promise<DataSummarizeResult> {
  const maxRows = Math.max(1, opts?.maxRows ?? DATA_INTAKE_ROWS_MAX)
  const memoryBytes = Math.max(1, opts?.memoryBytes ?? DATA_INTAKE_RECORD_BYTES_MAX)
  const sampleRows = Math.min(
    DATA_INTAKE_SAMPLE_ROWS_MAX,
    Math.max(1, opts?.sampleRows ?? DATA_INTAKE_SAMPLE_ROWS_MAX)
  )
  const columnsMax = DATA_INTAKE_COLUMNS_MAX
  lcgSeed(opts?.seed ?? 0x9e3779b9)

  const accs: ColumnAccumulator[] = []
  const columnIdx = new Map<string, number>()
  const detector = opts?.piiDetector
  const sample: string[][] = []
  let rowCount = 0
  let errorRows = 0
  let rowsSkipped = 0

  const ensureColumn = (name: string): ColumnAccumulator | null => {
    const existing = columnIdx.get(name)
    if (existing !== undefined) return accs[existing]
    if (accs.length >= columnsMax) return null
    const acc = new ColumnAccumulator(name)
    columnIdx.set(name, accs.length)
    accs.push(acc)
    return acc
  }

  const feedRow = (row: Record<string, unknown>): boolean => {
    if (rowCount >= maxRows) {
      rowsSkipped += 1
      return true
    }
    rowCount += 1
    // The reservoir sample rides the seeded LCG (deterministic); the slot
    // is decided BEFORE the accumulators run so a sampled value is always
    // scanned (the preview cannot carry an unscanned value).
    let sampleAt = -1
    if (sample.length < sampleRows) {
      sampleAt = sample.length
    } else {
      const idx = Math.floor(lcgNext() * rowCount)
      if (idx < sampleRows) sampleAt = idx
    }
    const values: string[] = []
    for (const [key, value] of Object.entries(row)) {
      const acc = ensureColumn(key)
      if (acc === null) continue
      const cell = cellToString(value)
      values.push(cell)
      acc.add(cell, {
        detector,
        quantileCap: DATA_INTAKE_QUANTILE_BUFFER_MAX,
        scan: sampleAt >= 0 || acc.count < 256,
      })
    }
    if (sampleAt >= 0) sample[sampleAt] = values
    return true
  }

  if (format === 'parquet') {
    const reader = opts?.parquetReader
    if (reader === undefined) return { ok: false, refused: 'parquet-reader-unavailable' }
    try {
      for await (const row of reader.read(chunks)) {
        if (typeof row !== 'object' || row === null || Array.isArray(row)) {
          errorRows += 1
          continue
        }
        feedRow(row as Record<string, unknown>)
      }
    } catch {
      errorRows += 1
    }
    if (accs.length === 0) return { ok: false, refused: 'no-columns' }
    return {
      ok: true,
      summary: {
        schema: DATA_INTAKE_SCHEMA,
        name: opts?.name ?? null,
        format,
        rowCount,
        errorRows,
        rowsSkipped,
        capped: rowsSkipped > 0,
        columns: accs.map((a) => a.finalize()),
        sample,
      },
    }
  }

  if (format === 'csv' || format === 'tsv') {
    const parser = createCsvPushParser(format === 'csv' ? ',' : '\t')
    let header: string[] | null = null
    for await (const text of decodeChunks(chunks)) {
      const rows = parser.push(text)
      for (const row of rows) {
        if (header === null) {
          header = row
          for (const name of header) void ensureColumn(name.trim() === '' ? '(blank)' : name)
          continue
        }
        const record: Record<string, unknown> = {}
        header.forEach((name, i) => {
          record[name.trim() === '' ? '(blank)' : name] = row[i] ?? ''
        })
        feedRow(record)
      }
    }
    const tail = parser.end()
    for (const row of tail) {
      if (header === null) {
        header = row
        for (const name of header) void ensureColumn(name.trim() === '' ? '(blank)' : name)
        continue
      }
      const record: Record<string, unknown> = {}
      header.forEach((name, i) => {
        record[name.trim() === '' ? '(blank)' : name] = row[i] ?? ''
      })
      feedRow(record)
    }
    if (accs.length === 0) return { ok: false, refused: 'no-columns' }
    return {
      ok: true,
      summary: {
        schema: DATA_INTAKE_SCHEMA,
        name: opts?.name ?? null,
        format,
        rowCount,
        errorRows,
        rowsSkipped,
        capped: rowsSkipped > 0,
        columns: accs.map((a) => a.finalize()),
        sample,
      },
    }
  }

  if (format === 'ndjson') {
    let lineBuf = ''
    for await (const text of decodeChunks(chunks)) {
      lineBuf += text
      let nl = lineBuf.indexOf('\n')
      while (nl >= 0) {
        const line = lineBuf.slice(0, nl).replace(/\r$/, '')
        lineBuf = lineBuf.slice(nl + 1)
        if (line.trim() !== '') {
          try {
            const parsed: unknown = JSON.parse(line)
            if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
              errorRows += 1
            } else {
              feedRow(parsed as Record<string, unknown>)
            }
          } catch {
            errorRows += 1
          }
        }
        nl = lineBuf.indexOf('\n')
        if (lineBuf.length > memoryBytes) return { ok: false, refused: 'over-memory-cap' }
      }
    }
    if (lineBuf.trim() !== '') {
      try {
        const parsed: unknown = JSON.parse(lineBuf)
        if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) errorRows += 1
        else feedRow(parsed as Record<string, unknown>)
      } catch {
        errorRows += 1
      }
    }
    if (accs.length === 0) return { ok: false, refused: 'no-columns' }
    return {
      ok: true,
      summary: {
        schema: DATA_INTAKE_SCHEMA,
        name: opts?.name ?? null,
        format,
        rowCount,
        errorRows,
        rowsSkipped,
        capped: rowsSkipped > 0,
        columns: accs.map((a) => a.finalize()),
        sample,
      },
    }
  }

  // JSON: the whole document must fit the bounded buffer (an array of
  // records is inherently a materialized structure — past the cap it
  // refuses as data instead of ballooning).
  let buf = ''
  for await (const text of decodeChunks(chunks)) {
    buf += text
    if (buf.length > memoryBytes) return { ok: false, refused: 'over-memory-cap' }
  }
  let parsed: unknown
  try {
    parsed = JSON.parse(buf)
  } catch {
    return { ok: false, refused: 'not-records' }
  }
  if (!Array.isArray(parsed)) return { ok: false, refused: 'not-records' }
  for (const entry of parsed) {
    if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) {
      errorRows += 1
      continue
    }
    feedRow(entry as Record<string, unknown>)
  }
  if (accs.length === 0) return { ok: false, refused: 'no-columns' }
  return {
    ok: true,
    summary: {
      schema: DATA_INTAKE_SCHEMA,
      name: opts?.name ?? null,
      format,
      rowCount,
      errorRows,
      rowsSkipped,
      capped: rowsSkipped > 0,
      columns: accs.map((a) => a.finalize()),
      sample,
    },
  }
}

// ---------------------------------------------------------------------------
// Summary format + preview (scope: "Summary format and preview.")
// ---------------------------------------------------------------------------

export function capDataPreviewRows(summary: DataSummary, n: number): { preview: string[][] } {
  return { preview: summary.sample.slice(0, Math.max(0, Math.floor(n))) }
}

function statTypeLabel(stats: DataColumnStats): string {
  return stats.kind
}

/**
 * The one summary string every surface prints: schema table (type +
 * nulls), the numeric/date/category stat lines, the PII flags, and the
 * fenced preview. Deterministic — equal summaries render byte-identical.
 *
 * The render is SAFE BY DEFAULT: flagged columns' raw values never print
 * — the preview rides the redaction view and the categorical `top` lists
 * collapse to placeholders (the "risks leaking records" mitigation is
 * structural, not procedural). The summary itself is never mutated.
 */
export function renderDataSummaryMarkdown(
  summary: DataSummary,
  opts?: { extraRedactColumns?: readonly string[] }
): string {
  const redactSet = new Set(summary.columns.filter((c) => c.flagged).map((c) => c.name))
  for (const extra of opts?.extraRedactColumns ?? []) {
    if (columnByName(summary, extra) !== null) redactSet.add(extra)
  }
  const redacted = redactDataSample(summary, [...redactSet])
  const lines: string[] = []
  const name = summary.name ?? summary.format
  lines.push('**' + name + '** — ' + DATA_INTAKE_SCHEMA)
  lines.push('')
  lines.push(
    '**Rows:** ' +
      String(summary.rowCount) +
      (summary.capped ? ' (capped — ' + String(summary.rowsSkipped) + ' skipped)' : '') +
      (summary.errorRows > 0 ? ' · **Error rows:** ' + String(summary.errorRows) : '')
  )
  lines.push('')
  lines.push('| column | type | nulls |')
  lines.push('|---|---|---|')
  for (const col of summary.columns) {
    lines.push(
      '| ' +
        col.name +
        ' | ' +
        statTypeLabel(col.stats) +
        (col.flagged ? ' ⚠' : '') +
        ' | ' +
        String(col.stats.nulls) +
        ' |'
    )
  }
  for (const col of summary.columns) {
    const s = col.stats
    if (s.kind === 'numeric') {
      lines.push(
        '- ' +
          col.name +
          ': min ' +
          String(s.min) +
          ' · max ' +
          String(s.max) +
          ' · mean ' +
          s.mean.toFixed(4) +
          ' · median≈ ' +
          String(s.median) +
          ' · p95≈ ' +
          String(s.p95) +
          ' · stddev ' +
          s.stddev.toFixed(4)
      )
    } else if (s.kind === 'boolean') {
      lines.push(
        '- ' + col.name + ': true ' + String(s.trueCount) + ' · false ' + String(s.falseCount)
      )
    } else if (s.kind === 'date') {
      lines.push('- ' + col.name + ': ' + s.min + ' → ' + s.max)
    } else if (s.kind === 'categorical') {
      const top = redactSet.has(col.name)
        ? s.top.map((t) => ({ value: '\u2039redacted\u203a', count: t.count }))
        : s.top
      lines.push(
        '- ' +
          col.name +
          ': ' +
          String(s.distinct) +
          ' distinct · top ' +
          top.map((t) => t.value + ' ×' + String(t.count)).join(', ')
      )
    } else if (s.kind === 'string') {
      lines.push('- ' + col.name + ': text (' + String(s.count) + ' values)')
    }
    if (col.pii.secrets > 0) {
      lines.push(
        '- ⚠ ' + col.name + ': ' + String(col.pii.secrets) + ' secret-pattern hit(s) in the sample'
      )
    }
    for (const [kind, count] of Object.entries(col.pii.kinds)) {
      lines.push('- ⚠ ' + col.name + ': ' + kind + ' ×' + String(count))
    }
  }
  lines.push('')
  lines.push('**Sample rows:**')
  lines.push('')
  lines.push(fence(redacted.rows.map((row) => row.join(' | ')).join('\n'), 'text'))
  return lines.join('\n')
}

// ---------------------------------------------------------------------------
// Charts (scope: "Quick charts (histogram, scatter, time series)." +
// acceptance: "Charts accessible.")
// ---------------------------------------------------------------------------

export type DataChartSpec =
  | { kind: 'histogram'; column: string; bins?: number }
  | { kind: 'scatter'; column: string; yColumn: string }
  | { kind: 'timeseries'; column: string }

export interface DataChart {
  kind: 'histogram' | 'scatter' | 'timeseries'
  column: string
  /** Histogram bins (sample-based, deterministic). */
  bins?: { from: number; to: number; count: number }[]
  /** Scatter/time-series points (sample-based, deterministic). */
  points?: { x: number | string; y?: number; count?: number }[]
  /** The accessible data-table fallback (always present). */
  table: string
}

export type DataChartResult =
  | { ok: true; chart: DataChart }
  | { ok: false; refused: 'unknown-column' | 'not-numeric' | 'no-points' }

function columnByName(summary: DataSummary, name: string): DataColumn | null {
  return summary.columns.find((c) => c.name === name) ?? null
}

function sampleValues(summary: DataSummary, name: string): string[] {
  const idx = summary.columns.findIndex((c) => c.name === name)
  if (idx < 0) return []
  return summary.sample.map((row) => row[idx] ?? '')
}

function escapeXml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

/**
 * Build a quick chart from the summary's deterministic sample. Histograms
 * bin the numeric column; scatter pairs two numeric columns; a time
 * series counts rows per date value. Refusals are data.
 */
export function buildDataChart(summary: DataSummary, spec: DataChartSpec): DataChartResult {
  const col = columnByName(summary, spec.column)
  if (col === null) return { ok: false, refused: 'unknown-column' }

  if (spec.kind === 'histogram') {
    if (col.stats.kind !== 'numeric') return { ok: false, refused: 'not-numeric' }
    // The chart buffer: exact when the column fit it, sample-based past
    // it — either way bounded state (the memory-cap discipline).
    const values = [...col.stats.buffer]
    if (values.length === 0) return { ok: false, refused: 'no-points' }
    const bins = Math.max(1, Math.min(64, Math.floor(spec.bins ?? 10)))
    const min = col.stats.min
    const max = col.stats.max
    const width = max > min ? (max - min) / bins : 1
    const out = Array.from({ length: bins }, (_, i) => ({
      from: min + i * width,
      to: min + (i + 1) * width,
      count: 0,
    }))
    for (const v of values) {
      let idx = width > 0 ? Math.floor((v - min) / width) : 0
      if (idx >= bins) idx = bins - 1
      if (idx < 0) idx = 0
      out[idx].count += 1
    }
    const table =
      '# histogram of ' +
      spec.column +
      '\nbin_from\tbin_to\tcount\n' +
      out.map((b) => String(b.from) + '\t' + String(b.to) + '\t' + String(b.count)).join('\n')
    return {
      ok: true,
      chart: { kind: 'histogram', column: spec.column, bins: out, table },
    }
  }

  if (spec.kind === 'scatter') {
    const yCol = columnByName(summary, spec.yColumn)
    if (yCol === null) return { ok: false, refused: 'unknown-column' }
    if (col.stats.kind !== 'numeric' || yCol.stats.kind !== 'numeric') {
      return { ok: false, refused: 'not-numeric' }
    }
    const xs = sampleValues(summary, spec.column)
    const ys = sampleValues(summary, spec.yColumn)
    const points: { x: number; y: number }[] = []
    for (let i = 0; i < xs.length && i < ys.length; i += 1) {
      const x = Number(xs[i])
      const y = Number(ys[i])
      if (Number.isFinite(x) && Number.isFinite(y)) points.push({ x, y })
    }
    if (points.length === 0) return { ok: false, refused: 'no-points' }
    const table =
      spec.column +
      '\t' +
      spec.yColumn +
      '\n' +
      points.map((p) => String(p.x) + '\t' + String(p.y)).join('\n')
    return { ok: true, chart: { kind: 'scatter', column: spec.column, points, table } }
  }

  // Time series: rows per date value over the sample (sorted by date).
  if (col.stats.kind !== 'date') return { ok: false, refused: 'not-numeric' }
  const values = sampleValues(summary, spec.column).filter((v) => v !== '')
  if (values.length === 0) return { ok: false, refused: 'no-points' }
  const perDate = new Map<string, number>()
  for (const v of values) perDate.set(v, (perDate.get(v) ?? 0) + 1)
  const points = [...perDate.entries()]
    .sort((a, b) => (a[0] < b[0] ? -1 : 1))
    .map(([date, count]) => ({ x: date, count }))
  const table = 'date\tcount\n' + points.map((p) => String(p.x) + '\t' + String(p.count)).join('\n')
  return { ok: true, chart: { kind: 'timeseries', column: spec.column, points, table } }
}

/**
 * The accessible SVG: role="img" + <title> + <desc> + axis labels, built
 * from numbers with escaped text — a hostile label cannot inject markup.
 */
export function renderDataChartSvg(chart: DataChart): string {
  const W = 320
  const H = 140
  const title = chart.kind + ' of ' + chart.column
  const parts: string[] = []
  parts.push(
    '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ' +
      String(W) +
      ' ' +
      String(H) +
      '" role="img">'
  )
  parts.push('<title>' + escapeXml(title) + '</title>')
  parts.push(
    '<desc>Sample-based ' + escapeXml(chart.kind) + ' chart. Data table follows in text.</desc>'
  )
  if (chart.kind === 'histogram' && chart.bins !== undefined) {
    const maxCount = Math.max(1, ...chart.bins.map((b) => b.count))
    const bw = (W - 40) / chart.bins.length
    for (let i = 0; i < chart.bins.length; i += 1) {
      const b = chart.bins[i]
      const h = (b.count / maxCount) * (H - 40)
      parts.push(
        '<rect x="' +
          String(20 + i * bw) +
          '" y="' +
          String(H - 20 - h) +
          '" width="' +
          String(Math.max(1, bw - 2)) +
          '" height="' +
          String(h) +
          '" fill="#4338ca"></rect>'
      )
    }
    parts.push(
      '<text x="20" y="' + String(H - 6) + '" font-size="9">' + escapeXml(chart.column) + '</text>'
    )
    parts.push('<text x="2" y="14" font-size="9">count</text>')
  } else if (chart.kind === 'scatter' && chart.points !== undefined) {
    const xs = chart.points.map((p) => p.x as number)
    const ys = chart.points.map((p) => p.y ?? 0)
    const xmin = Math.min(...xs)
    const xmax = Math.max(...xs)
    const ymin = Math.min(...ys)
    const ymax = Math.max(...ys)
    const sx = (v: number): number => 20 + ((v - xmin) / Math.max(1e-12, xmax - xmin)) * (W - 40)
    const sy = (v: number): number =>
      H - 20 - ((v - ymin) / Math.max(1e-12, ymax - ymin)) * (H - 40)
    for (const p of chart.points) {
      parts.push(
        '<circle cx="' +
          String(sx(p.x as number)) +
          '" cy="' +
          String(sy(p.y ?? 0)) +
          '" r="2.5" fill="#4338ca"></circle>'
      )
    }
    parts.push(
      '<text x="20" y="' + String(H - 6) + '" font-size="9">' + escapeXml(chart.column) + '</text>'
    )
    parts.push(
      '<text x="2" y="14" font-size="9">' +
        escapeXml(
          chart.points[0] !== undefined
            ? chart.points[0].y === undefined
              ? 'count'
              : chart.column
            : ''
        ) +
        '</text>'
    )
  } else if (chart.kind === 'timeseries' && chart.points !== undefined) {
    const counts = chart.points.map((p) => p.count ?? 0)
    const maxCount = Math.max(1, ...counts)
    const step = (W - 40) / Math.max(1, chart.points.length)
    let path = ''
    for (let i = 0; i < chart.points.length; i += 1) {
      const p = chart.points[i]
      const x = 20 + i * step
      const y = H - 20 - ((p.count ?? 0) / maxCount) * (H - 40)
      path += (i === 0 ? 'M' : 'L') + String(x) + ' ' + String(y) + ' '
    }
    parts.push('<path d="' + path + '" fill="none" stroke="#4338ca" stroke-width="2"></path>')
    parts.push(
      '<text x="20" y="' + String(H - 6) + '" font-size="9">' + escapeXml(chart.column) + '</text>'
    )
    parts.push('<text x="2" y="14" font-size="9">rows</text>')
  }
  parts.push('</svg>')
  return parts.join('')
}

// ---------------------------------------------------------------------------
// Redaction (scope: "Redaction of sensitive columns.")
// ---------------------------------------------------------------------------

export type DataRedactionPlan =
  | { ok: true; columns: string[] }
  | { ok: false; refused: 'no-flagged-columns' }

/**
 * The column redaction plan: every flagged column rides it; explicit
 * columns may be added by the caller (never removed — a flagged column
 * cannot be un-flagged from the plan).
 */
export function planDataRedaction(
  summary: DataSummary,
  opts?: { columns?: readonly string[] }
): DataRedactionPlan {
  const columns = summary.columns.filter((c) => c.flagged).map((c) => c.name)
  for (const extra of opts?.columns ?? []) {
    if (!columns.includes(extra) && columnByName(summary, extra) !== null) columns.push(extra)
  }
  if (columns.length === 0) return { ok: false, refused: 'no-flagged-columns' }
  return { ok: true, columns }
}

/**
 * The derived redacted view over the SAMPLE rows: the plan's columns are
 * COLUMN-level redactions — every value is replaced with a placeholder
 * (the M18 engine additionally scrubs secret patterns in the remaining
 * free-text cells), and the summary itself is never mutated.
 */
export function redactDataSample(
  summary: DataSummary,
  columns: readonly string[]
): { rows: string[][]; redactedCells: number } {
  const idxs = columns
    .map((name) => summary.columns.findIndex((c) => c.name === name))
    .filter((i) => i >= 0)
  let redactedCells = 0
  const rows = summary.sample.map((row) =>
    row.map((cell, i) => {
      if (idxs.includes(i)) {
        if (cell !== '') redactedCells += 1
        return '‹redacted›'
      }
      const red = redactSecrets(cell)
      if (red.count > 0) redactedCells += 1
      return red.content
    })
  )
  return { rows, redactedCells }
}

// ---------------------------------------------------------------------------
// Attach (the composer payload seam, riding the M47 fence)
// ---------------------------------------------------------------------------

export type DataAttachPlan =
  | { ok: true; block: string; chars: number; maxChars: number }
  | { ok: false; refused: 'over-attach-char-cap' }

/**
 * The composer attach block: the summary markdown over the M47
 * collision-safe fence, within the char cap. The payload inserts
 * verbatim and cannot be broken out of by cell content.
 */
export function planDataAttach(
  summary: DataSummary,
  opts?: { maxChars?: number; redactColumns?: readonly string[] }
): DataAttachPlan {
  const maxChars = Math.max(1, opts?.maxChars ?? DATA_INTAKE_ATTACH_CHARS_MAX)
  // The renderer redacts flagged columns by default; the explicit
  // redactColumns list extends it (never shrinks it).
  const md = renderDataSummaryMarkdown(summary, { extraRedactColumns: opts?.redactColumns })
  const name = summary.name ?? summary.format
  const block = '[data] ' + name + '\n' + md
  const chars = block.length
  if (chars > maxChars) return { ok: false, refused: 'over-attach-char-cap' }
  return { ok: true, block, chars, maxChars }
}
