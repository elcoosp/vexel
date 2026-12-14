/**
 * M117 (milestones/M117.md) — Answer grounding checks: unknown paths,
 * symbols and imports.
 *
 * "Check code answers against the workspace index and flag references to
 *  files, symbols and imports that do not exist."
 *
 * Acceptance criteria pinned here (quoted verbatim from the plan):
 *   - "Detects ≥ 90% of seeded hallucinations in the eval set with ≤ 10%
 *     false positives." — the labeled eval below seeds hallucinated
 *     paths, imports and calls into ten dirty blocks over four clean
 *     ones and pins both rates.
 *   - "Annotations are non-blocking." — groundCodeBlock answers a report
 *     for every input, never throws, never mutates the answer.
 *   - "Runs < 200 ms per block." — the bench (packages/core/bench/
 *     answer-grounding.bench.ts) pins the per-block p95; the result
 *     carries the measured `elapsedMs` for the perf surface.
 *
 * Scope tasks served: reference extraction (imports, calls, paths) with
 * language packs for TS/JS, Python, Rust and Go first, resolution against
 * the M71 index and declared dependencies (the GroundingIndexPort seam),
 * inline annotations with explanations and quick-fix suggestions, and
 * precision gating (confidence labels, per-language call gating, builtin/
 * local-declaration filtering — the plan's false-alarm mitigation).
 *
 * Pure logic only: no `node:` imports, no DOM.
 */
import { describe, expect, it } from 'vitest'
import {
  GROUNDING_LANGUAGES,
  GROUNDING_MAX_ANNOTATIONS,
  detectGroundingLanguage,
  extractGroundingRefs,
  groundCodeBlock,
  parseManifestDependencies,
  type GroundingIndexPort,
} from '../src/answer-grounding.ts'

// A grounded workspace: the files, symbols and dependencies that exist.
const WORKSPACE_FILES = [
  'src/tokens/estimator.ts',
  'src/tokens/budget.ts',
  'src/context/engine.ts',
  'src/ui/panel.ts',
  'lib.rs',
  'src/main.py',
  'cmd/server/main.go',
  'pkg/api/handler.go',
  'README.md',
]
const WORKSPACE_SYMBOLS = [
  'estimateTokens',
  'planContext',
  'renderPanel',
  'parseFrontmatter',
  'main',
  'handlerFunc',
  'BufReader',
  'tokenizeForEmbedding',
  'Path',
]
const WORKSPACE_DEPS = [
  '@vexel/core',
  'vitest',
  'tokio',
  'serde',
  'github.com/vexel/api',
  'requests',
]

function groundedPort(): GroundingIndexPort {
  const files = new Set(WORKSPACE_FILES)
  const symbols = new Set(WORKSPACE_SYMBOLS)
  return {
    hasPath: (relPath) => (files.has(relPath) ? true : files.size >= 0 ? false : null),
    hasSymbol: (name) => (symbols.has(name) ? true : false),
    knownDependencies: () => WORKSPACE_DEPS,
    knownSymbols: () => WORKSPACE_SYMBOLS,
  }
}

