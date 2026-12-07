/**
 * M44 (milestones/M44.md) — the tree-sitter outline extractor for the
 * bridge (the companion stand-in): "Bundle tree-sitter WASM + grammars for
 * the top 15 languages lazily" and "Queries per language extracting
 * declarations with docs and visibility".
 *
 * Design (ADR 0026):
 *  - `web-tree-sitter` (MIT) parses; `tree-sitter-wasms` (Unlicense) ships
 *    the 16 prebuilt grammar WASMs (TS+TSX counted as one language family,
 *    so 15 languages). Both load from the installed package at runtime —
 *    no grammar binaries are committed to the repo and nothing is fetched
 *    from the network (the M44 risk mitigation: per-language load from the
 *    shipped package, never remote).
 *  - Grammar loads are LAZY (nothing loads until `ensureLanguages` names a
 *    language) and CACHED per language (one `Language.load` per grammar,
 *    reused across every file). Unavailable grammars degrade to the core
 *    regex fallback extractor (tested, never thrown — the ROADMAP §9
 *    reliability bar: "Every dependency failure has tested degradation").
 *  - Dedicated tree-sitter queries extract declarations with docs and
 *    visibility for the flagship languages (TypeScript, TSX, JavaScript,
 *    Python, Rust, Go, Java, C, C++, C#); the remaining bundled grammars
 *    (Ruby, PHP, Kotlin, Swift, Lua, Bash) ride a generic declarative
 *    cursor walk; every other language rides the core regex fallback.
 *
 * The extractor is sync by contract (the core engine is a pure sync
 * planner); grammar loading happens at the `ensureLanguages` seam, which
 * the `/v1/repo/map` route awaits for exactly the languages present in
 * the workspace candidates.
 */
import { createRequire } from 'node:module'
import fs from 'node:fs'
import path from 'node:path'
import {
  RegexOutlineExtractor,
  cleanSignatureLine,
  languageIdFromPath,
  type ExtractedOutline,
  type OutlineExtractor,
  type OutlineSymbol,
} from '@vexel/core'

// Structural types for the narrow web-tree-sitter surface this loader
// uses. The package ships `export = Parser` (class + namespace merge)
// types that do not dot-access cleanly from `import()` type positions —
// these interfaces keep every call site fully typed (no `any`) with one
// cast point at the dynamic import.
interface TreeSitterPoint {
  readonly row: number
  readonly column: number
}
interface TreeSitterNode {
  readonly id: number
  readonly type: string
  readonly text: string
  readonly namedChildCount: number
  readonly namedChildren: readonly TreeSitterNode[]
  readonly parent: TreeSitterNode | null
  readonly previousNamedSibling: TreeSitterNode | null
  readonly startPosition: TreeSitterPoint
  readonly tree: TreeSitterTree
  /** web-tree-sitter: true when this node or a descendant is an ERROR/missing node. */
  readonly hasError: boolean
  /** web-tree-sitter: true when the parser inserted this node to recover. */
  isMissing(): boolean
  childForFieldName(fieldName: string): TreeSitterNode | null
}
interface TreeSitterCapture {
  readonly name: string
  readonly node: TreeSitterNode
}
interface TreeSitterQuery {
  captures(node: TreeSitterNode): readonly TreeSitterCapture[]
}
interface TreeSitterTree {
  readonly rootNode: TreeSitterNode
  getLanguage(): TreeSitterLanguage
  delete(): void
}
interface TreeSitterParserInstance {
  parse(input: string): TreeSitterTree
  setLanguage(language: TreeSitterLanguage | null): void
}
interface TreeSitterLanguage {
  query(source: string): TreeSitterQuery
}
interface TreeSitterRuntime {
  init(moduleOptions?: {
    locateFile?: (scriptName: string, scriptDirectory: string) => string
  }): Promise<void>
  Language: { load(input: string): Promise<TreeSitterLanguage> }
  new (): TreeSitterParserInstance
}

/**
 * The bundled grammar set: 16 prebuilt WASMs covering 15 languages
 * (TypeScript and TSX share the family). Ids match the wasm basenames of
 * `tree-sitter-wasms` (`tree-sitter-<id>.wasm`). The set is the
 * ABI-14-compatible, parse-verified subset of the package under the
 * pinned `web-tree-sitter@0.24.7` runtime — `dart` (ABI 15) and `elm`
 * (ABI 12) refuse the runtime and are excluded (the loader degrades any
 * such grammar to the regex fallback, tested).
 */
