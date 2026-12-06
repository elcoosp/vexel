/**
 * M22 (milestones/M22.md) — CycloneDX 1.5 SBOM builder for the pnpm workspace.
 *
 * Scope pinned: "CycloneDX SBOM per artifact" — the generator renders one
 * SBOM over the prod dependency graph, reachable from the workspace importers
 * through the resolved lockfile keys, plus every workspace package itself.
 *
 * `parsePnpmLockV9` implements the *restricted* subset of YAML that pnpm
 * lockfileVersion 9 emits (nested block maps, quoted keys/scalars, opaque
 * flow values like `{integrity: …}` / `[arm64]`). Anything outside that
 * subset fails closed with a parse error rather than guessing — a silently
 * under-filled SBOM is worse than a failed build.
 *
 * The document is fully deterministic: fixed metadata timestamp, a uuidv5
 * serialNumber derived from the rendered components (no wall-clock), and
 * byte-wise sorted arrays.
 */

export interface LockSnapshot {
  /** `name@version` (peer suffix stripped) → resolved prod dependency keys. */
  packages: Record<string, { dependencies: string[] }>
  /** Importer path (`.` or `packages/extension`) → direct prod dependency keys. */
  importers: Record<string, { dependencies: string[] }>
}

export interface WorkspaceComponent {
  name: string
  version: string
  path: string
}

export interface SbomComponent {
  bomRef: string
  type: 'application' | 'library'
  name: string
  version: string
  purl: string
  scope?: 'required' | 'optional' | 'excluded'
  licenses?: { license: { id: string } }[]
  properties?: { name: string; value: string }[]
}

export interface CycloneDxDocument {
  bomFormat: 'CycloneDX'
  specVersion: '1.5'
  serialNumber: string
  version: 1
  metadata: {
    timestamp: string
    component: SbomComponent
  }
  components: SbomComponent[]
  dependencies: { ref: string; dependsOn: string[] }[]
}

export interface SbomInput {
  root: { name: string; version: string }
  workspace: readonly WorkspaceComponent[]
  lock: LockSnapshot
  /** License (SPDX id) per resolved lock key; components without one carry no license block. */
  licenses?: Record<string, string | undefined>
  /** Fixed metadata timestamp (ISO 8601). Defaults to the DOS epoch for reproducibility. */
  timestamp?: string
}

// ---------------------------------------------------------------------------
// Restricted YAML-subset parser (pnpm lockfileVersion 9 only)
// ---------------------------------------------------------------------------

type YamlNode = string | YamlNode[] | { [key: string]: YamlNode }

/** Strip one trailing comment (` #…`) from a scalar outside quotes. */
function stripComment(line: string): string {
  let inSingle = false
  let inDouble = false
  for (let i = 0; i < line.length; i++) {
    const ch = line[i]
    if (ch === "'" && !inDouble) inSingle = !inSingle
    else if (ch === '"' && !inSingle) inDouble = !inDouble
    else if (ch === '#' && !inSingle && !inDouble && i > 0 && line[i - 1] === ' ')
      return line.slice(0, i)
  }
  return line
}

function parseScalar(raw: string): string {
  const text = raw.trim()
  if (text.startsWith("'") && text.endsWith("'") && text.length >= 2) {
    return text.slice(1, -1).replaceAll("''", "'")
  }
  if (text.startsWith('"') && text.endsWith('"') && text.length >= 2) {
    return text.slice(1, -1).replaceAll('\\"', '"')
  }
  return text
}

/**
 * Parse the lockfile subset: nested block maps whose values are scalars,
 * block lists (`- item`) or further maps. Flow collections (`{…}`, `[…]`)
 * are kept as opaque scalar strings — the SBOM builder never looks inside
 * them.
 */
