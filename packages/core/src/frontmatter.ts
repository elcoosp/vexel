/**
 * core/frontmatter — the YAML subset real SKILL.md files use.
 *
 * M1 (milestones/M1.md): "Add core/frontmatter.ts implementing the YAML
 * subset real skills use (scalars, quoted, `>`/`|` folded/literal, lists,
 * BOM, CRLF) and migrate both parsers." This replaces the diverging
 * `parseSkillMarkdown` implementations (BUG-15) with one tested parser.
 *
 * Supported subset (documented):
 * - `---` fenced frontmatter with BOM and CRLF normalization
 * - plain scalars (with `# comment` suffix), single- and double-quoted scalars
 * - indented continuation lines of plain scalars
 * - folded (`>`, `>-`, `>+`) and literal (`|`, `|-`, `|+`) block scalars
 * - `- item` lists and inline `[a, b]` lists
 * - unknown keys are preserved in `data`
 */

export interface ParsedFrontmatter {
  /** All top-level keys; scalars as strings, `- item` blocks as string arrays. */
  data: Record<string, string | string[]>
  /** `data.name` or the provided fallback. */
  name: string
  /** `data.description` or `''`. */
  description: string
  /** Everything after the closing `---`, trimmed. */
  body: string
}

function isMarker(line: string): boolean {
  return line === '---'
}

function stripDoubleQuotes(v: string): string {
  return v.slice(1, -1).replace(/\\(.)/g, (_, ch: string) => {
    if (ch === 'n') return '\n'
    if (ch === 't') return '\t'
    if (ch === 'r') return '\r'
    return ch
  })
}

function stripSingleQuotes(v: string): string {
  return v.slice(1, -1).replace(/''/g, "'")
}

function parseScalar(v: string): string {
  const trimmed = v.trim()
  if (trimmed.length >= 2 && trimmed.startsWith('"') && trimmed.endsWith('"')) {
    return stripDoubleQuotes(trimmed)
  }
  if (trimmed.length >= 2 && trimmed.startsWith("'") && trimmed.endsWith("'")) {
    return stripSingleQuotes(trimmed)
  }
  // Unquoted scalars end at an unescaped ` #` comment marker.
  const hashIdx = trimmed.indexOf(' #')
  const cut = hashIdx === -1 ? trimmed : trimmed.slice(0, hashIdx)
  return cut.trim()
}

function parseInlineList(v: string): string[] | null {
  const trimmed = v.trim()
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null
  const inner = trimmed.slice(1, -1)
  if (inner.trim() === '') return []
  return inner.split(',').map((item) => parseScalar(item))
}

interface BlockScalar {
  style: '>' | '|'
  chomp: '' | '-' | '+'
}

function parseBlockIndicator(v: string): BlockScalar | null {
  const m = /^([>|])([+-]?)$/.exec(v.trim())
  if (!m) return null
  return { style: m[1] as '>' | '|', chomp: (m[2] || '') as '' | '-' | '+' }
}

function indentOf(line: string): number {
  const m = /^[ \t]*/.exec(line)
  return m ? m[0].length : 0
}

/** Render collected block lines per the documented folded/literal rules. */
function renderBlock(lines: string[], block: BlockScalar): string {
  const nonBlank = lines.filter((l) => l.trim() !== '')
  const blockIndent = nonBlank.length > 0 ? indentOf(nonBlank[0]) : 0
  const stripped = lines.map((l) => (l.trim() === '' ? '' : l.slice(blockIndent)))

  let text = ''
  if (block.style === '|') {
    text = stripped.join('\n')
  } else {
    let lastWasText = false
    for (const line of stripped) {
      if (line.trim() === '') {
        if (text !== '' && !text.endsWith('\n')) text += '\n'
        lastWasText = false
      } else {
        text += (lastWasText ? ' ' : '') + line
        lastWasText = true
      }
    }
  }
  if (block.chomp === '+') text += '\n'
  return text
}