export const REPO_MAP_LANGUAGES: ReadonlySet<string> = new Set([
  'typescript',
  'tsx',
  'javascript',
  'python',
  'rust',
  'go',
  'java',
  'c',
  'cpp',
  'c_sharp',
  'ruby',
  'php',
  'kotlin',
  'swift',
  'scala',
  'bash',
])

/** Dedicated per-language declaration queries (captures: @decl, @name). */
const QUERIES: Readonly<Record<string, string>> = {
  typescript: [
    '(function_declaration name: (identifier) @name) @decl',
    '(method_definition name: (property_identifier) @name) @decl',
    '(class_declaration name: (type_identifier) @name) @decl',
    '(abstract_class_declaration name: (type_identifier) @name) @decl',
    '(interface_declaration name: (type_identifier) @name) @decl',
    '(type_alias_declaration name: (type_identifier) @name) @decl',
    '(enum_declaration name: (identifier) @name) @decl',
    '(export_statement declaration: (variable_declaration (variable_declarator name: (identifier) @name))) @decl',
    '(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name))) @decl',
  ].join('\n'),
  tsx: [
    '(function_declaration name: (identifier) @name) @decl',
    '(method_definition name: (property_identifier) @name) @decl',
    '(class_declaration name: (type_identifier) @name) @decl',
    '(interface_declaration name: (type_identifier) @name) @decl',
    '(type_alias_declaration name: (type_identifier) @name) @decl',
    '(enum_declaration name: (identifier) @name) @decl',
    '(export_statement declaration: (variable_declaration (variable_declarator name: (identifier) @name))) @decl',
    '(export_statement declaration: (lexical_declaration (variable_declarator name: (identifier) @name))) @decl',
  ].join('\n'),
  javascript: [
    '(function_declaration name: (identifier) @name) @decl',
    '(method_definition name: (property_identifier) @name) @decl',
    '(class_declaration name: (identifier) @name) @decl',
    '(export_statement declaration: (variable_declaration (variable_declarator name: (identifier) @name))) @decl',
    '(lexical_declaration (variable_declarator name: (identifier) @name value: [(arrow_function) (function_expression)])) @decl',
  ].join('\n'),
  python: [
    '(function_definition name: (identifier) @name) @decl',
    '(class_definition name: (identifier) @name) @decl',
  ].join('\n'),
  rust: [
    '(function_item name: (identifier) @name) @decl',
    '(struct_item name: (type_identifier) @name) @decl',
    '(enum_item name: (type_identifier) @name) @decl',
    '(trait_item name: (type_identifier) @name) @decl',
    '(type_item name: (type_identifier) @name) @decl',
    '(impl_item type: (type_identifier) @name) @decl',
    '(const_item name: (identifier) @name) @decl',
  ].join('\n'),
  go: [
    '(function_declaration name: (identifier) @name) @decl',
    '(method_declaration name: (field_identifier) @name) @decl',
    '(type_declaration (type_spec name: (type_identifier) @name type: (struct_type)) @decl)',
    '(type_declaration (type_spec name: (type_identifier) @name type: (interface_type)) @decl)',
  ].join('\n'),
  java: [
    '(method_declaration name: (identifier) @name) @decl',
    '(constructor_declaration name: (identifier) @name) @decl',
    '(class_declaration name: (identifier) @name) @decl',
    '(interface_declaration name: (identifier) @name) @decl',
    '(enum_declaration name: (identifier) @name) @decl',
  ].join('\n'),
  c: [
    '(function_definition declarator: (function_declarator declarator: (identifier) @name)) @decl',
    '(struct_specifier name: (type_identifier) @name) @decl',
    '(enum_specifier name: (type_identifier) @name) @decl',
  ].join('\n'),
  cpp: [
    '(function_definition declarator: (function_declarator declarator: (identifier) @name)) @decl',
    '(function_definition declarator: (function_declarator declarator: (field_identifier) @name)) @decl',
    '(class_specifier name: (type_identifier) @name) @decl',
    '(struct_specifier name: (type_identifier) @name) @decl',
  ].join('\n'),
  c_sharp: [
    '(method_declaration name: (identifier) @name) @decl',
    '(class_declaration name: (identifier) @name) @decl',
    '(interface_declaration name: (identifier) @name) @decl',
    '(struct_declaration name: (identifier) @name) @decl',
    '(enum_declaration name: (identifier) @name) @decl',
  ].join('\n'),
}

