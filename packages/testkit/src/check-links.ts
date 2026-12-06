/**
 * M28 (milestones/M28.md) — link checker (a required CI check).
 *
 * Scope pinned (quoted from the milestone): "Add `i18n:check`, link checker,
 * size-limit, perf gate, security harness, docs-match-code to required
 * checks."
 *
 * Deterministic and offline: every relative link in the repository's
 * Markdown surfaces (README, AGENTS, ROADMAP, PRIVACY, SECURITY, docs/,
 * milestones/, examples/, per-package README files) must resolve to an
 * existing file, and every `#anchor` must resolve to a GitHub-style heading
 * slug in the target file. Absolute URLs and bare `#` fragments are out of
 * scope — there is no network access in CI for link checking.
 */
import fs from 'node:fs'
import path from 'node:path'

export interface LinkViolation {
  /** File containing the broken link, relative to the repo root. */
  file: string
  /** The raw link target text. */
  link: string
  reason: string
}

/** Files and directories scanned for relative links (all Markdown). */
export const LINK_CHECK_ROOTS: readonly string[] = [
  'README.md',
  'AGENTS.md',
  'ROADMAP.md',
  'PRIVACY.md',
  'SECURITY.md',
  'docs',
  'milestones',
  'examples',
]

const MARKDOWN_LINK = /\[[^\]]*\]\(([^)\s]+)(?:\s+"[^"]*")?\)/g

/** GitHub heading slug: lowercase, drop punctuation, spaces → hyphens. */
export function headingSlug(heading: string): string {
  return heading
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N} -]/gu, '')
    .replace(/ /g, '-')
}

function collectMarkdownFiles(root: string, rel: string): string[] {
  const full = path.join(root, rel)
  if (!fs.existsSync(full)) return []
  const stat = fs.statSync(full)
  if (stat.isFile()) return [rel]
  const out: string[] = []
  for (const entry of fs
    .readdirSync(full, { withFileTypes: true })
    .sort((a, b) => a.name.localeCompare(b.name))) {
    if (entry.name === 'node_modules' || entry.name === 'dist' || entry.name.startsWith('.'))
      continue
    const childRel = path.join(rel, entry.name)
    if (entry.isDirectory()) out.push(...collectMarkdownFiles(root, childRel))
    else if (entry.name.endsWith('.md')) out.push(childRel)
  }
  return out
}

/** Strip fenced code blocks so link-like text inside fences is ignored. */
function stripFences(markdown: string): string {
  return markdown.replace(/^```[^\n]*\n[\s\S]*?^```/gm, '')
}

function headingSlugsOf(markdown: string): Set<string> {
  const slugs = new Set<string>()
  for (const line of markdown.split('\n')) {
    const m = /^#{1,6}\s+(.*)$/.exec(line)
    if (m) slugs.add(headingSlug(m[1]))
  }
  return slugs
}

/**
 * Check all relative links in the repo's Markdown. Returns the violations;
 * an empty array means every relative link resolves (file and, when present,
 * heading anchor).
 */
export function checkRelativeLinks(root: string): LinkViolation[] {
  const violations: LinkViolation[] = []
  const files = LINK_CHECK_ROOTS.flatMap((rel) => collectMarkdownFiles(root, rel))
  for (const file of files) {
    const markdown = stripFences(fs.readFileSync(path.join(root, file), 'utf8'))
    for (const match of markdown.matchAll(MARKDOWN_LINK)) {
      const raw = match[1]
      // Absolute URLs and bare-URL references are out of scope (no network).
      if (/^(https?:|mailto:)/.test(raw)) continue
      const [relTarget, anchor] = raw.split('#')
      if (relTarget === undefined || relTarget === '') {
        // Same-document anchor: resolve against this file's headings.
        if (anchor !== undefined && anchor !== '') {
          const slugs = headingSlugsOf(markdown)
          if (!slugs.has(headingSlug(anchor))) {
            violations.push({ file, link: raw, reason: 'anchor not found in the same file' })
          }
        }
        continue
      }
      const target = path.resolve(
        path.dirname(path.join(root, file)),
        decodeURIComponent(relTarget)
      )
      if (!fs.existsSync(target)) {
        violations.push({ file, link: raw, reason: 'target file does not exist' })
        continue
      }
      if (anchor !== undefined && anchor !== '' && target.endsWith('.md')) {
        const slugs = headingSlugsOf(stripFences(fs.readFileSync(target, 'utf8')))
        if (!slugs.has(headingSlug(anchor))) {
          violations.push({ file, link: raw, reason: 'anchor not found in target file' })
        }
      }
    }
  }
  return violations
}
