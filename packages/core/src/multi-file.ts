/**
 * core/multi-file — the pure half of M56 "Multi-file answers: detect,
 * group, apply all, download zip" (milestones/M56.md).
 *
 * Scope, quoted: "Grouping by inferred paths and headers; tree view with
 * status badges. Batch apply with ordering and rollback of the whole batch
 * on failure. Zip export with preserved structure. Warn on suspicious
 * paths and duplicates. Summary notification with Undo for the whole
 * batch." The apply acceptance is "A 12-file answer applies atomically or
 * not at all" — enforced by an upfront policy gate (one denied entry
 * refuses the batch before any byte moves) plus reverse-order rollback of
 * already-journaled writes when a mid-batch write fails (the milestone's
 * staged-write mitigation, executed over any transport through the
 * {@link BatchExecutor} seam). Zip export shares the M17 path policy so a
 * hostile path can never leave through a download either.
 *
 * Grouping reuses the M54 ranked inference (`inferApplyPaths`) with the
 * block's heading as the nearby-text signal; recent folders are
 * deliberately NOT mixed in — a multi-file answer carries its own tree.
 * Pure logic only: no `node:` imports, no DOM.
 */

import { checkWritePath, normalizeRelPath, splitSegments } from './path-policy.ts'
import { inferApplyPaths, type ApplyPathSource } from './apply-plan.ts'
import {
  makeWritePlan,
  validateWritePlan,
  type WritePlanPolicy,
  type WriteVerdict,
} from './write-plan.ts'

// ---------------------------------------------------------------------------
// Detection + grouping ("Grouping by inferred paths and headers").
// ---------------------------------------------------------------------------

/** One code block of an answer, in answer order. */
export interface MultiFileBlock {
  code: string
  lang?: string
  /** Prose heading directly above the block (the M49 response-model seam). */
  heading?: string
}

export type MultiFileWarningKind = 'duplicate-target' | 'suspicious-path' | 'policy-blocked'

export interface MultiFileWarning {
  kind: MultiFileWarningKind
  /** The path the warning is about (absent for a truncated answer). */
  relPath?: string
  /** Answer-order block indices involved in the finding. */
  blockIndices: number[]
  /** Human-readable reason (stable phrasing; UI layers translate around it). */
  message: string
}

/** One detected answer file: block provenance plus the top-1 inference. */
export interface AnswerFile {
  /** Index into the caller's block list this file was derived from. */
  blockIndex: number
  relPath: string
  source: ApplyPathSource
  score: number
}

/** Files sharing the top-level directory ('' = answer root). */
export interface FileGroup {
  dir: string
  files: AnswerFile[]
}

export interface MultiFileAnswer {
  /** `false` for a one-file answer — surfaces keep their single-file flow. */
  multiFile: boolean
  files: AnswerFile[]
  groups: FileGroup[]
  warnings: MultiFileWarning[]
}

export interface MultiFileContext {
  /** Workspace hints for the M54 symbol/content ranker (optional). */
  workspaceFiles?: readonly { relPath: string; symbols?: readonly string[]; content?: string }[]
}

/**
 * Detect and group a multi-file answer. Quoted scope: "Grouping by
 * inferred paths and headers" — each block's target path is the top-1 of
 * the M54 ranking with the heading text as nearby text; groups key on the
 * TOP-LEVEL directory (the full-depth structure stays in the tree view),
 * alphabetically, files keep answer order.
 * Duplicates keep the LAST block (the answer's final word) and warn with
 * every involved index; suspicious paths (case-insensitive collisions,
 * policy-blocked names) warn without dropping the file — the batch gate
 * owns the hard refusal.
 */