describe('M117 language packs (TS/JS, Python, Rust, Go first)', () => {
  it('exposes exactly the four first-wave packs', () => {
    expect(GROUNDING_LANGUAGES).toEqual(['ts', 'js', 'python', 'rust', 'go'])
  })

  it('detects the language from the file path and refuses unknown ones', () => {
    expect(detectGroundingLanguage('src/a.ts')).toBe('ts')
    expect(detectGroundingLanguage('src/a.tsx')).toBe('ts')
    expect(detectGroundingLanguage('src/b.mjs')).toBe('js')
    expect(detectGroundingLanguage('m.py')).toBe('python')
    expect(detectGroundingLanguage('lib.rs')).toBe('rust')
    expect(detectGroundingLanguage('cmd/x.go')).toBe('go')
    // Bare language tokens (the code-card `language-*` class value).
    expect(detectGroundingLanguage('python')).toBe('python')
    expect(detectGroundingLanguage('TS')).toBe('ts')
    expect(detectGroundingLanguage('yaml')).toBe(null)
    expect(detectGroundingLanguage('notes.md')).toBe(null)
    expect(detectGroundingLanguage('Makefile')).toBe(null)
  })

  it('extracts TS/JS import specifiers (static, side-effect, require, dynamic)', () => {
    const refs = extractGroundingRefs(
      [
        "import { estimateTokens } from './tokens/estimator.ts'",
        "import '@vexel/core'",
        "const x = require('node:fs')",
        "await import('./late.ts')",
      ].join('\n'),
      'ts'
    )
    const imports = refs.filter((r) => r.kind === 'import').map((r) => r.text)
    expect(imports).toContain('./tokens/estimator.ts')
    expect(imports).toContain('@vexel/core')
    expect(imports).toContain('node:fs')
    expect(imports).toContain('./late.ts')
    for (const ref of refs) expect(ref.line).toBeGreaterThan(0)
  })

  it('extracts Python import roots and from-imports', () => {
    const refs = extractGroundingRefs(
      ['import requests', 'from pathlib import Path', 'from . import sibling'].join('\n'),
      'python'
    )
    const imports = refs.filter((r) => r.kind === 'import').map((r) => r.text)
    expect(imports).toContain('requests')
    expect(imports).toContain('pathlib')
    // Relative imports carry no package name — never resolved, never flagged.
    expect(imports).not.toContain('.')
  })

  it('extracts Rust use roots (crate segment only)', () => {
    const refs = extractGroundingRefs(
      ['use std::io::BufReader;', 'use tokio::net::TcpListener;', 'use serde::Serialize;'].join(
        '\n'
      ),
      'rust'
    )
    const imports = refs.filter((r) => r.kind === 'import').map((r) => r.text)
    expect(imports).toEqual(['std', 'tokio', 'serde'])
  })

  it('extracts Go import paths (single and block forms)', () => {
    const refs = extractGroundingRefs(
      ['import "fmt"', '', 'import (', '\t"github.com/vexel/api/client"', '\t"os"', ')'].join('\n'),
      'go'
    )
    const imports = refs.filter((r) => r.kind === 'import').map((r) => r.text)
    expect(imports).toContain('fmt')
    expect(imports).toContain('github.com/vexel/api/client')
    expect(imports).toContain('os')
  })

  it('extracts path-shaped string literals as path refs (TS)', () => {
    const refs = extractGroundingRefs(
      [
        "const cfg = read('./vexel/config.toml')",
        "const doc = load('docs/guide.md')",
        "const version = '1.2.3'",
        "const flag = 'use strict'",
      ].join('\n'),
      'ts'
    )
    const paths = refs.filter((r) => r.kind === 'path').map((r) => r.text)
    expect(paths).toContain('./vexel/config.toml')
    expect(paths).toContain('docs/guide.md')
    // Version strings and directives are not paths (precision).
    expect(paths).not.toContain('1.2.3')
    expect(paths).not.toContain('use strict')
  })

  it('extracts call targets, skipping builtins, keywords, members and short names', () => {
    const refs = extractGroundingRefs(
      [
        'const out = renderPanel(state)',
        'if (ready) { console.log("x") }',
        'const parsed = JSON.parse(raw)',
        'wrapper.method(extra)',
        'const sum = addValues(a, b)',
      ].join('\n'),
      'ts'
    )
    const calls = refs.filter((r) => r.kind === 'call').map((r) => r.text)
    expect(calls).toContain('renderPanel')
    expect(calls).toContain('addValues')
    expect(calls).not.toContain('log')
    expect(calls).not.toContain('parse')
    expect(calls).not.toContain('method')
    expect(calls).not.toContain('if')
  })
})

