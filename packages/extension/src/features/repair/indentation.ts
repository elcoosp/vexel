/**
 * M52 (milestones/M52.md) — the pure indentation reconstruction module.
 *
 * Scope line pinned here (quoted verbatim): "Preserve indentation
 * reconstruction as a separate pure module."
 *
 * `reconstructStructuralIndentation` moves out of code-highlight.ts
 * (which was a DOM half and a pure half in one file). The decision table
 * is unchanged — byte-identical behavior, pinned by the repair invariants
 * suite and the code-highlight unit tests (which import through the
 * code-highlight re-export). This module has no DOM imports: the M50
 * planner binds it as `ReindentFn`, and the M52 tokenizer consumes the
 * registry, not the reindenter.
 */

function stripPythonComment(line: string): string {
  let q: string | null = null
  for (let i = 0; i < line.length; i += 1) {
    const ch = line[i]
    if (q) {
      if (ch === '\\') i += 1
      else if (ch === q) q = null
      continue
    }
    if (ch === "'" || ch === '"') q = ch
    else if (ch === '#') return line.slice(0, i).trimEnd()
  }
  return line.trimEnd()
}

export function reconstructStructuralIndentation(
  headCode: string,
  strippedTail: string,
  lang: string
): string {
  const l = lang.toLowerCase()
  const isPython = l === 'py' || l === 'python'
  const BT1 = String.fromCodePoint(96)

  // Zero false positives + idempotency: an empty tail means there is nothing to
  // re-indent, so the head must pass through untouched. Appending a trailing
  // newline here would break idempotency (re-running on the already-reconstructed
  // output would add another newline each pass).
  if (strippedTail.length === 0) {
    return headCode
  }

  // Bash / shell: scope is delimitd by `then/fi`, `do/done`, `case/esac` — NOT by
  // braces. Heredoc bodies and `${...}`/`$(...)`/`((...))` constructs contain
  // braces/parens that are string/arithmetic content, not scope structure. The
  // brace-delimited branch below has no model for any of this, so feeding it a
  // bash head whose heredoc body or command substitutions have unbalanced braces
  // seeds a large `depth` and re-indents a flat tail many levels deep — the
  // "cumulatively increasing indentation" symptom from repair-debug bash 18-35,
  // and it is non-idempotent across re-scans (the spurious indent is baked back
  // into the head). Bash tail lines arrive already indented by the model/stream,
  // so the safe, idempotent, zero-false-positive behavior is to preserve the
  // tail's own indentation verbatim and only normalize the head/tail join.
  if (l === 'bash' || l === 'sh' || l === 'shell' || l === 'zsh') {
    return headCode.replace(/\n+$/, '') + '\n' + strippedTail.replace(/^\n+/, '')
  }

  if (isPython) {
    let inClass = false
    let depth = 0
    let bracketDepth = 0
    const headLines = headCode.split('\n')
    for (const raw of headLines) {
      const trimmed = raw.trim()
      if (!trimmed || trimmed.startsWith('#')) continue
      const spaces = raw.length - raw.trimStart().length
      if (spaces === 0) {
        if (/^class\s+[A-Za-z_]/.test(trimmed)) inClass = true
        else if (/^(?:def|async\s+def|if\s+__name__)\b/.test(trimmed)) inClass = false
      }
      const codeOnly = stripPythonComment(trimmed)
      let q: string | null = null
      for (let i = 0; i < codeOnly.length; i += 1) {
        const c = codeOnly[i]
        if (q) {
          if (c === '\\') i += 1
          else if (c === q) q = null
          continue
        }
        if (c === "'" || c === '"') q = c
        else if (c === '(' || c === '[' || c === '{') bracketDepth += 1
        else if (c === ')' || c === ']' || c === '}') bracketDepth = Math.max(0, bracketDepth - 1)
      }
      depth = Math.floor(spaces / 4)
      if (bracketDepth === 0 && codeOnly.endsWith(':')) depth += 1
    }

    let justReturned = false
    const outLines: string[] = []
    for (const rawLine of strippedTail.split('\n')) {
      const line = rawLine.trim()
      if (!line) {
        outLines.push('')
        continue
      }
      const codeOnly = stripPythonComment(line)
      const minFloor = inClass ? 1 : 0

      if (bracketDepth === 0) {
        if (/^class\s+[A-Za-z_]/.test(codeOnly)) {
          inClass = true
          depth = 0
          justReturned = false
        } else if (/^if\s+__name__\s*==/.test(codeOnly)) {
          inClass = false
          depth = 0
          justReturned = false
        } else if (
          /^@[A-Za-z_]/.test(codeOnly) ||
          /^(?:async\s+def|def)\s+[A-Za-z_]/.test(codeOnly)
        ) {
          depth = inClass ? 1 : 0
          justReturned = false
        } else if (/^(?:elif\b|else\s*:|except\b|finally\s*:)/.test(codeOnly)) {
          depth = Math.max(minFloor, depth - 1)
          justReturned = false
        } else if (justReturned && depth > minFloor) {
          depth = Math.max(minFloor, depth - 1)
          justReturned = false
        }
      }

      const effectiveDepth = depth + (bracketDepth > 0 ? 1 : 0)
      outLines.push('    '.repeat(Math.max(0, effectiveDepth)) + line)

      let q: string | null = null
      for (let i = 0; i < codeOnly.length; i += 1) {
        const c = codeOnly[i]
        if (q) {
          if (c === '\\') i += 1
          else if (c === q) q = null
          continue
        }
        if (c === "'" || c === '"') q = c
        else if (c === '(' || c === '[' || c === '{') bracketDepth += 1
        else if (c === ')' || c === ']' || c === '}') bracketDepth = Math.max(0, bracketDepth - 1)
      }

      if (bracketDepth === 0 && codeOnly) {
        if (codeOnly.endsWith(':')) {
          depth += 1
          justReturned = false
        } else if (/^(?:return|raise|break|continue|pass)\b/.test(codeOnly)) {
          justReturned = true
        } else {
          justReturned = false
        }
      }
    }
    return headCode.replace(/\n+$/, '') + '\n' + outLines.join('\n')
  }

  // Brace-delimited languages (TS, JS, Rust, Go, C/C++, Java, CSS, JSON)
  let depth = 0
  let inSingle = false
  let inDouble = false
  let inBacktick = false
  let inBlockComment = false
  for (let i = 0; i < headCode.length; i += 1) {
    const ch = headCode[i]
    const next = headCode[i + 1]
    if (inBlockComment) {
      if (ch === '*' && next === '/') {
        inBlockComment = false
        i += 1
      }
      continue
    }
    if (inSingle) {
      if (ch === '\\') i += 1
      else if (ch === "'") inSingle = false
      continue
    }
    if (inDouble) {
      if (ch === '\\') i += 1
      else if (ch === '"') inDouble = false
      continue
    }
    if (inBacktick) {
      if (ch === '\\') i += 1
      else if (ch === BT1) inBacktick = false
      continue
    }
    if (ch === '/' && next === '*') {
      inBlockComment = true
      i += 1
      continue
    }
    if (ch === '/' && next === '/') {
      const nl = headCode.indexOf('\n', i)
      if (nl === -1) break
      i = nl
      continue
    }
    if (ch === "'") inSingle = true
    else if (ch === '"') inDouble = true
    else if (ch === BT1) inBacktick = true
    else if (ch === '{' || ch === '[' || ch === '(') depth += 1
    else if (ch === '}' || ch === ']' || ch === ')') depth = Math.max(0, depth - 1)
  }

  const outLines: string[] = []
  for (const rawLine of strippedTail.split('\n')) {
    const line = rawLine.trim()
    if (!line) {
      outLines.push('')
      continue
    }
    let leadingClosers = 0
    for (let j = 0; j < line.length; j += 1) {
      const c = line[j]
      if (c === '}' || c === ']' || c === ')') leadingClosers += 1
      else break
    }
    outLines.push('  '.repeat(Math.max(0, depth - leadingClosers)) + line)

    let s1 = false
    let s2 = false
    let s3 = false
    for (let j = 0; j < line.length; j += 1) {
      const c = line[j]
      const n = line.slice(j + 1, j + 2)
      if (s1) {
        if (c === '\\') j += 1
        else if (c === "'") s1 = false
        continue
      }
      if (s2) {
        if (c === '\\') j += 1
        else if (c === '"') s2 = false
        continue
      }
      if (s3) {
        if (c === '\\') j += 1
        else if (c === BT1) s3 = false
        continue
      }
      if (c === '/' && n === '/') break
      if (c === "'") s1 = true
      else if (c === '"') s2 = true
      else if (c === BT1) s3 = true
      else if (c === '{' || c === '[' || c === '(') depth += 1
      else if (c === '}' || c === ']' || c === ')') depth = Math.max(0, depth - 1)
    }
  }
  return headCode.replace(/\n+$/, '') + '\n' + outLines.join('\n')
}
