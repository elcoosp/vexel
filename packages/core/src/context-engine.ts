/**
 * core/context-engine — the single context planner (M43).
 *
 * M43 (milestones/M43.md): "Build the single context engine used by bridge
 * and extension: include/exclude by globs and `.gitignore`/`.vexelignore`,
 * binary and size rules, relevance ordering and token-budgeted packing."
 * It addresses BUG-34 (the historical packer read whole files before size
 * checks and took the first 60 alphabetical files) and BUG-12 (junk types).
 *
 * All I/O goes through {@link ContextIo} (the pack.ts pattern): `stat` is
 * optional, `read` receives the per-file byte CAP so streaming readers
 * never materialize more than the planner will keep, and `ignorePatterns`
 * carries the workspace's committed ignore files. The planner itself is
 * deterministic and environment-agnostic.
 *
 * Every excluded path carries a machine-readable reason plus a human
 * detail, and the rendered document lists both — the explainability
 * requirement ("UI shows why each file was included/skipped") is met by
 * the `skipped`/`truncated` arrays AND by the document sections the pack
 * preview renders verbatim.
 *
 * Budgets: "Pack of a 50k-file repo completes < 3 s and respects budget"
 * (bench) — the hot path is one O(candidates) filter pass, one stable
 * rank sort and token estimates from the M42 engine. Security: symlinks
 * are refused from stat alone, nothing is read beyond `maxFileBytes`,
 * and secret-scan denies ride the M18 engine.
 */

import { compileGitignore, type GitignoreMatcher } from './ignore.ts'
import { ALLOWED_CODE_EXT, BINARY_EXT, DEFAULT_IGNORED_DIRS, LOCKFILES } from './ignore.ts'
import { formatFileAttachment, type ContextFormat } from './context-format.ts'
import { fence } from './fence.ts'
import { redactSecrets, scanSecrets, type SecretMode } from './secrets.ts'
import { estimateTokens } from './tokens.ts'

/** Re-exported for consumers composing policy/ignore matcher sets. */
export { compileGitignore }

export interface ContextPlanInput {
  /** Explicit user selections — always ranked first (M43 ordering). */
  selections: readonly string[]
  /** Gitignore-style include patterns; empty means everything allowed. */
  includeGlobs: readonly string[]
  /** Extra gitignore-style excludes merged over the committed ignores. */
  excludeGlobs: readonly string[]
  /** Token budget the bundle must respect (settings context.tokenBudget). */
  budgetTokens: number
  /** Per-file read cap in bytes ("No file is read beyond its cap"). */
  maxFileBytes: number
  /** Per-file character cap for inlined content (default 96 Ki). */
  maxFileChars?: number
  /** Paths git reports as recently changed (rank boost under entries). */
  recentPaths?: readonly string[]
  /** Honor the io's committed ignore patterns (default true). */
  honorIgnore?: boolean
  /** Workspace policy deny globs (M16 seam), checked before everything. */
  policyDenyGlobs?: readonly string[]
  /** Outbound secret-scan mode (M18 seam); default `warn`. */
  secretScan?: SecretMode
  /** Default truncation strategy for oversized files (default `head`). */
  defaultTruncation?: 'head' | 'tail' | 'signatures'
  /** Display label for the document header. */
  label?: string
  /** M47 attachment format for the file blocks (default `markdown`). */
  format?: ContextFormat
  /** M47 gutter option rendered through the format module (default false). */
  lineNumbers?: boolean
}

export interface ContextIo {
  /** Optional stat: enables stat-before-read and symlink refusal. */
  stat?(relPath: string): Promise<{ size: number; isFile: boolean; isSymlink?: boolean } | null>
  /** Capped read: implementations MUST return at most `capBytes`. */
  read(relPath: string, capBytes: number): Promise<string | null>
  /** Committed `.gitignore`/`.vexelignore` lines (when honorIgnore). */
  ignorePatterns?(): readonly string[] | null
}

export type ContextIncludeReason =
  | 'selected'
  | 'entry-point'
  | 'recent'
  | 'source'
  | 'config'
  | 'docs'
  | 'tests'