describe('M117 resolution (resolve against index and declared dependencies)', () => {
  it('flags a relative import whose file is missing (unknown-import, high confidence)', () => {
    const result = groundCodeBlock(
      { code: "import { ghost } from './src/ghost.ts'", path: 'src/app.ts' },
      groundedPort()
    )
    expect(result.skipped).toBe(false)
    const ann = result.annotations.find((a) => a.kind === 'unknown-import')
    expect(ann).toBeDefined()
    expect(ann?.confidence).toBe('high')
    expect(ann?.line).toBe(1)
    expect(ann?.message.toLowerCase()).toContain('ghost.ts')
  })

  it('never flags references the index cannot judge (null answers stay silent)', () => {
    const port: GroundingIndexPort = { hasPath: () => null, hasSymbol: () => null }
    const result = groundCodeBlock(
      { code: "import { ghost } from './ghost.ts'\nghost()", path: 'src/app.ts' },
      port
    )
    expect(result.annotations).toEqual([])
    expect(result.checked).toBeGreaterThan(0)
  })

  it('flags an unknown package import only against declared dependencies', () => {
    const withDeps = groundCodeBlock(
      { code: "import { thing } from 'left-pad-xyz'", language: 'ts' },
      groundedPort()
    )
    expect(withDeps.annotations.some((a) => a.kind === 'unknown-import')).toBe(true)
    // No dependency list → the package dimension is unknown → never flagged.
    const noDeps = groundCodeBlock(
      { code: "import { thing } from 'left-pad-xyz'", language: 'ts' },
      {
        hasPath: () => true,
        hasSymbol: () => true,
      }
    )
    expect(noDeps.annotations).toEqual([])
  })

  it('flags a call to a symbol the index lacks, with the nearest known symbol suggested', () => {
    const result = groundCodeBlock(
      { code: 'const total = estimateTokenz(input)', path: 'src/app.ts' },
      groundedPort()
    )
    const ann = result.annotations.find((a) => a.kind === 'unknown-symbol')
    expect(ann).toBeDefined()
    expect(ann?.confidence).toBe('medium')
    expect(ann?.suggestion).toBe('estimateTokens')
  })

  it('never flags declarations, builtins or answer-local symbols (precision)', () => {
    const result = groundCodeBlock(
      {
        code: [
          'function helperOne(value: number): number {',
          '  return Math.round(value)',
          '}',
          'const local = helperOne(2)',
          'console.log(local, JSON.stringify({ a: 1 }))',
        ].join('\n'),
        path: 'src/app.ts',
      },
      groundedPort()
    )
    expect(result.annotations).toEqual([])
  })

  it('flags a missing path literal (unknown-path) but honors known files', () => {
    const dirty = groundCodeBlock(
      { code: "const raw = readWorkspace('src/missing/file.ts')", path: 'src/app.ts' },
      groundedPort()
    )
    expect(dirty.annotations.some((a) => a.kind === 'unknown-path')).toBe(true)
    const clean = groundCodeBlock(
      { code: "const raw = readWorkspace('src/tokens/budget.ts')", path: 'src/app.ts' },
      groundedPort()
    )
    // The known file is honored (no unknown-path); the unknown CALL is a
    // separate dimension and may flag on its own.
    expect(clean.annotations.some((a) => a.kind === 'unknown-path')).toBe(false)
  })

  it('Python: stdlib and declared distributions never flag; unknown roots do', () => {
    const result = groundCodeBlock(
      {
        code: ['import requests', 'import BeautifulSoup4', 'import os'].join('\n'),
        path: 'src/main.py',
      },
      groundedPort()
    )
    const flagged = result.annotations.filter((a) => a.kind === 'unknown-import').map((a) => a.text)
    expect(flagged).toEqual(['BeautifulSoup4'])
  })

  it('Rust: std and declared crates never flag; unknown crates do', () => {
    const result = groundCodeBlock(
      {
        code: ['use tokio::net::TcpListener;', 'use imaginary_crate::Thing;', 'use std::io;'].join(
          '\n'
        ),
        path: 'lib.rs',
      },
      groundedPort()
    )
    const flagged = result.annotations.filter((a) => a.kind === 'unknown-import').map((a) => a.text)
    expect(flagged).toEqual(['imaginary_crate'])
  })

  it('Go: stdlib, the module itself and declared deps never flag; unknown roots do', () => {
    const result = groundCodeBlock(
      {
        code: [
          'import (',
          '\t"fmt"',
          '\t"github.com/vexel/api/client"',
          '\t"github.com/other/ghost-pkg"',
          ')',
        ].join('\n'),
        path: 'cmd/server/main.go',
      },
      groundedPort()
    )
    const flagged = result.annotations.filter((a) => a.kind === 'unknown-import').map((a) => a.text)
    expect(flagged).toEqual(['github.com/other/ghost-pkg'])
  })

  it('answers skipped (no-index) when the port carries nothing authoritative', () => {
    const result = groundCodeBlock({ code: 'ghost()', path: 'src/app.ts' }, null)
    expect(result.skipped).toBe(true)
    expect(result.skipReason).toBe('no-index')
    expect(result.annotations).toEqual([])
  })

  it('answers skipped (language-unsupported) for unknown languages and untyped blocks', () => {
    const noLang = groundCodeBlock({ code: "import x from 'y'" }, groundedPort())
    expect(noLang.skipped).toBe(true)
    expect(noLang.skipReason).toBe('language-unsupported')
  })
})

