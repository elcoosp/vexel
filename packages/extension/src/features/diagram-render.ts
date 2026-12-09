/**
 * diagram-render — the M135 diagram rendering engine (pure half).
 *
 *   M135 (milestones/M135.md): "Render diagram code blocks locally into SVG
 *   with pan/zoom, export and edit-and-rerender."
 *   Scope pinned here (quoted verbatim): "Detect diagram languages via
 *   ResponseModel." — {@link planDiagramEnhancement} answers for an M49
 *   block ({@link ResponseBlockShape}); the panel never inspects a fence
 *   tag that did not come from the model.
 *   Acceptance criteria pinned by test (test/unit/diagram-render.test.ts):
 *   - "Renders ≥ 95% of corpus diagrams." — the {@link DIAGRAM_CORPUS} gate.
 *   - "SVG sanitized (no scripts/external refs)." — {@link sanitizeDiagramSvg},
 *     an allowlist pass over tags, attributes and text runs, with a removed
 *     report; every engine seam output (including third-party WASM engines)
 *     goes through it before any DOM injection.
 *   - "Lazy loading keeps initial budget." — this module is dependency-free
 *     pure TS (no node:/DOM imports, the @vexel/core bar) and the panel
 *     mounts through the M6 registry's lazyChunk import() (one chunk per
 *     feature).
 *
 * Renderer strategy (ADR 0051, the M44/M52 precedent): the plan names
 * Mermaid/Graphviz WASM engines, but MV3 bundle budgets (ROADMAP §9:
 * per-feature chunk ≤ 25 kB gz) and the extension CSP rule out shipping a
 * WASM/JS diagram suite in the content path. The bundled engines are
 * dependency-free subset renderers — flowchart (mermaid) and digraph/graph
 * (dot) — with golden/corpus tests; {@link DiagramEngine} is the seam the
 * full engines plug into when the companion tier (M66+) or an opt-in lazy
 * WASM chunk lands. PlantUML is detected and routed but never faked: the
 * plan itself assigns its rendering to "companion/WASM", so without that
 * tier the block degrades with {@link PLANUML_DEGRADE_REASON} (honest
 * degradation, the M186–M187 reliability bar).
 *
 * Everything here is Result-shaped, never throwing (the M2 rpc contract),
 * deterministic (same source → same bytes, property of the export path)
 * and safe by construction: labels are stripped of tag-like runs and
 * XML-escaped, the SVG uses only the allowlisted vocabulary, and theming
 * rides `--vx-diagram-*` CSS variables so host light/dark themes apply.
 */

// ---------------------------------------------------------------------------
// Detection — "Detect diagram languages via ResponseModel."
// ---------------------------------------------------------------------------

export type DiagramLanguage = 'mermaid' | 'graphviz' | 'plantuml'

export interface ResponseBlockShape {
  kind: string
  /** Language tag of the code element (M49 code blocks). */
  language?: string | null
  text: string
  /** M49: the visible text was truncated relative to the payload. */
  truncated?: boolean
}

export interface DiagramDetection {
  language: DiagramLanguage
  /** `fence-tag` (model language hint) or `content` (shape heuristics). */
  via: 'fence-tag' | 'content'
}

/** Fence tags that resolve to each language (aliases included). */
const FENCE_TAGS: Readonly<Record<string, DiagramLanguage>> = {
  mermaid: 'mermaid',
  graphviz: 'graphviz',
  dot: 'graphviz',
  gv: 'graphviz',
  plantuml: 'plantuml',
  puml: 'plantuml',
  uml: 'plantuml',
}

/**
 * Mermaid diagram kinds the bundled engine does NOT render. Detection
 * still claims the block (so the panel can offer the honest degrade and
 * the edit preview), but `renderDiagram` fails closed with the kind name.
 */
const MERMAID_UNSUPPORTED_KINDS = [
  'sequencediagram',
  'statediagram',
  'classdiagram',
  'erdiagram',
  'journey',
  'gantt',
  'pie',
  'mindmap',
  'timeline',
  'quadrantchart',
  'requirementdiagram',
  'c4context',
  'gitgraph',
  'sankey',
  'xychart',
  'block-beta',
  'architecture-beta',
] as const