/** Node-type → outline kind for the generic cursor walk. */
const GENERIC_KINDS: Readonly<Record<string, OutlineSymbol['kind']>> = {
  function_definition: 'function',
  function_declaration: 'function',
  function_definition_statement: 'function',
  method_declaration: 'method',
  method_definition: 'method',
  singleton_method: 'function',
  method: 'method',
  class_declaration: 'class',
  class_definition: 'class',
  class: 'class',
  object_declaration: 'class',
  struct_declaration: 'struct',
  struct_definition: 'struct',
  interface_declaration: 'interface',
  protocol_declaration: 'interface',
  trait_declaration: 'trait',
  enum_declaration: 'enum',
  extension_declaration: 'impl',
  module_declaration: 'module',
  module: 'module',
}

/** Node-type → outline kind for the query languages. */
const QUERY_KINDS: Readonly<Record<string, OutlineSymbol['kind']>> = {
  function_declaration: 'function',
  method_declaration: 'method',
  method_definition: 'method',
  constructor_declaration: 'method',
  function_definition: 'function',
  function_item: 'function',
  class_declaration: 'class',
  abstract_class_declaration: 'class',
  class_definition: 'class',
  class_specifier: 'class',
  struct_item: 'struct',
  struct_declaration: 'struct',
  struct_specifier: 'struct',
  interface_declaration: 'interface',
  enum_declaration: 'enum',
  enum_item: 'enum',
  enum_specifier: 'enum',
  trait_item: 'trait',
  type_alias_declaration: 'type',
  type_item: 'type',
  impl_item: 'impl',
  const_item: 'const',
  variable_declaration: 'const',
  lexical_declaration: 'const',
}

/** Leaf node types the reference collection reads identifiers from. */
const IDENTIFIER_NODE_TYPES: ReadonlySet<string> = new Set([
  'identifier',
  'field_identifier',
  'type_identifier',
  'property_identifier',
  'shorthand_property_identifier',
  'simple_identifier', // kotlin (no `name` field on its declarations)
])

export interface TreeSitterExtractorOptions {
  /**
   * Directory the grammar WASMs load from; defaults to the installed
   * `tree-sitter-wasms` package (tests inject a bogus dir to pin the
   * degradation path).
   */
  grammarDir?: string
}

/** A recorded grammar-load failure (the tested-degradation surface). */
export interface GrammarFailure {
  lang: string
  message: string
}

export class TreeSitterOutlineExtractor implements OutlineExtractor {
  readonly name = 'tree-sitter'
  readonly languages = REPO_MAP_LANGUAGES

  private readonly grammarDir: string
  private readonly languagesLoaded = new Map<string, TreeSitterLanguage>()
  private readonly languagesFailed = new Map<string, string>()
  private readonly queries = new Map<string, TreeSitterQuery>()
  private readonly parsers = new Map<string, TreeSitterParserInstance>()
  private readonly fallback = new RegexOutlineExtractor()
  private runtime: TreeSitterRuntime | null = null
  private initialized: Promise<void> | null = null

  private constructor(options?: TreeSitterExtractorOptions) {
    const requireRef = createRequire(import.meta.url)
    this.grammarDir =
      options?.grammarDir ??
      path.dirname(requireRef.resolve('tree-sitter-wasms/out/tree-sitter-python.wasm'))
  }

  /** Create the extractor; the wasm runtime initializes on first use (lazy). */
  static create(options?: TreeSitterExtractorOptions): TreeSitterOutlineExtractor {
    return new TreeSitterOutlineExtractor(options)
  }

  /**
   * Load the named languages' grammars (lazy + cached): the first call for
   * a language performs the one `Language.load`, later calls are no-ops.
   * Failures are recorded and the language degrades to the regex fallback.
   * Returns the subset of `wanted` that ended up loaded.
   */
  async ensureLanguages(wanted: Iterable<string>): Promise<readonly string[]> {
    await this.ensureInit()
    const loaded: string[] = []
    for (const lang of wanted) {
      if (!REPO_MAP_LANGUAGES.has(lang)) continue
      const existing = this.languagesLoaded.get(lang)
      if (existing !== undefined) {
        loaded.push(lang)
        continue
      }
      if (this.languagesFailed.has(lang)) continue
      try {
        const wasmPath = path.join(this.grammarDir, 'tree-sitter-' + lang + '.wasm')
        if (!fs.existsSync(wasmPath)) {
          throw new Error('grammar wasm not found: ' + wasmPath)
        }
        const runtime = this.runtime
        if (runtime === null) throw new Error('tree-sitter runtime not initialized')
        const language = await runtime.Language.load(wasmPath)
        this.languagesLoaded.set(lang, language)
        loaded.push(lang)
      } catch (err: unknown) {
        this.languagesFailed.set(lang, err instanceof Error ? err.message : String(err))
      }
    }
    return loaded
  }