export type ContextSkipReason =
  | 'policy-deny'
  | 'binary'
  | 'junk'
  | 'ignored'
  | 'excluded'
  | 'symlink'
  | 'not-a-file'
  | 'not-found'
  | 'too-large'
  | 'read-failed'
  | 'secret-blocked'
  | 'budget'

export type TruncationStrategy = 'none' | 'head' | 'tail' | 'signatures'

export interface ContextIncludedFile {
  relPath: string
  /** Bytes actually kept (≤ the cap) — not the file's full size. */
  bytes: number
  tokens: number
  truncation: TruncationStrategy
  reason: ContextIncludeReason
  /** The (possibly truncated/redacted) content that goes to the model. */
  content: string
  /** M18 findings on the kept content (warn mode keeps them counted). */
  secretFindings: number
}

export interface ContextSkippedEntry {
  relPath: string
  reason: ContextSkipReason
  /** Human detail for the explainability surface. */
  detail: string
}

export interface ContextBundle {
  included: readonly ContextIncludedFile[]
  /** The included files whose content was cut (subset of `included`). */
  truncated: readonly ContextIncludedFile[]
  skipped: readonly ContextSkippedEntry[]
  totalTokens: number
  budgetTokens: number
  withinBudget: boolean
  /** The rendered doc (header + files + Truncated/Skipped sections). */
  doc: string
}

const DEFAULT_MAX_FILE_CHARS = 96 * 1024
const TRIM_MARKER_HEAD = '\n\n[... truncated at {chars} chars ...]'
const TRIM_MARKER_TAIL = '\n\n[... truncated, showing the last {chars} chars ...]'
const SIGNATURE_LINE =
  /^(export\s|export default\s|function\s|class\s|def\s|fn\s|pub\s|impl\s|interface\s|type\s|const\s|async\sfunction\s|public\s|private\s|protected\s|SELECT\s|CREATE\s)/

/** Entry points and manifests rank just under user selections (M43). */
const ENTRY_FILENAMES: ReadonlySet<string> = new Set([
  'index.ts',
  'index.tsx',
  'index.js',
  'index.mjs',
  'main.ts',
  'main.py',
  'main.go',
  'main.rs',
  'lib.rs',
  'mod.rs',
  'app.ts',
  '__init__.py',
  'package.json',
  'Cargo.toml',
  'go.mod',
  'pyproject.toml',
  'Makefile',
  'README.md',
  'tsconfig.json',
])

const CONFIG_EXTS: ReadonlySet<string> = new Set(['.json', '.toml', '.yaml', '.yml'])
const DOC_EXTS: ReadonlySet<string> = new Set(['.md', '.mdx', '.txt', '.rst', '.adoc'])

/** Generated artifacts the packer never inlines (BUG-34 family, pack.ts). */
const GENERATED_EXTS: ReadonlySet<string> = new Set([
  '.map',
  '.svg',
  '.wasm',
  '.sqlite',
  '.sqlite3',
])

const TEST_PATH =
  /(^|\/)(tests?|__tests__|testdata|spec|specs)(\/|$)|(\.test\.|\Spec\.)|(\.test\.[cm]?[jt]sx?$)|(\.spec\.[cm]?[jt]sx?$)|(_test\.(go|py)$)/

interface Rank {
  rank: number
  reason: ContextIncludeReason
}

const RANK_SELECTED = 0
const RANK_ENTRY = 1
const RANK_RECENT = 2
const RANK_SOURCE = 3
const RANK_CONFIG = 4
const RANK_DOCS = 5
const RANK_TESTS = 6

function lastSegment(rel: string): string {
  return rel.slice(rel.lastIndexOf('/') + 1)
}

function extOf(base: string): string {
  const dot = base.lastIndexOf('.')
  return dot === -1 ? '' : base.slice(dot).toLowerCase()
}