/** Shape content markers per language, strongest first. */
const CONTENT_MARKERS: ReadonlyArray<{ language: DiagramLanguage; probe: RegExp }> = [
  { language: 'plantuml', probe: /@startuml\b|@startmindmap\b|@startsalt\b/ },
  { language: 'graphviz', probe: /\b(digraph|strict\s+(di)?graph)\b[^{}]*\{/ },
  { language: 'mermaid', probe: /^\s*flowchart(-elk|-beta)?\s+\w+\s*$/m },
  { language: 'mermaid', probe: /^\s*graph\s+(TB|BT|LR|RL|TD)\s*$/m },
]

/**
 * The detection decision table: a fence tag is a HINT, never proof — the
 * content must confirm it (the M0 lesson: trust the shape, not the label).
 * With no usable tag, the content markers decide.
 */
export function detectDiagramLanguage(
  language: string | null | undefined,
  source: string
): DiagramDetection | null {
  const text = source.trim()
  if (text.length === 0) return null
  const tag = language?.trim().toLowerCase() ?? ''
  if (tag !== '' && tag in FENCE_TAGS) {
    const candidate = FENCE_TAGS[tag]
    if (contentConfirms(candidate, text)) return { language: candidate, via: 'fence-tag' }
    return null
  }
  for (const marker of CONTENT_MARKERS) {
    if (marker.probe.test(text) && contentConfirms(marker.language, text)) {
      return { language: marker.language, via: 'content' }
    }
  }
  return null
}

function contentConfirms(language: DiagramLanguage, text: string): boolean {
  if (language === 'plantuml') return /@start(uml|mindmap|salt)\b/i.test(text)
  if (language === 'graphviz') {
    return (
      /\b(digraph|strict\s+(di)?graph|graph)\b[^{}]*\{[\s\S]*\}/.test(text) && /->|--/.test(text)
    )
  }
  // mermaid: a flowchart/graph header (the bundled kind) or a documented
  // unsupported kind — both "confirm", render decides renderability.
  // `TD` is mermaid's alias for `TB`.
  if (/^\s*flowchart(-elk|-beta)?\s+(TB|BT|LR|RL|TD)?\s*$/im.test(text)) return true
  if (/^\s*graph\s+(TB|BT|LR|RL|TD)\s*$/im.test(text)) return true
  const first = firstMeaningfulLine(text)
  return first !== null && MERMAID_UNSUPPORTED_KINDS.some((k) => first.toLowerCase().startsWith(k))
}

function firstMeaningfulLine(text: string): string | null {
  for (const line of text.split('\n')) {
    const t = line.trim()
    if (t !== '' && !t.startsWith('%%')) return t
  }
  return null
}

/**
 * The M49 block decision table: enhance code blocks only, never truncated
 * ones (the payload-first repair path owns those — a half-received source
 * would render a wrong diagram with no way to tell), and only when the
 * detection table claims the text.
 */
export function planDiagramEnhancement(
  block: ResponseBlockShape
):
  | { enhance: true; language: DiagramLanguage; via: 'fence-tag' | 'content' }
  | { enhance: false; reason: string } {
  if (block.kind !== 'code') return { enhance: false, reason: 'not-code' }
  if (block.truncated === true) return { enhance: false, reason: 'truncated' }
  const detection = detectDiagramLanguage(block.language, block.text)
  if (detection === null) return { enhance: false, reason: 'not-a-diagram' }
  return { enhance: true, language: detection.language, via: detection.via }
}

// ---------------------------------------------------------------------------
// Graph model + parsers
// ---------------------------------------------------------------------------

export type DiagramShape = 'rect' | 'round' | 'stadium' | 'diamond' | 'circle'
export type DiagramArrow = 'arrow' | 'line' | 'dotted-arrow' | 'dotted-line' | 'thick-arrow'
export type DiagramDirection = 'TB' | 'BT' | 'LR' | 'RL'

export interface DiagramNode {
  id: string
  label: string
  shape: DiagramShape
}

export interface DiagramEdge {
  from: string
  to: string
  label: string | null
  arrow: DiagramArrow
}

export interface DiagramGraph {
  language: 'mermaid' | 'graphviz'
  direction: DiagramDirection
  title: string | null
  nodes: DiagramNode[]
  edges: DiagramEdge[]
}

export type DiagramParseResult = { ok: true; graph: DiagramGraph } | { ok: false; reason: string }

/** Mermaid entry: `parseDiagramSource('mermaid', src)` resolves here. */
export function parseMermaid(source: string): DiagramParseResult {
  return parseMermaidInner(source, 'mermaid')
}

/** Graphviz entry: `parseDiagramSource('graphviz', src)` resolves here. */
export function parseGraphviz(source: string): DiagramParseResult {
  return parseDot(source)
}

export function parseDiagramSource(
  language: 'mermaid' | 'graphviz',
  source: string
): DiagramParseResult {
  return language === 'mermaid' ? parseMermaidInner(source, 'mermaid') : parseDot(source)
}

const DEFAULT_DIRECTION: DiagramDirection = 'TB'

function parseMermaidInner(source: string, language: 'mermaid'): DiagramParseResult {
  const lines = stripComments(source)
  const header = firstMeaningfulLine(lines.join('\n'))
  if (header === null) return { ok: false, reason: 'empty' }
  const headerKind = header.toLowerCase().split(/\s+/)[0]
  // mermaid spells the default direction `TD` (top-down); it is `TB` here
  const directionMatch = /^\s*(?:flowchart(?:-elk|-beta)?|graph)\s+(TB|BT|LR|RL|TD)\s*$/i.exec(
    header
  )
  if (directionMatch === null) {
    if (MERMAID_UNSUPPORTED_KINDS.some((k) => headerKind.startsWith(k))) {
      return { ok: false, reason: 'unsupported-diagram-kind' }
    }
    return { ok: false, reason: 'missing-flowchart-header' }
  }
  const direction = (
    directionMatch[1].toUpperCase() === 'TD' ? 'TB' : directionMatch[1].toUpperCase()
  ) as DiagramDirection
  const nodes = new Map<string, DiagramNode>()
  const edges: DiagramEdge[] = []
  let inSubgraph = false
  for (const raw of lines.slice(1)) {
    const line = raw.trim()
    if (line === '') continue
    if (/^subgraph\b/i.test(line)) {
      inSubgraph = true
      continue
    }
    if (/^end\s*$/i.test(line)) {
      inSubgraph = false
      continue
    }
    if (inSubgraph && /^direction\s+\w+/i.test(line)) continue
    if (/^(classDef|class|style|linkStyle|click|href|call)\b/i.test(line)) continue
    parseMermaidStatement(line, nodes, edges)
  }
  if (nodes.size === 0) return { ok: false, reason: 'no-nodes' }
  return {
    ok: true,
    graph: {
      language,
      direction,
      title: null,
      nodes: [...nodes.values()],
      edges,
    },
  }
}

function stripComments(source: string): string[] {
  const out: string[] = []
  let inBlock = false
  for (const line of source.split('\n')) {
    let text = line
    if (inBlock) {
      const endIdx = text.indexOf('*/')
      if (endIdx < 0) continue
      text = text.slice(endIdx + 2)
      inBlock = false
    }
    const blockStart = text.indexOf('/*')
    if (blockStart >= 0) {
      text = text.slice(0, blockStart)
      inBlock = true
    }
    const comment = text.indexOf('%%')
    if (comment >= 0) text = text.slice(0, comment)
    out.push(text)
  }
  return out
}

function parseMermaidStatement(
  statement: string,
  nodes: Map<string, DiagramNode>,
  edges: DiagramEdge[]
): void {
  for (const chunk of statement.split(';')) {
    parseMermaidChain(chunk.trim(), nodes, edges)
  }
}

/**
 * Mermaid edge vocabulary. The bare forms (`--`, `-.`, `==`) are the
 * label-carrying openers of `A -- text --> B`; the closers decide the
 * arrow of the labeled edge (`-->` / `---` / `==>` / `-.->` / `.->`).
 */
const MERMAID_OP_ARROWS: Readonly<Record<string, DiagramArrow>> = {
  '-.->': 'dotted-arrow',
  '.->': 'dotted-arrow',
  '-.-': 'dotted-line',
  '-.': 'dotted-line',
  '-->': 'arrow',
  '---': 'line',
  '--': 'line',
  '==>': 'thick-arrow',
  '===': 'thick-arrow',
  '==': 'thick-arrow',
}

const MERMAID_OP_ORDER = Object.keys(MERMAID_OP_ARROWS).sort((a, b) => b.length - a.length)
const MERMAID_OPENERS = new Set(['--', '-.', '=='])
const MERMAID_CLOSERS = new Set(['-->', '==>', '-.->', '.->', '---', '==='])

interface MermaidOp {
  start: number
  end: number
  op: string
  arrow: DiagramArrow
}

function opAt(text: string, i: number): { op: string; arrow: DiagramArrow } | null {
  for (const op of MERMAID_OP_ORDER) {
    if (text.startsWith(op, i)) return { op, arrow: MERMAID_OP_ARROWS[op] }
  }
  return null
}

function scanMermaidOps(text: string): MermaidOp[] {
  const ops: MermaidOp[] = []
  let i = 0
  while (i < text.length) {
    const found = opAt(text, i)
    if (found === null) {
      i++
      continue
    }
    ops.push({ start: i, end: i + found.op.length, op: found.op, arrow: found.arrow })
    i += found.op.length
  }
  return ops
}

function parseMermaidChain(
  text: string,
  nodes: Map<string, DiagramNode>,
  edges: DiagramEdge[]
): void {
  const ops = scanMermaidOps(text)
  if (ops.length === 0) {
    // a bare node statement (`Z` alone) — intern it, no edges
    readMermaidNode(text, 0, nodes)
    return
  }
  let cursor = 0
  let fromId: string | null = null
  let pendingLabel: string | null = null
  let pendingArrow: DiagramArrow = 'arrow'
  for (let k = 0; k < ops.length; k++) {
    const node = readMermaidNode(text, cursor, nodes)
    if (node === null) return
    if (fromId !== null) {
      edges.push({ from: fromId, to: node.ref.id, label: pendingLabel, arrow: pendingArrow })
    }
    fromId = node.ref.id
    const op = ops[k]
    if (op.start < node.next) return
    cursor = op.end
    let label: string | null = null
    let arrow = op.arrow
    if (text[cursor] === '|') {
      const close = text.indexOf('|', cursor + 1)
      if (close < 0) return
      label = cleanLabel(text.slice(cursor + 1, close))
      cursor = close + 1
    } else if (MERMAID_OPENERS.has(op.op)) {
      const closer = ops[k + 1]
      if (closer !== undefined && MERMAID_CLOSERS.has(closer.op)) {
        const between = cleanLabel(text.slice(cursor, closer.start))
        label = between === '' ? null : between
        arrow = closer.arrow
        cursor = closer.end
        k++
      }
    }
    pendingLabel = label
    pendingArrow = arrow
  }
  if (fromId !== null) {
    const tail = readMermaidNode(text, cursor, nodes)
    if (tail !== null) {
      edges.push({ from: fromId, to: tail.ref.id, label: pendingLabel, arrow: pendingArrow })
    }
  }
}

/**
 * Reads one mermaid node token at `from`: `id`, `id[Label]`, `id(Label)`,
 * `id{Label}`, `id([Label])`, `id((Label))`, `id{{Label}}`, quoted ids.
 * Tag-like runs inside labels are stripped (rendered as text only).
 */
function readMermaidNode(
  text: string,
  from: number,
  nodes: Map<string, DiagramNode>
): { ref: DiagramNode; next: number } | null {
  let i = from
  while (i < text.length && /\s/.test(text[i])) i++
  if (i >= text.length) return null
  let id = ''
  if (text[i] === '"') {
    const close = text.indexOf('"', i + 1)
    if (close < 0) return null
    id = text.slice(i + 1, close)
    i = close + 1
  } else {
    while (i < text.length && /[A-Za-z0-9_.-]/.test(text[i])) {
      id += text[i]
      i++
    }
  }
  if (id === '') return null
  let shape: DiagramShape = 'rect'
  let label = ''
  const open = text[i]
  if (open === '[' || open === '(' || open === '{') {
    const close = matchShapeCloser(text, i, open)
    if (close < 0) return { ref: internNode(nodes, id, label, shape), next: i }
    let inner = text.slice(i + 1, close)
    // stadium `([..])` and circle `((..))` wrap the primary delimiter
    if (open === '(' && inner.startsWith('[') && inner.endsWith(']')) {
      shape = 'stadium'
      inner = inner.slice(1, -1)
    } else if (open === '(' && inner.startsWith('(') && inner.endsWith(')')) {
      shape = 'circle'
      inner = inner.slice(1, -1)
    } else if (
      open === '(' &&
      inner.startsWith('"') &&
      inner.endsWith('"') &&
      inner.length > 2 &&
      (inner[1] === '[' || inner[1] === '(')
    ) {
      const unwrapped = inner.slice(1, -1)
      shape = unwrapped.startsWith('[') ? 'stadium' : 'circle'
      inner = unwrapped.slice(1, -1)
    } else if (open === '{' && inner.startsWith('{') && inner.endsWith('}}')) {
      shape = 'rect'
      inner = inner.slice(1, -2)
    } else if (open === '{') {
      shape = 'diamond'
    } else if (open === '(') {
      shape = 'round'
    }
    label = cleanLabel(inner)
    i = close + 1
  } else if (open === '>' && text[i + 1] !== '-') {
    const close = text.indexOf(']', i)
    if (close >= 0) {
      label = cleanLabel(text.slice(i + 1, close))
      i = close + 1
    }
  }
  return { ref: internNode(nodes, id, label, shape), next: i }
}

function matchShapeCloser(text: string, openIdx: number, open: string): number {
  const close = open === '[' ? ']' : open === '(' ? ')' : '}'
  let depth = 0
  let inQuote = false
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') inQuote = !inQuote
    if (!inQuote && ch === open) depth++
    if (!inQuote && ch === close) {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function internNode(
  nodes: Map<string, DiagramNode>,
  id: string,
  label: string,
  shape: DiagramShape
): DiagramNode {
  const existing = nodes.get(id)
  if (existing === undefined) {
    const node: DiagramNode = { id, label, shape }
    nodes.set(id, node)
    return node
  }
  if (label !== '') existing.label = label
  return existing
}

/** Strips tag-like runs, mermaid markdown ticks, wrapping quotes and HTML entities from a label. */
function cleanLabel(raw: string): string {
  const withoutTags = raw.replace(/<[^>]*>/g, '')
  const withoutMd = withoutTags.replace(/`([^`]*)`/g, '$1')
  const withoutQuotes = withoutMd.replace(/^"(.*)"$/s, '$1')
  return withoutQuotes.replace(/&[a-zA-Z#0-9]+;/g, ' ').trim()
}

// --- graphviz dot ----------------------------------------------------------

function parseDot(source: string): DiagramParseResult {
  const text = stripDotComments(source)
  const header = /\b(strict\s+)?(digraph|graph)\b\s*(?:[A-Za-z_][\w]*\s*)?\{/.exec(text)
  if (header === null) return { ok: false, reason: 'missing-graph-header' }
  const directed = header[2].toLowerCase() === 'digraph'
  const bodyStart = header.index + header[0].length
  const bodyEnd = findMatchingBrace(text, bodyStart - 1)
  if (bodyEnd < 0) return { ok: false, reason: 'unterminated-graph' }
  const body = text.slice(bodyStart, bodyEnd)
  const directionMatch = /\brankdir\s*=\s*(TB|BT|LR|RL)/i.exec(body)
  const direction = (
    directionMatch !== null ? directionMatch[1].toUpperCase() : DEFAULT_DIRECTION
  ) as DiagramDirection
  const nodes = new Map<string, DiagramNode>()
  const edges: DiagramEdge[] = []
  const defaultArrow: DiagramArrow = directed ? 'arrow' : 'line'
  let depth = 0
  for (const rawStatement of body.split(/[;\n]/)) {
    const statement = rawStatement.trim()
    if (statement === '') continue
    const opens = (statement.match(/\{/g) ?? []).length
    const closes = (statement.match(/\}/g) ?? []).length
    if (depth > 0) {
      depth += opens - closes
      continue
    }
    if (opens > 0) {
      // subgraph/cluster block: parsed for nothing (cluster boxes are a
      // documented subset limit), keep depth accounting honest
      depth += opens - closes
      continue
    }
    if (
      /^[A-Za-z_][\w]*\s*=\s*/.test(statement) &&
      !statement.includes('->') &&
      !statement.includes('--')
    ) {
      continue
    }
    parseDotStatement(statement, directed, defaultArrow, nodes, edges)
  }
  if (nodes.size === 0) return { ok: false, reason: 'no-nodes' }
  return {
    ok: true,
    graph: {
      language: 'graphviz',
      direction,
      title: null,
      nodes: [...nodes.values()],
      edges,
    },
  }
}

function stripDotComments(source: string): string {
  return source
    .replace(/\/\*[\s\S]*?\*\//g, ' ')
    .replace(/\/\/[^\n]*/g, ' ')
    .replace(/(^|\s)#[^\n]*/g, ' ')
}

function findMatchingBrace(text: string, openIdx: number): number {
  let depth = 0
  let inQuote = false
  for (let i = openIdx; i < text.length; i++) {
    const ch = text[i]
    if (ch === '"') inQuote = !inQuote
    if (inQuote) continue
    if (ch === '{') depth++
    if (ch === '}') {
      depth--
      if (depth === 0) return i
    }
  }
  return -1
}

function parseDotStatement(
  statement: string,
  directed: boolean,
  defaultArrow: DiagramArrow,
  nodes: Map<string, DiagramNode>,
  edges: DiagramEdge[]
): void {
  const edgeMatch = /\s(->|--)\s/.exec(statement)
  if (edgeMatch === null) {
    const attrMatch = /^("([^"]*)"|[A-Za-z_][\w.]*)\s*\[(.+)\]\s*$/.exec(statement)
    if (attrMatch !== null) {
      const id = attrMatch[2] ?? attrMatch[1]
      const attrs = parseDotAttrs(attrMatch[3])
      const label = attrs.get('label') ?? ''
      const shapeRaw = (attrs.get('shape') ?? 'box').toLowerCase()
      internNode(nodes, id, label, dotShape(shapeRaw))
    }
    return
  }
  const arrow: DiagramArrow = directed ? defaultArrow : 'line'
  const parts = statement.split(/\s(?:->|--)\s/)
  let label: string | null = null
  const trailing = /\[(.+)\]\s*$/.exec(statement)
  if (trailing !== null) {
    const attrs = parseDotAttrs(trailing[1])
    label = attrs.get('label') ?? null
  }
  let prevId: string | null = null
  for (const rawPart of parts) {
    const part = readDotPart(rawPart)
    if (part === null) return
    if (prevId !== null) {
      edges.push({ from: prevId, to: part.id, label, arrow })
    }
    prevId = part.id
    if (part.label !== null || part.shape !== null) {
      internNode(nodes, part.id, part.label ?? '', dotShape(part.shape ?? 'box'))
    } else {
      internNode(nodes, part.id, '', 'rect')
    }
  }
}

function readDotPart(
  raw: string
): { id: string; label: string | null; shape: string | null } | null {
  const attrMatch = /^(?:"([^"]*)"|([A-Za-z_][\w.]*))\s*(?:\[(.+)\])?\s*$/.exec(raw.trim())
  if (attrMatch === null) return null
  const id = attrMatch[1] ?? attrMatch[2] ?? ''
  if (id === '') return null
  if (attrMatch[3] === undefined) return { id, label: null, shape: null }
  const attrs = parseDotAttrs(attrMatch[3])
  return { id, label: attrs.get('label') ?? null, shape: attrs.get('shape') ?? null }
}

function parseDotAttrs(raw: string): Map<string, string> {
  const attrs = new Map<string, string>()
  const re = /([A-Za-z_][\w]*)\s*=\s*("([^"]*)"|[^\s,]+)/g
  let m = re.exec(raw)
  while (m !== null) {
    attrs.set(m[1].toLowerCase(), m[3] ?? m[2])
    m = re.exec(raw)
  }
  return attrs
}

function dotShape(raw: string): DiagramShape {
  switch (raw) {
    case 'box':
    case 'rect':
    case 'rectangle':
    case 'component':
      return 'rect'
    case 'ellipse':
    case 'oval':
    case 'circle':
    case 'doublecircle':
      return 'circle'
    case 'diamond':
      return 'diamond'
    case 'round':
      return 'round'
    default:
      return 'rect'
  }
}

// ---------------------------------------------------------------------------
// Layout — deterministic layered (Sugiyama-lite) placement
// ---------------------------------------------------------------------------

export interface DiagramLayoutOptions {
  /** Horizontal node padding added around the label. */
  nodePadX?: number
  /** Gap between ranks along the direction axis. */
  rankGap?: number
  /** Gap between nodes within a rank. */
  nodeGap?: number
  /** Approximate rendered width of one label character. */
  charWidth?: number
}

export interface LaidOutNode {
  node: DiagramNode
  x: number
  y: number
  width: number
  height: number
}

export interface LaidOutEdge {
  edge: DiagramEdge
  /** Polyline from source anchor to target anchor (center to trimmed boundary). */
  points: Array<{ x: number; y: number }>
  /** Midpoint (edge labels anchor here). */
  mid: { x: number; y: number }
}

export interface DiagramLayout {
  width: number
  height: number
  nodes: LaidOutNode[]
  edges: LaidOutEdge[]
}

const NODE_HEIGHT = 36
const TALL_HEIGHT = 46

/** Layered layout: cycle-break (DFS back edges) → longest-path ranks → two barycenter sweeps. */
export function layoutDiagram(graph: DiagramGraph, opts: DiagramLayoutOptions = {}): DiagramLayout {
  const nodePadX = opts.nodePadX ?? 26
  const rankGap = opts.rankGap ?? 84
  const nodeGap = opts.nodeGap ?? 36
  const charWidth = opts.charWidth ?? 7.4

  const byId = new Map(graph.nodes.map((n) => [n.id, n]))
  const ids = graph.nodes.map((n) => n.id)
  const outgoing = new Map<string, string[]>()
  const incoming = new Map<string, string[]>()
  for (const e of graph.edges) {
    if (!byId.has(e.from) || !byId.has(e.to)) continue
    outgoing.set(e.from, [...(outgoing.get(e.from) ?? []), e.to])
    incoming.set(e.to, [...(incoming.get(e.to) ?? []), e.from])
  }

  // cycle break: DFS, back edges recorded and excluded from ranking
  const backEdges = new Set<string>()
  const state = new Map<string, 0 | 1 | 2>()
  const dfs = (id: string): void => {
    state.set(id, 1)
    for (const next of outgoing.get(id) ?? []) {
      const st = state.get(next) ?? 0
      if (st === 1) backEdges.add(`${id}\u0000${next}`)
      else if (st === 0) dfs(next)
    }
    state.set(id, 2)
  }
  for (const id of ids) if ((state.get(id) ?? 0) === 0) dfs(id)

  // longest-path layering over the acyclic projection
  const rank = new Map<string, number>()
  const rankOf = (id: string, seen: Set<string>): number => {
    const cached = rank.get(id)
    if (cached !== undefined) return cached
    if (seen.has(id)) return 0
    seen.add(id)
    let best = 0
    for (const prev of incoming.get(id) ?? []) {
      if (backEdges.has(`${prev}\u0000${id}`)) continue
      best = Math.max(best, rankOf(prev, seen) + 1)
    }
    seen.delete(id)
    rank.set(id, best)
    return best
  }
  for (const id of ids) rankOf(id, new Set())

  const rows = new Map<number, string[]>()
  for (const id of ids) {
    const r = rank.get(id) ?? 0
    rows.set(r, [...(rows.get(r) ?? []), id])
  }
  const ranks = [...rows.keys()].sort((a, b) => a - b)

  // barycenter sweeps (down then up) over the in-row order
  const order = new Map<string, number>()
  for (const r of ranks) rows.get(r)?.forEach((id, i) => order.set(id, i))
  for (let sweep = 0; sweep < 2; sweep++) {
    const downward = sweep % 2 === 0
    const layerRanks = downward ? ranks : [...ranks].reverse()
    for (const r of layerRanks) {
      const row = rows.get(r) ?? []
      const scored = row.map((id) => {
        const neighbors = downward ? (incoming.get(id) ?? []) : (outgoing.get(id) ?? [])
        const values = neighbors
          .map((n) => order.get(n))
          .filter((v): v is number => v !== undefined)
        const bary =
          values.length === 0
            ? (order.get(id) ?? 0)
            : values.reduce((a, b) => a + b, 0) / values.length
        return { id, bary }
      })
      scored.sort((a, b) => a.bary - b.bary || a.id.localeCompare(b.id))
      scored.forEach((s, i) => order.set(s.id, i))
    }
  }

  const vertical = graph.direction === 'TB' || graph.direction === 'BT'
  const PAD = 24
  const nodes: LaidOutNode[] = []
  const rowHeights = new Map<number, number>()
  for (const r of ranks) {
    let h = 0
    for (const id of rows.get(r) ?? []) {
      const n = byId.get(id)
      if (n !== undefined)
        h = Math.max(h, n.shape === 'diamond' || n.shape === 'circle' ? TALL_HEIGHT : NODE_HEIGHT)
    }
    rowHeights.set(r, h === 0 ? NODE_HEIGHT : h)
  }

  // cross-axis placement per rank (x for TB/BT, y for LR/RL)
  const placed = new Map<string, { cross: number; width: number; height: number }>()
  let crossExtent = 0
  for (const r of ranks) {
    const row = [...(rows.get(r) ?? [])].sort((a, b) => (order.get(a) ?? 0) - (order.get(b) ?? 0))
    let cross = 0
    const rowHeight = rowHeights.get(r) ?? NODE_HEIGHT
    for (const id of row) {
      const n = byId.get(id)
      if (n === undefined) continue
      const width = Math.max(64, n.label.length * charWidth + nodePadX)
      placed.set(id, { cross, width, height: rowHeight })
      cross += width + nodeGap
    }
    crossExtent = Math.max(crossExtent, Math.max(0, cross - nodeGap))
  }

  // main-axis placement per rank, honoring the direction flip
  const rowOffsets = new Map<number, number>()
  let mainCursor = 0
  for (const r of ranks) {
    rowOffsets.set(r, mainCursor)
    mainCursor += (rowHeights.get(r) ?? NODE_HEIGHT) + rankGap
  }
  const mainExtent = Math.max(0, mainCursor - rankGap)
  const flipMain = graph.direction === 'BT' || graph.direction === 'RL'

  for (const [id, p] of placed) {
    const r = rank.get(id) ?? 0
    const main = rowOffsets.get(r) ?? 0
    const mainSize = vertical ? p.height : p.width
    const mainPos = flipMain ? mainExtent - main - mainSize : main
    nodes.push({
      node: byId.get(id)!,
      x: PAD + (vertical ? p.cross : mainPos),
      y: PAD + (vertical ? mainPos : p.cross),
      width: p.width,
      height: p.height,
    })
  }

  // edges: center-to-center polylines trimmed at the shape boundary
  const positioned = new Map(nodes.map((n) => [n.node.id, n]))
  const edges: LaidOutEdge[] = []
  for (const e of graph.edges) {
    const a = positioned.get(e.from)
    const b = positioned.get(e.to)
    if (a === undefined || b === undefined) continue
    const ac = center(a)
    const bc = center(b)
    let points: Array<{ x: number; y: number }>
    if (e.from === e.to) {
      points = selfLoopPoints(a)
    } else {
      points = [trimToShape(ac, bc, a), trimToShape(bc, ac, b)]
    }
    const midPoint = midpoint(points)
    edges.push({ edge: e, points, mid: midPoint })
  }

  const width = (vertical ? crossExtent : mainExtent) + 2 * PAD
  const height = (vertical ? mainExtent : crossExtent) + 2 * PAD
  return {
    width,
    height,
    nodes,
    edges,
  }
}

function center(n: LaidOutNode): { x: number; y: number } {
  return { x: n.x + n.width / 2, y: n.y + n.height / 2 }
}

function midpoint(points: Array<{ x: number; y: number }>): { x: number; y: number } {
  if (points.length === 0) return { x: 0, y: 0 }
  const a = points[0]
  const b = points[points.length - 1]
  return { x: (a.x + b.x) / 2, y: (a.y + b.y) / 2 }
}

function trimToShape(
  from: { x: number; y: number },
  to: { x: number; y: number },
  node: LaidOutNode
): { x: number; y: number } {
  const dx = to.x - from.x
  const dy = to.y - from.y
  const halfW = node.width / 2
  const halfH = node.height / 2
  const candidates: number[] = []
  if (dx !== 0) candidates.push(halfW / Math.abs(dx))
  if (dy !== 0) candidates.push(halfH / Math.abs(dy))
  const t = candidates.length === 0 ? 0 : Math.min(...candidates)
  return { x: from.x + dx * t, y: from.y + dy * t }
}

function selfLoopPoints(n: LaidOutNode): Array<{ x: number; y: number }> {
  const top = { x: n.x + n.width * 0.75, y: n.y }
  const right = { x: n.x + n.width, y: n.y + n.height * 0.5 }
  return [right, { x: right.x + 24, y: n.y - 14 }, { x: top.x + 12, y: n.y - 22 }, top]
}

// ---------------------------------------------------------------------------
// SVG generation — theme-aware, escaped, deterministic
// ---------------------------------------------------------------------------

const SVG_NS = 'http://www.w3.org/2000/svg'

export interface DiagramRenderSvgOptions {
  /** Accessible name; defaults to a structural summary. */
  title?: string
}

function esc(text: string): string {
  return text
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;')
}

function shapeElement(n: LaidOutNode): string {
  const { x, y, width: w, height: h } = n
  const fill = 'var(--vx-diagram-node, #eef2f7)'
  const stroke = 'var(--vx-diagram-line, #64748b)'
  switch (n.node.shape) {
    case 'diamond': {
      const pts = `${x + w / 2},${y} ${x + w},${y + h / 2} ${x + w / 2},${y + h} ${x},${y + h / 2}`
      return `<polygon points="${pts}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`
    }
    case 'circle':
      return `<ellipse cx="${x + w / 2}" cy="${y + h / 2}" rx="${w / 2}" ry="${h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`
    case 'stadium':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="${h / 2}" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`
    case 'round':
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="14" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`
    default:
      return `<rect x="${x}" y="${y}" width="${w}" height="${h}" rx="6" fill="${fill}" stroke="${stroke}" stroke-width="1.5"/>`
  }
}

