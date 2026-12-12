/**
 * core/prompt-template — the M87 prompt template engine (pure half).
 *
 * M87 (milestones/M87.md) scope, quoted verbatim:
 *   - "Logic-light syntax (Mustache/Liquid-like) parsed to AST; no code
 *     execution."
 *   - "Built-in variables: `workspace`, `git.branch`, `git.diff.staged`,
 *     `file(path)`, `selection`, `date`, `os`, `lang`."
 *   - "Typed user inputs (text, choice, file) with a form UI at insertion."
 *   - "Include/partials and size/loop limits."
 *   - "Preview with resolved values and token estimate."
 *   - "Escape rules preventing injection of delimiters."
 *
 * Plan acceptance criteria pinned here (quoted verbatim):
 *   - "Templates render deterministically." — rendering is a single-pass
 *     walk over a parsed AST: no evaluation, no re-parsing of resolved
 *     values, no clock inside the engine (`date` comes from the resolver,
 *     so the caller decides what determinism means for it). The same
 *     template plus the same context renders byte-identical output.
 *   - "Resource limits prevent runaway expansion." — every expansion
 *     budget is a hard cap with a typed LIMIT failure: source size, AST
 *     nodes, include depth, each-iteration count and output size. A bomb
 *     fails in bounded time; it never hangs the insertion.
 *   - "Preview equals inserted text." — `previewTemplate` returns the
 *     exact string the surface inserts (`previewTemplate().text ===
 *     renderTemplate().text`) plus the M42 token estimate; the extension
 *     insertion model pins the equality end to end.
 *
 * The syntax is deliberately logic-light: variables (with one optional
 * argument, e.g. `{{file src/app.ts}}`), `{{#if cond}}…{{else}}…{{/if}}`
 * truthiness over resolved values, `{{#each list}}…{{/each}}` with
 * `{{item}}`/`{{index}}`, and `{{> name}}` includes. There is no expression
 * language, no function calls, no filters — anything that is not one of
 * these tags is a PARSE error, so a template can never execute code.
 *
 * Unresolved variables fail closed with a typed UNRESOLVED verdict: a
 * prompt that silently drops its workspace context is wrong context, and
 * the failure names the missing variable so the form can highlight it.
 *
 * Escape rules: rendered VALUES are never re-parsed (delimiter injection
 * cannot recurse by construction); literal text that must CONTAIN
 * delimiters uses `escapeTemplateText` — backslash-escapes (`\\`, `\{{`,
 * `\}}`) the tokenizer honors, so text assembled at runtime cannot grow
 * tags.
 *
 * Composability: the built-in vocabulary is resolved through ONE port
 * (`TemplateContext.resolve`) — the extension supplies workspace values
 * over its existing surfaces (the M46 git context, the M7 selection, the
 * fs.read path), the companion over its own; this module stays pure and
 * environment-agnostic. Token estimates ride the M42 estimator.
 *
 * Pure string logic only: no `node:` imports, no DOM, no process.
 */

import { estimateTokens } from './tokens.ts'

// ---------------------------------------------------------------------------
// Limits — "Resource limits prevent runaway expansion"
// ---------------------------------------------------------------------------

/** Maximum template source characters accepted for parsing. */
export const MAX_TEMPLATE_CHARS = 100_000

/** Maximum AST nodes one template may produce (the walk-cost cap). */
export const MAX_AST_NODES = 10_000

/** Maximum `{{> partial}}` nesting depth. */
export const MAX_INCLUDE_DEPTH = 8

/** Maximum iterations of one `{{#each}}` block. */
export const MAX_EACH_ITEMS = 100

/** Maximum rendered output characters. */
export const MAX_OUTPUT_CHARS = 200_000

// ---------------------------------------------------------------------------
// The AST — "parsed to AST; no code execution"
// ---------------------------------------------------------------------------

export type TemplateNode =
  | { readonly kind: 'text'; readonly text: string }
  | { readonly kind: 'variable'; readonly name: string; readonly arg: string | null }
  | {
      readonly kind: 'if'
      readonly cond: string
      readonly then_: readonly TemplateNode[]
      readonly else_: readonly TemplateNode[]
    }
  | { readonly kind: 'each'; readonly list: string; readonly body: readonly TemplateNode[] }
  | { readonly kind: 'partial'; readonly name: string }