export function planMultiFileAnswer(
  blocks: readonly MultiFileBlock[],
  ctx?: MultiFileContext
): MultiFileAnswer {
  const warnings: MultiFileWarning[] = []
  const byPath = new Map<string, AnswerFile & { code: string }>()
  const dupes = new Map<string, number[]>()
  const files: AnswerFile[] = []
  for (let i = 0; i < blocks.length; i++) {
    const block = blocks[i]
    if (!block) continue
    const ranked = inferApplyPaths(block.code, {
      lang: block.lang,
      nearbyText: (block.heading ?? '').trim(),
      workspaceFiles: ctx?.workspaceFiles,
    })
    const top = ranked[0]
    if (!top) continue
    const existing = byPath.get(top.relPath)
    if (existing) {
      // Last block wins; every earlier index joins the duplicate warning.
      const indices = dupes.get(top.relPath) ?? [existing.blockIndex]
      indices.push(i)
      dupes.set(top.relPath, indices)
      existing.blockIndex = i
      existing.source = top.source
      existing.score = top.score
      continue
    }
    const file: AnswerFile & { code: string } = {
      blockIndex: i,
      relPath: top.relPath,
      source: top.source,
      score: top.score,
      code: block.code,
    }
    byPath.set(top.relPath, file)
    files.push(file)
  }
  for (const [relPath, indices] of dupes) {
    warnings.push({
      kind: 'duplicate-target',
      relPath,
      blockIndices: indices,
      message:
        'duplicate target path "' +
        relPath +
        '" inferred for blocks ' +
        indices.join(', ') +
        '; the last block wins',
    })
  }
  // Suspicious paths: case-insensitive collisions (case-folding filesystems
  // would merge them) and names the shared M17 policy refuses outright.
  const foldSeen = new Map<string, string>()
  for (const file of files) {
    const fold = file.relPath.toLowerCase()
    const other = foldSeen.get(fold)
    if (other !== undefined && other !== file.relPath) {
      warnings.push({
        kind: 'suspicious-path',
        relPath: file.relPath,
        blockIndices: [byPath.get(file.relPath)?.blockIndex ?? -1],
        message: 'case-insensitive collision between "' + other + '" and "' + file.relPath + '"',
      })
      continue
    }
    foldSeen.set(fold, file.relPath)
    const check = checkWritePath(file.relPath)
    if (!check.ok) {
      warnings.push({
        kind: 'policy-blocked',
        relPath: file.relPath,
        blockIndices: [byPath.get(file.relPath)?.blockIndex ?? -1],
        message:
          '"' + file.relPath + '" is refused by the write policy (' + (check.reason ?? '') + ')',
      })
    }
  }
  const groups = new Map<string, AnswerFile[]>()
  for (const file of files) {
    const slash = file.relPath.indexOf('/')
    const dir = slash === -1 ? '' : file.relPath.slice(0, slash)
    const list = groups.get(dir)
    if (list) list.push(file)
    else groups.set(dir, [file])
  }
  return {
    multiFile: files.length > 1,
    files,
    groups: [...groups.entries()]
      .sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0))
      .map(([dir, groupFiles]) => ({ dir, files: groupFiles })),
    warnings,
  }
}

// ---------------------------------------------------------------------------
// Tree view ("tree view with status badges" — the badges come from the
// per-file disk state the caller computes; this builds the deterministic
// skeleton they attach them to).
// ---------------------------------------------------------------------------

export interface FileTreeNode {
  /** Last segment of the path (directory name for dirs). */
  name: string
  /** Full relative path for files; directory prefix for dirs. */
  path: string
  kind: 'dir' | 'file'
  children?: FileTreeNode[]
}

/**
 * Deterministic dir-first file tree: directories before files, both
 * alphabetical by segment. Inputs are normalized through the shared
 * path policy first so the view can never render a traversal segment.
 */