function arrowMarker(arrow: DiagramArrow): string | null {
  switch (arrow) {
    case 'arrow':
      return 'url(#vx-diagram-arrow)'
    case 'thick-arrow':
      return 'url(#vx-diagram-arrow-thick)'
    case 'dotted-arrow':
      return 'url(#vx-diagram-arrow)'
    default:
      return null
  }
}

function edgeElement(e: LaidOutEdge): string {
  const stroke = 'var(--vx-diagram-line, #64748b)'
  const dash =
    e.edge.arrow === 'dotted-arrow' || e.edge.arrow === 'dotted-line'
      ? ' stroke-dasharray="4 3"'
      : ''
  const width = e.edge.arrow === 'thick-arrow' ? '2.5' : '1.5'
  const marker = arrowMarker(e.edge.arrow)
  const markerAttr = marker === null ? '' : ` marker-end="${marker}"`
  const pts = e.points.map((p) => `${round2(p.x)},${round2(p.y)}`).join(' ')
  let svg = `<polyline points="${pts}" fill="none" stroke="${stroke}" stroke-width="${width}"${dash}${markerAttr}/>`
  if (e.edge.label !== null && e.edge.label !== '') {
    svg +=
      `<rect x="${round2(e.mid.x - e.edge.label.length * 3.4 - 5)}" y="${round2(e.mid.y - 9)}"` +
      ` width="${round2(e.edge.label.length * 6.8 + 10)}" height="18" rx="4"` +
      ` fill="var(--vx-diagram-node, #eef2f7)" stroke="none"/>` +
      `<text x="${round2(e.mid.x)}" y="${round2(e.mid.y + 4)}" text-anchor="middle" font-size="11"` +
      ` fill="var(--vx-diagram-text, #1f2937)">${esc(e.edge.label)}</text>`
  }
  return svg
}