/** Ordering rank of a candidate path (selections handled by the caller). */
function rankOf(rel: string, recent: ReadonlySet<string>): Rank {
  const base = lastSegment(rel)
  if (TEST_PATH.test(rel)) return { rank: RANK_TESTS, reason: 'tests' }
  if (recent.has(rel)) return { rank: RANK_RECENT, reason: 'recent' }
  if (ENTRY_FILENAMES.has(base)) return { rank: RANK_ENTRY, reason: 'entry-point' }
  const ext = extOf(base)
  if (DOC_EXTS.has(ext)) return { rank: RANK_DOCS, reason: 'docs' }
  if (ALLOWED_CODE_EXT.has(ext) && !CONFIG_EXTS.has(ext)) {
    return { rank: RANK_SOURCE, reason: 'source' }
  }
  return { rank: RANK_CONFIG, reason: 'config' }
}

/** First dot segment / generated-dir filter (the pack.ts default set). */
function hasHiddenSegment(rel: string): boolean {
  return rel.split('/').some((seg) => seg.startsWith('.'))
}

function hasIgnoredSegment(rel: string): boolean {
  return rel.split('/').some((seg) => DEFAULT_IGNORED_DIRS.has(seg))
}

function isJunkPath(rel: string): boolean {
  const base = lastSegment(rel)
  const ext = extOf(base)
  return (
    LOCKFILES.has(base) ||
    base.endsWith('-lock.yaml') ||
    base.endsWith('.min.js') ||
    GENERATED_EXTS.has(ext)
  )
}

function fenceTextBlock(content: string): string {
  // M47: the collision-safe core fence() replaced the fixed 4-backtick
  // block (BUG-13); the file blocks below ride the format module.
  return fence(content, 'text')
}

function signatureSlice(content: string, keepChars: number): string {
  const lines = content.split('\n')
  const picked: string[] = []
  let used = 0
  for (const line of lines) {
    if (!SIGNATURE_LINE.test(line)) continue
    if (used + line.length + 1 > keepChars) break
    picked.push(line)
    used += line.length + 1
  }
  if (picked.length === 0) return content.slice(0, keepChars)
  return picked.join('\n') + TRIM_MARKER_HEAD.replace('{chars}', String(used))
}

/**
 * Plan a token-budgeted context bundle from a candidate listing. Ordering:
 * selections → entry points/manifests → recently changed → source → config
 * → docs → tests (M43). Every skip/truncation carries a reason; the token
 * budget is enforced by whole-file skips and one proportional head-trim.
 */