  /** Grammar languages loaded so far — empty until `ensureLanguages` (lazy). */
  loadedLanguages(): readonly string[] {
    return [...this.languagesLoaded.keys()]
  }

  /** Recorded load failures — the tested-degradation surface. */
  failures(): readonly GrammarFailure[] {
    return [...this.languagesFailed.entries()].map(([lang, message]) => ({ lang, message }))
  }

  /** Which extractor a path takes today (`tree-sitter` or the fallback). */
  extractorFor(relPath: string): 'tree-sitter' | 'regex' {
    const lang = languageIdFromPath(relPath)
    return lang !== null && this.languagesLoaded.has(lang) ? 'tree-sitter' : 'regex'
  }

  extract(relPath: string, content: string): ExtractedOutline {
    const lang = languageIdFromPath(relPath)
    const language = lang !== null ? this.languagesLoaded.get(lang) : undefined
    if (lang === null || language === undefined) {
      return this.fallback.extract(relPath, content)
    }
    const parser = this.parserFor(lang, language)
    const tree = parser.parse(content)
    try {
      const source = QUERIES[lang]
      const symbols =
        source !== undefined
          ? this.symbolsFromQuery(language, tree, source)
          : this.symbolsFromWalk(tree)
      return { symbols, references: collectNodeReferences(tree, symbols) }
    } finally {
      tree.delete()
    }
  }

  /**
   * M51 (milestones/M51.md) — "Validity oracle: parse success …": run a
   * real tree-sitter parse over `code` and report the syntax errors with
   * positions. Returns null when the language has no bundled grammar (the
   * route answers `abstained` and the caller falls back to the heuristic
   * oracle — a dialect the bridge must not judge). The grammar loads
   * lazily through the same cache the outline extractor uses; parse
   * failures (grammar/runtime) also abstain, never throw.
   */
  async parseForErrors(
    lang: string,
    code: string
  ): Promise<{
    parseOk: boolean
    errors: Array<{ line?: number; column?: number; message: string }>
  } | null> {
    try {
      const loaded = await this.ensureLanguages([lang])
      const language = this.languagesLoaded.get(lang)
      if (!loaded.includes(lang) || language === undefined) return null
      const parser = this.parserFor(lang, language)
      const tree = parser.parse(code)
      try {
        const errors: Array<{ line?: number; column?: number; message: string }> = []
        const maxErrors = 20
        // Bounded stack walk: ERROR nodes + parser-inserted missing nodes,
        // positions 1-based (line/column) to match the formatter diagnostics.
        const stack: TreeSitterNode[] = [tree.rootNode]
        let visited = 0
        while (stack.length > 0 && errors.length < maxErrors && visited < 200_000) {
          const node = stack.pop()
          if (node === undefined) break
          visited += 1
          if (node.type === 'ERROR' || node.isMissing()) {
            errors.push({
              line: node.startPosition.row + 1,
              column: node.startPosition.column + 1,
              message: node.isMissing() ? 'missing ' + node.type : 'syntax error at ' + node.type,
            })
          }
          for (let i = node.namedChildren.length - 1; i >= 0; i--) {
            const child = node.namedChildren[i]
            if (child.hasError) stack.push(child)
          }
        }
        return { parseOk: !tree.rootNode.hasError, errors }
      } finally {
        tree.delete()
      }
    } catch {
      return null
    }
  }

  private async ensureInit(): Promise<void> {
    this.initialized ??= (async () => {
      const requireRef = createRequire(import.meta.url)
      const runtimeWasm = requireRef.resolve('web-tree-sitter/tree-sitter.wasm')
      // Dynamic import keeps the wasm runtime lazy; both the Node ESM
      // namespace shape ({ default }) and the direct CJS export work.
      const imported = (await import('web-tree-sitter')) as unknown as {
        default?: TreeSitterRuntime
      } & TreeSitterRuntime
      const runtime: TreeSitterRuntime = imported.default ?? (imported as TreeSitterRuntime)
      await runtime.init({ locateFile: () => runtimeWasm })
      this.runtime = runtime
    })()
    await this.initialized
  }