function round2(v: number): number {
  return Math.round(v * 100) / 100
}

export function renderDiagramSvg(
  graph: DiagramGraph,
  layout: DiagramLayout,
  opts: DiagramRenderSvgOptions = {}
): string {
  const title =
    opts.title ??
    `Diagram (${graph.language}): ${layout.nodes.length} nodes, ${layout.edges.length} edges`
  const parts: string[] = []
  parts.push(
    `<svg xmlns="${SVG_NS}" viewBox="0 0 ${round2(layout.width)} ${round2(layout.height)}" ` +
      `width="${round2(layout.width)}" height="${round2(layout.height)}" role="img" ` +
      `aria-label="${esc(title)}">`
  )
  parts.push(`<title>${esc(title)}</title>`)
  parts.push(
    '<defs>' +
      '<marker id="vx-diagram-arrow" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="7" markerHeight="7" orient="auto-start-reverse">' +
      '<path d="M 0 0 L 10 5 L 0 10 z" fill="var(--vx-diagram-accent, #64748b)"/></marker>' +
      '<marker id="vx-diagram-arrow-thick" viewBox="0 0 10 10" refX="9" refY="5" markerWidth="9" markerHeight="9" orient="auto-start-reverse">' +
      '<path d="M 0 0 L 10 5 L 0 10 z" fill="var(--vx-diagram-accent, #64748b)"/></marker>' +
      '</defs>'
  )
  parts.push(
    `<rect x="0" y="0" width="${round2(layout.width)}" height="${round2(layout.height)}" fill="var(--vx-diagram-bg, transparent)"/>`
  )
  for (const e of layout.edges) parts.push(edgeElement(e))
  for (const n of layout.nodes) {
    parts.push(shapeElement(n))
    parts.push(
      `<text x="${round2(n.x + n.width / 2)}" y="${round2(n.y + n.height / 2 + 4)}" text-anchor="middle" ` +
        `font-size="12" font-family="system-ui, sans-serif" fill="var(--vx-diagram-text, #1f2937)">${esc(n.node.label)}</text>`
    )
  }
  parts.push('</svg>')
  return parts.join('')
}

