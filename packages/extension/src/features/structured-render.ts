/**
 * structured-render — the M136 math/tables/JSON engine (pure half).
 *
 *   M136 (milestones/M136.md): "Render math (KaTeX), provide table tools
 *   (sort, filter, copy as CSV/Markdown) and a JSON tree viewer."
 *   Scope lines pinned here (quoted verbatim): "KaTeX lazy-loaded with
 *   safe settings." — the bundled engine renders a TeX subset to MathML
 *   behind the {@link MathEngine} seam (KaTeX stays the plan-named full
 *   engine behind it; ADR 0052 records the budget reasoning, the ADR
 *   0031/0051 precedent); "JSON viewer with search and copy path." — the
 *   {@link buildJsonTree}/{@link searchJsonTree}/{@link jsonPathString}
 *   tables; "Keyboard and screen-reader support." + "Respect host
 *   styling." — the panel rides these pure tables and emits structure
 *   only, no colors of its own.
 *   Acceptance criteria pinned by test (test/unit/structured-render.test.ts):
 *   - "Math renders for the corpus." — the {@link MATH_CORPUS} gate (≥ 95%).
 *   - "Table copy outputs valid CSV/MD." — RFC 4180 quoting + the GFM
 *     alignment-preserving round-trip.
 *   - "A11y checks pass." — the DOM suite over the panel.
 *
 * Everything is Result-shaped, never throwing (the M2 contract),
 * dependency-free, deterministic and safe by construction: MathML output
 * is element-vocabulary-only with all text escaped (a `\text{<script>}`
 * lands as escaped text, never markup), and JSON parsing is size-capped
 * with a bounded tree so a 10 MB answer cannot explode the DOM.
 */

// ---------------------------------------------------------------------------
// Math — detection, the TeX-subset → MathML engine, the seam
// ---------------------------------------------------------------------------

export interface MathSegment {
  kind: 'block' | 'inline'
  tex: string
  /** Offsets into the source text (the panel maps them to DOM nodes). */
  start: number
  end: number
}

const MATHY = /[\\^_{}=+]|\\[a-zA-Z]+/
const DISPLAY_OPENERS = ['$$', '\\['] as const
const INLINE_OPENERS = ['\\('] as const

/**
 * The segment scanner: `$$…$$` and `\[...\]` are display blocks, `\(...\)`
 * and `$…$` are inline. A bare `$…$` only counts when the content looks
 * mathy (the currency guard: "$5 for coffee" never becomes an equation).
 */
export function detectMathSegments(text: string): MathSegment[] {
  const segments: MathSegment[] = []
  let i = 0
  while (i < text.length) {
    const rest = text.slice(i)
    let opener: string | null = null
    let kind: 'block' | 'inline' | null = null
    for (const op of DISPLAY_OPENERS) {
      if (rest.startsWith(op)) {
        opener = op
        kind = 'block'
        break
      }
    }
    if (opener === null) {
      for (const op of INLINE_OPENERS) {
        if (rest.startsWith(op)) {
          opener = op
          kind = 'inline'
          break
        }
      }
    }
    if (opener === null && rest[0] === '$') {
      opener = '$'
      kind = 'inline'
    }
    if (opener === null || kind === null) {
      i++
      continue
    }
    const closers =
      opener === '$$' ? '$$' : opener === '\\[' ? '\\]' : opener === '\\(' ? '\\)' : '$'
    const bodyStart = i + opener.length
    const closeIdx = text.indexOf(closers, bodyStart)
    if (closeIdx < 0) {
      i++
      continue
    }
    const tex = text.slice(bodyStart, closeIdx).trim()
    const end = closeIdx + closers.length
    if (tex !== '' && (opener !== '$' || MATHY.test(tex))) {
      segments.push({ kind, tex, start: i, end })
    }
    i = end
  }
  return segments
}

export interface MathEngine {
  id: string
  render(tex: string): { ok: true; mathml: string } | { ok: false; reason: string }
}

export const MATH_DISPLAY_BLOCK = 'block'
export const MATH_DISPLAY_INLINE = 'inline'

// --- the TeX-subset → MathML engine ----------------------------------------

interface TexToken {
  kind: 'word' | 'cmd' | 'char'
  text: string
}

