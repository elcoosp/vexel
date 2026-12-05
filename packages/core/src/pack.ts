/**
 * core/pack — pure folder-packing planner.
 *
 * M1 (milestones/M1.md): "Add core/pack.ts: pure planner that takes a file
 * listing + stat provider + reader and returns the packed document and token
 * estimate (I/O injected, so Node and File System Access API share it)."
 *
 * All I/O goes through {@link PackIo}; the planner itself is deterministic
 * and environment-agnostic, which is what makes the Node-FS vs FS-Access
 * parity test (byte-identical packs for one fixture tree) possible.
 */

import { maxBacktickRun } from './fence.ts'
import { ALLOWED_CODE_EXT, BINARY_EXT, DEFAULT_IGNORED_DIRS, LOCKFILES } from './ignore.ts'
import { estimateTokens } from './tokens-stub.ts'

/** Injected I/O surface. `stat` is optional (the FS-Access adapter has no sizes up front). */
export interface PackIo {
  stat?(relPath: string): Promise<{ size: number; isFile: boolean } | null>
  read(relPath: string): Promise<string | null>
}

export interface PackPlannerOptions {
  /** Folder display name (last segment of the packed directory). */
  folderName: string
  /** Header label; consumers pass `relDir || folderName`. */
  rootLabel?: string
  /** Suffix appended to the header line, e.g. `', .gitignore respected'`. */
  note?: string
  /** Maximum inlined files (default 60). */
  maxFiles?: number
  /** Maximum total inlined bytes (default 180 KiB). */
  maxTotalBytes?: number
  /** Maximum characters per inlined file (default 96 Ki). */
  maxFileChars?: number
  /**
   * Maximum file size (bytes) the planner will read when `io.stat` is
   * available; larger files stay in the tree but are never inlined
   * (default 1 MiB). BUG-34 (M0): `/pack-folder` must not read a 2 GB file.
   */
  maxReadBytes?: number
  /** The one dotted file name the packer keeps (default `.env.example`). */
  allowDotfileName?: string
}

export interface PackResult {
  folderName: string
  fileCount: number
  tokensEst: number
  /** The full document (header + body) sent to the model. */
  content: string
  /** The body only (everything below the header), used for the token estimate. */
  body: string
  /** Tree lines after filtering (the `#### Included Files` list). */
  tree: string[]
  /** Candidate paths after the segment/extension filters. */
  candidates: string[]
}

const DEFAULT_MAX_FILES = 60
const DEFAULT_MAX_TOTAL_BYTES = 180 * 1024
const DEFAULT_MAX_FILE_CHARS = 96 * 1024
const DEFAULT_MAX_READ_BYTES = 1024 * 1024

/**
 * Generated artifact extensions the packer skips entirely (BUG-34, M0):
 * sourcemaps, vector assets, wasm blobs and sqlite databases are never
 * useful inline context. `*.min.js` is caught by suffix in the filter loop.
 */
export const GENERATED_PACK_EXTS: ReadonlySet<string> = new Set([
  '.map',
  '.svg',
  '.wasm',
  '.sqlite',
  '.sqlite3',
])

/**
 * Relevance classes for BUG-34 (M0): the packer historically took the first
 * `maxFiles` candidates alphabetically, which inlined docs before source.
 * Rank 0 = source code, rank 1 = config/data/unknown, rank 2 = docs.
 */
const DOC_PACK_EXTS: ReadonlySet<string> = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc'])
const CONFIG_PACK_EXTS: ReadonlySet<string> = new Set(['.json', '.toml', '.yaml', '.yml'])

/** Documentation extensions the relevance ordering demotes below code. */
export function isPackDocExt(ext: string): boolean {
  return DOC_PACK_EXTS.has(ext)
}

/**
 * Relevance rank of a candidate path: 0 (source code) < 1 (config, data,
 * unknown) < 2 (docs). Extensions come from core/ignore's allowlist.
 */
export function packRelevanceRank(relPath: string): 0 | 1 | 2 {
  const base = lastSegment(relPath)
  const ext = extOf(base)
  if (DOC_PACK_EXTS.has(ext)) return 2
  if (ALLOWED_CODE_EXT.has(ext) && !CONFIG_PACK_EXTS.has(ext)) return 0
  return 1
}

/**
 * Order candidates by relevance (code first, docs last) with a stable
 * alphabetical tie-break. Returns a new array; the input is not mutated.
 * Consumers apply this before `planFolderPack` so the `maxFiles` cap keeps
 * the most relevant files instead of the alphabetically first ones.
 */