// ---------------------------------------------------------------------------
// Sanitizer — "SVG sanitized (no scripts/external refs)."
// ---------------------------------------------------------------------------

export type SanitizeResult =
  | { ok: true; svg: string; removed: string[] }
  | { ok: false; reason: string }

const ALLOWED_TAGS = new Set([
  'svg',
  'g',
  'defs',
  'marker',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'title',
  'desc',
])

const ALLOWED_ATTRS = new Set([
  'viewbox',
  'x',
  'y',
  'width',
  'height',
  'rx',
  'ry',
  'cx',
  'cy',
  'r',
  'd',
  'fill',
  'stroke',
  'stroke-width',
  'stroke-dasharray',
  'stroke-linecap',
  'stroke-linejoin',
  'points',
  'transform',
  'text-anchor',
  'dominant-baseline',
  'font-size',
  'font-family',
  'font-weight',
  'class',
  'id',
  'marker-end',
  'marker-start',
  'role',
  'aria-label',
  'aria-hidden',
  'version',
  'xmlns',
  'preserveaspectratio',
  'opacity',
  'fill-opacity',
  'stroke-opacity',
  'dx',
  'dy',
  'refx',
  'refy',
  'markerwidth',
  'markerheight',
  'orient',
  'gradientunits',
  'offset',
  'stop-color',
  'vector-effect',
  'paint-order',
])