function texTokens(tex: string): TexToken[] {
  const tokens: TexToken[] = []
  let i = 0
  while (i < tex.length) {
    const ch = tex[i]
    if (ch === '\\') {
      const m = /^\\([a-zA-Z]+|.)/.exec(tex.slice(i))
      if (m !== null) {
        tokens.push({ kind: 'cmd', text: m[1] })
        i += m[0].length
        continue
      }
    }
    if (/[a-zA-Z]/.test(ch)) {
      const m = /^[a-zA-Z]+/.exec(tex.slice(i))
      if (m !== null) {
        tokens.push({ kind: 'word', text: m[0] })
        i += m[0].length
        continue
      }
    }
    tokens.push({ kind: 'char', text: ch })
    i++
  }
  return tokens
}

const GREEK: Readonly<Record<string, number>> = {
  alpha: 945,
  beta: 946,
  gamma: 947,
  delta: 948,
  epsilon: 949,
  zeta: 950,
  eta: 951,
  theta: 952,
  iota: 953,
  kappa: 954,
  lambda: 955,
  mu: 956,
  nu: 957,
  xi: 958,
  omicron: 959,
  pi: 960,
  rho: 961,
  sigma: 963,
  tau: 964,
  upsilon: 965,
  phi: 966,
  chi: 967,
  psi: 968,
  omega: 969,
  Gamma: 915,
  Delta: 916,
  Theta: 920,
  Lambda: 923,
  Xi: 926,
  Pi: 928,
  Sigma: 931,
  Phi: 934,
  Psi: 936,
  Omega: 937,
  varphi: 966,
  varepsilon: 949,
}

const OPERATORS: Readonly<Record<string, number>> = {
  cdot: 183,
  times: 215,
  div: 247,
  pm: 177,
  mp: 8723,
  leq: 8804,
  le: 8804,
  geq: 8805,
  ge: 8805,
  neq: 8800,
  ne: 8800,
  approx: 8776,
  equiv: 8801,
  propto: 8733,
  infty: 8734,
  rightarrow: 8594,
  to: 8594,
  leftarrow: 8592,
  Rightarrow: 8658,
  Leftarrow: 8668,
  mapsto: 8614,
  in: 8712,
  notin: 8713,
  subset: 8834,
  subseteq: 8838,
  cup: 8746,
  cap: 8745,
  forall: 8704,
  exists: 8707,
  neg: 172,
  land: 8743,
  lor: 8744,
  oplus: 8853,
  otimes: 8855,
  circ: 8728,
  bullet: 8226,
  star: 8902,
  dagger: 8224,
  hbar: 8463,
  ell: 8467,
  Re: 8476,
  Im: 8465,
  aleph: 8501,
  emptyset: 8709,
  partial: 8706,
  nabla: 8711,
  angle: 8736,
  perp: 8869,
  parallel: 8741,
  surd: 8730,
  wedge: 8743,
  vee: 8744,
  sqcap: 8851,
  ldots: 8230,
  cdots: 8943,
  vdots: 8942,
  ddots: 8945,
  prime: 8242,
}

const FUNCTIONS = new Set([
  'sin',
  'cos',
  'tan',
  'cot',
  'sec',
  'csc',
  'arcsin',
  'arccos',
  'arctan',
  'log',
  'ln',
  'lg',
  'exp',
  'lim',
  'min',
  'max',
  'sup',
  'inf',
  'det',
  'gcd',
  'arg',
  'deg',
  'dim',
  'hom',
  'ker',
  'Pr',
])

const BIG_OPS = new Set(['sum', 'prod', 'coprod', 'int', 'iint', 'iiint', 'oint'])
const BIG_OP_GLYPHS: Readonly<Record<string, number>> = {
  sum: 8721,
  prod: 8719,
  coprod: 8720,
  int: 8747,
  iint: 8748,
  iiint: 8749,
  oint: 8751,
}

const ACCENTS: Readonly<Record<string, string>> = {
  hat: '\u0302',
  bar: '\u0304',
  vec: '\u20D7',
  tilde: '\u0303',
  dot: '\u0307',
  ddot: '\u0308',
}

function escMathml(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
}

function charEntity(code: number): string {
  return `&#${code};`
}

function mathChar(ch: string): string {
  if (/[0-9]/.test(ch)) return `<mn>${escMathml(ch)}</mn>`
  if (/[a-zA-Z]/.test(ch)) return `<mi>${escMathml(ch)}</mi>`
  return `<mo>${escMathml(ch)}</mo>`
}

interface ParseOk {
  ok: true
  out: string
  /** Index of the FIRST unconsumed token. */
  pos: number
}
interface ParseErr {
  ok: false
  reason: string
}
type ParseResult = ParseOk | ParseErr

function fail(reason: string): ParseErr {
  return { ok: false, reason }
}