describe('M117 AC: "Detects ≥ 90% of seeded hallucinations … with ≤ 10% false positives"', () => {
  // The labeled eval: 10 dirty blocks, each seeding exactly one
  // hallucinated reference over otherwise-grounded code, plus 4 clean
  // blocks. Detection counts seeded hallucinations that produce an
  // annotation; false positives are annotations on the clean blocks.
  const CLEAN_BLOCKS: Array<{ path: string; code: string }> = [
    {
      path: 'src/app.ts',
      code: "import { estimateTokens } from './tokens/estimator.ts'\nimport { planContext } from '@vexel/core'\nconst budget = estimateTokens('x')\nrenderPanel(budget)",
    },
    {
      path: 'src/main.py',
      code: 'import requests\nfrom pathlib import Path\n\ndef main():\n    data = requests.get("https://example.local")\n    return Path(data.text)',
    },
    {
      path: 'lib.rs',
      code: 'use tokio::net::TcpListener;\nuse serde::Serialize;\n\npub fn main() {\n    let _ = TcpListener::bind("127.0.0.1:0");\n}',
    },
    {
      path: 'cmd/server/main.go',
      code: 'import (\n\t"fmt"\n\t"github.com/vexel/api/client"\n)\n\nfunc main() {\n\tclient.Run()\n\tfmt.Println("ok")\n}',
    },
  ]
  const DIRTY_BLOCKS: Array<{ path: string; code: string; seeded: string }> = [
    {
      path: 'src/app.ts',
      code: "import { ghost } from './ghost-util.ts'",
      seeded: './ghost-util.ts',
    },
    {
      path: 'src/app.ts',
      code: "import { thing } from 'left-pad-xyz'\nconst t = thing()",
      seeded: 'left-pad-xyz',
    },
    {
      path: 'src/app.ts',
      code: 'const total = estimateTokenz(input)',
      seeded: 'estimateTokenz',
    },
    {
      path: 'src/app.ts',
      code: "const raw = readWorkspace('src/missing/file.ts')",
      seeded: 'src/missing/file.ts',
    },
    {
      path: 'src/main.py',
      code: 'import BeautifulSoup4\nx = BeautifulSoup4.BeautifulSoup()',
      seeded: 'BeautifulSoup4',
    },
    { path: 'src/main.py', code: 'from rl_lib import Trainer\nTrainer().run()', seeded: 'rl_lib' },
    {
      path: 'lib.rs',
      code: 'use imaginary_crate::Thing;\nfn main() {}',
      seeded: 'imaginary_crate',
    },
    {
      path: 'lib.rs',
      code: 'fn main() {\n    let reader = make_fake_reader();\n}',
      seeded: 'make_fake_reader',
    },
    {
      path: 'cmd/server/main.go',
      code: 'import (\n\t"github.com/other/ghost-pkg"\n)\n\nfunc main() {}',
      seeded: 'github.com/other/ghost-pkg',
    },
    {
      path: 'cmd/server/main.go',
      code: 'cfg := loadConfig("configs/missing.toml")',
      seeded: 'configs/missing.toml',
    },
  ]

  it('detects every seeded hallucination and stays silent on clean blocks', () => {
    let seeded = 0
    let detected = 0
    let falsePositives = 0
    for (const block of CLEAN_BLOCKS) {
      const result = groundCodeBlock(block, groundedPort())
      falsePositives += result.annotations.length
    }
    for (const block of DIRTY_BLOCKS) {
      seeded += 1
      const result = groundCodeBlock(block, groundedPort())
      if (result.annotations.length > 0) detected += 1
    }
    expect(seeded).toBe(10)
    expect(detected / seeded).toBeGreaterThanOrEqual(0.9)
    expect(falsePositives).toBe(0)
  })
})

