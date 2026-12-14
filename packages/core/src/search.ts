/**
 * core/search — the pure code-search engine (M72).
 *
 * M72 (milestones/M72.md): "Add `@search:` and `@symbol:` context providers
 * with live results, previews and one-click attach of matches with
 * surrounding lines." One engine serves every transport: the bridge route
 * (POST /v1/search/code) and the companion `search.code` wire method both
 * call {@link runCodeSearch} over their own IO seam — PAT-09 single-source;
 * the M44 outline seam feeds the symbols group and the M36 fuzzy scorer
 * ranks the files group.
 *
 * Acceptance criteria encoded here (milestones/M72.md):
 * - "Attached snippets include accurate line ranges." — 1-based inclusive
 *   ranges over the real line grid; the pack renderer stamps `path (L<s>-L<e>)`.
 * - "Denied files never appear." — deny globs filter every group before any
 *   hit is produced; the M18 `block` mode drops a file from the content
 *   groups; `redact` rewrites bytes before matching.
 * - Scope: "Regex, case, whole-word, glob filters; result limits and
 *   truncation indicators." — every cap raises `truncated` and the stable
 *   {@link SEARCH_REFINEMENT_HINT}. "Cancel on keystroke." — the engine
 *   checks the abort signal between candidate files.
 *
 * The <150 ms / 100k-file budget (milestones/M72.md) is enforced by
 * packages/companion/bench/workspace-search.bench.ts on the index-backed
 * companion path; on transports without an index the maxScans cap is the
 * plan's own mitigation ("Risk: giant result sets. Mitigation: hard caps
 * and refinement hints.").
 *
 * No `node:` imports, no DOM — the same module runs in the bridge, the
 * companion and tests/benches.
 */

import { BINARY_EXT, compileGitignore } from './ignore.ts'
import { languageIdFromPath } from './repo-map.ts'
import { renderMarkdownBlock, lineOmissionMarker } from './context-format.ts'
import { scoreFuzzyPath } from './fuzzy.ts'
import {
  redactSecrets,
  scanSecrets,
  type SecretAllowEntry,
  type SecretFinding,
  type SecretMode,
} from './secrets.ts'

/** The two provider modes behind `@search:` (text) and `@symbol:` (symbol). */
export type CodeSearchMode = 'text' | 'symbol'

/** Raised for an empty query or an invalid regex — fail-closed, typed. */
export class SearchPatternError extends Error {
  constructor(message: string) {
    super(message)
    this.name = 'SearchPatternError'
  }
}

export interface CodeSearchPatternSpec {
  /** The raw query as typed after the trigger prefix. */
  q: string
  /** Interpret `q` as a regular expression (default literal). */
  regex?: boolean
  /** Case-sensitive matching (default insensitive). */
  caseSensitive?: boolean
  /** Whole-word matching (default substring). */
  wholeWord?: boolean
}

/** One compiled query: per-line test plus the flags it honored. */
export interface CompiledSearchPattern {
  /** The effective pattern source (refinement hint shows it verbatim). */
  source: string
  test(line: string): RegExpExecArray | null
  wholeWord: boolean
  caseSensitive: boolean
}

