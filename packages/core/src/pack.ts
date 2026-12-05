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
import { BINARY_EXT, DEFAULT_IGNORED_DIRS, LOCKFILES } from './ignore.ts'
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
    if (BINARY_EXT.has(ext) || LOCKFILES.has(base) || base.endsWith('-lock.yaml')) continue
    kept.push(rel)
    tree.push(rel)
    if (files.length >= maxFiles || totalBytes >= maxTotalBytes) continue
    if (io.stat) {
      const st = await io.stat(rel)
      if (!st || !st.isFile) continue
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