export function buildFileTree(relPaths: readonly string[]): FileTreeNode[] {
  interface DirNode extends FileTreeNode {
    children: FileTreeNode[]
  }
  const root: FileTreeNode[] = []
  const dirs = new Map<string, DirNode>()
  const ensureDir = (path: string, name: string): DirNode => {
    const existing = dirs.get(path)
    if (existing) return existing
    const node: DirNode = { name, path, kind: 'dir', children: [] }
    dirs.set(path, node)
    if (path.includes('/')) {
      const parentPath = path.slice(0, path.lastIndexOf('/'))
      ensureDir(parentPath, parentPath.slice(parentPath.lastIndexOf('/') + 1)).children.push(node)
    } else {
      root.push(node)
    }
    return node
  }
  for (const raw of relPaths) {
    const rel = normalizeRelPath(raw)
    if (!rel || rel.split('/').some((s) => s === '..' || s === '.')) continue
    const segments = splitSegments(rel)
    if (segments.length === 0) continue
    const fileName = segments[segments.length - 1] ?? rel
    if (segments.length === 1) {
      root.push({ name: fileName, path: rel, kind: 'file' })
      continue
    }
    const dirPath = segments.slice(0, -1).join('/')
    ensureDir(dirPath, segments[segments.length - 2] ?? dirPath).children.push({
      name: fileName,
      path: rel,
      kind: 'file',
    })
  }
  const sortNodes = (nodes: FileTreeNode[]): FileTreeNode[] => {
    nodes.sort((a, b) => {
      if (a.kind !== b.kind) return a.kind === 'dir' ? -1 : 1
      return a.name < b.name ? -1 : a.name > b.name ? 1 : 0
    })
    for (const node of nodes) {
      if (node.children) sortNodes(node.children)
    }
    return nodes
  }
  return sortNodes(root)
}

// ---------------------------------------------------------------------------
// Batch apply ("Batch apply with ordering and rollback of the whole batch
// on failure" + "applies atomically or not at all").
// ---------------------------------------------------------------------------

/** One staged write the caller plans from a detected answer file. */
export interface BatchApplyEntry {
  relPath: string
  after: string
  /** On-disk content (`null` = create). The undo plan restores it. */
  before: string | null
}

export interface BatchApplyInput {
  entries: readonly BatchApplyEntry[]
  /** Effective workspace policy (M17); every entry is validated through it. */
  policy?: WritePlanPolicy
}

export interface BatchApplyRefusal {
  relPath: string
  reasons: string[]
}

export interface BatchWriteStep {
  relPath: string
  after: string
  before: string | null
  verdict: WriteVerdict
  /** Overwrites need the batch-level confirmation the panel shows. */
  needsConfirm: boolean
}

export interface BatchUndoStep {
  relPath: string
  /** `restore` puts `content` back; `delete` removes a created file. */
  kind: 'restore' | 'delete'
  content: string | null
}

export interface BatchApplyPlan {
  /**
   * `false` = at least one entry was denied: NOTHING is written (quoted
   * acceptance: "A 12-file answer applies atomically or not at all").
   */
  ok: boolean
  refusals: BatchApplyRefusal[]
  writes: BatchWriteStep[]
  /** The inverse plan — one step per write, in write order. */
  undo: BatchUndoStep[]
}

/**
 * The M17 verdict for every entry, then the atomic gate: any denial
 * refuses the whole batch with per-path reasons and zero write steps.
 * `needs-confirm` entries keep their verdict — the multi-file panel shows
 * the diffs and the Apply-all click is the explicit confirmation set.
 */
export function planBatchApply(input: BatchApplyInput): BatchApplyPlan {
  const refusals: BatchApplyRefusal[] = []
  const writes: BatchWriteStep[] = []
  const undo: BatchUndoStep[] = []
  for (const entry of input.entries) {
    const plan = makeWritePlan(entry.relPath, entry.after, entry.before)
    const result = validateWritePlan(plan, input.policy ?? {})
    if (result.verdict === 'deny') {
      refusals.push({ relPath: entry.relPath, reasons: result.reasons })
      continue
    }
    writes.push({
      relPath: entry.relPath,
      after: entry.after,
      before: entry.before,
      verdict: result.verdict,
      needsConfirm: result.verdict === 'needs-confirm',
    })
    undo.push(
      entry.before === null
        ? { relPath: entry.relPath, kind: 'delete', content: null }
        : { relPath: entry.relPath, kind: 'restore', content: entry.before }
    )
  }
  if (refusals.length > 0) return { ok: false, refusals, writes: [], undo: [] }
  return { ok: true, refusals, writes, undo }
}

/** Transport seam: the bridge pipeline, the fs-host or any future companion. */
export interface BatchWriteOutcome {
  ok: boolean
  /** Transport journal id (M17) — the Undo-all source on success. */
  journalId?: string
  error?: string
}