  private parserFor(lang: string, language: TreeSitterLanguage): TreeSitterParserInstance {
    let parser = this.parsers.get(lang)
    if (parser === undefined) {
      const runtime = this.runtime
      if (runtime === null) throw new Error('tree-sitter runtime not initialized')
      parser = new runtime()
      parser.setLanguage(language)
      this.parsers.set(lang, parser)
    }
    return parser
  }

  private symbolsFromQuery(
    language: TreeSitterLanguage,
    tree: TreeSitterTree,
    source: string
  ): OutlineSymbol[] {
    // Queries compile once per language (cached alongside the grammars).
    let query = this.queries.get(source)
    if (query === undefined) {
      query = language.query(source)
      this.queries.set(source, query)
    }
    // web-tree-sitter hands out a fresh wrapper object per node access —
    // match nodes by their stable `id`, never by wrapper identity.
    const declIds = new Set<number>()
    const captures = query.captures(tree.rootNode)
    for (const capture of captures) {
      if (capture.name === 'decl') declIds.add(capture.node.id)
    }
    const symbols: OutlineSymbol[] = []
    for (const capture of captures) {
      if (capture.name !== 'name') continue
      // The @name node may sit a few levels under the @decl node (e.g.
      // identifier → variable_declarator → variable_declaration →
      // export_statement), so walk up to the nearest declaration.
      let node: TreeSitterNode | null = capture.node.parent
      while (node !== null && !declIds.has(node.id)) node = node.parent
      if (node === null) continue
      const symbol = this.symbolFromNode(node, capture.node.text)
      if (symbol) symbols.push(symbol)
    }
    symbols.sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : 1))
    return symbols
  }

  private symbolsFromWalk(tree: TreeSitterTree): OutlineSymbol[] {
    const symbols: OutlineSymbol[] = []
    const visit = (node: TreeSitterNode): void => {
      const kind = GENERIC_KINDS[node.type]
      if (kind !== undefined) {
        // Grammars without a `name` field (kotlin) fall back to their
        // first identifier-ish child.
        const nameNode =
          node.childForFieldName('name') ??
          node.namedChildren.find((child) => IDENTIFIER_NODE_TYPES.has(child.type)) ??
          null
        if (nameNode !== null) {
          const symbol = this.symbolFromNode(node, nameNode.text)
          if (symbol) symbols.push(symbol)
        }
      }
      for (const child of node.namedChildren) visit(child)
    }
    visit(tree.rootNode)
    symbols.sort((a, b) => a.line - b.line || (a.name < b.name ? -1 : 1))
    return symbols
  }

  private symbolFromNode(decl: TreeSitterNode, name: string): OutlineSymbol | null {
    const lang = this.langOfNode(decl)
    if (lang === null) return null
    const firstLine = decl.text.split('\n')[0] ?? decl.text
    return {
      name,
      kind: kindOfNode(decl),
      line: decl.startPosition.row + 1,
      visibility: this.visibilityFor(lang, decl, name),
      doc: docOfNode(decl),
      signature: cleanSignatureLine(firstLine),
    }
  }

  /** Reverse-map a declaration node to its grammar language id. */
  private langOfNode(decl: TreeSitterNode): string | null {
    for (const [lang, language] of this.languagesLoaded) {
      if (language === decl.tree.getLanguage()) return lang
    }
    return null
  }

  private visibilityFor(
    lang: string,
    decl: TreeSitterNode,
    name: string
  ): OutlineSymbol['visibility'] {
    // Only the DECLARATION line may carry visibility keywords — body text
    // (a `private` field inside a class, say) must not leak in.
    const head = (decl.text.split('\n')[0] ?? decl.text).slice(0, 64)
    const exported = decl.type === 'export_statement' || decl.parent?.type === 'export_statement'
    switch (lang) {
      case 'typescript':
      case 'tsx':
      case 'javascript':
        if (/\bprivate\b|#/.test(head)) return 'private'
        if (/\bprotected\b/.test(head)) return 'protected'
        if (decl.type === 'method_definition') return 'public'
        return exported ? 'public' : 'package'
      case 'python':
        return name.startsWith('_') ? 'private' : 'public'
      case 'rust':
        return /^\s*pub\b/.test(head) ? 'public' : 'package'
      case 'go':
        return /^[A-Z]/.test(name) ? 'public' : 'package'
      case 'java':
      case 'c_sharp':
        if (/\bprivate\b/.test(head)) return 'private'
        if (/\bprotected\b/.test(head)) return 'protected'
        if (/\bpublic\b/.test(head)) return 'public'
        return 'package'
      case 'c':
      case 'cpp':
        return /^static\s/.test(head) ? 'package' : 'public'
      default:
        return name.startsWith('_') ? 'private' : 'public'
    }
  }
}

