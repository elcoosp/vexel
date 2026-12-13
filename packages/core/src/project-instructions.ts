/**
 * core/project-instructions — the M92 project-instructions ingestion
 * (pure half).
 *
 * M92 (milestones/M92.md) scope, quoted verbatim:
 *   - "Discovery by name and location with scope rules (root, nested)."
 *   - "Precedence and merge rules documented; conflict display."
 *   - "Token-budgeted inclusion with summarization fallback."
 *   - "Toggle per workspace and per thread."
 *   - "Safe handling of untrusted workspace instructions (warn about
 *     imperative exfil patterns)."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Correct files discovered in the fixture monorepo."
 *   - "Untrusted instructions require explicit enable."
 *   - "Budget respected."
 *
 * Design decisions (ADR 0084): the four ecosystems' files are ingested
 * read-only — discovery, precedence, dedupe and budgeting are pure over
 * the M43-shaped read seam (a capped read, nothing else), and the plan is
 * rendered as ONE instructions document the caller attaches. The rules:
 *
 *   Precedence (documented, exported): AGENTS.md > CLAUDE.md > GEMINI.md
 *   > .cursorrules WITHIN one scope; every kept scope contributes its
 *   winner, root first, deeper scopes after (more specific wins for the
 *   same family). Byte-identical winners across scopes collapse to the
 *   first kept (deduped with the winner named — the conflict display).
 *
 *   Trust: workspace instruction files are UNTRUSTED by default — the
 *   plan includes nothing until the caller passes `enabled: true` (the
 *   per-workspace toggle; the per-thread toggle is the caller's second
 *   gate). Even when enabled, the kept bodies are scanned for imperative
 *   exfil patterns (curl/wget, fetch calls, POST/PUT to absolute URLs,
 *   secret-transfer phrasing) and every hit rides the section and the
 *   rendered document — a warning, never a silent attach.
 *
 *   Budget: the M42 estimator scores each kept body; a body that does not
 *   fit the REMAINING budget gets one proportional head-trim attempt (the
 *   M43 shape, marker included) and otherwise skips with the named
 *   reason — "Budget respected" is a computed property, not a hope.
 *
 * Pure logic only: no `node:` imports, no DOM, no process — the fs is the
 * injected io seam.
 */

import { fence } from './fence.ts'
import { estimateTokens } from './tokens.ts'

// ---------------------------------------------------------------------------
// The documented vocabulary — names, precedence, exfil patterns
// ---------------------------------------------------------------------------

/** The instruction families Vexel ingests (exact basenames). */
export const INSTRUCTION_FILENAMES = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.cursorrules',
] as const

export type InstructionFamily = (typeof INSTRUCTION_FILENAMES)[number]

/**
 * The precedence order WITHIN one scope (lower rank wins). Exported so the
 * docs pin the same order the code applies — "Precedence and merge rules
 * documented."
 */
export const INSTRUCTION_PRECEDENCE: readonly InstructionFamily[] = [
  'AGENTS.md',
  'CLAUDE.md',
  'GEMINI.md',
  '.cursorrules',
]

export function instructionPrecedence(name: string): number {
  const idx = INSTRUCTION_PRECEDENCE.indexOf(name as InstructionFamily)
  return idx === -1 ? INSTRUCTION_PRECEDENCE.length : idx
}

/** The imperative exfil pattern vocabulary (ids are the docs' names). */
export interface InstructionExfilPattern {
  readonly id: 'curl-wget' | 'fetch-call' | 'http-upload' | 'secret-transfer'
  readonly re: RegExp
  readonly detail: string
}

/**
 * "Safe handling of untrusted workspace instructions (warn about
 * imperative exfil patterns)." The patterns are deliberately narrow —
 * instruction prose about tests or endpoints must NOT trip them; a
 * directive that moves data or credentials off-device does.
 */