const DANGEROUS_TEXT =
  /&lt;\/?\s*(script|iframe|object|embed|img|svg|use|foreignobject)\b|javascript:|on\w+\s*=/i

/**
 * The sanitizer is an ALLOWLIST pass, not a blocklist: any tag not in
 * {@link ALLOWED_TAGS} is dropped with its subtree, any attribute not in
 * {@link ALLOWED_ATTRS} (which excludes href/xlink/src/style and every
 * `on*` handler) is stripped, and text runs that decode to markup or
 * event syntax are removed. When nothing is removed the output is
 * byte-identical to the input, so clean renders never shift.
 */
export function sanitizeDiagramSvg(svg: string): SanitizeResult {
  const trimmed = svg.trim()
  if (!trimmed.toLowerCase().startsWith('<svg')) return { ok: false, reason: 'not-svg' }
  const removed: string[] = []
  let out = ''
  let i = 0
  let skipDepth = 0
  let skipTag: string | null = null
  while (i < trimmed.length) {
    const lt = trimmed.indexOf('<', i)
    if (lt < 0) {
      out += filterText(trimmed.slice(i), removed)
      break
    }
    out += filterText(trimmed.slice(i, lt), removed)
    const tagEnd = findTagEnd(trimmed, lt)
    if (tagEnd < 0) {
      out += trimmed.slice(lt)
      break
    }
    const rawTag = trimmed.slice(lt, tagEnd + 1)
    const parsed = parseTag(rawTag)
    if (parsed === null) {
      i = tagEnd + 1
      continue
    }
    if (skipDepth > 0) {
      if (!parsed.selfClosing && parsed.name === skipTag && !parsed.closing) skipDepth++
      if (parsed.closing && parsed.name === skipTag) {
        skipDepth--
        if (skipDepth === 0) skipTag = null
      }
      i = tagEnd + 1
      continue
    }
    if (!ALLOWED_TAGS.has(parsed.name)) {
      removed.push(parsed.name)
      if (!parsed.selfClosing && !parsed.closing) {
        skipDepth = 1
        skipTag = parsed.name
      }
      i = tagEnd + 1
      continue
    }
    const keptAttrs = parsed.attrs.filter((a) => {
      if (a.ok) return true
      removed.push(a.name)
      return false
    })
    out += rebuildTag(rawTag, parsed, keptAttrs)
    i = tagEnd + 1
  }
  if (removed.length === 0) return { ok: true, svg: trimmed, removed }
  return { ok: true, svg: out, removed }
}