/** Sequences: atoms until `}` (consumed when inGroup) or end. */
function parseSeq(tokens: readonly TexToken[], pos: number, inGroup: boolean): ParseResult {
  let out = ''
  let p = pos
  while (p < tokens.length) {
    const tok = tokens[p]
    if (tok.kind === 'char' && tok.text === '}') {
      if (inGroup) return { ok: true, out, pos: p + 1 }
      return fail('unbalanced-brace')
    }
    const r = parseAtom(tokens, p)
    if (!r.ok) return r
    out += r.out
    p = r.pos
  }
  if (inGroup) return fail('unterminated-group')
  return { ok: true, out, pos: p }
}

/** One atom: char (with script peek), word, or command. */
function parseAtom(tokens: readonly TexToken[], pos: number, grabScripts = true): ParseResult {
  const tok = tokens[pos]
  if (tok === undefined) return fail('unexpected-end')
  if (tok.kind === 'char') {
    if (tok.text === '^' || tok.text === '_') {
      // a script with no base (e.g. start of group): render an empty base
      return withScripts(tokens, pos, '')
    }
    if (tok.text === '{') {
      const r = parseSeq(tokens, pos + 1, true)
      if (!r.ok) return r
      return { ok: true, out: `<mrow>${r.out}</mrow>`, pos: r.pos }
    }
    return { ok: true, out: mathChar(tok.text), pos: pos + 1 }
  }
  if (tok.kind === 'word') {
    // a single-token macro argument must NOT grab the outer base's scripts
    if (!grabScripts) return { ok: true, out: `<mi>${escMathml(tok.text)}</mi>`, pos: pos + 1 }
    return withScripts(tokens, pos + 1, `<mi>${escMathml(tok.text)}</mi>`)
  }
  return parseCommand(tokens, pos, tok.text)
}

/** A macro argument: `{group}` or a single atom. */
function parseArg(tokens: readonly TexToken[], pos: number): ParseResult {
  const t = tokens[pos]
  if (t === undefined) return fail('missing-argument')
  if (t.kind === 'char' && t.text === '{') {
    const r = parseSeq(tokens, pos + 1, true)
    if (!r.ok) return r
    return { ok: true, out: `<mrow>${r.out}</mrow>`, pos: r.pos }
  }
  // single-token argument: scripts after it belong to the OUTER base
  return parseAtom(tokens, pos, false)
}

/** Consume any `_`/`^` scripts after a base (either order, both allowed). */
function withScripts(tokens: readonly TexToken[], pos: number, base: string): ParseResult {
  let p = pos
  let sub: string | null = null
  let sup: string | null = null
  for (let pass = 0; pass < 2; pass++) {
    const t = tokens[p]
    if (t !== undefined && t.kind === 'char' && (t.text === '_' || t.text === '^')) {
      const arg = parseArg(tokens, p + 1)
      if (!arg.ok) return arg
      if (t.text === '_') sub = arg.out
      else sup = arg.out
      p = arg.pos
    } else {
      break
    }
  }
  if (base === '') {
    if (sub === null && sup === null) return fail('script-without-base')
    const inner = sub !== null && sup !== null ? `${sub}${sup}` : (sub ?? sup ?? '')
    return { ok: true, out: inner, pos: p }
  }
  let out: string
  if (sub !== null && sup !== null) out = `<msubsup><mrow>${base}</mrow>${sub}${sup}</msubsup>`
  else if (sub !== null) out = `<msub><mrow>${base}</mrow>${sub}</msub>`
  else if (sup !== null) out = `<msup><mrow>${base}</mrow>${sup}</msup>`
  else out = base
  return { ok: true, out, pos: p }
}