/** The typed failure codes of parse/render/preview. */
export type TemplateErrorCode = 'PARSE' | 'LIMIT' | 'UNRESOLVED' | 'INPUT'

export type TemplateFailure = {
  readonly ok: false
  readonly code: TemplateErrorCode
  readonly reason: string
  /** 1-based source line for PARSE failures (0 elsewhere). */
  readonly line: number
}

export type ParseResult =
  | { readonly ok: true; readonly ast: readonly TemplateNode[] }
  | TemplateFailure

export type RenderResult = { readonly ok: true; readonly text: string } | TemplateFailure

export type PreviewResult =
  | { readonly ok: true; readonly text: string; readonly tokens: number }
  | TemplateFailure

// ---------------------------------------------------------------------------
// The context — the one resolver port over the built-in vocabulary
// ---------------------------------------------------------------------------

/**
 * The built-in variables of M87. The resolver port is the single seam the
 * extension and the companion implement; this module never reads the
 * workspace itself (purity, and the caller picks the honest failure when a
 * value is unavailable — UNRESOLVED, not an empty string).
 */
export const BUILT_IN_VARIABLES: readonly string[] = [
  'workspace',
  'git.branch',
  'git.diff.staged',
  'file',
  'selection',
  'date',
  'os',
  'lang',
] as const

export interface TemplateContext {
  /**
   * Plain values tried before `resolve` (the collected form values and any
   * pre-resolved context the caller already holds).
   */
  readonly vars?: Readonly<Record<string, unknown>>
  /** Partials for `{{> name}}` includes. */
  readonly partials?: Readonly<Record<string, string>>
  /**
   * The resolver port: called for every variable not found in `vars`.
   * Return `null`/`undefined` (or a missing plain value) to fail the
   * render UNRESOLVED — there is no silent-empty path.
   */
  readonly resolve?: (name: string, arg: string | null) => unknown
}