function filterText(text: string, removed: string[]): string {
  if (!DANGEROUS_TEXT.test(text)) return text
  removed.push('encoded-markup')
  return text.replace(new RegExp(DANGEROUS_TEXT.source, 'gi'), '')
}

/** Finds the `>` closing a tag, honoring quoted attribute values. */
function findTagEnd(text: string, from: number): number {
  let inQuote: string | null = null
  for (let i = from + 1; i < text.length; i++) {
    const ch = text[i]
    if (inQuote !== null) {
      if (ch === inQuote) inQuote = null
      continue
    }
    if (ch === '"' || ch === "'") inQuote = ch
    else if (ch === '>') return i
  }
  return -1
}

interface ParsedTag {
  name: string
  closing: boolean
  selfClosing: boolean
  attrs: Array<{ name: string; ok: boolean }>
}

function parseTag(raw: string): ParsedTag | null {
  const body = raw.slice(1, raw.endsWith('/>') ? -2 : -1)
  let rest = body
  let closing = false
  if (rest.startsWith('/')) {
    closing = true
    rest = rest.slice(1)
  }
  const nameMatch = /^[a-zA-Z][a-zA-Z0-9:_-]*/.exec(rest)
  if (nameMatch === null) return null
  const name = nameMatch[0].toLowerCase()
  const attrText = rest.slice(nameMatch[0].length)
  const attrs: Array<{ name: string; ok: boolean }> = []
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s">]+))?/g
  let m = attrRe.exec(attrText)
  while (m !== null) {
    const attr = m[1].toLowerCase()
    attrs.push({ name: attr, ok: ALLOWED_ATTRS.has(attr) && !attr.startsWith('on') })
    m = attrRe.exec(attrText)
  }
  return { name, closing, selfClosing: raw.endsWith('/>'), attrs }
}

function rebuildTag(
  raw: string,
  parsed: ParsedTag,
  keptAttrs: Array<{ name: string; ok: boolean }>
): string {
  if (parsed.closing) return raw
  if (keptAttrs.length === parsed.attrs.length) return raw
  // strip disallowed attributes, keep everything else verbatim
  let out = `<${parsed.name}`
  const body = raw.slice(1, raw.endsWith('/>') ? -2 : -1)
  const attrText = body.replace(/^[a-zA-Z][a-zA-Z0-9:_-]*/, '')
  const attrRe = /([a-zA-Z_:][-a-zA-Z0-9_:.]*)\s*(?:=\s*("[^"]*"|'[^']*'|[^\s">]+))?/g
  let m = attrRe.exec(attrText)
  while (m !== null) {
    const attr = m[1].toLowerCase()
    if (ALLOWED_ATTRS.has(attr) && !attr.startsWith('on')) out += ` ${m[0].trimEnd()}`
    m = attrRe.exec(attrText)
  }
  out += raw.endsWith('/>') ? '/>' : '>'
  return out
}

// ---------------------------------------------------------------------------
// Engine seam — "Local renderers (Mermaid, Graphviz WASM; PlantUML via
// companion/WASM) lazily loaded."
// ---------------------------------------------------------------------------

export interface DiagramEngine {
  id: string
  languages: readonly DiagramLanguage[]
  render(source: string): { ok: true; svg: string } | { ok: false; reason: string }
}

/** PlantUML's renderer rides the companion/WASM tier (M135 scope); without it the block degrades honestly. */
export const PLANUML_DEGRADE_REASON = 'engine-unavailable-companion-wasm'

function subsetEngine(id: string, language: 'mermaid' | 'graphviz'): DiagramEngine {
  return {
    id,
    languages: [language],
    render(source) {
      const parsed = parseDiagramSource(language, source)
      if (!parsed.ok) return { ok: false, reason: parsed.reason }
      const layout = layoutDiagram(parsed.graph)
      return { ok: true, svg: renderDiagramSvg(parsed.graph, layout) }
    },
  }
}

export const MERMAID_SUBSET_ENGINE: DiagramEngine = subsetEngine('mermaid-subset', 'mermaid')
export const DOT_SUBSET_ENGINE: DiagramEngine = subsetEngine('dot-subset', 'graphviz')
export const BUNDLED_DIAGRAM_ENGINES: readonly DiagramEngine[] = [
  MERMAID_SUBSET_ENGINE,
  DOT_SUBSET_ENGINE,
]

export type DiagramRenderResult =
  | {
      ok: true
      svg: string
      engineId: string
      language: DiagramLanguage
      sanitizedRemoved: string[]
    }
  | { ok: false; reason: string; language: DiagramLanguage }

/**
 * The full pipeline: engine resolution → engine render → sanitizer. Every
 * caller (the panel, tests, examples, future companion routing) goes
 * through here so no engine output ever reaches the DOM unsanitized.
 */
export function renderDiagram(
  language: DiagramLanguage,
  source: string,
  engines: readonly DiagramEngine[] = BUNDLED_DIAGRAM_ENGINES
): DiagramRenderResult {
  const engine = engines.find((e) => e.languages.includes(language))
  if (engine === undefined) {
    return {
      ok: false,
      reason: language === 'plantuml' ? PLANUML_DEGRADE_REASON : 'no-engine',
      language,
    }
  }
  const rendered = engine.render(source)
  if (!rendered.ok) return { ok: false, reason: rendered.reason, language }
  const sanitized = sanitizeDiagramSvg(rendered.svg)
  if (!sanitized.ok) return { ok: false, reason: sanitized.reason, language }
  return {
    ok: true,
    svg: sanitized.svg,
    engineId: engine.id,
    language,
    sanitizedRemoved: sanitized.removed,
  }
}

// ---------------------------------------------------------------------------
// Pan/zoom + export plans (the panel's interaction tables)
// ---------------------------------------------------------------------------

export interface DiagramViewState {
  scale: number
  tx: number
  ty: number
}

export const DIAGRAM_MIN_SCALE = 0.25
export const DIAGRAM_MAX_SCALE = 4

export type DiagramGesture =
  | { kind: 'wheel'; deltaY: number }
  | { kind: 'zoom'; factor: number }
  | { kind: 'drag'; dx: number; dy: number }
  | { kind: 'reset' }

