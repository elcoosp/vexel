/**
 * M52 (milestones/M52.md) — the DOM half of the highlighter.
 *
 * Scope line pinned here (quoted verbatim): "Token styles from design
 * tokens; dark/light parity."
 *
 * The renderer consumes the pure tokenizer's spans (one opinion — the
 * scanner moved to ./tokenizer.ts) and keeps the emitter contract the
 * repair hot path relies on (AGENTS.md §3C): plain gaps coalesce into a
 * single text node, spans carry `data-vexel-tok` kinds, XSS-safe (text
 * content only, never innerHTML).
 *
 * Styles upgrade from hard-coded palette literals to design-token CSS
 * variables (`--vx-tok-*`, light/dark parity through the M29 theme
 * engine's `data-vexel-theme` attribute plus the system preference
 * fallback), with the light palette as the `var()` fallback so mirrored
 * shadow-root styles keep working (M52 keeps `mirrorSemanticTokenStyles`).
 */
import { resolveGrammar } from './grammar-registry.ts'
import { tokenizeLine, type HighlightLineTokens } from './tokenizer.ts'

export const TOKEN_STYLE_ID = 'vexel-code-tok-styles'

/** The light palette (also the `var()` fallback inside shadow roots). */
const LIGHT_TOKEN_VARS: ReadonlyArray<readonly [string, string]> = [
  ['--vx-tok-keyword', '#9334e6'],
  ['--vx-tok-string', '#188038'],
  ['--vx-tok-number', '#b45908'],
  ['--vx-tok-function', '#1967d2'],
  ['--vx-tok-type', '#996900'],
  ['--vx-tok-decorator', '#007b83'],
  ['--vx-tok-comment', '#70757a'],
]

/** The dark palette — parity with the M29 theme engine's dark theme. */
const DARK_TOKEN_VARS: ReadonlyArray<readonly [string, string]> = [
  ['--vx-tok-keyword', '#c58af9'],
  ['--vx-tok-string', '#81c995'],
  ['--vx-tok-number', '#fdd663'],
  ['--vx-tok-function', '#8ab4f8'],
  ['--vx-tok-type', '#f6aea9'],
  ['--vx-tok-decorator', '#78d9ec'],
  ['--vx-tok-comment', '#9aa0a6'],
]

function varBlock(entries: ReadonlyArray<readonly [string, string]>): string {
  return entries.map(([name, value]) => '  ' + name + ': ' + value + ';').join('\n')
}

const TOKEN_VAR_RULES = [
  ':root,',
  "[data-vexel-theme='light'] {",
  varBlock(LIGHT_TOKEN_VARS),
  '}',
  "[data-vexel-theme='dark'] {",
  varBlock(DARK_TOKEN_VARS),
  '}',
  '@media (prefers-color-scheme: dark) {',
  ':root:not([data-vexel-theme]) {',
  varBlock(DARK_TOKEN_VARS),
  '  }',
  '}',
  '[data-vexel-tok="keyword"] { color: var(--vx-tok-keyword, #9334e6); font-weight: 500; }',
  '[data-vexel-tok="string"] { color: var(--vx-tok-string, #188038); }',
  '[data-vexel-tok="number"] { color: var(--vx-tok-number, #b45908); }',
  '[data-vexel-tok="function"] { color: var(--vx-tok-function, #1967d2); }',
  '[data-vexel-tok="type"] { color: var(--vx-tok-type, #996900); }',
  '[data-vexel-tok="decorator"] { color: var(--vx-tok-decorator, #007b83); }',
  '[data-vexel-tok="comment"] { color: var(--vx-tok-comment, #70757a); font-style: italic; }',
].join('\n')

export function ensureSemanticTokenStyles(doc: Document): void {
  if (doc.getElementById(TOKEN_STYLE_ID)) return
  const head = doc.head || doc.documentElement
  if (!head) return
  const style = doc.createElement('style')
  style.id = TOKEN_STYLE_ID
  style.textContent = TOKEN_VAR_RULES
  head.appendChild(style)
}

export function mirrorSemanticTokenStyles(doc: Document, target: ParentNode): void {
  ensureSemanticTokenStyles(doc)
  doc.head?.querySelectorAll('style').forEach((st) => {
    if (st.textContent?.includes('data-vexel-tok')) {
      target.appendChild(st.cloneNode(true))
    }
  })
}

function appendToken(doc: Document, frag: DocumentFragment, tok: string, text: string): void {
  const span = doc.createElement('span')
  span.setAttribute('data-vexel-tok', tok)
  span.textContent = text
  frag.appendChild(span)
}

/**
 * Render registry-tokenized code into a fragment. Equivalent output to
 * the pre-M52 `renderHighlightedTail` emitter (same plain-run coalescing,
 * same token kinds), with the scanner swapped for the shared tokenizer.
 */
export function renderHighlightedFragment(
  doc: Document,
  code: string,
  lang: string,
  isFullBlock = false
): DocumentFragment {
  ensureSemanticTokenStyles(doc)
  const grammar = resolveGrammar(lang)
  const lines = code.split('\n')
  const frag = doc.createDocumentFragment()
  // When rendering a tail appended after a head, a leading newline
  // separates the tail from the head's last line. When rendering a full
  // code block (replacing the entire <code> contents), there is no
  // preceding head — start empty instead (no spurious blank first line).
  let plainBuf = isFullBlock ? '' : '\n'
  const emitToken = (tok: string, text: string): void => {
    if (!text) return
    if (plainBuf) {
      frag.appendChild(doc.createTextNode(plainBuf))
      plainBuf = ''
    }
    appendToken(doc, frag, tok, text)
  }
  for (let lineIdx = 0; lineIdx < lines.length; lineIdx += 1) {
    const line = lines[lineIdx] || ''
    for (const token of tokenizeLine(line, grammar)) {
      const text = line.slice(token.start, token.end)
      if (token.kind === null) {
        plainBuf += text
        continue
      }
      emitToken(token.kind, text)
    }
    if (lineIdx < lines.length - 1) plainBuf += '\n'
  }
  if (plainBuf) frag.appendChild(doc.createTextNode(plainBuf))
  return frag
}

/**
 * Paint pre-tokenized lines (the Worker's answer) with gap text from the
 * raw source. Identical emission to `renderHighlightedFragment` — the
 * difference is only where the spans came from.
 */
export function fragmentFromTokenizedLines(
  doc: Document,
  tokenLines: HighlightLineTokens[],
  rawLines: readonly string[]
): DocumentFragment {
  const frag = doc.createDocumentFragment()
  let plainBuf = ''
  const flush = (): void => {
    if (plainBuf) {
      frag.appendChild(doc.createTextNode(plainBuf))
      plainBuf = ''
    }
  }
  for (let i = 0; i < tokenLines.length; i += 1) {
    const line = rawLines[tokenLines[i].line] ?? ''
    for (const token of tokenLines[i].tokens) {
      const text = line.slice(token.start, token.end)
      if (token.kind === null) {
        plainBuf += text
        continue
      }
      flush()
      appendToken(doc, frag, token.kind, text)
    }
    if (i < tokenLines.length - 1) plainBuf += '\n'
  }
  flush()
  return frag
}
