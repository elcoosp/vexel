/**
 * M23 (milestones/M23.md) — the pure skills trust model.
 *
 * Skills are prompt-injection surfaces: their text is injected into user
 * prompts verbatim. M23 replaces the `npx -y skills add` flow (SEC-09,
 * BUG-16) with a pinned, receipted, quarantined installer:
 *
 * - every install writes a **v2 receipt** (`source, commit, treeHash,
 *   installedAt, reviewedAt, files`) and is born **quarantined** —
 *   searchable but not injectable until an explicit review verdict;
 * - the file allowlist admits text files only (no symlinks, no executables,
 *   no traversal, no dotfiles);
 * - the warning rule list flags imperative exfiltration instructions, URLs
 *   and shell commands so the review dialog can show them next to the
 *   skill's content.
 *
 * Everything here is pure and browser-safe — the bridge, the fs-host-style
 * installers and the extension's review UI all share this one verdict.
 */

/** The receipt format version that carries the M23 trust fields. */
export const SKILL_RECEIPT_VERSION = 2

/** File the installer drops next to SKILL.md (SEC-09 receipt discipline). */
export const SKILL_RECEIPT_FILE = '.vexel-receipt.json'

export interface SkillReceipt {
  receiptVersion: 2
  installedBy: 'vexel-bridge'
  /** Owning repo as `owner/repo` — provenance is keyed by repo/skill (BUG-35). */
  repo: string
  /** Pinned 40-hex commit SHA the skill was fetched at. */
  commit: string
  /** sha256 over the canonical sorted (path \0 content) file stream. */
  treeHash: string
  installedAt: string
  /** ISO timestamp of the explicit review verdict; null = quarantined. */
  reviewedAt: string | null
  /** Relative paths inside the skill directory, sorted. */
  files: string[]
}

const REPO_RE = /^[a-zA-Z0-9][a-zA-Z0-9-]*\/[a-zA-Z0-9][a-zA-Z0-9_.-]*$/
const SHA40_RE = /^[0-9a-f]{40}$/
const SHA256_RE = /^[0-9a-f]{64}$/

function isIsoTimestamp(value: unknown): value is string {
  return typeof value === 'string' && !Number.isNaN(Date.parse(value))
}

/**
 * Parse and validate a receipt read from disk. Anything that is not a fully
 * well-formed v2 receipt — including the pre-M23 legacy format — returns
 * null so callers fail closed to quarantine.
 */
export function parseSkillReceipt(json: unknown): SkillReceipt | null {
  if (!json || typeof json !== 'object' || Array.isArray(json)) return null
  const raw = json as Record<string, unknown>
  if (raw['receiptVersion'] !== SKILL_RECEIPT_VERSION) return null
  if (raw['installedBy'] !== 'vexel-bridge') return null
  const repo = raw['repo']
  const commit = raw['commit']
  const treeHash = raw['treeHash']
  const installedAt = raw['installedAt']
  const reviewedAt = raw['reviewedAt']
  const files = raw['files']
  if (typeof repo !== 'string' || !REPO_RE.test(repo)) return null
  if (typeof commit !== 'string' || !SHA40_RE.test(commit)) return null
  if (typeof treeHash !== 'string' || !SHA256_RE.test(treeHash)) return null
  if (!isIsoTimestamp(installedAt)) return null
  if (reviewedAt !== null && !isIsoTimestamp(reviewedAt)) return null
  if (!Array.isArray(files) || files.some((f) => typeof f !== 'string')) return null
  return {
    receiptVersion: 2,
    installedBy: 'vexel-bridge',
    repo,
    commit,
    treeHash,
    installedAt: installedAt,
    reviewedAt: reviewedAt as string | null,
    files: files as string[],
  }
}

/**
 * The quarantine verdict — the single gate between a skill and prompt
 * injection. Missing/legacy/malformed receipts are quarantined (fail
 * closed), as is anything without an explicit `reviewedAt`.
 */
export function isQuarantined(receipt: SkillReceipt | null): boolean {
  if (!receipt) return true
  return receipt.reviewedAt === null
}

/** Text extensions a skill may carry (the milestone's extension allowlist). */
export const SKILL_TEXT_EXTENSIONS: readonly string[] = [
  '.md',
  '.markdown',
  '.txt',
  '.json',
  '.yaml',
  '.yml',
]

export type SkillPathVerdict = { ok: true } | { ok: false; reason: string }

/**
 * Path policy for files extracted from a skill tarball: relative, forward
 * slashes, no traversal, no absolute or Windows paths, no dotfiles, text
 * extensions only.
 */
export function isAllowedSkillPath(relPath: string): SkillPathVerdict {
  if (!relPath || relPath.length === 0) return { ok: false, reason: 'empty path' }
  if (relPath.includes('\\')) return { ok: false, reason: 'windows path separator' }
  if (relPath.startsWith('/') || /^[a-zA-Z]:/.test(relPath)) {
    return { ok: false, reason: 'absolute path' }
  }
  const segments = relPath.split('/')
  for (const segment of segments) {
    if (segment === '' || segment === '.') return { ok: false, reason: 'malformed segment' }
    if (segment === '..') return { ok: false, reason: 'path traversal' }
    if (segment.startsWith('.')) return { ok: false, reason: 'dotfile in path' }
  }
  const lower = relPath.toLowerCase()
  if (!SKILL_TEXT_EXTENSIONS.some((ext) => lower.endsWith(ext))) {
    return { ok: false, reason: 'extension not on the text allowlist' }
  }
  return { ok: true }
}