function parseCommand(tokens: readonly TexToken[], pos: number, cmd: string): ParseResult {
  const after = pos + 1
  if (GREEK[cmd] !== undefined) {
    return withScripts(tokens, after, `<mi>${charEntity(GREEK[cmd])}</mi>`)
  }
  if (OPERATORS[cmd] !== undefined) {
    return withScripts(tokens, after, `<mo>${charEntity(OPERATORS[cmd])}</mo>`)
  }
  if (BIG_OPS.has(cmd)) {
    const glyph = charEntity(BIG_OP_GLYPHS[cmd] ?? 8721)
    return withBigOpLimits(tokens, after, glyph)
  }
  if (FUNCTIONS.has(cmd)) {
    return withScripts(tokens, after, `<mi>${escMathml(cmd)}</mi>`)
  }
  switch (cmd) {
    case 'frac': {
      const num = parseArg(tokens, after)
      if (!num.ok) return num
      const den = parseArg(tokens, num.pos)
      if (!den.ok) return den
      return withScripts(tokens, den.pos, `<mfrac>${num.out}${den.out}</mfrac>`)
    }
    case 'binom': {
      const top = parseArg(tokens, after)
      if (!top.ok) return top
      const bottom = parseArg(tokens, top.pos)
      if (!bottom.ok) return bottom
      return withScripts(
        tokens,
        bottom.pos,
        `<mrow><mo>(</mo><mfrac linethickness="0">${top.out}${bottom.out}</mfrac><mo>)</mo></mrow>`
      )
    }
    case 'sqrt': {
      const inner = parseArg(tokens, after)
      if (!inner.ok) return inner
      return withScripts(tokens, inner.pos, `<msqrt>${inner.out}</msqrt>`)
    }
    case 'text':
    case 'mathrm':
    case 'textrm': {
      // raw text run: collect tokens until the matching `}` (depth-aware)
      let p = after
      const open = tokens[p]
      if (open === undefined || open.kind !== 'char' || open.text !== '{') {
        return fail('missing-argument')
      }
      p += 1
      let text = ''
      let depth = 1
      while (p < tokens.length && depth > 0) {
        const t = tokens[p]
        if (t.kind === 'char' && t.text === '{') depth++
        if (t.kind === 'char' && t.text === '}') {
          depth--
          if (depth === 0) break
        }
        text += t.text
        p += 1
      }
      if (depth !== 0) return fail('unterminated-group')
      const tag = cmd === 'text' ? 'mtext' : 'mi'
      return { ok: true, out: `<${tag}>${escMathml(text)}</${tag}>`, pos: p + 1 }
    }
    case 'mathbf':
    case 'mathit':
    case 'mathbb': {
      const inner = parseArg(tokens, after)
      if (!inner.ok) return inner
      const variant = cmd === 'mathbf' ? 'bold' : cmd === 'mathit' ? 'italic' : 'double-struck'
      return withScripts(
        tokens,
        inner.pos,
        `<mstyle mathvariant="${variant}">${inner.out}</mstyle>`
      )
    }
    case 'left':
    case 'right': {
      const delim = tokens[after]
      if (delim === undefined) return fail('missing-argument')
      if (delim.kind === 'cmd') {
        if (delim.text === 'langle')
          return { ok: true, out: `<mo>${charEntity(10216)}</mo>`, pos: after + 1 }
        if (delim.text === 'rangle')
          return { ok: true, out: `<mo>${charEntity(10217)}</mo>`, pos: after + 1 }
        if (delim.text === '.') return { ok: true, out: '', pos: after + 1 }
        return { ok: true, out: `<mo>${escMathml(delim.text)}</mo>`, pos: after + 1 }
      }
      return { ok: true, out: `<mo>${escMathml(delim.text)}</mo>`, pos: after + 1 }
    }
    case 'hat':
    case 'bar':
    case 'vec':
    case 'tilde':
    case 'dot':
    case 'ddot': {
      const inner = parseArg(tokens, after)
      if (!inner.ok) return inner
      return withScripts(
        tokens,
        inner.pos,
        `<mover><mrow>${inner.out}</mrow><mo>${escMathml(ACCENTS[cmd])}</mo></mover>`
      )
    }
    case ',':
    case ';':
    case ':':
    case '!':
    case ' ':
    case 'quad':
    case 'qquad': {
      return { ok: true, out: '<mspace width="0.28em"></mspace>', pos: after }
    }
    case '\\': {
      return { ok: true, out: '<mspace linebreak="newline"></mspace>', pos: after }
    }
    case 'langle':
      return { ok: true, out: `<mo>${charEntity(10216)}</mo>`, pos: after }
    case 'rangle':
      return { ok: true, out: `<mo>${charEntity(10217)}</mo>`, pos: after }
    case 'lvert':
    case 'vert':
    case 'mid':
      return { ok: true, out: '<mo>|</mo>', pos: after }
    case 'Vert':
      return { ok: true, out: '<mo>&#8214;</mo>', pos: after }
    case '{':
      return { ok: true, out: '<mo>{</mo>', pos: after }
    case '}':
      return { ok: true, out: '<mo>}</mo>', pos: after }
    default:
      return fail(`unsupported-command-\\${cmd}`)
  }
}