function escapeLiteral(q: string): string {
  return q.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * Compile one query fail-closed: an empty (blank) query and an invalid
 * regex raise {@link SearchPatternError}; every other input yields a
 * line-level tester honoring the case/whole-word filters.
 */
export function compileSearchPattern(spec: CodeSearchPatternSpec): CompiledSearchPattern {
  const q = spec.q
  if (q.trim().length === 0) throw new SearchPatternError('query must not be empty')
  const caseSensitive = spec.caseSensitive === true
  let source: string
  if (spec.regex === true) {
    try {
      new RegExp(q) // validation probe — the compiled regex is rebuilt below
    } catch (err) {
      throw new SearchPatternError(
        'invalid regex: ' + (err instanceof Error ? err.message : String(err))
      )
    }
    source = q
  } else {
    source = escapeLiteral(q)
  }
  if (spec.wholeWord === true) source = '\\b(?:' + source + ')\\b'
  const flags = caseSensitive ? '' : 'i'
  const re = new RegExp(source, flags)
  return {
    source,
    wholeWord: spec.wholeWord === true,
    caseSensitive,
    test(line: string): RegExpExecArray | null {
      re.lastIndex = 0
      return re.exec(line)
    },
  }
}

/** One merged snippet window over a file's real line grid. */
export interface SearchSnippet {
  /** 1-based inclusive first line of the window. */
  startLine: number
  /** 1-based inclusive last line of the window. */
  endLine: number
  /** The exact snippet lines, joined with `\n` (no markers inside). */
  text: string
  /** Lines of the file before the window (not part of the snippet). */
  omittedBefore: number
  /** Lines of the file after the window. */
  omittedAfter: number
  /** The hit line numbers (1-based) that fall inside this window. */
  matchedLines: number[]
}

/** Hard ceiling for one merged snippet window (keeps packs bounded). */
export const SEARCH_MAX_SNIPPET_LINES = 48

/**
 * Cut merged snippet windows around the hit lines with `contextLines`
 * context on each side (M72: "one-click attach of matches with surrounding
 * lines"). Overlapping windows merge; a window that outgrows
 * {@link SEARCH_MAX_SNIPPET_LINES} clips from the tail (the line ranges
 * stay accurate — the clipped lines move into `omittedAfter`).
 */
export function planMatchSnippets(
  content: string,
  hitLines: readonly number[],
  contextLines: number,
  maxSnippetLines: number = SEARCH_MAX_SNIPPET_LINES
): SearchSnippet[] {
  if (hitLines.length === 0) return []
  const lines = content.split('\n')
  if (lines.length > 0 && lines[lines.length - 1] === '') lines.pop()
  const total = lines.length
  if (total === 0) return []
  const sorted = [...new Set(hitLines)].filter((n) => n >= 1 && n <= total).sort((a, b) => a - b)
  if (sorted.length === 0) return []
  const ctx = Math.max(0, contextLines)
  type Range = { start: number; end: number; hits: number[] }
  const ranges: Range[] = []
  for (const hit of sorted) {
    const start = Math.max(1, hit - ctx)
    const end = Math.min(total, hit + ctx)
    const last = ranges[ranges.length - 1]
    if (last && start <= last.end + 1) {
      last.end = Math.max(last.end, end)
      last.hits.push(hit)
    } else {
      ranges.push({ start, end, hits: [hit] })
    }
  }
  const out: SearchSnippet[] = []
  for (const r of ranges) {
    let start = r.start
    let end = r.end
    let omittedAfter = total - end
    const hits = r.hits.filter((h) => h >= start && h <= end)
    if (end - start + 1 > maxSnippetLines) {
      const clippedEnd = start + maxSnippetLines - 1
      omittedAfter += end - clippedEnd
      end = clippedEnd
    }
    out.push({
      startLine: start,
      endLine: end,
      text: lines.slice(start - 1, end).join('\n'),
      omittedBefore: start - 1,
      omittedAfter,
      matchedLines: hits,
    })
  }
  return out
}

/** One attachable content match with its snippet window. */
export interface CodeSearchMatch {
  relPath: string
  /** First matched (or symbol) line — 1-based. */
  line: number
  /** Last line of the snippet window — 1-based inclusive. */
  endLine: number
  /** 1-based column of the first match on `line` (1 for symbol rows). */
  col: number
  /** Matched line numbers inside the window. */
  lines: number[]
  /** The exact snippet text (window lines, no markers). */
  snippet: string
  /** Lines of the file before the window — the pack stamps the M47 marker. */
  omittedBefore?: number
  /** Lines of the file after the window. */
  omittedAfter?: number
  // M107: the hybrid search mode attaches the per-source explanation and
  // the best chunk reference (the palette row subtitle and badge inputs).
  /** e.g. "lex #2 · sem #1 — best chunk `runCodeSearch` L214–L268". */
  explanation?: string
  chunk?: {
    startLine: number
    endLine: number
    symbol?: string | null
    kind?: string | null
  }
  /** M18 findings on lines inside the window (warn/redact modes). */
  secretFindings?: readonly SecretFinding[]
}

const PACK_HEADER = '# Vexel code search'

export interface RenderSearchPackOptions {
  query?: string
  truncated?: boolean
  scans?: number
}

/**
 * Render the one-click attach pack (M72: "Attach as snippet pack with
 * `path:line` headers and configurable context lines"). Blocks sort by
 * path then line; every body rides the collision-safe M47 fence; window
 * edges carry the payload-fixed M47 omission marker. Deterministic.
 */
export function renderSearchPack(
  matches: readonly CodeSearchMatch[],
  opts: RenderSearchPackOptions = {}
): string {
  const head: string[] = [PACK_HEADER]
  if (opts.query !== undefined && opts.query !== '') head.push('query "' + opts.query + '"')
  let body = head.join(' — ') + '\n\n'
  if (opts.truncated === true) {
    body += 'Results truncated — refine the query or add include/exclude globs.\n\n'
  }
  const sorted = [...matches].sort((a, b) => a.relPath.localeCompare(b.relPath) || a.line - b.line)
  if (sorted.length === 0) return body + 'No matches.\n'
  const blocks: string[] = []
  for (const m of sorted) {
    const header = '### File: `' + m.relPath + '` (L' + m.line + '-L' + m.endLine + ')'
    const lang = languageIdFromPath(m.relPath) ?? ''
    const lines: string[] = []
    if ((m.omittedBefore ?? 0) > 0) lines.push(lineOmissionMarker(m.omittedBefore ?? 0))
    lines.push(renderMarkdownBlock(m.snippet, lang))
    if ((m.omittedAfter ?? 0) > 0) lines.push(lineOmissionMarker(m.omittedAfter ?? 0))
    blocks.push(header + '\n\n' + lines.join('\n'))
  }
  return body + blocks.join('\n\n') + '\n'
}

/** One fuzzy path hit for the files result group. */
export interface SearchPathHit {
  relPath: string
  score: number
}

/** One symbol hit with its attached snippet window. */
export interface SearchSymbolHit {
  relPath: string
  name: string
  kind: string
  line: number
  signature: string
  score: number
  startLine: number
  endLine: number
  snippet: string
}

export interface CodeSearchInput {
  q: string
  /** `'text'` (the `@search:` provider) or `'symbol'` (`@symbol:`). */
  mode?: CodeSearchMode
  regex?: boolean
  caseSensitive?: boolean
  wholeWord?: boolean
  /** gitignore-style globs; only matching paths are searched. */
  includeGlobs?: readonly string[]
  /** gitignore-style globs; matching paths are skipped. */
  excludeGlobs?: readonly string[]
  /** Policy deny globs — removed from every group, never searched. */
  denyGlobs?: readonly string[]
  /** M18 outbound mode; defaults to `warn` (findings attach, never block). */
  secretMode?: SecretMode
  /** M18 allowlist entries honored by the scan (scoped by relPath). */
  secretAllowlist?: readonly SecretAllowEntry[]
  /** Context lines around each hit (0–10, default 3). */
  contextLines?: number
  /** Global match cap (default 50). */
  limit?: number
  /** Per-file match cap (default 5). */
  maxMatchesPerFile?: number
  /** Maximum files read (default 2000 — the giant-result mitigation). */
  maxScans?: number
  /** Symbol result cap (default 20). */
  symbolLimit?: number
  /** Files-group cap (default 10). */
  pathLimit?: number
  /** Clock for the M18 allowlist (epoch ms). */
  now?: number
}

/**
 * The IO seam: a bounded candidate list (the companion orders it by M71
 * trigram affinity; the bridge passes its `git ls-files` list) and a
 * capped content reader. `outline` is the M44 seam feeding the symbols
 * group; omit it to skip symbol collection entirely.
 */
export interface CodeSearchIo {
  candidates(): readonly string[] | Promise<readonly string[]>
  /** File content; null (or empty) when unreadable — never throws. */
  read(relPath: string): Promise<string | null> | string | null
  outline?(relPath: string, content: string): ExtractedOutlineLike | null
}

/** Structural subset of the M44 {@link ExtractedOutline} the engine needs. */
export interface ExtractedOutlineLike {
  symbols: ReadonlyArray<{
    name: string
    kind: string
    line: number
    signature?: string
  }>
}

export interface CodeSearchResult {
  q: string
  mode: CodeSearchMode
  /** Effective pattern source (echoed for refinement hints). */
  pattern: string
  files: SearchPathHit[]
  symbols: SearchSymbolHit[]
  matches: CodeSearchMatch[]
  /** True when any cap (matches, scans, per-file, symbols) bound the answer. */
  truncated: boolean
  /** Files actually read. */
  scans: number
  refinementHint: string | null
}

/** The stable giant-result mitigation hint (M72 risk table). */
export const SEARCH_REFINEMENT_HINT =
  'results were capped — narrow the query with include/exclude globs or a more specific pattern'

function requireInt(value: number, min: number, max: number, name: string): number {
  if (!Number.isInteger(value) || value < min || value > max) {
    throw new RangeError(name + ' must be an integer in [' + min + ', ' + max + ']')
  }
  return value
}

/**
 * Run one code search over the IO seam. Deterministic given the candidate
 * order; abort-aware between files; every cap raises `truncated` and the
 * stable refinement hint.
 */
export async function runCodeSearch(
  input: CodeSearchInput,
  io: CodeSearchIo,
  signal?: AbortSignal
): Promise<CodeSearchResult> {
  const mode: CodeSearchMode = input.mode ?? 'text'
  if (mode !== 'text' && mode !== 'symbol') throw new Error('mode must be text or symbol')
  const contextLines = requireInt(input.contextLines ?? 3, 0, 10, 'contextLines')
  const limit = requireInt(input.limit ?? 50, 1, 500, 'limit')
  const maxMatchesPerFile = requireInt(input.maxMatchesPerFile ?? 5, 1, 50, 'maxMatchesPerFile')
  const maxScans = requireInt(input.maxScans ?? 2000, 1, 100_000, 'maxScans')
  const symbolLimit = requireInt(input.symbolLimit ?? 20, 0, 200, 'symbolLimit')
  const pathLimit = requireInt(input.pathLimit ?? 10, 0, 200, 'pathLimit')
  const compiled = compileSearchPattern(input)

  const allCandidates = await io.candidates()
  // Deny globs first: a denied path never enters any group (acceptance
  // criterion — "Denied files never appear").
  const deny =
    input.denyGlobs && input.denyGlobs.length > 0 ? compileGitignore(input.denyGlobs) : null
  const include =
    input.includeGlobs && input.includeGlobs.length > 0
      ? compileGitignore(input.includeGlobs)
      : null
  const exclude =
    input.excludeGlobs && input.excludeGlobs.length > 0
      ? compileGitignore(input.excludeGlobs)
      : null
  const allowed = allCandidates.filter((rel) => {
    if (deny?.matches(rel)) return false
    if (include && !include.matches(rel)) return false
    if (exclude?.matches(rel)) return false
    return true
  })

  // Files group: pure path scoring (M36) — no file reads.
  const files: SearchPathHit[] = []
  if (pathLimit > 0) {
    for (const rel of allowed) {
      const hit = scoreFuzzyPath(input.q, rel)
      if (hit) files.push({ relPath: rel, score: hit.score })
    }
    files.sort((a, b) => b.score - a.score || a.relPath.localeCompare(b.relPath))
    files.length = Math.min(files.length, pathLimit)
  }

  const matches: CodeSearchMatch[] = []
  const symbols: SearchSymbolHit[] = []
  const secretMode: SecretMode = input.secretMode ?? 'warn'
  let truncated = false
  let scans = 0

  for (const rel of allowed) {
    if (signal?.aborted) break
    if (scans >= maxScans) {
      truncated = true
      break
    }
    const base = rel.slice(rel.lastIndexOf('/') + 1)
    const dot = base.lastIndexOf('.')
    if (dot > 0 && BINARY_EXT.has(base.slice(dot).toLowerCase())) continue
    const raw = await io.read(rel)
    if (raw === null || raw === '') continue
    scans += 1
    let content = raw
    let findings: readonly SecretFinding[] = []
    if (secretMode !== 'off') {
      const scanOpts = {
        relPath: rel,
        now: input.now,
        ...(input.secretAllowlist ? { allowlist: input.secretAllowlist } : {}),
      }
      const scan = scanSecrets(content, scanOpts)
      findings = scan.findings
      if (secretMode === 'block' && findings.length > 0) {
        // The file never reaches any content group (acceptance criterion).
        findings = []
        continue
      }
      if (secretMode === 'redact' && findings.length > 0) {
        content = redactSecrets(content, scanOpts).content
      }
    }

    const lines = content.split('\n')
    const perFile: Array<{ line: number; col: number }> = []
    const perFileCap = Math.min(maxMatchesPerFile, Math.max(1, limit - matches.length))
    for (let i = 0; i < lines.length && perFile.length < perFileCap; i++) {
      const m = compiled.test(lines[i] ?? '')
      if (m) perFile.push({ line: i + 1, col: (m.index ?? 0) + 1 })
    }
    if (perFile.length === maxMatchesPerFile && lines.length > perFile[perFile.length - 1]!.line) {
      // A per-file cap means we may have dropped hits beyond it.
      let sawMore = false
      for (let i = perFile[perFile.length - 1]!.line; i < lines.length; i++) {
        if (compiled.test(lines[i] ?? '')) {
          sawMore = true
          break
        }
      }
      if (sawMore) truncated = true
    }

    if (mode === 'text' && perFile.length > 0) {
      // One snippet window per hit — the ripgrep `-C` shape ("matches with
      // surrounding lines"); overlapping windows are expected and the pack
      // renderer sorts them stably.
      for (const p of perFile) {
        if (matches.length >= limit) {
          truncated = true
          break
        }
        const snip = planMatchSnippets(content, [p.line], contextLines)[0]
        if (!snip) continue
        const windowFindings = findings.filter(
          (f) => f.line >= snip.startLine && f.line <= snip.endLine
        )
        matches.push({
          relPath: rel,
          line: p.line,
          endLine: snip.endLine,
          col: p.col,
          lines: [p.line],
          snippet: snip.text,
          omittedBefore: snip.omittedBefore,
          omittedAfter: snip.omittedAfter,
          ...(windowFindings.length > 0 ? { secretFindings: windowFindings } : {}),
        })
      }
      if (matches.length >= limit) truncated = true
    }

    if (symbolLimit > 0) {
      const outline = mode === 'symbol' || perFile.length > 0 ? io.outline?.(rel, content) : null
      if (outline) {
        for (const sym of outline.symbols) {
          const hit = scoreFuzzyPath(input.q, sym.name)
          if (!hit) continue
          if (symbols.length >= symbolLimit) {
            truncated = true
            break
          }
          const snip = planMatchSnippets(content, [sym.line], contextLines)[0]
          if (!snip) continue
          symbols.push({
            relPath: rel,
            name: sym.name,
            kind: sym.kind,
            line: sym.line,
            signature: sym.signature ?? '',
            score: hit.score,
            startLine: snip.startLine,
            endLine: snip.endLine,
            snippet: snip.text,
          })
          if (
            matches.length < limit &&
            // A symbol whose declaration line already matched the content
            // rides the existing row — the palette shows one row per line.
            !matches.some((m) => m.relPath === rel && m.lines.includes(sym.line))
          ) {
            matches.push({
              relPath: rel,
              line: sym.line,
              endLine: snip.endLine,
              col: 1,
              lines: [sym.line],
              snippet: snip.text,
              omittedBefore: snip.omittedBefore,
              omittedAfter: snip.omittedAfter,
              ...(findings.length > 0
                ? {
                    secretFindings: findings.filter(
                      (f) => f.line >= snip.startLine && f.line <= snip.endLine
                    ),
                  }
                : {}),
            })
          }
        }
      }
    }
    if (matches.length >= limit && symbols.length >= symbolLimit) break
  }

  return {
    q: input.q,
    mode,
    pattern: compiled.source,
    files,
    symbols,
    matches,
    truncated,
    scans,
    refinementHint: truncated ? SEARCH_REFINEMENT_HINT : null,
  }
}
