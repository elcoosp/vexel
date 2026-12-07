/**
 * M39 (milestones/M39.md) — the paste pipeline v2 pure plan.
 *
 * M39.md scope lines pinned here (quoted verbatim):
 *   "Fallback chain: file input → synthetic drop → chunked text insert
 *    (with warning) → copy to clipboard and notify."
 *   "Unique naming with content hash short id; extension inference hook
 *    for M40."
 *   "Attachment verification: observe an attachment chip/count change within
 *    1.5 s; otherwise restore the pasted text at the caret and notify."
 *
 * PURE module (no DOM, no chrome.*): `features/file-upload.ts` executes
 * the plan against the live page and injects the verification window and
 * the clipboard/insert stages for fault-injection tests. Keeping the plan
 * here makes the chain contract unit-testable headless (the M39
 * acceptance criteria are pinned in test/unit/paste-plan.test.ts).
 *
 * Naming replaces the M0.3 timestamp scheme: `sha256(content)` gives a
 * deterministic short id, so same-second pastes can never collide
 * (BUG-05e class) and re-pasting the same body is idempotent. The
 * extension-inference hook is the M40 seam ("Smart paste: content-type
 * detection, naming, preview, undo" extends this map).
 */
import { sha256Hex } from '@vexel/core'
import type { PasteDetection } from './paste-detect.ts'

/** M39: "observe an attachment chip/count change within 1.5 s". */
export const MAX_VERIFY_WAIT_MS = 1500

/** The chunked-insert stage inserts at most this many chars per step. */
export const CHUNK_INSERT_SIZE = 40_000

/** The canonical fallback chain, in plan order. */
export type PasteRoute = 'file-input' | 'drop' | 'insert' | 'clipboard'

export const PASTE_ROUTE_ORDER: readonly PasteRoute[] = [
  'file-input',
  'drop',
  'insert',
  'clipboard',
]

export interface PasteChainCaps {
  /** A composer-scoped, enabled file input was found. */
  fileInputAvailable: boolean
  /** The target accepts text insertion (editable / textarea / input). */
  insertPossible: boolean
}

/**
 * The ordered attempt list for a paste: the canonical M39 chain with the
 * impossible stages pruned. The executor tries the routes in order; the
 * clipboard route is ALWAYS available (last resort — the text is copied
 * out, never dropped).
 */
export function planPasteChain(caps: PasteChainCaps): PasteRoute[] {
  return PASTE_ROUTE_ORDER.filter((route) => {
    if (route === 'file-input') return caps.fileInputAvailable
    if (route === 'insert') return caps.insertPossible
    return true
  })
}

const EXTENSION_BY_FENCE: Readonly<Record<string, string>> = {
  python: '.py',
  py: '.py',
  javascript: '.js',
  js: '.js',
  typescript: '.ts',
  ts: '.ts',
  sh: '.sh',
  bash: '.sh',
  shell: '.sh',
  json: '.json',
  html: '.html',
  css: '.css',
  rust: '.rs',
  go: '.go',
}

/**
 * M40 hook — infer a file extension from a fenced language tag on the
 * FIRST line of the pasted body. Prose and unknown languages fall back to
 * `.txt`. M40 (Smart paste) extends this map and the naming policy.
 */
export function inferPasteExtension(content: string): string {
  const fence = /^```([A-Za-z0-9+#-]*)\s*\n/.exec(content)
  if (!fence) return '.txt'
  return EXTENSION_BY_FENCE[fence[1]?.toLowerCase() ?? ''] ?? '.txt'
}

export interface PasteFileNameOptions {
  /** Overrides the inference hook (the M40 naming policy seam). */
  extension?: string
}

/**
 * `paste-<8 hex of sha256(content)><ext>` — deterministic, collision-free
 * across same-second pastes, and stable for identical content.
 */
export async function buildPasteFileName(
  content: string,
  opts?: PasteFileNameOptions
): Promise<string> {
  const digest = await sha256Hex(content)
  const ext = opts?.extension ?? inferPasteExtension(content)
  return 'paste-' + digest.slice(0, 8) + ext
}

export interface SmartPasteFileNameOptions {
  /** The M40 detection driving the kind slug (required — the caller plans it). */
  detection: PasteDetection
  /** Overrides the sha256 short id (deterministic tests). */
  shortId?: string
}

/**
 * M40: `paste-<kind>[-<language>]-<shortid>.<ext>` — the kind-tagged
 * sibling of `buildPasteFileName`. The language slug rides only on `code`
 * (where the extension preserves the language for downstream rendering);
 * `stack-trace` names stay `paste-stack-trace-<id>.log` because the
 * runtime is evident from the content. The short id is the same sha256
 * short id as the M39 scheme, so a re-paste is idempotent and
 * same-second pastes never collide.
 */
export async function buildSmartPasteFileName(
  content: string,
  opts: SmartPasteFileNameOptions
): Promise<string> {
  const digest = await sha256Hex(content)
  const shortId = opts.shortId ?? digest.slice(0, 8)
  const slug =
    opts.detection.kind === 'code' && opts.detection.language
      ? 'code-' + opts.detection.language
      : opts.detection.kind
  return 'paste-' + slug + '-' + shortId + opts.detection.extension
}

export interface ChunkPlan {
  /** The chunks in order; `chunks.join('') === text` always holds. */
  chunks: string[]
  /** At least 1 (an empty body is one empty chunk). */
  count: number
}

/** Split the body into bounded insert steps (the chunked-insert stage). */
export function planChunkInsert(text: string, chunkSize: number = CHUNK_INSERT_SIZE): ChunkPlan {
  const size = Math.max(1, Math.floor(chunkSize))
  if (text.length <= size) return { chunks: [text], count: 1 }
  const chunks: string[] = []
  for (let at = 0; at < text.length; at += size) {
    chunks.push(text.slice(at, at + size))
  }
  return { chunks, count: chunks.length }
}