/** Big operators take `_`→under and `^`→over limits. */
function withBigOpLimits(tokens: readonly TexToken[], pos: number, glyph: string): ParseResult {
  let p = pos
  let under: string | null = null
  let over: string | null = null
  for (let pass = 0; pass < 2; pass++) {
    const t = tokens[p]
    if (t !== undefined && t.kind === 'char' && (t.text === '_' || t.text === '^')) {
      const arg = parseArg(tokens, p + 1)
      if (!arg.ok) return arg
      if (t.text === '_') under = arg.out
      else over = arg.out
      p = arg.pos
    } else {
      break
    }
  }
  if (under !== null && over !== null) {
    return { ok: true, out: `<munderover><mo>${glyph}</mo>${under}${over}</munderover>`, pos: p }
  }
  if (under !== null) return { ok: true, out: `<munder><mo>${glyph}</mo>${under}</munder>`, pos: p }
  if (over !== null) return { ok: true, out: `<mover><mo>${glyph}</mo>${over}</mover>`, pos: p }
  return { ok: true, out: `<mo>${glyph}</mo>`, pos: p }
}

/**
 * The TeX-subset parser → MathML Core. Supported: groups, `\frac`,
 * `\binom`, `\sqrt`, `_`/`^` (including combined), greek, the operator
 * table, functions, big operators with limits, `\left(`/`\right)`
 * fences, `\text`/`\mathrm`/`\mathbf`/`\mathit`/`\mathbb`, accents,
 * spacing macros and literal `+-=<>|,.:;!`. Anything else fails closed
 * with `unsupported-command-\\name` — the panel keeps the original
 * text (the plan's fallback rule), never a wrong equation.
 */
export function renderTexToMathml(
  tex: string
): { ok: true; mathml: string } | { ok: false; reason: string } {
  const tokens = texTokens(tex)
  const r = parseSeq(tokens, 0, false)
  if (!r.ok) return r
  return { ok: true, mathml: `<math display="${MATH_DISPLAY_BLOCK}">${r.out}</math>` }
}

export const BUNDLED_MATH_ENGINE: MathEngine = {
  id: 'tex-subset-mathml',
  render(tex) {
    return renderTexToMathml(tex)
  },
}

/**
 * The enhancement decision for a text block: at least one detected segment
 * must also render (a block full of unsupported kinds stays untouched —
 * the plan's fallback rule).
 */
export function planMathEnhancement(
  text: string,
  engine: MathEngine = BUNDLED_MATH_ENGINE
): { enhance: true; segments: MathSegment[] } | { enhance: false; reason: string } {
  const segments = detectMathSegments(text)
  if (segments.length === 0) return { enhance: false, reason: 'no-math' }
  const renderable = segments.some((s) => engine.render(s.tex).ok)
  if (!renderable) return { enhance: false, reason: 'nothing-renderable' }
  return { enhance: true, segments }
}

/** The eval corpus ("Math renders for the corpus") — tests, bench and a future conformance suite share it. */
export interface MathCorpusEntry {
  name: string
  tex: string
}

export const MATH_CORPUS: readonly MathCorpusEntry[] = [
  { name: 'pythagoras', tex: 'a^2 + b^2 = c^2' },
  { name: 'mass-energy', tex: 'E = mc^2' },
  { name: 'quadratic-formula', tex: 'x = \\frac{-b \\pm \\sqrt{b^2 - 4ac}}{2a}' },
  { name: 'gaussian-integral', tex: '\\int_{-\\infty}^{\\infty} e^{-x^2} dx = \\sqrt{\\pi}' },
  { name: 'euler-identity', tex: 'e^{i\\pi} + 1 = 0' },
  { name: 'summation', tex: '\\sum_{k=0}^{n} k = \\frac{n(n+1)}{2}' },
  { name: 'bayes', tex: 'P(A \\mid B) = \\frac{P(B \\mid A) \\cdot P(A)}{P(B)}' },
  { name: 'derivative-limit', tex: "f'(x) = \\lim_{h \\to 0} \\frac{f(x+h) - f(x)}{h}" },
  {
    name: 'gradient',
    tex: '\\nabla f = \\frac{\\partial f}{\\partial x} \\hat{i} + \\frac{\\partial f}{\\partial y} \\hat{j}',
  },
  { name: 'binomial', tex: '(a + b)^n = \\sum_{k=0}^{n} \\binom{n}{k} a^{n-k} b^k' },
  { name: 'ohm-law', tex: 'V = I \\cdot R' },
  {
    name: 'epsilon-delta',
    tex: '\\forall \\epsilon > 0 \\ \\exists \\delta > 0 : |x - a| < \\delta \\Rightarrow |f(x) - L| < \\epsilon',
  },
  { name: 'variance', tex: '\\sigma^2 = \\frac{1}{N} \\sum_{i=1}^{N} (x_i - \\mu)^2' },
  {
    name: 'cross-product',
    tex: '\\vec{a} \\times \\vec{b} = |\\vec{a}| |\\vec{b}| \\sin \\theta \\ \\vec{n}',
  },
  { name: 'log-property', tex: '\\log_b(xy) = \\log_b x + \\log_b y' },
  { name: 'matrix-trace-form', tex: '\\text{tr}(AB) = \\text{tr}(BA)' },
  {
    name: 'normal-pdf',
    tex: 'f(x) = \\frac{1}{\\sigma \\sqrt{2\\pi}} e^{-\\frac{(x-\\mu)^2}{2\\sigma^2}}',
  },
  { name: 'fibonacci-recurrence', tex: 'F_{n} = F_{n-1} + F_{n-2}, \\quad F_{0} = 0' },
  { name: 'set-cardinality', tex: '|A \\cup B| = |A| + |B| - |A \\cap B|' },
  { name: 'goldbach-statement', tex: '\\forall n \\in 2\\mathbb{N}: n = p + q' },
]