export async function planContext(
  candidates: readonly string[],
  plan: ContextPlanInput,
  io: ContextIo
): Promise<ContextBundle> {
  const maxFileChars = plan.maxFileChars ?? DEFAULT_MAX_FILE_CHARS
  const honorIgnore = plan.honorIgnore ?? true
  const strategy = plan.defaultTruncation ?? 'head'
  const secretMode: SecretMode = plan.secretScan ?? 'warn'
  const recent = new Set(plan.recentPaths ?? [])
  const selections = new Set(plan.selections)

  const policyMatcher: GitignoreMatcher | null =
    plan.policyDenyGlobs && plan.policyDenyGlobs.length > 0
      ? compileGitignore(plan.policyDenyGlobs)
      : null
  const includeMatcher: GitignoreMatcher | null =
    plan.includeGlobs.length > 0 ? compileGitignore(plan.includeGlobs) : null
  const excludeMatcher: GitignoreMatcher | null =
    plan.excludeGlobs.length > 0 ? compileGitignore(plan.excludeGlobs) : null
  const ignoreMatcher: GitignoreMatcher | null =
    honorIgnore && io.ignorePatterns ? compileGitignore(io.ignorePatterns() ?? []) : null

  const skipped: ContextSkippedEntry[] = []
  const ranked: Array<{ rel: string; rank: number; reason: ContextIncludeReason }> = []
  const seen = new Set<string>()

  for (const rel of candidates) {
    if (seen.has(rel)) continue
    seen.add(rel)
    if (policyMatcher?.matches(rel)) {
      skipped.push({ relPath: rel, reason: 'policy-deny', detail: 'denied by workspace policy' })
      continue
    }
    const base = lastSegment(rel)
    const ext = extOf(base)
    if (BINARY_EXT.has(ext)) {
      skipped.push({
        relPath: rel,
        reason: 'binary',
        detail: 'binary extensions are never inlined',
      })
      continue
    }
    if (isJunkPath(rel)) {
      skipped.push({
        relPath: rel,
        reason: 'junk',
        detail: 'generated artifact or lockfile (BUG-12/BUG-34)',
      })
      continue
    }
    if (hasHiddenSegment(rel) || hasIgnoredSegment(rel)) {
      skipped.push({ relPath: rel, reason: 'ignored', detail: 'dotted or ignored directory' })
      continue
    }
    if (ignoreMatcher?.matches(rel)) {
      skipped.push({ relPath: rel, reason: 'ignored', detail: 'matches committed ignore rules' })
      continue
    }
    if (excludeMatcher?.matches(rel)) {
      skipped.push({ relPath: rel, reason: 'excluded', detail: 'matches the plan exclude globs' })
      continue
    }
    if (includeMatcher && !includeMatcher.matches(rel)) {
      skipped.push({
        relPath: rel,
        reason: 'excluded',
        detail: 'outside the plan include globs',
      })
      continue
    }
    const { rank, reason } = selections.has(rel)
      ? { rank: RANK_SELECTED, reason: 'selected' as ContextIncludeReason }
      : rankOf(rel, recent)
    ranked.push({ rel, rank, reason })
  }

  // Stable rank sort: equal ranks keep the walk order.
  const order = ranked
    .map((entry, index) => ({ ...entry, index }))
    .sort((a, b) => a.rank - b.rank || a.index - b.index)

  const included: ContextIncludedFile[] = []
  let totalTokens = 0

  for (const entry of order) {
    const rel = entry.rel
    if (io.stat) {
      const st = await io.stat(rel)
      if (!st) {
        skipped.push({ relPath: rel, reason: 'not-found', detail: 'stat returned nothing' })
        continue
      }
      if (st.isSymlink) {
        skipped.push({ relPath: rel, reason: 'symlink', detail: 'symlinks are refused' })
        continue
      }
      if (!st.isFile) {
        skipped.push({ relPath: rel, reason: 'not-a-file', detail: 'not a regular file' })
        continue
      }
      // BUG-34 (M0): never read a file whose stat size exceeds the cap.
      if (st.size > plan.maxFileBytes) {
        skipped.push({
          relPath: rel,
          reason: 'too-large',
          detail: st.size + ' bytes > cap ' + plan.maxFileBytes,
        })
        continue
      }
    }

    // The read is always requested with the cap as the budget.
    const raw = await io.read(rel, plan.maxFileBytes)
    if (raw === null) {
      skipped.push({ relPath: rel, reason: 'read-failed', detail: 'reader returned nothing' })
      continue
    }
    if (raw.includes('\u0000')) {
      skipped.push({ relPath: rel, reason: 'binary', detail: 'NUL byte in content' })
      continue
    }

    let content = raw
    let truncation: TruncationStrategy = 'none'
    // Bytes actually kept from the file (the marker is bookkeeping, not
    // file content — the cap criterion counts file bytes only).
    let keptBytes = content.length
    // Two truncation sources: the byte cap the reader enforced (content
    // came back at the cap, so more may exist) and the character cap.
    if (content.length >= plan.maxFileBytes) {
      keptBytes = content.length
      content =
        content.slice(0, maxFileChars) + TRIM_MARKER_HEAD.replace('{chars}', String(content.length))
      truncation = 'head'
    } else if (content.length > maxFileChars) {
      const ext = extOf(lastSegment(rel))
      const codeLike = ALLOWED_CODE_EXT.has(ext) && !CONFIG_EXTS.has(ext) && !DOC_EXTS.has(ext)
      const signatureCapable = strategy === 'head' && codeLike && signatureLineCount(content) >= 3
      if (strategy === 'tail') {
        content =
          content.slice(-maxFileChars) + TRIM_MARKER_TAIL.replace('{chars}', String(maxFileChars))
        truncation = 'tail'
      } else if (signatureCapable) {
        content = signatureSlice(content, maxFileChars)
        truncation = 'signatures'
      } else {
        content =
          content.slice(0, maxFileChars) + TRIM_MARKER_HEAD.replace('{chars}', String(maxFileChars))
        truncation = 'head'
      }
    }

    // M18 outbound scan: block refuses the document, redact rewrites it,
    // warn keeps the content with the findings counted.
    let secretFindings = 0
    if (secretMode !== 'off') {
      const scan = scanSecrets(content)
      secretFindings = scan.findings.length
      if (secretMode === 'block' && secretFindings > 0) {
        skipped.push({
          relPath: rel,
          reason: 'secret-blocked',
          detail: secretFindings + ' secret finding(s); mode is block',
        })
        continue
      }
      if (secretMode === 'redact' && secretFindings > 0) {
        content = redactSecrets(content).content
      }
    }

    let tokens = estimateTokens(content, rel)
    if (totalTokens + tokens > plan.budgetTokens) {
      // One proportional head-trim attempt before the budget skip: keep
      // roughly the share of the file the remaining budget still pays for.
      const remaining = plan.budgetTokens - totalTokens
      if (remaining > 40 && truncation === 'none' && tokens > remaining) {
        const targetChars = Math.max(200, Math.floor((remaining / tokens) * content.length * 0.9))
        const trimmed =
          content.slice(0, targetChars) + TRIM_MARKER_HEAD.replace('{chars}', String(targetChars))
        const trimmedTokens = estimateTokens(trimmed, rel)
        if (totalTokens + trimmedTokens <= plan.budgetTokens) {
          content = trimmed
          tokens = trimmedTokens
          truncation = 'head'
        }
      }
      if (totalTokens + tokens > plan.budgetTokens) {
        skipped.push({
          relPath: rel,
          reason: 'budget',
          detail: 'token budget exhausted at ' + totalTokens + '/' + plan.budgetTokens,
        })
        continue
      }
    }

    totalTokens += tokens
    included.push({
      relPath: rel,
      bytes: keptBytes,
      tokens,
      truncation,
      reason: entry.reason,
      content,
      secretFindings,
    })
  }

  const truncated = included.filter((f) => f.truncation !== 'none')
  const kept = included.length
  const sections: string[] = [
    '### Context Pack: ' + (plan.label ?? 'workspace'),
    '',
    '> ' + kept + ' file(s) packed (~' + totalTokens + ' tokens, budget ' + plan.budgetTokens + ')',
    '',
    '#### Included Files (' + String(order.length) + ' ranked, ' + String(kept) + ' inlined)',
    fenceTextBlock(
      included
        .map(
          (f) =>
            f.relPath +
            ' — ' +
            f.reason +
            (f.truncation !== 'none' ? ' (' + f.truncation + ')' : '')
        )
        .join('\n') || '(empty)'
    ),
    '',
  ]
  // M47: file blocks render through the format module — collision-safe
  // markdown fences (BUG-13) plus the xml/plain/lineNumbers overrides.
  const format: ContextFormat = plan.format ?? 'markdown'
  const lineNumbers = plan.lineNumbers === true
  for (const f of included) {
    const attachment = formatFileAttachment(
      { relPath: f.relPath, lang: langOf(f.relPath), content: f.content.trim() },
      { format, lineNumbers }
    )
    sections.push(attachment.content, '')
  }
  if (truncated.length > 0) {
    sections.push(
      '#### Truncated',
      truncated
        .map(
          (f) =>
            '- ' +
            f.relPath +
            ' — ' +
            f.truncation +
            ' (' +
            f.bytes +
            ' of the file kept, ~' +
            f.tokens +
            ' tokens)'
        )
        .join('\n'),
      ''
    )
  }
  if (skipped.length > 0) {
    sections.push(
      '#### Skipped',
      skipped.map((s) => '- ' + s.relPath + ' — ' + s.reason + ' (' + s.detail + ')').join('\n'),
      ''
    )
  }

  return {
    included,
    truncated,
    skipped,
    totalTokens,
    budgetTokens: plan.budgetTokens,
    withinBudget: totalTokens <= plan.budgetTokens,
    doc: sections.join('\n'),
  }
}

function signatureLineCount(content: string): number {
  let count = 0
  for (const line of content.split('\n')) {
    if (SIGNATURE_LINE.test(line)) count++
    if (count >= 3) return count
  }
  return count
}

function langOf(rel: string): string {
  const ext = extOf(lastSegment(rel))
  return ext === '' ? 'txt' : ext.replace(/^\./, '')
}