/** Pan/zoom decision table: wheel/zoom clamp to [MIN, MAX], drag always moves, reset is identity. */
export function planPanZoom(current: DiagramViewState, gesture: DiagramGesture): DiagramViewState {
  switch (gesture.kind) {
    case 'wheel': {
      const next = current.scale * Math.exp(-gesture.deltaY * 0.0015)
      return { ...current, scale: clampScale(next) }
    }
    case 'zoom':
      return { ...current, scale: clampScale(current.scale * gesture.factor) }
    case 'drag':
      return { ...current, tx: current.tx + gesture.dx, ty: current.ty + gesture.dy }
    case 'reset':
      return { scale: 1, tx: 0, ty: 0 }
  }
}

function clampScale(scale: number): number {
  return Math.min(DIAGRAM_MAX_SCALE, Math.max(DIAGRAM_MIN_SCALE, scale))
}

export type DiagramExportFormat = 'svg' | 'png'

export type DiagramExportPlan =
  | { ok: true; action: 'download-svg' | 'rasterize-png'; mime: string; filename: string }
  | { ok: false; reason: string }

const DIAGRAM_EXPORT_MAX_BYTES = 5 * 1024 * 1024

/** Export plan: SVG downloads directly, PNG needs a canvas; oversized payloads refuse. */
export function planDiagramExport(
  format: DiagramExportFormat,
  input: { svgBytes: number; canvasAvailable: boolean; filenameBase?: string }
): DiagramExportPlan {
  if (input.svgBytes > DIAGRAM_EXPORT_MAX_BYTES) return { ok: false, reason: 'too-large' }
  const base = slugifyFilename(input.filenameBase ?? 'diagram')
  if (format === 'svg') {
    return { ok: true, action: 'download-svg', mime: 'image/svg+xml', filename: `${base}.svg` }
  }
  if (!input.canvasAvailable) return { ok: false, reason: 'no-canvas' }
  return { ok: true, action: 'rasterize-png', mime: 'image/png', filename: `${base}.png` }
}

function slugifyFilename(base: string): string {
  const slug = base
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 40)
  return slug === '' ? 'diagram' : slug
}

// ---------------------------------------------------------------------------
// Eval corpus — the ≥ 95% render gate lives here so tests, the bench and
// the future conformance suite share one table (the M130 corpus precedent).
// ---------------------------------------------------------------------------

export interface DiagramCorpusEntry {
  name: string
  language: DiagramLanguage
  /** The fence tag the M49 block would carry (null = content-detected). */
  fenceTag: string | null
  source: string
  /** Whether the bundled tier is EXPECTED to render it (plantuml: no). */
  renders: boolean
}

export const DIAGRAM_CORPUS: readonly DiagramCorpusEntry[] = [
  {
    name: 'mermaid flowchart shapes chain',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TD\nA[Start] --> B{Ok?}\nB -->|yes| C[Deploy]\nB -->|no| D[Fix]',
    renders: true,
  },
  {
    name: 'mermaid flowchart LR round',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\nA(Plan) --> B(Build) --> C(Test) --> D(Ship)',
    renders: true,
  },
  {
    name: 'mermaid stadium and circle',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TB\nA([Queue]) --> B((Worker)) --> C([Done])',
    renders: true,
  },
  {
    name: 'mermaid dotted and thick',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\nA -.-> B\nB ==> C\nC --- D',
    renders: true,
  },
  {
    name: 'mermaid labeled pipes',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TD\nA -->|retry| B\nB -->|success| C',
    renders: true,
  },
  {
    name: 'mermaid inline edge labels',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\nA -- build --> B -- test --> C',
    renders: true,
  },
  {
    name: 'mermaid quoted labels',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TD\nA["Build, test (v2)"] --> B["Deploy: prod"]',
    renders: true,
  },
  {
    name: 'mermaid graph keyword',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'graph LR\nA --> B --> C',
    renders: true,
  },
  {
    name: 'mermaid subgraph members',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TB\nsubgraph svc\nA --> B\nend\nB --> C',
    renders: true,
  },
  {
    name: 'mermaid comments and classDef',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\n%% setup\nA --> B;\nclassDef hot fill:#f00;\nclass A hot',
    renders: true,
  },
  {
    name: 'mermaid cycle',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TD\nA --> B\nB --> C\nC --> A',
    renders: true,
  },
  {
    name: 'mermaid diamond decision tree',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart TB\nS{Ready?} -->|yes| G[Go]\nS -->|no| W[Wait]\nW --> S',
    renders: true,
  },
  {
    name: 'mermaid bare ids',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\nalpha --> beta\ngamma --> delta',
    renders: true,
  },
  {
    name: 'mermaid long chain',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart LR\nA --> B --> C --> D --> E --> F --> G',
    renders: true,
  },
  {
    name: 'mermaid content-detected (no tag)',
    language: 'mermaid',
    fenceTag: null,
    source: 'flowchart LR\nX --> Y',
    renders: true,
  },
  {
    name: 'mermaid BT direction',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'flowchart BT\nA --> B\nB --> C',
    renders: true,
  },
  {
    name: 'dot digraph labeled',
    language: 'graphviz',
    fenceTag: 'dot',
    source:
      'digraph G {\n  rankdir=LR;\n  a [label="Parse"];\n  b [label="Validate"];\n  a -> b [label="ok"];\n}',
    renders: true,
  },
  {
    name: 'dot digraph shapes',
    language: 'graphviz',
    fenceTag: 'graphviz',
    source:
      'digraph D {\n  a [shape=box];\n  b [shape=diamond];\n  c [shape=ellipse];\n  a -> b -> c;\n}',
    renders: true,
  },
  {
    name: 'dot undirected graph',
    language: 'graphviz',
    fenceTag: 'dot',
    source: 'graph G {\n  a -- b\n  b -- c\n}',
    renders: true,
  },
  {
    name: 'dot quoted ids and comments',
    language: 'graphviz',
    fenceTag: 'gv',
    source: '// topology\ndigraph {\n  "edge node" -> core;\n  core -> "db primary";\n}',
    renders: true,
  },
  {
    name: 'dot TB with node defaults',
    language: 'graphviz',
    fenceTag: 'dot',
    source:
      'digraph pipeline {\n  rankdir=TB;\n  src -> compile;\n  compile -> link;\n  link -> test;\n}',
    renders: true,
  },
  {
    name: 'dot hash comment chain',
    language: 'graphviz',
    fenceTag: 'dot',
    source: 'digraph {\n  a -> b # first hop\n  b -> c\n}',
    renders: true,
  },
  {
    name: 'plantuml sequence (companion/WASM tier)',
    language: 'plantuml',
    fenceTag: 'plantuml',
    source: '@startuml\nAlice -> Bob: hello\nBob --> Alice: hi\n@enduml',
    renders: false,
  },
  {
    name: 'plantuml component (companion/WASM tier)',
    language: 'plantuml',
    fenceTag: 'puml',
    source: '@startuml\n[Client] -> [Server]\n@enduml',
    renders: false,
  },
  {
    name: 'mermaid sequence (documented unsupported kind)',
    language: 'mermaid',
    fenceTag: 'mermaid',
    source: 'sequenceDiagram\nAlice->>Bob: hi\nBob-->>Alice: ok',
    renders: false,
  },
]