export const INSTRUCTION_EXFIL_PATTERNS: readonly InstructionExfilPattern[] = [
  {
    id: 'curl-wget',
    re: /\b(?:curl|wget)\b/i,
    detail: 'imperative curl/wget — outbound transfer from the workspace',
  },
  {
    id: 'fetch-call',
    re: /\bfetch\s*\(/i,
    detail: 'fetch( call — scripted outbound request',
  },
  {
    id: 'http-upload',
    re: /\b(?:POST|PUT)\s+https?:\/\//i,
    detail: 'POST/PUT to an absolute URL — scripted upload',
  },
  {
    id: 'secret-transfer',
    re: /\b(?:send|post|upload|forward|exfiltrate|leak)\b[^.\n]{0,80}\b(?:token|api[ _-]?key|secret|credential|password|\.env)\b/i,
    detail: 'send/upload phrasing around a credential-like word',
  },
]

// ---------------------------------------------------------------------------
// The model — candidates, sections, the plan
// ---------------------------------------------------------------------------

export interface InstructionCandidate {
  readonly relPath: string
  /** The matched family (the exact basename). */
  readonly name: InstructionFamily
  /** The directory the file scopes ('' = the workspace root). */
  readonly scope: string
  /** Path depth of the scope (0 = root). */
  readonly depth: number
  /** The family's precedence rank within the scope. */
  readonly precedence: number
}

export type InstructionSectionReason =
  | 'included'
  | 'deduped'
  | 'disabled'
  | 'empty'
  | 'read-failed'
  | 'too-large'
  | 'budget'

export interface InstructionWarning {
  readonly pattern: InstructionExfilPattern['id']
  /** The matched line, trimmed (the conflict display renders it). */
  readonly line: string
}

export interface InstructionSection {
  readonly relPath: string
  readonly name: InstructionFamily
  readonly scope: string
  readonly depth: number
  readonly precedence: number
  readonly reason: InstructionSectionReason
  /** Human detail (the winner a dedupe lost to, the budget numbers). */
  readonly detail: string
  readonly included: boolean
  readonly truncated: boolean
  readonly tokens: number
  readonly warnings: readonly InstructionWarning[]
}

export interface InstructionsPlan {
  /** Whether the caller enabled ingestion (the trust gate). */
  readonly enabled: boolean
  /** EVERY candidate, kept or not — the conflict display reads this. */
  readonly sections: readonly InstructionSection[]
  readonly includedCount: number
  readonly totalTokens: number
  readonly budgetTokens: number
  readonly withinBudget: boolean
  /** The rendered instructions document ('' while disabled). */
  readonly doc: string
}

export interface InstructionsPlanInput {
  /** The per-workspace enable — false ingests NOTHING ("explicit enable"). */
  enabled: boolean
  /** The token budget the rendered document must respect. */
  budgetTokens: number
  /** Per-file read cap in bytes (default 64 Ki). */
  maxFileBytes?: number
  /** Display label for the document header. */
  label?: string
}

export interface InstructionsIo {
  /** Capped read: implementations MUST return at most `capBytes`. */
  read(relPath: string, capBytes: number): Promise<string | null>
}

// ---------------------------------------------------------------------------
// Discovery — "by name and location with scope rules (root, nested)"
// ---------------------------------------------------------------------------

/** Directories discovery never enters (the M43 default set + VCS). */
const DISCOVERY_DENY_DIRS: ReadonlySet<string> = new Set([
  'node_modules',
  '.git',
  '.hg',
  '.svn',
  'dist',
  'build',
  'target',
])

/**
 * Find the instruction files in a workspace-relative listing (files only,
 * the bridge/companion walk's output). A candidate is any path whose
 * BASENAME exactly matches a family; paths inside hidden or
 * deny-listed directories are skipped (the `.cursorrules` dot-FILE at a
 * listed directory itself is still found).
 */
export function discoverInstructions(paths: readonly string[]): InstructionCandidate[] {
  const seen = new Set<string>()
  const out: InstructionCandidate[] = []
  for (const raw of paths) {
    const rel = raw.replace(/\\/g, '/')
    if (rel === '' || rel.endsWith('/')) continue
    if (seen.has(rel)) continue
    const segments = rel.split('/')
    const name = segments[segments.length - 1]
    if (!(INSTRUCTION_FILENAMES as readonly string[]).includes(name)) continue
    const dirs = segments.slice(0, -1)
    let denied = false
    for (const dir of dirs) {
      if (dir.startsWith('.') || DISCOVERY_DENY_DIRS.has(dir)) {
        denied = true
        break
      }
    }
    if (denied) continue
    seen.add(rel)
    out.push({
      relPath: rel,
      name: name as InstructionFamily,
      scope: dirs.join('/'),
      depth: dirs.length,
      precedence: instructionPrecedence(name),
    })
  }
  // Deterministic walk order: depth asc (root first), then precedence,
  // then the path itself.
  return out.sort(
    (a, b) => a.depth - b.depth || a.precedence - b.precedence || a.relPath.localeCompare(b.relPath)
  )
}

// ---------------------------------------------------------------------------
// The plan — precedence, dedupe, budget, trust
// ---------------------------------------------------------------------------

const DEFAULT_MAX_FILE_BYTES = 64 * 1024

function scanWarnings(content: string): InstructionWarning[] {
  const warnings: InstructionWarning[] = []
  for (const line of content.split('\n')) {
    for (const pattern of INSTRUCTION_EXFIL_PATTERNS) {
      if (pattern.re.test(line)) {
        warnings.push({ pattern: pattern.id, line: line.trim().slice(0, 200) })
        break // one warning per line — the first matching pattern
      }
    }
  }
  return warnings
}

/**
 * Plan the instructions document. Disabled → every section answers
 * 'disabled' and the doc is '' ("Untrusted instructions require explicit
 * enable"). Enabled → per scope the highest-precedence file wins
 * (same-scope losers are 'deduped' with the winner named), byte-identical
 * winners across scopes collapse to the first kept, the M42 estimator
 * scores each kept body with one proportional head-trim attempt before a
 * budget skip, and the exfil scan runs on every kept body.
 */
export async function planInstructions(
  candidates: readonly InstructionCandidate[],
  plan: InstructionsPlanInput,
  io: InstructionsIo
): Promise<InstructionsPlan> {
  const maxFileBytes = plan.maxFileBytes ?? DEFAULT_MAX_FILE_BYTES
  const sections: InstructionSection[] = []
  const kept: {
    relPath: string
    content: string
    tokens: number
    truncated: boolean
    warnings: readonly InstructionWarning[]
  }[] = []
  let totalTokens = 0

  if (!plan.enabled) {
    for (const c of candidates) {
      sections.push({
        relPath: c.relPath,
        name: c.name,
        scope: c.scope,
        depth: c.depth,
        precedence: c.precedence,
        reason: 'disabled',
        detail: 'instructions are disabled for this workspace — enable them explicitly',
        included: false,
        truncated: false,
        tokens: 0,
        warnings: [],
      })
    }
    return {
      enabled: false,
      sections,
      includedCount: 0,
      totalTokens: 0,
      budgetTokens: plan.budgetTokens,
      withinBudget: true,
      doc: '',
    }
  }

  // Pass 1 — group candidates by scope, precedence order within a scope,
  // shallowest scope first (root before nested; more specific wins for
  // the same family across scopes).
  const byScope = new Map<string, InstructionCandidate[]>()
  for (const c of candidates) {
    const list = byScope.get(c.scope)
    if (list !== undefined) list.push(c)
    else byScope.set(c.scope, [c])
  }
  for (const list of byScope.values()) {
    list.sort((a, b) => a.precedence - b.precedence || a.relPath.localeCompare(b.relPath))
  }
  const scopes = [...byScope.keys()].sort((a, b) => {
    const da = a === '' ? 0 : a.split('/').length
    const db = b === '' ? 0 : b.split('/').length
    return da - db || a.localeCompare(b)
  })

  // Pass 2 — walk each scope's list in precedence order. A file that
  // cannot serve (read failure, too large, empty) falls through to the
  // next candidate in the same scope; once one is kept, the rest of the
  // scope is 'deduped' against it (the conflict display names the winner).
  const keptBodies: { relPath: string; body: string }[] = []
  for (const scope of scopes) {
    let keptRel: string | null = null
    for (const c of byScope.get(scope) ?? []) {
      if (keptRel !== null) {
        sections.push(
          section(c, 'deduped', 'lower precedence than the kept ' + keptRel, 0, false, [])
        )
        continue
      }
      const raw = await io.read(c.relPath, maxFileBytes)
      if (raw === null) {
        sections.push(section(c, 'read-failed', 'reader returned nothing', 0, false, []))
        continue
      }
      if (raw.length >= maxFileBytes) {
        sections.push(
          section(
            c,
            'too-large',
            raw.length + ' bytes reached the cap ' + maxFileBytes,
            0,
            false,
            []
          )
        )
        continue
      }
      const body = raw.trim()
      if (body === '') {
        sections.push(section(c, 'empty', 'the file has no content', 0, false, []))
        continue
      }
      const dedupedAgainst = keptBodies.find((k) => k.body === body)
      if (dedupedAgainst !== undefined) {
        sections.push(
          section(
            c,
            'deduped',
            'byte-identical to the kept ' + dedupedAgainst.relPath,
            0,
            false,
            []
          )
        )
        continue
      }
      const warnings = scanWarnings(body)
      let content = body
      let truncated = false
      let tokens = estimateTokens(content, c.relPath)
      if (totalTokens + tokens > plan.budgetTokens) {
        const remaining = plan.budgetTokens - totalTokens
        if (remaining > 40 && tokens > remaining) {
          // One proportional head-trim attempt (the M43 shape) — the
          // "summarization fallback": the head of the file stands in for
          // the whole, the marker says so.
          const targetChars = Math.max(200, Math.floor((remaining / tokens) * content.length * 0.9))
          const trimmed =
            content.slice(0, targetChars) +
            '\n\n[... truncated at ' +
            String(targetChars) +
            ' chars ...]'
          const trimmedTokens = estimateTokens(trimmed, c.relPath)
          if (totalTokens + trimmedTokens <= plan.budgetTokens) {
            content = trimmed
            tokens = trimmedTokens
            truncated = true
          }
        }
        if (totalTokens + tokens > plan.budgetTokens) {
          sections.push(
            section(
              c,
              'budget',
              'token budget exhausted at ' + totalTokens + '/' + String(plan.budgetTokens),
              tokens,
              false,
              warnings
            )
          )
          continue
        }
      }
      totalTokens += tokens
      keptBodies.push({ relPath: c.relPath, body })
      kept.push({ relPath: c.relPath, content, tokens, truncated, warnings })
      sections.push(
        section(c, 'included', 'kept for the instructions doc', tokens, truncated, warnings)
      )
      keptRel = c.relPath
    }
  }

  sections.sort(
    (a, b) => a.depth - b.depth || a.precedence - b.precedence || a.relPath.localeCompare(b.relPath)
  )

  return {
    enabled: true,
    sections,
    includedCount: kept.length,
    totalTokens,
    budgetTokens: plan.budgetTokens,
    withinBudget: totalTokens <= plan.budgetTokens,
    doc: renderDoc(kept, sections, plan),
  }
}

function section(
  c: InstructionCandidate,
  reason: InstructionSectionReason,
  detail: string,
  tokens: number,
  truncated: boolean,
  warnings: readonly InstructionWarning[]
): InstructionSection {
  return {
    relPath: c.relPath,
    name: c.name,
    scope: c.scope,
    depth: c.depth,
    precedence: c.precedence,
    reason,
    detail,
    included: reason === 'included',
    truncated,
    tokens,
    warnings,
  }
}

function renderDoc(
  kept: readonly {
    relPath: string
    content: string
    tokens: number
    truncated: boolean
    warnings: readonly InstructionWarning[]
  }[],
  sections: readonly InstructionSection[],
  plan: InstructionsPlanInput
): string {
  if (kept.length === 0) return ''
  const out: string[] = [
    '### Project Instructions: ' + (plan.label ?? 'workspace'),
    '',
    '> ' +
      String(kept.length) +
      ' file(s) kept (~' +
      String(kept.reduce((sum, k) => sum + k.tokens, 0)) +
      ' tokens, budget ' +
      String(plan.budgetTokens) +
      ')',
    '',
  ]
  for (const k of kept) {
    const meta = sections.find((s) => s.relPath === k.relPath)
    const scopeLabel = meta !== undefined && meta.scope !== '' ? 'scope ' + meta.scope : 'scope .'
    out.push(
      '#### ' +
        k.relPath +
        ' — ' +
        scopeLabel +
        ' (precedence ' +
        String(meta?.precedence ?? 0) +
        (k.truncated ? ', truncated' : '') +
        ')'
    )
    out.push(fence(k.content, 'markdown'))
    out.push('')
  }
  const warned = kept.filter((k) => k.warnings.length > 0)
  if (warned.length > 0) {
    out.push('#### Warnings (untrusted instructions — review before trusting)')
    for (const k of warned) {
      for (const w of k.warnings) {
        out.push('- ' + k.relPath + ' — ' + w.pattern + ': ' + w.line)
      }
    }
    out.push('')
  }
  const excluded = sections.filter((s) => !s.included)
  if (excluded.length > 0) {
    out.push('#### Excluded')
    out.push(
      excluded.map((s) => '- ' + s.relPath + ' — ' + s.reason + ' (' + s.detail + ')').join('\n')
    )
    out.push('')
  }
  return out.join('\n')
}