export interface BatchExecutor {
  write(step: BatchWriteStep): Promise<BatchWriteOutcome>
  undo(journalId: string): Promise<boolean>
}

export interface BatchRunOutcome {
  /** relPaths fully written (empty after any failure — rollback). */
  committed: string[]
  /** relPaths rolled back, in reverse write order. */
  undone: string[]
  /** The first failure (rollback stopped the batch there). */
  failed: { relPath: string; error: string } | null
  /** relPath → transport journal id for the successful steps. */
  journals: Map<string, string>
}

/**
 * Execute a plan over an executor: ordered writes, and on the FIRST
 * failure a reverse-order undo of every journaled write ("rollback of the
 * whole batch on failure") — the caller surfaces the outcome as the M33
 * summary notification with its Undo-all action. A refused plan never
 * reaches the executor.
 */
export async function runBatchApply(
  plan: BatchApplyPlan,
  exec: BatchExecutor
): Promise<BatchRunOutcome> {
  if (!plan.ok) return { committed: [], undone: [], failed: null, journals: new Map() }
  const committed: string[] = []
  const journals = new Map<string, string>()
  for (const step of plan.writes) {
    const outcome = await exec.write(step)
    if (!outcome.ok) {
      const undone: string[] = []
      for (let i = committed.length - 1; i >= 0; i--) {
        const relPath = committed[i]
        const journalId = journals.get(relPath)
        if (journalId) await exec.undo(journalId)
        undone.push(relPath)
        journals.delete(relPath)
      }
      return {
        committed: [],
        undone,
        failed: { relPath: step.relPath, error: outcome.error ?? 'write failed' },
        journals,
      }
    }
    committed.push(step.relPath)
    if (outcome.journalId) journals.set(step.relPath, outcome.journalId)
  }
  return { committed, undone: [], failed: null, journals }
}

// ---------------------------------------------------------------------------
// Zip export ("Zip export with preserved structure").
// ---------------------------------------------------------------------------

export interface ZipEntryInput {
  relPath: string
  content: string
}

export interface ZipRefusal {
  relPath: string
  reason: string
}

export interface ZipBuildResult {
  bytes: Uint8Array
  /** The accepted entry names, in central-directory order. */
  entries: string[]
  refused: ZipRefusal[]
}

const encoder = new TextEncoder()

/** CRC-32 (IEEE, reflected 0xEDB88320) — the zip STORE integrity field. */
const CRC_TABLE = (() => {
  const table = new Uint32Array(256)
  for (let n = 0; n < 256; n++) {
    let c = n
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1
    table[n] = c >>> 0
  }
  return table
})()

function crc32(bytes: Uint8Array): number {
  let crc = 0xffffffff
  for (let i = 0; i < bytes.length; i++) crc = CRC_TABLE[(crc ^ bytes[i]) & 0xff] ^ (crc >>> 8)
  return (crc ^ 0xffffffff) >>> 0
}

/**
 * Build a deterministic STORE-method zip: no compression (the tree is the
 * deliverable, not the byte count), UTF-8 name flag, fixed DOS epoch
 * (1980-01-01) so the bytes are reproducible. Every path passes the SAME
 * M17 policy the apply path uses (traversal, hidden segments, executables)
 * and duplicates — exact or case-insensitive — are refused, never merged,
 * so an extracted archive can never collide or escape.
 */