// ---------------------------------------------------------------------------
// Tables — GFM parse, sort/filter, RFC 4180 CSV, GFM markdown
// ---------------------------------------------------------------------------

export type TableAlign = 'left' | 'right' | 'center'

export interface GfmTable {
  headers: string[]
  aligns: TableAlign[]
  rows: string[][]
}

export type TableParseResult = { ok: true; table: GfmTable } | { ok: false; reason: string }

function splitRow(line: string): string[] | null {
  const trimmed = line.trim()
  if (!trimmed.startsWith('|') || !trimmed.endsWith('|')) return null
  const cells: string[] = []
  let current = ''
  let inEscape = false
  for (let i = 1; i < trimmed.length - 1; i++) {
    const ch = trimmed[i]
    if (inEscape) {
      current += ch
      inEscape = false
      continue
    }
    if (ch === '\\') {
      inEscape = true
      continue
    }
    if (ch === '|') {
      cells.push(current.trim())
      current = ''
      continue
    }
    current += ch
  }
  cells.push(current.trim())
  return cells.map((c) => c.replace(/\|/g, '|'))
}

function isAlignRow(cells: string[]): boolean {
  if (cells.length === 0) return false
  return cells.every((c) => /^:?-{1,}:?$/.test(c))
}

function alignOf(cell: string): TableAlign {
  const left = cell.startsWith(':')
  const right = cell.endsWith(':')
  if (left && right) return 'center'
  if (right) return 'right'
  return 'left'
}

/** GFM pipe-table parse (escaped `\|` inside cells honored). */
export function parseMarkdownTable(text: string): TableParseResult {
  const lines = text.split('\n').map((l) => l.trimEnd())
  const tableLines: string[] = []
  for (const line of lines) {
    const t = line.trim()
    if (t.startsWith('|') && t.endsWith('|') && t.length >= 2) tableLines.push(t)
    else if (tableLines.length > 0) break
  }
  if (tableLines.length < 2) return { ok: false, reason: 'not-a-table' }
  const headers = splitRow(tableLines[0])
  const alignCells = splitRow(tableLines[1])
  if (headers === null || alignCells === null || !isAlignRow(alignCells)) {
    return { ok: false, reason: 'not-a-table' }
  }
  const aligns = alignCells.map(alignOf)
  while (aligns.length < headers.length) aligns.push('left')
  const rows: string[][] = []
  for (const line of tableLines.slice(2)) {
    const cells = splitRow(line)
    if (cells === null) continue
    while (cells.length < headers.length) cells.push('')
    rows.push(cells.slice(0, headers.length))
  }
  return { ok: true, table: { headers, aligns, rows } }
}

function isNumericColumn(rows: string[][], col: number): boolean {
  const cells = rows.map((r) => (r[col] ?? '').trim())
  const numeric = cells.filter((c) => c !== '' && !Number.isNaN(Number(c.replace(/[$,%\s]/g, ''))))
  return cells.length > 0 && numeric.length / cells.length >= 0.6
}