const TAG_RE = /\{\{\s*([#/>]?)\s*([a-zA-Z_][a-zA-Z0-9_.-]*)([^}]*?)\s*\}\}/g

/**
 * What a bare NAME (a condition, a list or a variable argument) may
 * contain. Arguments are lookup keys, never expressions — anything with
 * call syntax is a PARSE error (no code execution).
 */
const NAME_RE = /^[a-zA-Z0-9_./@-]+$/

interface Token {
  kind: 'text' | 'tag'
  /** For text tokens the literal source text (escapes still encoded). */
  value: string
  /** Tag sigil ('' | '#' | '/' | '>'). */
  sigil: string
  /** Tag keyword (variable name, `if`/`each`/`else`, or partial name). */
  name: string
  /** The rest of the tag (the condition, the argument or the list name). */
  rest: string
  /** 1-based source line of the token start. */
  line: number
}

/**
 * The index of the next UNESCAPED `{{` (an odd number of backslashes
 * immediately before it makes it literal text — `escapeTemplateText`'s
 * `\{{`).
 */
function findTagStart(source: string, from: number): number {
  let pos = from
  for (;;) {
    const open = source.indexOf('{{', pos)
    if (open === -1) return -1
    let backslashes = 0
    let i = open - 1
    while (i >= 0 && source[i] === '\\') {
      backslashes += 1
      i -= 1
    }
    if (backslashes % 2 === 0) return open
    pos = open + 2
  }
}

/**
 * Unescape exactly the three sequences `escapeTemplateText` produces.
 * Any other backslash pair stays verbatim — the escape grammar never
 * invents meanings for text it did not escape.
 */
function unescapeText(text: string): string {
  return text.replace(/\\(\{\{|\}\}|\\)/g, (_, seq: string) => seq)
}

function tokenize(source: string): { ok: true; tokens: Token[] } | TemplateFailure {
  const tokens: Token[] = []
  let pos = 0
  let line = 1
  let plain = ''
  let plainLine = 1
  const flush = (): void => {
    if (plain !== '') {
      tokens.push({ kind: 'text', value: plain, sigil: '', name: '', rest: '', line: plainLine })
      plain = ''
    }
  }
  while (pos < source.length) {
    const open = findTagStart(source, pos)
    if (open === -1) {
      plain += source.slice(pos)
      break
    }
    const chunk = source.slice(pos, open)
    for (const ch of chunk) {
      if (ch === '\n') line += 1
    }
    plain += chunk
    plainLine = line
    TAG_RE.lastIndex = 0
    const match = TAG_RE.exec(source.slice(open))
    if (match === null || match.index !== 0) {
      // A `{{` that never closes (or is not followed by our grammar) — the
      // strict reading: report it instead of guessing where it ends.
      return {
        ok: false,
        code: 'PARSE',
        reason: 'unclosed or malformed tag at "{{' + source.slice(open + 2, open + 22) + '"',
        line,
      }
    }
    flush()
    const sigil = match[1]
    const name = match[2]
    const rest = match[3].trim()
    for (const ch of match[0]) {
      if (ch === '\n') line += 1
    }
    tokens.push({ kind: 'tag', value: match[0], sigil, name, rest, line: plainLine })
    pos = open + match[0].length
  }
  flush()
  return { ok: true, tokens }
}

/**
 * Parse a template into the AST. Fail-closed: malformed or unknown tags
 * answer PARSE with a 1-based line; a template larger than
 * `MAX_TEMPLATE_CHARS` or wider than `MAX_AST_NODES` answers LIMIT before
 * any walk happens.
 */
export function parseTemplate(source: string): ParseResult {
  if (source.length > MAX_TEMPLATE_CHARS) {
    return {
      ok: false,
      code: 'LIMIT',
      reason:
        'template source ' +
        String(source.length) +
        ' chars exceeds the ' +
        String(MAX_TEMPLATE_CHARS) +
        ' char cap',
      line: 0,
    }
  }
  const tok = tokenize(source)
  if (!tok.ok) return tok
  let nodes = 0
  const parseBlock = (
    tokens: Token[],
    start: number,
    closers: ReadonlySet<string>
  ): { ok: true; ast: TemplateNode[]; end: number } | TemplateFailure => {
    const ast: TemplateNode[] = []
    let i = start
    while (i < tokens.length) {
      const t = tokens[i]
      if (t.kind === 'text') {
        ast.push({ kind: 'text', text: unescapeText(t.value) })
        i += 1
        continue
      }
      if (closers.has(t.sigil + t.name)) {
        return { ok: true, ast, end: i }
      }
      if (t.sigil === '/') {
        return {
          ok: false,
          code: 'PARSE',
          reason: 'unexpected closing tag ' + t.value.trim(),
          line: t.line,
        }
      }
      if (t.sigil === '' && t.name === 'else') {
        return {
          ok: false,
          code: 'PARSE',
          reason: '{{else}} outside an {{#if}} block',
          line: t.line,
        }
      }
      nodes += 1
      if (nodes > MAX_AST_NODES) {
        return {
          ok: false,
          code: 'LIMIT',
          reason: 'template exceeds the ' + String(MAX_AST_NODES) + ' AST node cap',
          line: t.line,
        }
      }
      if (t.sigil === '#') {
        if (t.rest !== '' && !NAME_RE.test(t.rest)) {
          return {
            ok: false,
            code: 'PARSE',
            reason: 'conditions and lists take a bare name: ' + t.value.trim(),
            line: t.line,
          }
        }
        if (t.name === 'if') {
          if (t.rest === '') {
            return {
              ok: false,
              code: 'PARSE',
              reason: '{{#if}} needs a condition name',
              line: t.line,
            }
          }
          const inner = parseBlock(tokens, i + 1, new Set(['/if', 'else']))
          if (!inner.ok) return inner
          let elseBody: TemplateNode[] = []
          let after = inner.end
          const next = tokens[after]
          if (
            next !== undefined &&
            next.kind === 'tag' &&
            next.sigil === '' &&
            next.name === 'else'
          ) {
            const elsePart = parseBlock(tokens, after + 1, new Set(['/if']))
            if (!elsePart.ok) return elsePart
            elseBody = elsePart.ast
            after = elsePart.end
          }
          const closing = tokens[after]
          if (
            closing === undefined ||
            closing.kind !== 'tag' ||
            closing.sigil !== '/' ||
            closing.name !== 'if'
          ) {
            return {
              ok: false,
              code: 'PARSE',
              reason: '{{#if ' + t.rest + '}} is never closed',
              line: t.line,
            }
          }
          ast.push({ kind: 'if', cond: t.rest, then_: inner.ast, else_: elseBody })
          i = after + 1
          continue
        }
        if (t.name === 'each') {
          if (t.rest === '') {
            return {
              ok: false,
              code: 'PARSE',
              reason: '{{#each}} needs a list name',
              line: t.line,
            }
          }
          const inner = parseBlock(tokens, i + 1, new Set(['/each']))
          if (!inner.ok) return inner
          const closing = tokens[inner.end]
          if (
            closing === undefined ||
            closing.kind !== 'tag' ||
            closing.sigil !== '/' ||
            closing.name !== 'each'
          ) {
            return {
              ok: false,
              code: 'PARSE',
              reason: '{{#each ' + t.rest + '}} is never closed',
              line: t.line,
            }
          }
          ast.push({ kind: 'each', list: t.rest, body: inner.ast })
          i = inner.end + 1
          continue
        }
        return {
          ok: false,
          code: 'PARSE',
          reason:
            'unknown block tag ' + t.value.trim() + ' — only if/each exist (no code execution)',
          line: t.line,
        }
      }
      if (t.sigil === '>') {
        if (t.rest !== '') {
          return {
            ok: false,
            code: 'PARSE',
            reason: 'partials take a bare name: ' + t.value.trim(),
            line: t.line,
          }
        }
        ast.push({ kind: 'partial', name: t.name })
        i += 1
        continue
      }
      // A plain variable; `{{name arg}}` carries exactly one argument (the
      // `file(path)` form from the milestone's built-in list), and the
      // argument is a bare lookup name — never an expression.
      if (t.rest !== '') {
        if (t.rest.includes(' ') || !NAME_RE.test(t.rest)) {
          return {
            ok: false,
            code: 'PARSE',
            reason: 'variables take at most one bare-name argument: ' + t.value.trim(),
            line: t.line,
          }
        }
      }
      ast.push({ kind: 'variable', name: t.name, arg: t.rest === '' ? null : t.rest })
      i += 1
    }
    if (closers.size > 0) {
      return {
        ok: false,
        code: 'PARSE',
        reason: 'block opened but never closed',
        line: tokens[start]?.line ?? 1,
      }
    }
    return { ok: true, ast, end: tokens.length }
  }
  const res = parseBlock(tok.tokens, 0, new Set<string>())
  if (!res.ok) return res
  return { ok: true, ast: res.ast }
}

// ---------------------------------------------------------------------------
// Rendering — "Templates render deterministically" (single-pass AST walk)
// ---------------------------------------------------------------------------

function valueToString(value: unknown): string | null {
  if (typeof value === 'string') return value
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return null
}

function isTruthy(value: unknown): boolean {
  if (typeof value === 'string') return value !== ''
  if (typeof value === 'boolean') return value
  if (typeof value === 'number') return value !== 0
  if (Array.isArray(value)) return value.length > 0
  return value !== null && value !== undefined
}

interface RenderCtx {
  vars: Readonly<Record<string, unknown>>
  partials: Readonly<Record<string, string>>
  resolve: ((name: string, arg: string | null) => unknown) | null
  out: string[]
  outChars: number
  includeDepth: number
}

function resolveOne(
  name: string,
  arg: string | null,
  ctx: RenderCtx
): { value: unknown; found: boolean } {
  const plain = ctx.vars[name]
  if (plain !== undefined && !(typeof plain === 'object' && plain === null)) {
    return { value: plain, found: true }
  }
  if (ctx.resolve !== null) {
    const resolved = ctx.resolve(name, arg)
    if (resolved !== null && resolved !== undefined) return { value: resolved, found: true }
  }
  return { value: null, found: false }
}

function appendOutput(ctx: RenderCtx, chunk: string): TemplateFailure | null {
  ctx.out.push(chunk)
  ctx.outChars += chunk.length
  if (ctx.outChars > MAX_OUTPUT_CHARS) {
    return {
      ok: false,
      code: 'LIMIT',
      reason: 'rendered output exceeds the ' + String(MAX_OUTPUT_CHARS) + ' char cap',
      line: 0,
    }
  }
  return null
}

function renderNodes(nodes: readonly TemplateNode[], ctx: RenderCtx): RenderResult {
  for (const node of nodes) {
    if (node.kind === 'text') {
      const err = appendOutput(ctx, node.text)
      if (err) return err
      continue
    }
    if (node.kind === 'variable') {
      const { value, found } = resolveOne(node.name, node.arg, ctx)
      if (!found) {
        return {
          ok: false,
          code: 'UNRESOLVED',
          reason:
            'variable {{' +
            node.name +
            (node.arg !== null ? ' ' + node.arg : '') +
            '}} resolved to nothing',
          line: 0,
        }
      }
      const text = valueToString(value)
      if (text === null) {
        return {
          ok: false,
          code: 'UNRESOLVED',
          reason: 'variable {{' + node.name + '}} is not renderable text',
          line: 0,
        }
      }
      // The value lands verbatim — it is NEVER re-parsed as template
      // syntax ("Escape rules preventing injection of delimiters").
      const err = appendOutput(ctx, text)
      if (err) return err
      continue
    }
    if (node.kind === 'if') {
      const { value, found } = resolveOne(node.cond, null, ctx)
      const branch = found && isTruthy(value) ? node.then_ : node.else_
      const res = renderNodes(branch, ctx)
      if (!res.ok) return res
      continue
    }
    if (node.kind === 'each') {
      const { value, found } = resolveOne(node.list, null, ctx)
      const items = found && Array.isArray(value) ? value : []
      if (items.length > MAX_EACH_ITEMS) {
        return {
          ok: false,
          code: 'LIMIT',
          reason:
            '{{#each ' +
            node.list +
            '}} iterates ' +
            String(items.length) +
            ' items, over the ' +
            String(MAX_EACH_ITEMS) +
            ' cap',
          line: 0,
        }
      }
      for (let i = 0; i < items.length; i++) {
        const inner: RenderCtx = {
          ...ctx,
          vars: { ...ctx.vars, item: items[i], index: i + 1 },
        }
        const res = renderNodes(node.body, inner)
        if (!res.ok) return res
      }
      continue
    }
    // partial
    const body = ctx.partials[node.name]
    if (typeof body !== 'string') {
      return {
        ok: false,
        code: 'UNRESOLVED',
        reason: 'partial {{> ' + node.name + '}} is not in the context',
        line: 0,
      }
    }
    if (ctx.includeDepth + 1 > MAX_INCLUDE_DEPTH) {
      return {
        ok: false,
        code: 'LIMIT',
        reason: 'include chain deeper than the ' + String(MAX_INCLUDE_DEPTH) + ' cap',
        line: 0,
      }
    }
    const parsed = parseTemplate(body)
    if (!parsed.ok) return parsed
    const inner: RenderCtx = { ...ctx, includeDepth: ctx.includeDepth + 1 }
    const res = renderNodes(parsed.ast, inner)
    if (!res.ok) return res
  }
  return { ok: true, text: '' }
}

/**
 * Parse and render a template against the context. Deterministic:
 * single-pass over the AST, values never re-parsed, no clock in the
 * engine. Fails closed (PARSE / LIMIT / UNRESOLVED) — never a silent
 * empty.
 */
export function renderTemplate(source: string, ctx: TemplateContext = {}): RenderResult {
  const parsed = parseTemplate(source)
  if (!parsed.ok) return parsed
  const outCtx: RenderCtx = {
    vars: ctx.vars ?? {},
    partials: ctx.partials ?? {},
    resolve: ctx.resolve ?? null,
    out: [],
    outChars: 0,
    includeDepth: 0,
  }
  const res = renderNodes(parsed.ast, outCtx)
  if (!res.ok) return res
  return { ok: true, text: outCtx.out.join('') }
}

/**
 * The insertion preview: the exact text the surface inserts (byte-identical
 * to `renderTemplate`) plus the M42 token estimate — "Preview with
 * resolved values and token estimate."
 */
export function previewTemplate(source: string, ctx: TemplateContext = {}): PreviewResult {
  const res = renderTemplate(source, ctx)
  if (!res.ok) return res
  return { ok: true, text: res.text, tokens: estimateTokens(res.text) }
}

// ---------------------------------------------------------------------------
// Escape rules — "Escape rules preventing injection of delimiters"
// ---------------------------------------------------------------------------

/**
 * Escape literal `{{` / `}}` sequences (and backslashes) so arbitrary text
 * can be embedded in a template SOURCE without growing tags: `\\` →
 * `\\\\`, `{{` → `\{{`, `}}` → `\}}`. Rendered VALUES never need this —
 * they are never re-parsed — but static text assembled at runtime does.
 * The round trip is exact: `renderTemplate(escapeTemplateText(t))` === t.
 */
export function escapeTemplateText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\{\{/g, '\\{{').replace(/\}\}/g, '\\}}')
}

// ---------------------------------------------------------------------------
// The variable inventory (form/preview helpers read it)
// ---------------------------------------------------------------------------

/**
 * The variables a template consumes, first appearance, deduped — the
 * resolver can prefetch exactly this set (and the form can show what the
 * insertion will ask for).
 */
export function extractTemplateVariables(source: string): string[] {
  const parsed = parseTemplate(source)
  if (!parsed.ok) return []
  const seen = new Set<string>()
  const walk = (nodes: readonly TemplateNode[]): void => {
    for (const node of nodes) {
      if (node.kind === 'variable') {
        seen.add(node.name)
      } else if (node.kind === 'if') {
        seen.add(node.cond)
        walk(node.then_)
        walk(node.else_)
      } else if (node.kind === 'each') {
        seen.add(node.list)
        walk(node.body)
      }
    }
  }
  walk(parsed.ast)
  return [...seen]
}

// ---------------------------------------------------------------------------
// Typed inputs — "Typed user inputs (text, choice, file)"
// ---------------------------------------------------------------------------

export type TemplateInputKind = 'text' | 'choice' | 'file'

/** One declared template input (the form the insertion surface renders). */
export interface TemplateInput {
  /** The `{{id}}` the template consumes. */
  readonly id: string
  readonly kind: TemplateInputKind
  readonly required?: boolean
  /** Shown in the form; the default fills an optional input left empty. */
  readonly prompt?: string
  readonly default?: string
  /** The allowed values for `kind: 'choice'`. */
  readonly options?: readonly string[]
}

export type InputValidationResult =
  | { readonly ok: true; readonly values: Record<string, string> }
  | {
      readonly ok: false
      readonly code: 'INPUT'
      readonly reason: string
      /** The required ids that received nothing. */
      readonly missing: string[]
    }

/**
 * Validate collected form values against the declared inputs, fail-closed:
 * required inputs must be non-empty, choices must be one of the declared
 * options, unknown ids and non-string values are rejected, and declared
 * defaults fill optional inputs left empty. The returned values map is
 * exactly what the renderer consumes.
 */
export function validateTemplateInputs(
  inputs: readonly TemplateInput[],
  raw: Readonly<Record<string, unknown>>
): InputValidationResult {
  const values: Record<string, string> = {}
  const missing: string[] = []
  const known = new Set(inputs.map((i) => i.id))
  for (const [id, value] of Object.entries(raw)) {
    if (!known.has(id)) {
      return {
        ok: false,
        code: 'INPUT',
        reason: 'no input named ' + id + ' is declared by this template',
        missing: [],
      }
    }
    if (typeof value !== 'string') {
      return {
        ok: false,
        code: 'INPUT',
        reason: 'input ' + id + ' must be a string',
        missing: [],
      }
    }
    values[id] = value
  }
  for (const input of inputs) {
    const value = values[input.id]
    if (value === undefined || value === '') {
      if (input.default !== undefined && input.default !== '') {
        values[input.id] = input.default
        continue
      }
      if (input.required === true) {
        missing.push(input.id)
      }
      continue
    }
    if (input.kind === 'choice') {
      const options = input.options ?? []
      if (!options.includes(value)) {
        return {
          ok: false,
          code: 'INPUT',
          reason: 'input ' + input.id + ' must be one of: ' + options.join(', '),
          missing: [],
        }
      }
    }
  }
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'INPUT',
      reason: 'missing required input(s): ' + missing.join(', '),
      missing,
    }
  }
  return { ok: true, values }
}