function parseYamlSubset(text: string): YamlNode {
  const lines = text.split(/\r?\n/)
  let index = 0

  const peekIndent = (): number => {
    while (index < lines.length) {
      const line = lines[index]
      if (line.trim() === '' || line.trimStart().startsWith('#')) index++
      else return line.length - line.trimStart().length
    }
    return -1
  }

  const parseBlock = (indent: number): YamlNode => {
    const first = peekIndent()
    if (first < indent) throw new Error('sbom: unexpected end of lockfile block')
    const line = stripComment(lines[index]).trimEnd()
    if (line.trim() === '---') throw new Error('sbom: document marker inside a block')
    if (line.trimStart().startsWith('- ')) {
      // Block list.
      const items: YamlNode[] = []
      while (index < lines.length) {
        const curIndent = peekIndent()
        if (curIndent !== indent) break
        const cur = stripComment(lines[index]).trimEnd()
        if (!cur.trimStart().startsWith('- ')) break
        items.push(parseScalar(cur.trimStart().slice(2)))
        index++
      }
      return items
    }
    // Block map.
    const map: { [key: string]: YamlNode } = {}
    while (index < lines.length) {
      const curIndent = peekIndent()
      if (curIndent < indent) break
      if (curIndent > indent) throw new Error(`sbom: unexpected indent at line ${index + 1}`)
      const content = stripComment(lines[index]).trimEnd()
      if (content.trim() === '...' || content.trim() === '---') break // end of document
      const keyMatch = content.match(/^('[^']*'|"[^"]*"|[^:#]+):\s*(.*)$/)
      if (!keyMatch) {
        throw new Error(`sbom: unparsable lockfile line ${index + 1}: ${content.trim()}`)
      }
      const key = parseScalar(keyMatch[1])
      const rest = keyMatch[2].trim()
      index++
      if (rest === '') {
        const next = peekIndent()
        if (next > indent) map[key] = parseBlock(next)
        else map[key] = ''
      } else if (rest === '-' || rest.startsWith('- ')) {
        throw new Error(
          `sbom: inline list after key is outside the lockfile subset at line ${index}`
        )
      } else {
        map[key] = parseScalar(rest)
      }
    }
    return map
  }

  const doc = parseBlock(0)
  if (typeof doc === 'string' || Array.isArray(doc)) {
    throw new Error('sbom: lockfile root must be a mapping')
  }
  return doc
}

function asMap(node: YamlNode, what: string): { [key: string]: YamlNode } {
  if (typeof node === 'string' || Array.isArray(node)) {
    throw new Error(`sbom: ${what} must be a mapping`)
  }
  return node
}

/** `name@1.2.3(peer@x)` → `name@1.2.3`; the peer suffix is not part of the key. */
function stripPeerSuffix(key: string): string {
  const paren = key.indexOf('(')
  return paren > 0 ? key.slice(0, paren) : key
}

function depKeys(raw: YamlNode | undefined, what: string): string[] {
  if (raw === undefined || raw === '') return []
  if (typeof raw === 'string') {
    // Empty flow collections (`{}` / `[]`) mean "no dependencies".
    const text = raw.trim()
    if (text === '{}' || text === '[]') return []
    throw new Error(`sbom: ${what} is not a block mapping`)
  }
  if (Array.isArray(raw)) throw new Error(`sbom: ${what} is not a block mapping`)
  // Dependency blocks map `name → resolved version` (packages section, a bare
  // scalar) or `name → {specifier, version}` (importers section). Workspace
  // links (`link:../core`, `file:…`) are not lock keys — they resolve through
  // the workspace components instead.
  const keys: string[] = []
  for (const [name, value] of Object.entries(raw)) {
    if (typeof value === 'string') {
      const v = value.trim()
      if (v.startsWith('link:') || v.startsWith('file:')) continue
      keys.push(stripPeerSuffix(name + '@' + v))
      continue
    }
    if (value && typeof value === 'object' && !Array.isArray(value)) {
      const version = value['version']
      if (
        typeof version !== 'string' ||
        version.startsWith('link:') ||
        version.startsWith('file:')
      ) {
        continue
      }
      keys.push(stripPeerSuffix(name + '@' + version.trim()))
      continue
    }
    throw new Error(`sbom: unparsable dependency entry "${name}" in ${what}`)
  }
  return keys
}

/**
 * Normalize a parsed pnpm-lock v9 document into the resolved-key snapshot the
 * SBOM builder walks. Only prod `dependencies` blocks participate; dev
 * dependencies, packageManagerDependencies and configDependencies are
 * excluded from the per-artifact SBOM by design.
 */
export function parsePnpmLockV9(input: string | YamlNode): LockSnapshot {
  // pnpm-lock v9 can be a multi-document YAML stream (a leading
  // `packageManagerDependencies` doc, then the real document). Split on
  // `---` markers and keep the document that carries lockfileVersion.
  const docs =
    typeof input === 'string'
      ? input
          .split(/^---\s*$/m)
          .map((doc) => doc.trim())
          .filter((doc) => doc.length > 0)
          .map((doc) => asMap(parseYamlSubset(doc), 'lockfile root'))
      : [asMap(input, 'lockfile root')]

  const doc = docs.find((candidate) => typeof candidate['lockfileVersion'] === 'string')
  if (!doc) throw new Error('sbom: no lockfile document with lockfileVersion found')
  const version = doc['lockfileVersion']
  if (typeof version !== 'string' || !version.startsWith('9')) {
    throw new Error(`sbom: unsupported lockfileVersion ${String(version)} — only v9 is supported`)
  }

  const packagesRaw = asMap(doc['packages'] ?? {}, 'lockfile packages')
  const packages: Record<string, { dependencies: string[] }> = {}
  for (const [key, value] of Object.entries(packagesRaw)) {
    const entry = asMap(value, `package ${key}`)
    packages[stripPeerSuffix(key)] = {
      dependencies: depKeys(entry['dependencies'], `dependencies of ${key}`),
    }
  }

  const importersRaw = asMap(doc['importers'] ?? {}, 'lockfile importers')
  const importers: Record<string, { dependencies: string[] }> = {}
  for (const [importer, value] of Object.entries(importersRaw)) {
    importers[importer] = {
      dependencies: depKeys(
        asMap(value, `importer ${importer}`)['dependencies'],
        `importer ${importer} dependencies`
      ),
    }
  }

  return { packages, importers }
}

// ---------------------------------------------------------------------------
// CycloneDX rendering
// ---------------------------------------------------------------------------

/** npm purl: the scope's `@` is percent-encoded, the `/` stays a separator. */
export function npmPurl(name: string, version: string): string {
  const encoded = name.startsWith('@') ? '%40' + name.slice(1) : name
  return `pkg:npm/${encoded}@${version}`
}

function uuidV5(namespaceHex: string, name: string): string {
  // Namespace bytes + name hashed once with SHA-1 per RFC 4122 §4.3.
  // node:crypto is intentionally avoided in testkit (zero-dep); SHA-1 is
  // implemented inline below (uuidv5 requires it).
  const ns = new Uint8Array(16)
  for (let i = 0; i < 16; i++) ns[i] = parseInt(namespaceHex.slice(i * 2, i * 2 + 2), 16)
  const nameBytes = new TextEncoder().encode(name)
  return formatUuidV5(sha1(concat(ns, nameBytes)))
}

function concat(a: Uint8Array, b: Uint8Array): Uint8Array {
  const out = new Uint8Array(a.length + b.length)
  out.set(a)
  out.set(b, a.length)
  return out
}

function sha1(bytes: Uint8Array): Uint8Array {
  // Minimal SHA-1 (RFC 3174). Only used for the uuidv5 serialNumber.
  const ml = bytes.length * 8
  const padded = new Uint8Array((((bytes.length + 8) >> 6) + 1) * 64)
  padded.set(bytes)
  padded[bytes.length] = 0x80
  const view = new DataView(padded.buffer)
  view.setUint32(padded.length - 4, ml >>> 0)
  view.setUint32(padded.length - 8, Math.floor(ml / 0x100000000))
  const h = [0x67452301, 0xefcdab89, 0x98badcfe, 0x10325476, 0xc3d2e1f0]
  const w = new Uint32Array(80)
  for (let block = 0; block < padded.length; block += 64) {
    for (let i = 0; i < 16; i++) w[i] = view.getUint32(block + i * 4)
    for (let i = 16; i < 80; i++) {
      const x = w[i - 3] ^ w[i - 8] ^ w[i - 14] ^ w[i - 16]
      w[i] = (x << 1) | (x >>> 31)
    }
    let [a, b, c, d, e] = h
    for (let i = 0; i < 80; i++) {
      let f: number
      let k: number
      if (i < 20) {
        f = (b & c) | (~b & d)
        k = 0x5a827999
      } else if (i < 40) {
        f = b ^ c ^ d
        k = 0x6ed9eba1
      } else if (i < 60) {
        f = (b & c) | (b & d) | (c & d)
        k = 0x8f1bbcdc
      } else {
        f = b ^ c ^ d
        k = 0xca62c1d6
      }
      const temp = (((a << 5) | (a >>> 27)) + f + e + k + w[i]) | 0
      e = d
      d = c
      c = (b << 30) | (b >>> 2)
      b = a
      a = temp
    }
    h[0] = (h[0] + a) | 0
    h[1] = (h[1] + b) | 0
    h[2] = (h[2] + c) | 0
    h[3] = (h[3] + d) | 0
    h[4] = (h[4] + e) | 0
  }
  const out = new Uint8Array(20)
  const outView = new DataView(out.buffer)
  for (let i = 0; i < 5; i++) outView.setUint32(i * 4, h[i] >>> 0)
  return out
}

function formatUuidV5(digest: Uint8Array): string {
  const hex = Array.from(digest.subarray(0, 16))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('')
  const version = '5'
  const variant = ['8', '9', 'a', 'b'][parseInt(hex[16]!, 16) % 4]
  return `urn:uuid:${hex.slice(0, 8)}-${hex.slice(8, 12)}-${version}${hex.slice(13, 16)}-${variant}${hex.slice(17, 20)}-${hex.slice(20, 32)}`
}

const UUID_NAMESPACE_DNS = '6ba7b8109dad11d180b400c04fd430c8'

/** Sort by UTF-16 code units — locale-independent and stable across runtimes. */
function byteSort(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0
}

/**
 * Render the CycloneDX 1.5 document: the root application component, every
 * workspace package, and every locked package reachable from the importers'
 * prod dependency graph.
 */
export function buildCycloneDxSbom(input: SbomInput): CycloneDxDocument {
  const rootPurl = npmPurl(input.root.name, input.root.version)

  const components = new Map<string, SbomComponent>()
  const rootComponent: SbomComponent = {
    bomRef: rootPurl,
    type: 'application',
    name: input.root.name,
    version: input.root.version,
    purl: rootPurl,
  }
  components.set(rootPurl, rootComponent)

  const workspaceByPurl = new Map<string, WorkspaceComponent>()
  for (const ws of input.workspace) {
    const purl = npmPurl(ws.name, ws.version)
    workspaceByPurl.set(purl, ws)
    if (purl !== rootPurl) {
      components.set(purl, {
        bomRef: purl,
        type: 'library',
        name: ws.name,
        version: ws.version,
        purl,
        scope: 'required',
        properties: [{ name: 'vexel:workspace-path', value: ws.path }],
      })
    }
  }

  // Prod reachability: BFS from the importers' direct dependencies through
  // the resolved package graph.
  const reachable = new Set<string>()
  const queue: string[] = []
  for (const importer of Object.values(input.lock.importers)) {
    for (const dep of importer.dependencies) {
      if (!reachable.has(dep)) {
        reachable.add(dep)
        queue.push(dep)
      }
    }
  }
  while (queue.length > 0) {
    const key = queue.pop()!
    const entry = input.lock.packages[key]
    if (!entry) continue // unresolved (e.g. platform-filtered) — skipped, not guessed
    for (const dep of entry.dependencies) {
      if (!reachable.has(dep)) {
        reachable.add(dep)
        queue.push(dep)
      }
    }
  }

  for (const key of Object.keys(input.lock.packages)) {
    if (!reachable.has(key)) continue
    const at = key.lastIndexOf('@')
    if (at <= 0) continue
    const name = key.slice(0, at)
    const version = key.slice(at + 1)
    const purl = npmPurl(name, version)
    if (components.has(purl)) continue
    const license = input.licenses?.[key]
    components.set(purl, {
      bomRef: purl,
      type: 'library',
      name,
      version,
      purl,
      scope: 'required',
      ...(license ? { licenses: [{ license: { id: license } }] } : {}),
    })
  }

  const sortedComponents = [...components.values()].sort((a, b) => byteSort(a.purl, b.purl))

  const refForLockKey = (key: string): string => {
    const at = key.lastIndexOf('@')
    const name = key.slice(0, at)
    const version = key.slice(at + 1)
    return npmPurl(name, version)
  }
  const dependsOnOf = (keys: readonly string[]): string[] => keys.map(refForLockKey).sort(byteSort)

  const dependencies: CycloneDxDocument['dependencies'] = []
  const rootDeps = new Set<string>()
  // Every workspace package is part of the distributed artifact → the root
  // depends on all of them (the workspace importers carry their lock graph).
  for (const purl of workspaceByPurl.keys()) {
    if (purl !== rootPurl) rootDeps.add(purl)
  }
  for (const [purl, ws] of workspaceByPurl) {
    const importerDeps = input.lock.importers[ws.path]?.dependencies ?? []
    const deps = dependsOnOf(importerDeps)
    if (purl === rootPurl) {
      for (const d of deps) rootDeps.add(d)
    } else if (deps.length > 0) {
      dependencies.push({ ref: purl, dependsOn: deps })
    }
  }
  dependencies.push({ ref: rootPurl, dependsOn: [...rootDeps].sort(byteSort) })
  for (const key of Object.keys(input.lock.packages)) {
    if (!reachable.has(key)) continue
    const ref = refForLockKey(key)
    if (dependencies.some((d) => d.ref === ref)) continue
    dependencies.push({ ref, dependsOn: dependsOnOf(input.lock.packages[key].dependencies) })
  }
  dependencies.sort((a, b) => byteSort(a.ref, b.ref))

  const body = JSON.stringify(sortedComponents.map((c) => c.purl))
  const serialNumber = uuidV5(
    UUID_NAMESPACE_DNS,
    `vexel-sbom:${input.root.name}@${input.root.version}:${body}`
  )

  return {
    bomFormat: 'CycloneDX',
    specVersion: '1.5',
    serialNumber,
    version: 1,
    metadata: {
      timestamp: input.timestamp ?? '1980-01-01T00:00:00Z',
      component: rootComponent,
    },
    components: sortedComponents.filter((c) => c.bomRef !== rootPurl),
    dependencies,
  }
}