/** Stable sort; numeric columns sort numerically (the ≥ 60% numeric rule). */
export function sortTableRows(table: GfmTable, column: number, dir: 'asc' | 'desc'): GfmTable {
  const col = Math.max(0, Math.min(column, table.headers.length - 1))
  const numeric = isNumericColumn(table.rows, col)
  const rows = [...table.rows].sort((a, b) => {
    const av = (a[col] ?? '').trim()
    const bv = (b[col] ?? '').trim()
    let cmp: number
    if (numeric) {
      const an = Number(av.replace(/[$,%\s]/g, ''))
      const bn = Number(bv.replace(/[$,%\s]/g, ''))
      cmp =
        (Number.isNaN(an) ? Number.MAX_SAFE_INTEGER : an) -
        (Number.isNaN(bn) ? Number.MAX_SAFE_INTEGER : bn)
    } else {
      cmp = av.localeCompare(bv)
    }
    if (cmp === 0) return 0
    return dir === 'asc' ? cmp : -cmp
  })
  return { ...table, rows }
}

/** Case-insensitive substring filter over all (or one) columns; empty query = all rows. */
export function filterTableRows(
  table: GfmTable,
  query: string,
  column: number | null = null
): GfmTable {
  const q = query.trim().toLowerCase()
  if (q === '') return table
  const rows = table.rows.filter((row) =>
    row.some((cell, i) => (column === null || i === column) && cell.toLowerCase().includes(q))
  )
  return { ...table, rows }
}