export function orderPackCandidates(candidates: readonly string[]): string[] {
  return [...candidates].sort((a, b) => {
    const rank = packRelevanceRank(a) - packRelevanceRank(b)
    if (rank !== 0) return rank
    return a.localeCompare(b)
  })
}

function utf8Bytes(text: string): number {
  return new TextEncoder().encode(text).length
}

function lastSegment(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

function extOf(base: string): string {
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot).toLowerCase()
}

/**
 * Fence with a minimum backtick run: 4 for inlined files (the pack format's
 * historical BT4 convention) so files containing triple-backtick markdown
 * cannot terminate their own block; `fence`'s out-run rule still applies.
 */
function fenceBlock(content: string, lang: string, minRun: number): string {
  const run = '`'.repeat(Math.max(minRun, maxBacktickRun(content) + 1))
  return run + lang + '\n' + content + '\n' + run
}

/**
 * Plan a folder context pack from a candidate listing.
 *
 * Filtering rules (one documented default set from core/ignore):
 * dotted segments are skipped (except the `.env.example` carve-out),
 * `DEFAULT_IGNORED_DIRS` segments are skipped, binary extensions and
 * lockfiles are skipped. The tree lists every surviving candidate; only the
 * first `maxFiles` files within `maxTotalBytes` are inlined, each clipped at
 * `maxFileChars`; files containing NUL bytes are never inlined.
 */
export async function planFolderPack(
  candidates: readonly string[],
  opts: PackPlannerOptions,
  io: PackIo
): Promise<PackResult> {
  const maxFiles = opts.maxFiles ?? DEFAULT_MAX_FILES
  const maxTotalBytes = opts.maxTotalBytes ?? DEFAULT_MAX_TOTAL_BYTES
  const maxFileChars = opts.maxFileChars ?? DEFAULT_MAX_FILE_CHARS
  const maxReadBytes = opts.maxReadBytes ?? DEFAULT_MAX_READ_BYTES
  const dotAllow = opts.allowDotfileName === undefined ? '.env.example' : opts.allowDotfileName

  const tree: string[] = []
  const files: Array<{ rel: string; ext: string; content: string }> = []
  let totalBytes = 0
  const kept: string[] = []

  for (const rel of candidates) {
    const parts = rel.split('/')
    if (parts.some((seg) => seg.startsWith('.') && seg !== dotAllow)) continue
    if (parts.some((seg) => DEFAULT_IGNORED_DIRS.has(seg))) continue
    const base = lastSegment(rel)
    const ext = extOf(base)
    if (
      BINARY_EXT.has(ext) ||
      GENERATED_PACK_EXTS.has(ext) ||
      base.endsWith('.min.js') ||
      LOCKFILES.has(base) ||
      base.endsWith('-lock.yaml')
    )
      continue
    kept.push(rel)
    tree.push(rel)
    if (files.length >= maxFiles || totalBytes >= maxTotalBytes) continue
    if (io.stat) {
      const st = await io.stat(rel)
      if (!st || !st.isFile) continue
      // BUG-34 (M0): never read a file whose stat size exceeds the read cap —
      // the historical planner read a 2 GB file fully before any size check.
      if (st.size > maxReadBytes) continue
    }
    const rawFull = await io.read(rel)
    if (rawFull === null || rawFull.includes('\u0000')) continue
    const raw =
      rawFull.length > maxFileChars
        ? rawFull.slice(0, maxFileChars) + '\n\n[... truncated at ' + maxFileChars + ' chars ...]'
        : rawFull
    totalBytes += utf8Bytes(raw)
    files.push({ rel, ext: ext.replace(/^\./, '') || 'txt', content: raw })
  }

  const sections: string[] = [
    '#### Included Files (' + tree.length + ' total, ' + files.length + ' inlined)',
    fenceBlock(tree.join('\n') || '(empty)', 'text', 3),
    '',
  ]
  for (const f of files) {
    sections.push('#### File: ' + f.rel, fenceBlock(f.content.trim(), f.ext, 4), '')
  }
  const body = sections.join('\n')
  const tokensEst = estimateTokens(body)
  const headerLabel = opts.rootLabel || opts.folderName
  const content = [
    '### Folder Context Pack: ' + headerLabel,
    '',
    '> ' + files.length + ' file(s) packed (~' + tokensEst + ' tokens' + (opts.note || '') + ')',
    '',
    body,
  ].join('\n')

  return {
    folderName: opts.folderName,
    fileCount: files.length,
    tokensEst,
    content,
    body,
    tree,
    candidates: kept,
  }
}