function parseYamlSubset(lines: string[]): Record<string, string | string[]> {
  const data: Record<string, string | string[]> = {}
  let i = 0
  while (i < lines.length) {
    const line = lines[i]
    const trimmed = line.trim()
    i += 1
    if (trimmed === '' || trimmed.startsWith('#')) continue
    const kv = /^([A-Za-z0-9_.-]+):\s?(.*)$/.exec(trimmed)
    if (!kv) continue
    const key = kv[1]
    const rest = kv[2]
    if (rest === '') {
      // Block value: either a `- item` list or a `>`/`|` block scalar.
      const collected: string[] = []
      let listMode: boolean | null = null
      while (i < lines.length) {
        const next = lines[i]
        const nextTrimmed = next.trim()
        if (nextTrimmed === '') break
        if (listMode === null) listMode = /^\s*-\s*/.test(next)
        if (listMode) {
          if (!/^\s*-\s?/.test(next)) break
          collected.push(next)
          i += 1
        } else {
          if (indentOf(next) <= indentOf(line)) break
          collected.push(next)
          i += 1
        }
      }
      if (listMode) {
        const items: string[] = []
        for (const entry of collected) {
          const item = entry.replace(/^\s*-\s?/, '').trim()
          if (item !== '') items.push(parseScalar(item))
        }
        data[key] = items
      } else {
        // Look ahead for an explicit block-scalar indicator on the next line.
        data[key] = ''
      }
      continue
    }
    const block = parseBlockIndicator(rest)
    if (block) {
      const collected: string[] = []
      while (i < lines.length) {
        const next = lines[i]
        if (next.trim() === '') {
          // Blank line: keep only if more block content follows.
          const following = lines.slice(i + 1).find((l) => l.trim() !== '')
          if (following === undefined || indentOf(following) <= indentOf(line)) break
          collected.push(next)
          i += 1
          continue
        }
        if (indentOf(next) <= indentOf(line)) break
        collected.push(next)
        i += 1
      }
      data[key] = renderBlock(collected, block)
      continue
    }
    const inline = parseInlineList(rest)
    if (inline) {
      data[key] = inline
      continue
    }
    // Plain or quoted scalar; consume more-indented continuation lines.
    let value = rest
    while (i < lines.length && lines[i].trim() !== '' && indentOf(lines[i]) > indentOf(line)) {
      value += ' ' + lines[i].trim()
      i += 1
    }
    data[key] = parseScalar(value)
  }
  return data
}

/**
 * Parse SKILL.md-style frontmatter.
 *
 * Returns the parsed `data` map plus the conventional `name` /
 * `description` pair (name falls back to `fallbackName`, as the bridge's
 * skill registry does). Files without a well-formed `---` block return the
 * whole input as `body` with an empty `data` map.
 */
export function parseFrontmatter(raw: string, fallbackName = ''): ParsedFrontmatter {
  const normalized = raw.replace(/^\uFEFF/, '').replace(/\r\n/g, '\n')
  const lines = normalized.split('\n')
  if (lines.length === 0 || !isMarker(lines[0])) {
    return { data: {}, name: fallbackName, description: '', body: normalized.trim() }
  }
  let endIdx = -1
  for (let i = 1; i < lines.length; i++) {
    if (isMarker(lines[i])) {
      endIdx = i
      break
    }
  }
  if (endIdx === -1) {
    return { data: {}, name: fallbackName, description: '', body: normalized.trim() }
  }
  const data = parseYamlSubset(lines.slice(1, endIdx))
  const body = lines
    .slice(endIdx + 1)
    .join('\n')
    .trim()
  const rawName = data.name
  const rawDescription = data.description
  return {
    data,
    name: typeof rawName === 'string' && rawName !== '' ? rawName : fallbackName,
    description: typeof rawDescription === 'string' ? rawDescription : '',
    body,
  }
}