/** RFC 4180: CRLF rows, quote-and-double for commas, quotes, CR/LF. */
export function tableToCsv(table: GfmTable): string {
  const cell = (value: string): string => {
    if (/[",\r\n]/.test(value)) return `"${value.replace(/"/g, '""')}"`
    return value
  }
  const lines = [table.headers, ...table.rows].map((row) => row.map(cell).join(','))
  return lines.join('\r\n')
}

/** GFM re-render preserving the alignment row (the copy-as-MD path). */
export function tableToMarkdown(table: GfmTable): string {
  const row = (cells: string[]): string => `| ${cells.join(' | ')} |`
  const align = (a: TableAlign): string =>
    a === 'center' ? ':---:' : a === 'right' ? '---:' : ':---'
  const lines = [
    row(table.headers),
    `| ${table.aligns.map(align).join(' | ')} |`,
    ...table.rows.map((r) => row(r)),
  ]
  return lines.join('\n')
}

export type TableAction =
  | { kind: 'copy-csv'; column: null; dir: null }
  | { kind: 'copy-md'; column: null; dir: null }
  | { kind: 'sort'; column: number; dir: 'asc' | 'desc' }
  | { kind: 'filter'; column: number | null; dir: null; query: string }

/** The panel's action table: bounds checks before any mutation/copy. */
export function planTableAction(
  table: GfmTable,
  action: TableAction
): { ok: true; table: GfmTable; output?: string } | { ok: false; reason: string } {
  switch (action.kind) {
    case 'copy-csv':
      return { ok: true, table, output: tableToCsv(table) }
    case 'copy-md':
      return { ok: true, table, output: tableToMarkdown(table) }
    case 'sort':
      if (action.column < 0 || action.column >= table.headers.length) {
        return { ok: false, reason: 'column-out-of-range' }
      }
      return { ok: true, table: sortTableRows(table, action.column, action.dir) }
    case 'filter':
      if (action.column !== null && (action.column < 0 || action.column >= table.headers.length)) {
        return { ok: false, reason: 'column-out-of-range' }
      }
      return { ok: true, table: filterTableRows(table, action.query, action.column) }
  }
}

// ---------------------------------------------------------------------------
// JSON — capped parse, bounded tree, search, copy-path
// ---------------------------------------------------------------------------

export type JsonKind = 'object' | 'array' | 'string' | 'number' | 'boolean' | 'null'

export interface JsonTreeNode {
  /** Stable row id (`n<ordinal>`) — the collapse set's key. */
  id: string
  /** The path from the root (the copy-path source). */
  path: Array<string | number>
  key: string | null
  kind: JsonKind
  /** Primitive preview / structural summary. */
  preview: string
  children: JsonTreeNode[]
  /** Child count for object/array rows. */
  count: number
}

export interface JsonTree {
  root: JsonTreeNode
  /** Rows the node budget dropped (honest elision, never silent). */
  elided: number
}

export type JsonParseResult = { ok: true; value: unknown } | { ok: false; reason: string }

const DEFAULT_JSON_MAX_BYTES = 256 * 1024
const DEFAULT_JSON_MAX_NODES = 2000

/** Guarded JSON.parse with a byte cap (fail-closed, typed reasons). */
export function parseJsonBlock(text: string, opts: { maxBytes?: number } = {}): JsonParseResult {
  const maxBytes = opts.maxBytes ?? DEFAULT_JSON_MAX_BYTES
  const bytes = new TextEncoder().encode(text).length
  if (bytes > maxBytes) return { ok: false, reason: 'too-large' }
  try {
    return { ok: true, value: JSON.parse(text) as unknown }
  } catch {
    return { ok: false, reason: 'invalid-json' }
  }
}

function kindOf(value: unknown): JsonKind {
  if (value === null) return 'null'
  if (Array.isArray(value)) return 'array'
  switch (typeof value) {
    case 'object':
      return 'object'
    case 'string':
      return 'string'
    case 'number':
      return 'number'
    case 'boolean':
      return 'boolean'
    default:
      return 'null'
  }
}

function previewOf(kind: JsonKind, value: unknown): string {
  switch (kind) {
    case 'object':
      return '{…}'
    case 'array':
      return '[…]'
    case 'string':
      return JSON.stringify(value)
    case 'number':
    case 'boolean':
      return String(value)
    default:
      return 'null'
  }
}

function buildNode(
  key: string | null,
  path: Array<string | number>,
  value: unknown,
  budget: { nodes: number; elided: number; max: number },
  ordinal: { n: number }
): JsonTreeNode {
  const kind = kindOf(value)
  const node: JsonTreeNode = {
    id: `n${ordinal.n++}`,
    path,
    key,
    kind,
    preview: previewOf(kind, value),
    children: [],
    count: 0,
  }
  const isBranch = kind === 'object' || kind === 'array'
  if (!isBranch) return node
  const entries: Array<[string | number, unknown]> =
    kind === 'array'
      ? (value as unknown[]).map((v, i) => [i, v])
      : Object.entries(value as Record<string, unknown>)
  node.count = entries.length
  if (budget.nodes >= budget.max) {
    budget.elided += 1
    return node
  }
  budget.nodes += 1
  for (const [k, v] of entries) {
    if (budget.nodes >= budget.max) {
      budget.elided += 1
      continue
    }
    node.children.push(buildNode(String(k), [...path, k], v, budget, ordinal))
    budget.nodes += 1
  }
  return node
}

/**
 * The bounded tree: preorder build with a node budget — a 5000-element
 * array collapses into elided counts instead of exploding the DOM.
 */
export function buildJsonTree(value: unknown, opts: { maxNodes?: number } = {}): JsonTree {
  const budget = { nodes: 1, elided: 0, max: opts.maxNodes ?? DEFAULT_JSON_MAX_NODES }
  const ordinal = { n: 0 }
  const root = buildNode(null, [], value, budget, ordinal)
  return { root, elided: budget.elided }
}

export interface JsonRow {
  node: JsonTreeNode
  depth: number
}

/** Visible rows given the collapsed set (preorder). */
export function flattenJsonTree(tree: JsonTree, collapsed: ReadonlySet<string>): JsonRow[] {
  const rows: JsonRow[] = []
  const walk = (node: JsonTreeNode, depth: number): void => {
    rows.push({ node, depth })
    if (collapsed.has(node.id)) return
    for (const child of node.children) walk(child, depth + 1)
  }
  walk(tree.root, 0)
  return rows
}

/** Case-insensitive match over keys and primitive previews. */
export function searchJsonTree(rows: readonly JsonRow[], query: string): JsonRow[] {
  const q = query.trim().toLowerCase()
  if (q === '') return []
  return rows.filter(
    (r) =>
      (r.node.key !== null && r.node.key.toLowerCase().includes(q)) ||
      (r.node.kind !== 'object' &&
        r.node.kind !== 'array' &&
        r.node.preview.toLowerCase().includes(q))
  )
}

/** `$.deps[0].n` — dot for identifier-safe keys, brackets otherwise. */
export function jsonPathString(path: ReadonlyArray<string | number>): string {
  let out = '$'
  for (const part of path) {
    if (typeof part === 'number') {
      out += `[${part}]`
    } else if (/^[A-Za-z_][A-Za-z0-9_]*$/.test(part)) {
      out += `.${part}`
    } else {
      out += `[${JSON.stringify(part)}]`
    }
  }
  return out
}

export type JsonBlockShape = {
  kind: string
  language?: string | null
  text: string
  truncated?: boolean
}

/** The M49 code-block decision table for the JSON viewer. */
export function planJsonEnhancement(
  block: JsonBlockShape
): { enhance: true } | { enhance: false; reason: string } {
  if (block.kind !== 'code') return { enhance: false, reason: 'not-code' }
  if (block.truncated === true) return { enhance: false, reason: 'truncated' }
  const lang = (block.language ?? '').trim().toLowerCase()
  if (lang !== 'json' && lang !== 'json5' && lang !== 'jsonc') {
    return { enhance: false, reason: 'not-json' }
  }
  return { enhance: true }
}