// -- per-grammar mapping helpers -----------------------------------------------

function kindOfNode(decl: TreeSitterNode): OutlineSymbol['kind'] {
  const type = decl.type
  if (type === 'type_spec') {
    const inner = decl.namedChildren[1]?.type ?? decl.namedChildren[0]?.type
    return inner === 'struct_type' ? 'struct' : 'interface'
  }
  if (type === 'export_statement') {
    // `export const X = …` — the kind lives on the wrapped declaration.
    const inner = decl.childForFieldName('declaration') ?? decl.namedChildren[0]
    const mapped =
      inner === null ? undefined : (QUERY_KINDS[inner.type] ?? GENERIC_KINDS[inner.type])
    return mapped ?? 'const'
  }
  if (type === 'function_definition' || type === 'function_item') {
    // Python methods nest under a class_definition body block.
    let parent: TreeSitterNode | null = decl.parent
    while (parent !== null) {
      if (parent.type === 'class_definition') return 'method'
      parent = parent.parent
    }
  }
  const mapped = QUERY_KINDS[type] ?? GENERIC_KINDS[type]
  return mapped ?? 'function'
}

function docOfNode(decl: TreeSitterNode): string | undefined {
  let previous = decl.previousNamedSibling
  // `export function` wraps the decl in an export_statement — the doc
  // comment sits above the wrapper, not above the declaration itself.
  if (previous === null && decl.parent?.type === 'export_statement') {
    previous = decl.parent.previousNamedSibling
  }
  if (
    previous !== null &&
    (previous.type === 'comment' ||
      previous.type === 'line_comment' ||
      previous.type === 'block_comment')
  ) {
    const text = previous.text.replace(/^\s*\/{2,}\s?|^\s*\/\*\*?\s?|\s*\*\/\s*$/g, '')
    return text === '' ? undefined : text.split('\n')[0]
  }
  // Python docstring: first body child of the declaration block.
  if (decl.type === 'function_definition' || decl.type === 'class_definition') {
    const body = decl.childForFieldName('body')
    const first = body?.namedChildren[0]
    if (first?.type === 'string' || first?.type === 'expression_statement') {
      const inner = first.type === 'string' ? first.text : (first.namedChildren[0]?.text ?? '')
      const text = inner.replace(/^"""|^'''|^"/, '').replace(/"""$|'''$|"$/, '')
      return text === '' ? undefined : text.split('\n')[0]
    }
  }
  return undefined
}

function collectNodeReferences(
  tree: TreeSitterTree,
  symbols: readonly OutlineSymbol[]
): readonly string[] {
  // Identifier leaves feed the reference graph (the engine resolves them
  // against other files' declared symbols). Own names are skipped; capped
  // per file for deterministic cost, mirroring the core regex extractor.
  const own = new Set(symbols.map((symbol) => symbol.name))
  const seen = new Set<string>()
  const out: string[] = []
  const visit = (node: TreeSitterNode): void => {
    if (IDENTIFIER_NODE_TYPES.has(node.type) && node.namedChildCount === 0) {
      const id = node.text
      if (id.length >= 3 && !seen.has(id) && !own.has(id)) {
        seen.add(id)
        out.push(id)
        if (out.length >= 512) return
      }
    }
    for (const child of node.namedChildren) visit(child)
  }
  visit(tree.rootNode)
  return out
}

/**
 * Shared lazy singleton for the route layer: the runtime and grammars
 * initialize once per bridge process, never at import time.
 */
let shared: TreeSitterOutlineExtractor | null = null

export function getSharedTreeSitterExtractor(): TreeSitterOutlineExtractor {
  shared ??= TreeSitterOutlineExtractor.create()
  return shared
}