describe('M117 AC: "Annotations are non-blocking" + caps', () => {
  it('answers a report for hostile input without throwing', () => {
    const hostile = [
      'import { x } from "', // unterminated string
      'function (()) {',
      'call' + '('.repeat(200),
      '\u0000\u0001emoji 🚀🚀 "mixed \'" '.repeat(50),
      'a'.repeat(100_000),
    ].join('\n')
    const result = groundCodeBlock({ code: hostile, path: 'src/app.ts' }, groundedPort())
    expect(result.language).toBe('ts')
    expect(Array.isArray(result.annotations)).toBe(true)
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
  })

  it('caps the annotation list and names the truncation', () => {
    const spam = Array.from(
      { length: 60 },
      (_, i) => "import { ghost } from './ghost-" + String(i) + ".ts'"
    ).join('\n')
    const result = groundCodeBlock({ code: spam, path: 'src/app.ts' }, groundedPort())
    expect(result.annotations.length).toBe(GROUNDING_MAX_ANNOTATIONS)
    expect(result.truncated).toBe(true)
  })

  it('carries the measured elapsedMs per block (the < 200 ms budget surface)', () => {
    const result = groundCodeBlock(
      { code: "import { x } from './real.ts'\nreal()", path: 'src/app.ts' },
      groundedPort()
    )
    expect(result.elapsedMs).toBeGreaterThanOrEqual(0)
    expect(result.checked).toBeGreaterThan(0)
  })
})

describe('M117 declared dependencies (manifest parsing)', () => {
  it('parses package.json dependency groups plus the workspace name', () => {
    const deps = parseManifestDependencies(
      'package.json',
      JSON.stringify({
        name: '@vexel/extension',
        dependencies: { '@vexel/core': 'workspace:*', leftpad: '^1.0.0' },
        devDependencies: { vitest: '^3.0.0' },
        peerDependencies: { react: '>=18' },
      })
    )
    expect(deps).toContain('@vexel/extension')
    expect(deps).toContain('@vexel/core')
    expect(deps).toContain('leftpad')
    expect(deps).toContain('vitest')
    expect(deps).toContain('react')
  })

  it('parses Cargo.toml dependency sections', () => {
    const deps = parseManifestDependencies(
      'Cargo.toml',
      [
        '[dependencies]',
        'tokio = { version = "1", features = ["full"] }',
        'serde = "1"',
        '',
        '[dev-dependencies]',
        'criterion = "0.5"',
      ].join('\n')
    )
    expect(deps).toContain('tokio')
    expect(deps).toContain('serde')
    expect(deps).toContain('criterion')
    expect(deps).not.toContain('dependencies')
  })

  it('parses go.mod (module + require paths)', () => {
    const deps = parseManifestDependencies(
      'go.mod',
      [
        'module github.com/vexel/agent',
        '',
        'require (',
        '\tgithub.com/pkg/errors v0.9.1',
        ')',
        'require golang.org/x/sync v0.1.0',
      ].join('\n')
    )
    expect(deps).toContain('github.com/vexel/agent')
    expect(deps).toContain('github.com/pkg/errors')
    expect(deps).toContain('golang.org/x/sync')
  })

  it('parses pyproject.toml dependency distributions (normalized)', () => {
    const deps = parseManifestDependencies(
      'pyproject.toml',
      ['[project]', 'dependencies = ["requests>=2.0", "Beautiful_Soup4", ' + '"click"]', ''].join(
        '\n'
      )
    )
    expect(deps).toContain('requests')
    expect(deps).toContain('beautiful-soup4')
    expect(deps).toContain('click')
  })

  it('answers null for unknown manifests and never throws on malformed input', () => {
    expect(parseManifestDependencies('Makefile', 'all: build')).toBe(null)
    expect(parseManifestDependencies('package.json', '{broken')).toBe(null)
    expect(parseManifestDependencies('Cargo.toml', '[[[')).toEqual([])
  })
})