export function buildZip(entries: readonly ZipEntryInput[]): ZipBuildResult {
  const refused: ZipRefusal[] = []
  const accepted: Array<{ name: string; content: string; data: Uint8Array; crc: number }> = []
  const seen = new Set<string>()
  const foldSeen = new Set<string>()
  for (const entry of entries) {
    const rel = normalizeRelPath(entry.relPath)
    const check = checkWritePath(rel)
    if (!check.ok) {
      refused.push({ relPath: entry.relPath, reason: check.reason ?? 'denied by policy' })
      continue
    }
    if (seen.has(rel)) {
      refused.push({ relPath: entry.relPath, reason: 'duplicate entry' })
      continue
    }
    const fold = rel.toLowerCase()
    if (foldSeen.has(fold)) {
      refused.push({ relPath: entry.relPath, reason: 'case-insensitive collision' })
      continue
    }
    seen.add(rel)
    foldSeen.add(fold)
    const data = encoder.encode(entry.content)
    accepted.push({ name: rel, content: entry.content, data, crc: crc32(data) })
  }
  // Layout: local headers + data, central directory, EOCD.
  let localSize = 0
  for (const e of accepted) localSize += 30 + encoder.encode(e.name).length + e.data.length
  const nameBytes = accepted.map((e) => encoder.encode(e.name))
  const centralSize = accepted.reduce((sum, _e, i) => sum + 46 + (nameBytes[i]?.length ?? 0), 0)
  const total = localSize + centralSize + 22
  const out = new Uint8Array(total)
  const dv = new DataView(out.buffer)
  let ptr = 0
  const localOffsets: number[] = []
  for (let i = 0; i < accepted.length; i++) {
    const e = accepted[i]
    const name = nameBytes[i]
    if (!e || !name) continue
    localOffsets.push(ptr)
    dv.setUint32(ptr, 0x04034b50, true) // local file header signature
    dv.setUint16(ptr + 4, 20, true) // version needed
    dv.setUint16(ptr + 6, 0x0800, true) // flags: UTF-8 names
    dv.setUint16(ptr + 8, 0, true) // method: STORE
    dv.setUint16(ptr + 10, 0, true) // mod time (fixed epoch)
    dv.setUint16(ptr + 12, 0x21, true) // mod date: 1980-01-01
    dv.setUint32(ptr + 14, e.crc, true)
    dv.setUint32(ptr + 18, e.data.length, true) // compressed size
    dv.setUint32(ptr + 22, e.data.length, true) // uncompressed size
    dv.setUint16(ptr + 26, name.length, true)
    dv.setUint16(ptr + 28, 0, true) // extra len
    out.set(name, ptr + 30)
    out.set(e.data, ptr + 30 + name.length)
    ptr += 30 + name.length + e.data.length
  }
  const centralStart = ptr
  for (let i = 0; i < accepted.length; i++) {
    const e = accepted[i]
    const name = nameBytes[i]
    const localOff = localOffsets[i]
    if (!e || !name || localOff === undefined) continue
    dv.setUint32(ptr, 0x02014b50, true) // central directory signature
    dv.setUint16(ptr + 4, 20, true) // version made by
    dv.setUint16(ptr + 6, 20, true) // version needed
    dv.setUint16(ptr + 8, 0x0800, true) // flags: UTF-8 names
    dv.setUint16(ptr + 10, 0, true) // method: STORE
    dv.setUint16(ptr + 12, 0, true) // mod time
    dv.setUint16(ptr + 14, 0x21, true) // mod date: 1980-01-01
    dv.setUint32(ptr + 16, e.crc, true)
    dv.setUint32(ptr + 20, e.data.length, true)
    dv.setUint32(ptr + 24, e.data.length, true)
    dv.setUint16(ptr + 28, name.length, true)
    dv.setUint16(ptr + 30, 0, true) // extra len
    dv.setUint16(ptr + 32, 0, true) // comment len
    dv.setUint16(ptr + 34, 0, true) // disk number start
    dv.setUint16(ptr + 36, 0, true) // internal attrs
    dv.setUint32(ptr + 38, 0, true) // external attrs
    dv.setUint32(ptr + 42, localOff, true)
    out.set(name, ptr + 46)
    ptr += 46 + name.length
  }
  dv.setUint32(ptr, 0x06054b50, true) // EOCD signature
  dv.setUint16(ptr + 4, 0, true) // disk number
  dv.setUint16(ptr + 6, 0, true) // disk with central directory
  dv.setUint16(ptr + 8, accepted.length, true) // entries on this disk
  dv.setUint16(ptr + 10, accepted.length, true) // total entries
  dv.setUint32(ptr + 12, centralSize, true)
  dv.setUint32(ptr + 16, centralStart, true)
  dv.setUint16(ptr + 20, 0, true) // comment len
  return { bytes: out, entries: accepted.map((e) => e.name), refused }
}