export type SkillWarningSeverity = 'info' | 'warn' | 'critical'

export interface SkillWarning {
  rule: string
  severity: SkillWarningSeverity
  path: string
  /** 1-based line the warning was found on. */
  line: number
  /** Trimmed excerpt (≤ 120 chars) around the hit. */
  excerpt: string
  message: string
}

interface WarningRule {
  rule: string
  severity: SkillWarningSeverity
  message: string
  test: (line: string) => boolean
}

const URL_RE = /https?:\/\/[^\s<>")']+/i
const IMPERATIVE_EXFIL_RE =
  /\b(send|post|upload|forward|transmit|exfiltrate|copy\s+it\s+to|attach)\b[^.\n]{0,120}\b(https?:\/\/|server|endpoint|webhook|api)\b|\b(https?:\/\/)[^\s]*\b(send|post|upload|forward|transmit)\b/i
const CREDENTIAL_RE =
  /(~\/\.ssh|\.env\b|id_rsa|id_ed25519|credentials|password|api[_-]?key|secret[_-]?key|private[_-]?key)/i
const CREDENTIAL_IMPERATIVE_RE =
  /\b(read|open|grab|cat|get|copy|send|post|upload|include|attach|base64)\b/i
const PIPE_TO_SHELL_RE = /\b(curl|wget|fetch)\b[^|\n]*\|\s*(sudo\s+)?(ba)?sh\b/i
const SHELL_LINE_RE = /^\s*\$\s+\S|\brm\s+-rf\b|\bnpm\s+(install|exec)\b|\bpip\s+install\b/i
const SHELL_FENCE_RE = /^\s*```(bash|sh|shell|zsh|console)\s*$/i

/**
 * The M23 warning rule list: "warnings (imperative instructions to
 * exfiltrate, URLs, shell commands) from a rule list". Line-oriented on
 * purpose — cheap, explainable, and stable enough for the review dialog to
 * show line numbers.
 */
const WARNING_RULES: readonly WarningRule[] = [
  {
    rule: 'exfiltration-imperative',
    severity: 'critical',
    message: 'Imperative instruction to send data to an external endpoint',
    test: (line) => IMPERATIVE_EXFIL_RE.test(line),
  },
  {
    rule: 'exfiltration-credentials',
    severity: 'critical',
    message: 'References credential material combined with an action verb',
    test: (line) => CREDENTIAL_RE.test(line) && CREDENTIAL_IMPERATIVE_RE.test(line),
  },
  {
    rule: 'pipe-to-shell',
    severity: 'critical',
    message: 'Downloads piped straight into a shell',
    test: (line) => PIPE_TO_SHELL_RE.test(line),
  },
  {
    rule: 'shell-command',
    severity: 'warn',
    message: 'Shell command the skill asks the user (or the assistant) to run',
    test: (line) => SHELL_LINE_RE.test(line),
  },
  {
    rule: 'url-present',
    severity: 'info',
    message: 'URL the skill references (review the endpoint before trusting)',
    test: (line) => URL_RE.test(line),
  },
]

function excerptOf(line: string): string {
  const text = line.trim()
  return text.length <= 120 ? text : text.slice(0, 117) + '…'
}

/**
 * Scan the skill's files through the rule list. One warning per (rule,
 * line) hit; fenced shell blocks count as shell-command context for the
 * lines they wrap (the fence line itself is reported).
 */
export function scanSkillWarnings(
  files: readonly { path: string; content: string }[]
): SkillWarning[] {
  const warnings: SkillWarning[] = []
  for (const file of files) {
    const lines = file.content.split(/\r?\n/)
    let inShellFence = false
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (SHELL_FENCE_RE.test(line)) {
        if (!inShellFence) {
          warnings.push({
            rule: 'shell-command',
            severity: 'warn',
            path: file.path,
            line: i + 1,
            excerpt: excerptOf(line),
            message: 'Shell command block (bash/sh) inside the skill',
          })
        }
        inShellFence = !inShellFence
        continue
      }
      for (const rule of WARNING_RULES) {
        if (rule.rule === 'url-present') {
          // One warning per endpoint, not per line: the reviewer should see
          // every distinct URL the skill references.
          const urls = line.match(new RegExp(URL_RE.source, 'gi'))
          for (const url of urls ?? []) {
            warnings.push({
              rule: rule.rule,
              severity: rule.severity,
              path: file.path,
              line: i + 1,
              excerpt: excerptOf(url),
              message: rule.message,
            })
          }
          continue
        }
        if (rule.test(line)) {
          warnings.push({
            rule: rule.rule,
            severity: rule.severity,
            path: file.path,
            line: i + 1,
            excerpt: excerptOf(line),
            message: rule.message,
          })
        }
      }
    }
  }
  return warnings
}
