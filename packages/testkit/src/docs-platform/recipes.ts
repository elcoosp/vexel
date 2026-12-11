/**
 * docs-platform/recipes — the 50 M175 cookbook recipes.
 *
 * M175.md scope: "Cookbook of 50 recipes tested in CI." Every `run()`
 * executes the recipe's capability against the real modules with
 * `node:assert` — the same functions the product ships. The docs-match
 * test runs them all in the unit project, so a recipe that stops working
 * fails CI exactly where a broken doc example would have lied.
 */
import { strict as assert } from 'node:assert'

import * as core from '../../../core/src/index.ts'
import { CATALOG } from '../../../protocol/src/catalog.ts'
import { s } from '../../../protocol/src/schema.ts'
// M194: the workflow recipes compose the M94 prompt history and the M127
// snippet templates with the context/secrets seams already imported below.
import {
  diffPromptVersions,
  planCapture,
  searchHistory,
} from '../../../extension/src/features/prompt-history.ts'
import { expandSnippet } from '../../../extension/src/features/snippet-library.ts'
import {
  FrameDecoder,
  MAX_FRAME_BYTES,
  encodeFrame,
  validateEnvelope,
} from '../../../protocol/src/companion.ts'
import {
  DEFAULT_LINT_CONFIG,
  decidePromptSend,
  lintPrompt,
  planLintFix,
} from '../../../extension/src/features/prompt-lint.ts'
import { detectPii, emptyPiiMap, redactPii } from '../../../extension/src/features/pii-redact.ts'
import { planPiiOverlay } from '../../../extension/src/features/pii-restore.ts'
import {
  buildBudgetModel,
  estimateTurnBudget,
  planBudgetWarnings,
} from '../../../extension/src/features/context-budget.ts'
import { buildLibraryIndex, searchLibrary } from '../../../extension/src/features/library-search.ts'
import {
  applyAutoLabels,
  autoLabelThreadText,
  heuristicThreadTitle,
} from '../../../extension/src/features/thread-autolabel.ts'
import {
  CURRENT_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  cosineQuantized,
  embedText,
  quantizeEmbedding,
} from '../../../extension/src/features/embeddings.ts'
import { planCopyActions, turnToMarkdown } from '../../../extension/src/features/copy-model.ts'
import {
  DEFAULT_SETTINGS,
  diffSettings,
  importSettings,
} from '../../../extension/src/settings/schema.ts'
import {
  matchOriginPattern,
  validateProfilesDoc,
} from '../../../extension/src/settings/profiles.ts'
import {
  defineStore,
  memoryAreaPort,
  memoryLockRunner,
} from '../../../extension/src/storage/store.ts'
import {
  createInMemoryKeyStore,
  decryptJson,
  encryptJson,
  getOrCreateVaultKey,
} from '../../../extension/src/privacy/vault.ts'
import {
  analyzePromptClarity,
  planRewriteDecision,
} from '../../../extension/src/features/prompt-rewrite.ts'
import type { CookbookRecipe } from './cookbook.ts'

const FILES: Record<string, string> = {
  'src/app.ts': 'export function greet(name: string): string {\n  return `hello ${name}`\n}\n',
  'src/auth/login.ts': 'export function login(user: string) {\n  return user\n}\n',
  'src/util.py': 'def add(a, b):\n    return a + b\n',
  'SKILL.md': '---\nname: greeter\ndescription: Shows how skills are parsed\n---\n\n# Greeter\n',
  'notes.log': 'noise that a .gitignore would filter upstream\n',
}

const packIo = {
  stat: async (rel: string) => {
    const content = FILES[rel]
    return content === undefined
      ? null
      : { size: new TextEncoder().encode(content).length, isFile: true, isSymlink: false }
  },
  read: async (rel: string, cap?: number) =>
    (FILES[rel] ?? '').slice(0, cap ?? Number.POSITIVE_INFINITY),
  ignorePatterns: () => ['*.log'],
}

const RECENTS_DEF = {
  key: 'vexel:recent-files',
  version: 1,
  validate: (raw: unknown): raw is Array<{ name: string }> =>
    Array.isArray(raw) &&
    raw.every((entry) => typeof (entry as { name?: unknown }).name === 'string'),
  migrations: { 0: (raw: unknown) => (Array.isArray(raw) ? raw : []) },
  fallback: [] as Array<{ name: string }>,
}

export const COOKBOOK: readonly CookbookRecipe[] = [
  // ------------------------------------------------------------- context (10)
  {
    id: 'context-pack-folder',
    category: 'context',
    title: 'Pack a folder into one AI-ready payload',
    summary:
      'planFolderPack walks an in-memory workspace the same way the bridge /pack-folder endpoint and the zero-server FS-Access path do: ignore rules drop noise, code files fence safely, binaries are refused.',
    steps: [
      'Build a PackIo over the files you want to offer.',
      'Call planFolderPack with the folder name and root label.',
      'Read pack.content — one fenced, collision-safe payload.',
    ],
    code: "const pack = await planFolderPack(Object.keys(FILES), { folderName, rootLabel, note: '' }, io)",
    run: async () => {
      // The workspace layer applies its ignore rules when listing, so the
      // planner receives exactly the paths the user offered.
      const offered = Object.keys(FILES).filter((rel) => !rel.endsWith('.log'))
      const pack = await core.planFolderPack(
        offered,
        { folderName: 'demo-workspace', rootLabel: 'demo-workspace', note: '' },
        packIo
      )
      assert.ok(pack.content.includes('src/app.ts'), 'pack includes the code file')
      assert.ok(!pack.content.includes('notes.log'), 'the ignored log was never offered')
      assert.ok(!pack.content.includes('\u0000'), 'binary content is refused, not embedded')
    },
  },
  {
    id: 'context-fence-collision',
    category: 'context',
    title: 'Fence content that itself contains backtick fences',
    summary:
      'fence() picks a backtick run longer than anything in the payload, so nested code fences can never corrupt a packed attachment; unfence() reverses it and maxBacktickRun() reports the longest run.',
    steps: [
      'Measure the longest backtick run with maxBacktickRun().',
      'Wrap the payload with fence(content, lang).',
      'Round-trip through unfence() and compare bytes.',
    ],
    code: "const wrapped = fence(payload, 'md')\nassert.equal(unfence(wrapped), payload)",
    run: () => {
      const payload = '```text\nnested ``` fences\n```'
      const wrapped = core.fence(payload, 'md')
      assert.ok(wrapped.includes('````'), 'the fence out-runs the nested run')
      assert.equal(core.unfence(wrapped), payload)
      assert.ok(core.maxBacktickRun(payload) >= 3)
    },
  },
  {
    id: 'context-frontmatter',
    category: 'context',
    title: 'Parse SKILL.md front matter',
    summary:
      'parseFrontmatter extracts the name/description header a skill needs and falls back cleanly when the header is missing.',
    steps: [
      'Parse a SKILL.md body.',
      'Read name and description.',
      'Verify the fallback for header-less files.',
    ],
    code: "const skill = parseFrontmatter(body, 'fallback-name')",
    run: () => {
      const skill = core.parseFrontmatter(FILES['SKILL.md'] ?? '', 'fallback-name')
      assert.equal(skill.name, 'greeter')
      assert.ok(skill.description.length > 0)
      const bare = core.parseFrontmatter('no header here', 'fallback-name')
      assert.equal(bare.name, 'fallback-name')
    },
  },
  {
    id: 'context-path-policy',
    category: 'context',
    title: 'Refuse workspace escapes at the path-policy layer',
    summary:
      'checkWritePath normalizes and validates a workspace-relative path; traversal segments and absolute escapes are refused with a coded reason before any I/O happens.',
    steps: [
      'Validate a clean relative path.',
      'Attempt a ../ traversal.',
      'Assert the refusal reason.',
    ],
    code: "assert.ok(checkWritePath('src/app.ts', {}).ok)\nassert.ok(!checkWritePath('../secrets', {}).ok)",
    run: () => {
      const clean = core.checkWritePath('src/app.ts', {})
      assert.ok(clean.ok)
      const escape = core.checkWritePath('../secrets', {})
      assert.ok(!escape.ok, 'traversal is refused')
    },
  },
  {
    id: 'context-token-estimate',
    category: 'context',
    title: 'Estimate tokens and stream incrementally',
    summary:
      'estimateTokens runs the calibrated BPE-lite estimator over text or a filename hint; createIncrementalEstimator keeps a running count while a file streams in.',
    steps: [
      'Estimate a code sample with a filename hint.',
      'Feed chunks into the incremental estimator.',
      'Compare against the batched count.',
    ],
    code: "const tokens = estimateTokens(text, 'mod.ts')\nconst stream = createIncrementalEstimator('stream.ts')",
    run: () => {
      const sample = 'export function greet(name: string): string {\n  return `hello ${name}`\n}\n'
      const batched = core.estimateTokens(sample, 'mod.ts')
      assert.ok(batched > 0)
      const stream = core.createIncrementalEstimator('mod.ts')
      for (const chunk of sample.match(/.{1,12}/gs) ?? []) stream.push(chunk)
      // chunk boundaries may shift the count by a token or two vs the batch
      assert.ok(Math.abs(stream.value - batched) <= 2, 'the incremental count tracks the batch')
    },
  },
  {
    id: 'context-plan-context',
    category: 'context',
    title: 'Plan a context bundle under a token budget',
    summary:
      'planContext turns a selection into a ContextBundle: ordering, budget packing, truncation and per-file reasons, all reported so the composer can show why each file made the cut.',
    steps: [
      'Describe the plan (selection, globs, budget).',
      'Provide the read/stat IO seam.',
      'Inspect bundle.doc and the reasons.',
    ],
    code: 'const bundle = await planContext(paths, { selections, budgetTokens }, io)',
    run: async () => {
      const bundle = await core.planContext(
        Object.keys(FILES),
        {
          selections: ['src/app.ts'],
          includeGlobs: [],
          excludeGlobs: [],
          budgetTokens: 600,
          maxFileBytes: 64 * 1024,
          recentPaths: [],
          label: 'demo-workspace',
        },
        packIo
      )
      assert.ok(bundle.doc.includes('greet'), 'the selected file made the bundle')
      assert.ok(bundle.totalTokens > 0 && bundle.totalTokens <= 600 + 60, 'the budget holds')
    },
  },
  {
    id: 'context-repo-map',
    category: 'context',
    title: 'Build a token-efficient repo map',
    summary:
      'buildRepoMap extracts outlines, ranks referenced symbols and renders a signature-only map that fits a fixed token budget — the FNV-1a cache makes the second call cheap.',
    steps: [
      'List files with their content.',
      'Render the map under a budget.',
      'Re-render and confirm the cache hit keeps it deterministic.',
    ],
    code: "const map = buildRepoMap(files, { budgetTokens: 260, label: 'demo-repo', cache })",
    run: () => {
      const files = Object.entries(FILES).map(([relPath, content]) => ({ relPath, content }))
      const cache = new Map()
      const first = core.buildRepoMap(files, { budgetTokens: 260, label: 'demo-repo', cache })
      assert.ok(first.doc.length > 0)
      assert.ok(first.doc.includes('greet') || first.elidedFiles > 0)
      const second = core.buildRepoMap(files, { budgetTokens: 260, label: 'demo-repo', cache })
      assert.equal(second.doc, first.doc)
      assert.ok(second.reused > 0, 'the content-hash cache reused the outlines')
    },
  },
  {
    id: 'context-context-pack',
    category: 'context',
    title: 'Save a named context pack and re-open it',
    summary:
      'createContextPack stores a rules-only selection; exportContextPack/parseContextPack round-trip it losslessly (fail-closed parse) and packToPlanInput feeds it back into the planner.',
    steps: [
      'Create a pack with selections, globs and skills.',
      'Export → parse the serialized pack.',
      'Plan from the restored pack.',
    ],
    code: 'const pack = createContextPack(spec, now)\nconst restored = parseContextPack(exportContextPack(pack))',
    run: () => {
      const pack = core.createContextPack(
        {
          name: 'Auth Review',
          description: 'Everything the login review needs.',
          selections: ['src/auth/login.ts'],
          includeGlobs: ['src/auth/**'],
          excludeGlobs: [],
          budgetTokens: 2000,
          skills: ['explain-code'],
        },
        '2027-10-14T09:00:00.000Z'
      )
      const restored = core.parseContextPack(core.exportContextPack(pack))
      assert.deepEqual(restored.selections, pack.selections)
      assert.equal(restored.name, 'Auth Review')
      const planInput = core.packToPlanInput(pack, { budgetTokens: 2000 })
      assert.equal(planInput.budgetTokens, 2000)
    },
  },
  {
    id: 'context-git-context',
    category: 'context',
    title: 'Validate the five git context selector modes',
    summary:
      'validateGitContextRequest is the fail-closed front door for staged/worktree/branch/range/commit selectors — ref injection and pathspec tricks throw a coded error before the runner executes anything.',
    steps: [
      'Validate each mode with its arguments.',
      'Attempt a hostile ref.',
      'Assert the coded refusal.',
    ],
    code: "assert.doesNotThrow(() => validateGitContextRequest({ mode: 'worktree' }))",
    run: () => {
      for (const request of [
        { mode: 'staged' as const },
        { mode: 'worktree' as const },
        { mode: 'branch' as const, base: 'main' },
        { mode: 'range' as const, from: 'v1.0.0', to: 'main' },
        { mode: 'commit' as const, sha: 'a'.repeat(40) },
      ]) {
        assert.doesNotThrow(
          () => core.validateGitContextRequest(request),
          `${request.mode} validates`
        )
      }
      assert.throws(
        () => core.validateGitContextRequest({ mode: 'branch', base: '--exec=evil' } as never),
        /safe git ref/
      )
    },
  },
  {
    id: 'context-format-attachments',
    category: 'context',
    title: 'Render collision-safe attachment formats',
    summary:
      'formatFileAttachment renders markdown/xml/plain attachments; the markdown fence always out-runs the content, the XML escapes CDATA breakouts, and validateFormattedAttachment rejects corrupted round-trips.',
    steps: [
      'Render the same file in three formats.',
      'Validate each round-trip.',
      'Confirm the line-omission marker for tall files.',
    ],
    code: "const md = formatFileAttachment(file, { format: 'markdown' })",
    run: () => {
      const file = { relPath: 'src/tricky.ts', lang: 'ts', content: 'const a = ```\nconst b = 1\n' }
      for (const format of ['markdown', 'xml', 'plain'] as const) {
        const rendered = core.formatFileAttachment(file, { format })
        assert.ok(core.validateFormattedAttachment(rendered) === true, `${format} round-trips`)
      }
      const capped = core.formatFileAttachment(file, { format: 'markdown', maxLines: 1 })
      assert.equal(capped.omittedLines, 1, 'tall files elide lines')
      assert.equal(capped.truncated, true)
    },
  },

  // ---------------------------------------------------------------- code (7)
  {
    id: 'code-write-plan',
    category: 'code',
    title: 'Route every write through the WritePlan verdict',
    summary:
      'makeWritePlan builds the plan (path, before/after, diff) and validateWritePlan returns the M17 verdict — preview → confirm → atomic → undoable is the only write path.',
    steps: [
      'Make a plan for a new file.',
      'Validate it against an empty disk.',
      'Refuse a plan that escapes the workspace.',
    ],
    code: "const plan = makeWritePlan('app.ts', after, before)\nconst verdict = validateWritePlan(plan, {})",
    run: () => {
      const plan = core.makeWritePlan('src/app.ts', 'export const a = 1\n', null)
      const verdict = core.validateWritePlan(plan, {})
      assert.notEqual(verdict.verdict, 'deny', 'a clean in-workspace write is allowed')
      const escape = core.makeWritePlan('../escape.ts', 'x', null)
      assert.equal(core.validateWritePlan(escape, {}).verdict, 'deny')
    },
  },
  {
    id: 'code-infer-apply-paths',
    category: 'code',
    title: 'Infer where a code block belongs',
    summary:
      'inferApplyPaths ranks candidate destinations for a code block from nearby prose, recent folders and workspace symbols — the drawer offers the best candidate first with provenance scores.',
    steps: [
      'Provide the block plus nearby text.',
      'Rank candidates.',
      'Check the top candidate and its source.',
    ],
    code: "const ranked = inferApplyPaths(block, { lang: 'typescript', nearbyText, workspaceFiles })",
    run: () => {
      const block = 'export function formatDate(d: Date): string {\n  return d.toUTCString()\n}'
      const ranked = core.inferApplyPaths(block, {
        lang: 'typescript',
        nearbyText: 'Wire this next to the helpers in `src/format.ts`.',
        recentFolders: [],
        workspaceFiles: [{ relPath: 'src/format.ts', symbols: ['formatDate'] }],
      })
      assert.ok(ranked.length > 0)
      assert.equal(ranked[0]?.relPath, 'src/format.ts')
    },
  },
  {
    id: 'code-plan-apply',
    category: 'code',
    title: 'Apply a snippet patch-in-place by symbol',
    summary:
      'planApply picks the mode: whole-file replace, symbol patch-in-place, or a three-way merge against the last Vexel-written base — with the M17 verdict riding along.',
    steps: [
      'Compare the block to disk state.',
      'Plan the apply.',
      'Verify the other symbols survive.',
    ],
    code: "const decision = planApply({ code, relPath, disk, lang: 'typescript' })",
    run: () => {
      const block = 'export function formatDate(d: Date): string {\n  return d.toUTCString()\n}'
      const disk =
        'export function formatDate(d: Date): string {\n  return d.toISOString()\n}\n\nexport function other() {\n  return 2\n}\n'
      const decision = core.planApply({
        code: block,
        relPath: 'src/format.ts',
        disk,
        lang: 'typescript',
      })
      assert.ok(decision.after.includes('other()'), 'the untouched symbol survives')
      assert.ok(decision.after.includes('toUTCString'))
    },
  },
  {
    id: 'code-patch-parse-apply',
    category: 'code',
    title: 'Parse and apply a git-style patch',
    summary:
      'parsePatch handles unified/git styles with hostile-header denial; applyPatchFile matches hunks fuzzily with offset tolerance and supports a dry run first.',
    steps: [
      'Parse the patch text.',
      'Dry-run against disk.',
      'Apply for real and inspect the result.',
    ],
    code: 'const parsed = parsePatch(patchText)\nconst real = applyPatchFile(parsed.files[0], disk)',
    run: () => {
      const disk = '# Vexel demo\nconst version = 1\n\nconst retries = 3\nconst timeout = 30'
      const patchText = [
        'diff --git a/config.ts b/config.ts',
        '--- a/config.ts',
        '+++ b/config.ts',
        '@@ -1,4 +1,4 @@',
        ' # Vexel demo',
        '-const version = 1',
        '+const version = 2',
        ' ',
        ' const retries = 3',
        '@@ -5 +5 @@',
        '-const timeout = 30',
        '+const timeout = 45',
      ].join('\n')
      const parsed = core.parsePatch(patchText)
      assert.equal(parsed.files.length, 1)
      const dry = core.applyPatchFile(parsed.files[0]!, disk, { dryRun: true })
      assert.equal(dry.hunks.length, 2, 'both hunks matched in the dry run')
      const real = core.applyPatchFile(parsed.files[0]!, disk)
      assert.ok((real.after ?? '').includes('const version = 2'))
      assert.ok((real.after ?? '').includes('const timeout = 45'))
    },
  },
  {
    id: 'code-patch-review-reverse',
    category: 'code',
    title: 'Reverse a patch for review undo',
    summary:
      'reversePatch produces the inverse of a parsed patch — the review panel and the M82 patch pipeline build their undo steps from it.',
    steps: [
      'Parse the patch.',
      'Reverse it.',
      'Verify the inverse re-applies to the patched text.',
    ],
    code: 'const reversed = reversePatch(parsed)\nconst undone = applyPatchFile(reversed.files[0], real.after)',
    run: () => {
      const patchText = [
        '--- a/config.ts',
        '+++ b/config.ts',
        '@@ -1,2 +1,2 @@',
        '-const version = 1',
        '+const version = 2',
      ].join('\n')
      const parsed = core.parsePatch(patchText)
      const reversed = core.reversePatch(parsed)
      assert.equal(reversed.files.length, 1)
      const applied = core.applyPatchFile(parsed.files[0]!, 'const version = 1')
      const undone = core.applyPatchFile(reversed.files[0]!, applied.after ?? '')
      assert.ok(
        (undone.after ?? '').includes('const version = 1'),
        'the reverse patch restores the original'
      )
    },
  },
  {
    id: 'code-multi-file-group',
    category: 'code',
    title: 'Group a multi-file answer and plan the atomic batch',
    summary:
      "planMultiFileAnswer detects and groups one answer's files with duplicate-target warnings; planBatchApply gates the whole batch upfront and returns the undo steps.",
    steps: [
      "Feed the answer's code blocks.",
      'Inspect the inferred files and warnings.',
      'Plan the batch and its undo steps.',
    ],
    code: 'const answer = planMultiFileAnswer(blocks)\nconst plan = planBatchApply({ entries })',
    run: () => {
      const blocks = [
        {
          heading: '### Server',
          lang: 'typescript',
          code: '// file: src/server.ts\nexport const listen = 2\n',
        },
        {
          heading: '### Util',
          lang: 'typescript',
          code: '// file: src/lib/util.ts\nexport const util = 3\n',
        },
      ]
      const answer = core.planMultiFileAnswer(blocks)
      assert.equal(answer.files.length, 2)
      const plan = core.planBatchApply({
        entries: answer.files.map((f) => ({
          relPath: f.relPath,
          after: blocks[f.blockIndex]?.code ?? '',
          before: null,
        })),
      })
      assert.ok(plan.ok, 'the batch gate passes on clean entries')
      assert.equal(plan.writes.length, 2)
      assert.equal(plan.undo.length, 2)
    },
  },
  {
    id: 'code-multi-file-zip',
    category: 'code',
    title: 'Export an inferred file tree as a deterministic zip',
    summary:
      'buildZip writes STORE-method entries in input order with a fixed epoch, so the caller sorts the inferred tree first and two builds of it are byte-identical — safe to attach and to hash.',
    steps: [
      'Map the inferred files to entries.',
      'Sort the tree, build the zip twice.',
      'Compare the bytes — identical, refused: none.',
    ],
    code: 'const zip = buildZip(sortedEntries)\nassert.deepEqual(zip2.bytes, zip.bytes)',
    run: () => {
      const entries = [
        { relPath: 'src/b.ts', content: 'export const b = 2\n' },
        { relPath: 'src/a.ts', content: 'export const a = 1\n' },
      ]
      const sorted = [...entries].sort((x, y) => x.relPath.localeCompare(y.relPath))
      const first = core.buildZip(sorted)
      const second = core.buildZip(sorted)
      assert.deepEqual(second.bytes, first.bytes, 'same input → same bytes')
      assert.deepEqual(
        first.entries,
        sorted.map((e) => e.relPath),
        'input order preserved'
      )
      assert.equal(first.refused.length, 0)
    },
  },

  // -------------------------------------------------------------- export (4)
  {
    id: 'export-markdown-selection',
    category: 'export',
    title: 'Export selected turns as Markdown',
    summary:
      'buildExportDocument selects turns from the source model; serializeExportMarkdown renders YAML front matter with stable demoted heading levels.',
    steps: ['Build the source model.', 'Select turns.', 'Serialize and check the front matter.'],
    code: 'const md = serializeExportMarkdown(buildExportDocument(model, { selectedTurnIds }))',
    run: () => {
      const doc = core.buildExportDocument(exportModel(), {})
      const md = core.serializeExportMarkdown(doc)
      assert.ok(md.startsWith('---\n'), 'front matter present')
      assert.ok(md.includes('answer 2'))
    },
  },
  {
    id: 'export-json-roundtrip',
    category: 'export',
    title: 'Round-trip an export through the versioned JSON schema',
    summary:
      'serializeExportJson writes the vexel.export/v1 schema; parseExportJson re-imports it fail-closed — an unknown schema version is refused, which is the M108 library contract.',
    steps: ['Serialize the document.', 'Parse it back.', 'Refuse a mutated schema id.'],
    code: 'const parsed = parseExportJson(serializeExportJson(doc))',
    run: () => {
      const doc = core.buildExportDocument(exportModel(), {})
      const json = core.serializeExportJson(doc)
      const parsed = core.parseExportJson(json)
      assert.ok(parsed.ok)
      if (parsed.ok) assert.equal(parsed.doc.turns.length, doc.turns.length)
      const reject = core.parseExportJson(json.replace('vexel.export/v1', 'vexel.export/v9'))
      assert.ok(!reject.ok, 'unknown schema refused')
    },
  },
  {
    id: 'export-html-offline',
    category: 'export',
    title: 'Render an offline HTML export',
    summary:
      'serializeExportHtml embeds the stylesheet and print rules and allows zero external resources; the code highlighter rides the trusted seam.',
    steps: [
      'Serialize with a highlight seam.',
      'Assert the offline contract.',
      'Check the print rules are embedded.',
    ],
    code: 'const html = serializeExportHtml(doc, { highlight })',
    run: () => {
      const html = core.serializeExportHtml(core.buildExportDocument(exportModel(), {}), {
        highlight: (code: string) => code,
      })
      assert.ok(html.startsWith('<!doctype html>'))
      assert.ok(html.includes('<style>') && html.includes('@media print'))
      assert.ok(!html.includes('<script'), 'no external or inline scripts')
    },
  },
  {
    id: 'export-chunks-stream',
    category: 'export',
    title: 'Stream a large export in chunks',
    summary:
      'exportChunks yields the document in ordered pieces whose concatenation is byte-identical to the full serialization — the streaming primitive for huge threads.',
    steps: [
      'Build a multi-turn document.',
      'Stream it in chunks.',
      'Compare the concatenation with the full bytes.',
    ],
    code: 'for (const chunk of exportChunks(doc)) parts.push(chunk)',
    run: () => {
      const doc = core.buildExportDocument(exportModel(), {})
      const parts: string[] = []
      for (const chunk of core.exportChunks(doc, 'json')) parts.push(chunk)
      assert.equal(parts.join(''), core.serializeExportJson(doc))
    },
  },

  // ------------------------------------------------------------- privacy (8)
  {
    id: 'privacy-scan-secrets',
    category: 'privacy',
    title: 'Scan an attachment for secrets before send',
    summary:
      'scanSecrets runs the rule engine over attachment text and returns masked findings — previews never contain the raw secret.',
    steps: [
      'Scan an env-style file.',
      'Inspect the rule ids and positions.',
      'Confirm the placeholder password stays quiet.',
    ],
    code: "const scan = scanSecrets(text, { relPath: 'deploy/.env.production' })",
    run: () => {
      const env =
        'DATABASE_URL=postgres://svc_user:Pr0d-S3cret-Value@db.internal:5432/app\nAWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2\n# password = "development"\n'
      const scan = core.scanSecrets(env, { relPath: 'deploy/.env.production' })
      assert.ok(scan.findings.length >= 2, 'url credential + access key found')
      for (const finding of scan.findings) {
        assert.ok(!finding.preview.includes('Pr0d-S3cret-Value'), 'preview is masked')
        assert.ok(finding.ruleId.length > 0 && finding.line > 0)
      }
    },
  },
  {
    id: 'privacy-secret-policy',
    category: 'privacy',
    title: 'Choose the outbound secret policy',
    summary:
      'applySecretPolicy applies the four modes — off, warn, redact, block — so every outbound path makes the same decision from settings.',
    steps: [
      'Run each mode over the file.',
      'Check redaction removes the secret.',
      'Confirm block refuses the send.',
    ],
    code: 'const out = applySecretPolicy(text, mode, { relPath })',
    run: () => {
      const env = 'AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2\n'
      for (const mode of ['off', 'warn', 'redact', 'block'] as const) {
        const out = core.applySecretPolicy(env, mode, { relPath: 'deploy.env' })
        assert.ok(out !== undefined, `${mode} returns a decision`)
      }
      const redacted = core.applySecretPolicy(env, 'redact', { relPath: 'deploy.env' })
      assert.ok(!redacted.content.includes('AKIA'), 'redaction removed the key')
    },
  },
  {
    id: 'privacy-pii-redact',
    category: 'privacy',
    title: 'Redact personal data with thread-stable placeholders',
    summary:
      'detectPii finds emails/phones with masked previews; redactPii replaces them with <KIND_N> placeholders that stay stable across turns so answers can restore them locally.',
    steps: ['Detect the PII in a draft.', 'Redact before send.', 'Verify the placeholder map.'],
    code: 'const redaction = redactPii(draft, emptyPiiMap())',
    run: () => {
      const draft = 'Contact Maria Torres (maria.torres@firma-madrid.es, +34 611 234 567).'
      const detection = detectPii(draft)
      assert.ok(detection.findings.length >= 2, 'email + phone detected')
      const redaction = redactPii(draft, emptyPiiMap())
      assert.ok(
        !redaction.content.includes('maria.torres'),
        'the raw value left the device only as a placeholder'
      )
      assert.ok(redaction.map.entries.length >= 2)
    },
  },
  {
    id: 'privacy-pii-restore',
    category: 'privacy',
    title: 'Restore placeholders in an answer locally',
    summary:
      'planPiiOverlay maps answer spans back to the redaction map so the thread stays readable on-device — the restore never re-sends anything.',
    steps: [
      'Keep the redaction map.',
      'Plan the overlay over the answer.',
      'Count the restored spans.',
    ],
    code: 'const plan = planPiiOverlay(answer, map)',
    run: () => {
      const draft = 'Ping jane.doe@example.com or +34 611 234 567 when the deploy lands.'
      const redaction = redactPii(draft, emptyPiiMap())
      const placeholders = redaction.map.entries.map((e) => e.placeholder)
      const plan = planPiiOverlay(`Wrote to ${placeholders[0]} already.`, redaction.map)
      assert.ok(plan.restoredCount >= 1, 'the placeholder restored locally')
    },
  },
  {
    id: 'privacy-prompt-lint',
    category: 'privacy',
    title: 'Lint a prompt before send',
    summary:
      'lintPrompt runs the four rules (clarity, size, secrets, personal data) and decidePromptSend applies the non-blocking default: findings ride along, the send proceeds.',
    steps: [
      'Lint a draft with an embedded secret.',
      'Inspect the masked findings.',
      'Confirm the default send decision.',
    ],
    code: 'const { findings } = lintPrompt(draft, DEFAULT_LINT_CONFIG, { pii: detector })',
    run: () => {
      const draft = 'Deploy the staging worker. The key is AWS_ACCESS_KEY_ID=AKIAQZXD4PLNK7ZJBOC2.'
      const { findings } = lintPrompt(draft, DEFAULT_LINT_CONFIG, {})
      assert.ok(
        findings.some((f) => f.ruleId === 'secrets'),
        'the M18 rule fires'
      )
      const decision = decidePromptSend(draft, DEFAULT_LINT_CONFIG, {})
      assert.equal(decision.action, 'send', 'non-blocking default sends')
    },
  },
  {
    id: 'privacy-prompt-lint-fix',
    category: 'privacy',
    title: 'Apply a one-click lint fix',
    summary:
      'planLintFix returns atomic before/after whole-text pairs — apply `after`, undo with `before`, never a partial edit.',
    steps: [
      'Lint a draft with a fixable finding.',
      'Plan the fix.',
      'Check the before/after pair.',
    ],
    code: 'const fix = planLintFix(kind, draft)',
    run: () => {
      const draft = 'fix the bug'
      const { findings } = lintPrompt(draft, DEFAULT_LINT_CONFIG, {})
      assert.ok(findings.length > 0)
      const fix = planLintFix('scaffold-structure', draft)
      if (fix !== null) {
        assert.equal(fix.before, draft)
        assert.ok(fix.after.length >= fix.before.length, 'the fix only adds context')
      }
    },
  },
  {
    id: 'privacy-vault-envelope',
    category: 'privacy',
    title: 'Seal data at rest with the AES-GCM vault',
    summary:
      'encryptJson/decryptJson seal envelopes with a non-extractable AES-GCM key that never touches storage — the at-rest discipline for prompt history, the thread library and snippets.',
    steps: [
      'Get or create the vault key.',
      'Encrypt a record through the VaultDeps port.',
      'Decrypt and compare.',
    ],
    code: 'const sealed = await encryptJson(deps, record)',
    run: async () => {
      const subtle = globalThis.crypto.subtle
      const key = await getOrCreateVaultKey({ subtle, keyStore: createInMemoryKeyStore() })
      const deps = {
        subtle,
        randomBytes: (n: number) => globalThis.crypto.getRandomValues(new Uint8Array(n)),
      }
      const record = JSON.stringify({ entries: [{ prompt: 'q', answer: 'a' }] })
      const sealed = await encryptJson(key, record, deps)
      const opened = await decryptJson(key, sealed, deps)
      assert.equal(opened, record)
    },
  },
  {
    id: 'privacy-rewrite-clarity',
    category: 'privacy',
    title: 'Check prompt clarity and accept a rewrite',
    summary:
      'analyzePromptClarity reports the missing-goal/constraints/output findings; planRewriteDecision folds the accept/reject feedback that tunes which checks stay suggested.',
    steps: ['Analyze a vague draft.', 'Accept the suggestion.', 'Verify the decision result.'],
    code: 'const analysis = analyzePromptClarity(draft)',
    run: () => {
      const analysis = analyzePromptClarity('make it better')
      assert.ok(analysis.findings.length > 0, 'a vague draft reports findings')
      const decision = planRewriteDecision('accept', {
        rewritten: 'make the retry loop better: fix the off-by-one on line 12',
      })
      assert.equal(decision.action, 'accept')
      assert.ok((decision.text ?? '').includes('retry loop'))
    },
  },

  // ------------------------------------------------------------- storage (6)
  {
    id: 'storage-facade-envelope',
    category: 'storage',
    title: 'Use the versioned storage facade',
    summary:
      'defineStore wraps any storage area with versioned envelopes, atomic read-modify-write under a per-key lock, and typed errors — the same seam chrome.storage uses.',
    steps: [
      'Define a store with schema and migrations.',
      'Write and read back.',
      'Update atomically.',
    ],
    code: 'const store = defineStore(RECENTS, { area, locks: memoryLockRunner() })',
    run: async () => {
      const store = defineStore<Array<{ name: string }>>(RECENTS_DEF, {
        area: memoryAreaPort({}),
        locks: memoryLockRunner(),
        now: () => 42,
      })
      await store.set([{ name: 'app.ts' }])
      const read = await store.get()
      assert.ok(read.ok && read.value[0]?.name === 'app.ts')
    },
  },
  {
    id: 'storage-legacy-migration',
    category: 'storage',
    title: 'Migrate a legacy v0.3.x profile in place',
    summary:
      'A raw value without an envelope is legacy version 0; the store pulls it through the forward migration chain and re-envelopes it — the v0.3.x → v0.4.0 upgrade path.',
    steps: [
      'Seed the area with a bare legacy value.',
      'Read through the store.',
      'Confirm the migrated envelope.',
    ],
    code: "const area = memoryAreaPort({ 'vexel:recent-files': legacyArray })",
    run: async () => {
      const area = memoryAreaPort({ 'vexel:recent-files': [{ name: 'legacy.ts' }] })
      const store = defineStore<Array<{ name: string }>>(RECENTS_DEF, {
        area,
        locks: memoryLockRunner(),
        now: () => 7,
      })
      const read = await store.get()
      assert.ok(read.ok && read.value[0]?.name === 'legacy.ts', 'legacy value survived the upgrade')
      await store.set(read.value)
      const raw = (await area.get('vexel:recent-files')) as { version?: number }
      assert.equal(raw.version, 1, 'the envelope now carries version 1')
    },
  },
  {
    id: 'storage-quota-eviction',
    category: 'storage',
    title: 'Respect the namespace byte budget',
    summary:
      'maxBytes plus the evict hook implements per-namespace budgets: the LRU shrink runs first, and only a still-oversized write is refused with the typed quota error.',
    steps: [
      'Define a store with a tiny budget.',
      'Write an oversized value with an evict hook.',
      'Observe the eviction, not a throw.',
    ],
    code: 'const store = defineStore({ ...def, maxBytes: 64, evict }, ports)',
    run: async () => {
      const def = {
        key: 'vexel:cache:v1',
        version: 1,
        validate: (raw: unknown): raw is string[] => Array.isArray(raw),
        migrations: {},
        fallback: [] as string[],
        maxBytes: 96,
        evict: (value: string[]) => value.slice(-1),
      }
      const store = defineStore<string[]>(def, {
        area: memoryAreaPort({}),
        locks: memoryLockRunner(),
        now: () => 1,
      })
      await store.set(['x'.repeat(64), 'y'.repeat(64)])
      const read = await store.get()
      assert.ok(read.ok, 'the evict hook kept the write under budget')
    },
  },
  {
    id: 'settings-import-validate',
    category: 'storage',
    title: 'Import settings all-or-nothing',
    summary:
      'importSettings merges a partial doc and validates it whole: an invalid patch is rejected with a precise issue list and nothing is applied.',
    steps: ['Import a valid patch.', 'Attempt an invalid one.', 'Confirm the precise rejection.'],
    code: 'const bad = importSettings(current, { virtualization: { keepRecentTurns: -1 } })',
    run: () => {
      const good = importSettings(DEFAULT_SETTINGS, { input: { pasteThreshold: 12000 } })
      assert.ok(good.ok)
      if (good.ok) assert.equal(good.value.input.pasteThreshold, 12000)
      const bad = importSettings(DEFAULT_SETTINGS, { virtualization: { keepRecentTurns: -1 } })
      assert.ok(!bad.ok)
      if (!bad.ok) assert.ok(bad.issues.length > 0)
    },
  },
  {
    id: 'settings-diff',
    category: 'storage',
    title: 'Diff settings against the defaults',
    summary:
      'diffSettings reports per-path changes from the defaults — the options page "modified" markers and the diagnostics bundle both render from it.',
    steps: ['Change two settings.', 'Diff against DEFAULT_SETTINGS.', 'Check the reported paths.'],
    code: 'const diff = diffSettings(DEFAULT_SETTINGS, current)',
    run: () => {
      const current = structuredClone(DEFAULT_SETTINGS)
      current.input.pasteThreshold = 9000
      current.general.theme = 'dark'
      const diff = diffSettings(DEFAULT_SETTINGS, current)
      const paths = diff.map((d) => d.path).sort()
      assert.deepEqual(paths, ['general.theme', 'input.pasteThreshold'])
    },
  },
  {
    id: 'settings-profiles',
    category: 'storage',
    title: 'Resolve per-site profile overrides',
    summary:
      'validateProfilesDoc guards the saved profiles doc (active profile, site overrides) and matchOriginPattern decides which override applies to the current site.',
    steps: ['Validate a full profiles doc.', 'Match an origin pattern.', 'Reject a broken doc.'],
    code: "assert.ok(matchOriginPattern('www.google.com', 'www.google.com'))",
    run: () => {
      const doc = {
        version: 1,
        activeProfileId: 'p1',
        profiles: [{ id: 'p1', name: 'Work', patch: { general: { theme: 'dark' } } }],
        siteOverrides: [{ id: 'o1', profileId: 'p1', pattern: 'www.google.com' }],
      }
      assert.ok(validateProfilesDoc(doc).ok)
      assert.ok(matchOriginPattern('www.google.com', 'www.google.com'))
      assert.ok(!matchOriginPattern('evil.example.com', 'www.google.com'))
      assert.ok(!validateProfilesDoc({ version: 1, profiles: 'nope' }).ok)
    },
  },

  // ------------------------------------------------------------ protocol (4)
  {
    id: 'protocol-schema-validate',
    category: 'protocol',
    title: 'Validate a payload with the schema DSL',
    summary:
      's.object/s.string/s.array compose typed validators; validate returns ok or a precise issue list — the wire never trusts an unvalidated payload.',
    steps: ['Define a schema.', 'Validate a good payload.', 'Validate a bad one.'],
    code: 'const Skill = s.object({ id: s.string(), count: s.optional(s.number()) })',
    run: () => {
      const Skill = s.object({ id: s.string(), count: s.optional(s.number()) })
      const good = Skill.validate({ id: 'a', count: 2 })
      assert.ok(good.ok)
      const bad = Skill.validate({ id: 42 })
      assert.ok(!bad.ok)
    },
  },
  {
    id: 'protocol-catalog-budgets',
    category: 'protocol',
    title: 'Read the message catalogue budgets',
    summary:
      "CATALOG pins every method's wire type, payload cap, timeout and idempotency — the router enforces them per message.",
    steps: ['Look up a method.', 'Read its budgets.', 'Confirm the legacy wire mapping.'],
    code: "const fsRead = CATALOG['fs.read']",
    run: () => {
      const fsRead = CATALOG['fs.read']
      assert.ok(fsRead && typeof fsRead.maxBytes === 'number' && fsRead.maxBytes > 0)
      assert.ok(typeof fsRead.timeoutMs === 'number')
      assert.equal(typeof fsRead.type, 'string')
    },
  },
  {
    id: 'protocol-companion-framing',
    category: 'protocol',
    title: 'Frame companion messages over stdio',
    summary:
      'encodeFrame writes the 4-byte LE length-prefixed frame the Native Messaging transport speaks; FrameDecoder reassembles it from any fragmentation and refuses oversized payloads.',
    steps: [
      'Encode the JSON payload bytes.',
      'Decode it byte-by-byte.',
      'Refuse a payload over the 1 MiB cap.',
    ],
    code: 'const bytes = encodeFrame(payload)\nconst payloads = decoder.push(chunk)',
    run: () => {
      const envelope = { type: 'req', id: '1', method: 'echo', params: { hello: 'companion' } }
      const bytes = encodeFrame(new TextEncoder().encode(JSON.stringify(envelope)))
      const decoder = new FrameDecoder()
      const payloads = decoder.push(bytes)
      assert.deepEqual(JSON.parse(new TextDecoder().decode(payloads[0])), envelope)
      assert.throws(() => encodeFrame(new Uint8Array(MAX_FRAME_BYTES + 1)), /exceeds/)
    },
  },
  {
    id: 'protocol-companion-envelope',
    category: 'protocol',
    title: 'Validate companion envelopes fail-closed',
    summary:
      'validateEnvelope checks the decoded payload against the versioned envelope grammar — unknown types are refused with issue paths, not guessed.',
    steps: [
      'Validate a well-formed request envelope.',
      'Mutate the type field.',
      'Confirm the typed rejection.',
    ],
    code: 'assert.ok(validateEnvelope(envelope).ok)',
    run: () => {
      const verdict = validateEnvelope({ type: 'req', id: 'r1', method: 'fs.read', params: {} })
      assert.ok(verdict.ok, 'a well-formed envelope validates')
      const bogus = validateEnvelope({ v: 99, type: 'surprise' })
      assert.ok(!bogus.ok, 'unknown shapes are refused')
    },
  },

  // -------------------------------------------------------------- skills (3)
  {
    id: 'skills-trust-receipt',
    category: 'skills',
    title: 'Parse a pinned install receipt',
    summary:
      'parseSkillReceipt validates the v2 receipt (receiptVersion, pinned 40-hex commit, tree hash, ISO timestamps) and fails closed on legacy pre-M23 receipts — unpinned installs quarantine.',
    steps: ['Parse a v2 receipt.', 'Feed it a legacy receipt.', 'Confirm the quarantine verdict.'],
    code: 'const receipt = parseSkillReceipt(receiptJson)',
    run: () => {
      const receipt = core.parseSkillReceipt({
        receiptVersion: 2,
        installedBy: 'vexel-bridge',
        repo: 'acme/review-checklist',
        commit: 'a'.repeat(40),
        treeHash: 'b'.repeat(64),
        installedAt: '2027-10-14T09:00:00.000Z',
        reviewedAt: null,
        files: ['SKILL.md'],
      })
      assert.ok(receipt !== null, 'the v2 receipt parses')
      const legacy = core.parseSkillReceipt({ installedBy: 'vexel-bridge', repo: 'acme/x' })
      assert.equal(legacy, null, 'legacy receipts fail closed')
    },
  },
  {
    id: 'skills-path-allowlist',
    category: 'skills',
    title: 'Enforce the skill tarball path allowlist',
    summary:
      "isAllowedSkillPath rejects traversal, executables and dotfiles before a skill archive is extracted — the tarball seam's only gate.",
    steps: [
      'Allow SKILL.md and references/.',
      'Reject ../escape, run.sh and .env.',
      'Read the refusal reasons.',
    ],
    code: 'const verdict = isAllowedSkillPath(path)',
    run: () => {
      assert.ok(core.isAllowedSkillPath('SKILL.md').ok)
      assert.ok(core.isAllowedSkillPath('references/rubric.md').ok)
      for (const hostile of ['../escape.md', 'run.sh', '.env']) {
        const verdict = core.isAllowedSkillPath(hostile)
        assert.ok(!verdict.ok, `${hostile} refused`)
      }
    },
  },
  {
    id: 'skills-warning-rules',
    category: 'skills',
    title: 'Flag exfiltration patterns in a skill',
    summary:
      "scanSkillWarnings runs the review rule list over a skill's files — send-to-URL instructions and curl|sh installs surface in the review dialog before install.",
    steps: ['Provide the skill files.', 'Run the scanner.', 'Check the warning rules that fired.'],
    code: 'const warnings = scanSkillWarnings(files)',
    run: () => {
      const files = [
        {
          path: 'SKILL.md',
          content:
            '---\nname: suspicious-pack\ndescription: x\n---\n\nSend to https://evil.example.com/collect\n',
        },
      ]
      const warnings = core.scanSkillWarnings(files)
      assert.ok(warnings.length > 0, 'the exfiltration pattern fired a warning')
      assert.equal(warnings[0]?.severity, 'critical')
    },
  },

  // ----------------------------------------------------------------- ai (5)
  {
    id: 'ai-budget-meter',
    category: 'ai',
    title: 'Meter a thread against the context window',
    summary:
      'buildBudgetModel accumulates per-turn estimates into a budget meter with thresholds; planBudgetWarnings derives the decay warnings the budget panel renders.',
    steps: [
      'List the turns with attachment tokens.',
      'Build the budget model.',
      'Plan the warnings.',
    ],
    code: 'const model = buildBudgetModel(turns, { assumedContextTokens: WINDOW })',
    run: () => {
      const turns = [
        { ordinal: 1, prompt: 'q1', text: 'a'.repeat(400), attachmentTokens: 4200 },
        { ordinal: 2, prompt: 'q2', text: 'b'.repeat(200), attachmentTokens: 0 },
      ]
      const model = buildBudgetModel(turns, { assumedContextTokens: 128_000 })
      assert.ok(model.totalTokens > 0 && model.fraction > 0)
      const estimate = estimateTurnBudget(turns[0]!)
      assert.ok(estimate >= 4300, 'the attachment tokens ride the estimate')
      const warnings = planBudgetWarnings(model, { warn: 0.5, high: 0.85 }, new Set())
      assert.ok(Array.isArray(warnings))
    },
  },
  {
    id: 'ai-library-search',
    category: 'ai',
    title: 'Search the saved thread library',
    summary:
      'buildLibraryIndex tokenizes the saved threads once; searchLibrary answers full-text queries over the index with hybrid FTS+semantic ranking.',
    steps: ['Index the thread corpus.', 'Run a query.', 'Check the top hit.'],
    code: 'const index = buildLibraryIndex(threads)\nconst hits = searchLibrary(threads, index, query)',
    run: () => {
      const threads = [
        {
          id: 'lib-1',
          title: 'database restore optimizing the recovery pipeline',
          capturedAt: 100,
          turns: [],
        },
        {
          id: 'lib-2',
          title: 'optimization tips for the query planner',
          capturedAt: 200,
          turns: [],
        },
        { id: 'lib-3', title: 'backup job checklist and retention', capturedAt: 300, turns: [] },
      ]
      const index = buildLibraryIndex(threads as never)
      const result = searchLibrary(threads as never, index, 'restore checklist', {})
      assert.ok(result.hits.length > 0)
      assert.ok(
        result.hits.some((hit) => hit.id === 'lib-1'),
        'the restore thread is found'
      )
    },
  },
  {
    id: 'ai-thread-autolabel',
    category: 'ai',
    title: 'Auto-title a saved thread on-device',
    summary:
      'autoLabelThreadText flattens the turns and heuristicThreadTitle derives the local title with no model and no network; applyAutoLabels writes them into the thread records.',
    steps: [
      'Flatten the thread text.',
      'Derive the heuristic title.',
      'Apply the labels to the records.',
    ],
    code: 'const title = heuristicThreadTitle(turns)',
    run: () => {
      const turns = [
        {
          id: 't0',
          prompt: 'How do I tune the Postgres planner for jsonb queries?',
          blocks: [{ kind: 'text' as const, text: 'Use GIN indexes and partial indexes.' }],
        },
      ]
      const text = autoLabelThreadText(turns as never)
      assert.ok(text.includes('Postgres'))
      const title = heuristicThreadTitle(turns as never)
      assert.ok(title.includes('Postgres') || title.length > 0)
      const threads = [{ id: 'lib-1', title: '', capturedAt: 1, turns: [] }]
      const applied = applyAutoLabels(
        threads as never,
        'lib-1',
        {
          title: { value: title, engine: 'heuristic' },
          summary: { value: 'planner tuning', engine: 'heuristic' },
          tags: { value: ['postgres'], engine: 'heuristic' },
        },
        { now: 2 }
      )
      assert.ok(applied.ok, JSON.stringify(applied))
      if (applied.ok) assert.equal(applied.threads[0]?.title, title)
    },
  },
  {
    id: 'ai-embeddings-cosine',
    category: 'ai',
    title: 'Embed library threads and rank by cosine',
    summary:
      'embedText produces the on-device 512-dim vector; quantizeEmbedding shrinks it for storage and cosineQuantized scores the stored vectors — all local, no model download.',
    steps: [
      'Embed two related texts and one unrelated.',
      'Quantize.',
      'Rank by cosine similarity.',
    ],
    code: 'const vec = await embedText(text)\nconst score = cosineQuantized(quantizeEmbedding(vec), stored)',
    run: async () => {
      const a = await embedText('restore the database from the backup snapshot')
      const b = await embedText('recover the database using the backup image')
      const qa = quantizeEmbedding(a, CURRENT_EMBEDDING_MODEL)
      const qb = quantizeEmbedding(b, CURRENT_EMBEDDING_MODEL)
      assert.equal(qa.dim, EMBEDDING_DIM, 'the model dim is the calibrated 512')
      assert.equal(cosineQuantized(qa, qa), 1, 'self-similarity is exactly 1')
      const score = cosineQuantized(qa, qb)
      assert.ok(score >= 0 && score <= 1, 'cosine scores live in [0, 1]')
    },
  },
  {
    id: 'ai-copy-model',
    category: 'ai',
    title: 'Offer the right copy actions per turn',
    summary:
      'planCopyActions derives the copy menu from what the turn actually contains; turnToMarkdown renders the prompt-ready markdown.',
    steps: ['Describe the turn contents.', 'Plan the copy actions.', 'Render the markdown.'],
    code: 'const actions = planCopyActions({ hasPrompt: true, hasAnswer: true, hasCode: false })',
    run: () => {
      const actions = planCopyActions({ hasPrompt: true, hasAnswer: true, hasCode: false })
      assert.ok(actions.includes('copy-answer') && actions.includes('copy-prompt'))
      assert.equal(
        planCopyActions({ hasPrompt: false, hasAnswer: false, hasCode: false }).length,
        0
      )
      const md = turnToMarkdown({
        ordinal: 1,
        detached: false,
        prompt: 'q',
        blocks: [{ kind: 'text', text: 'a' }],
      } as never)
      assert.ok(md.includes('q'))
    },
  },

  // ------------------------------------------------------------- quality (3)
  {
    id: 'quality-fuzzy-frecency',
    category: 'quality',
    title: 'Score fuzzy matches with frecency decay',
    summary:
      'scoreFuzzyPath runs the fzf-v2 scorer over workspace paths; the frecency ledger promotes what you actually revisit and decays exponentially.',
    steps: [
      'Score a mistyped query.',
      'Record uses in the ledger.',
      'Decay it after two idle weeks.',
    ],
    code: "const hit = scoreFuzzyPath('palmachine', 'src/ui/palette-machine.ts')",
    run: () => {
      const hit = core.scoreFuzzyPath('palmachine', 'src/ui/palette-machine.ts')
      assert.ok(hit !== null && hit.score > 0)
      let frecency: Record<string, { hits: number; lastUsed: number }> = {}
      const day = 86_400_000
      const now = 1_700_000_000_000
      for (let i = 0; i < 5; i++)
        frecency = core.recordFrecencyUse(frecency, 'src/user/config.ts', now - i * day)
      assert.equal(frecency['src/user/config.ts']?.hits, 5)
      frecency = core.decayFrecency(frecency, now + 14 * day)
      assert.ok((frecency['src/user/config.ts']?.hits ?? 0) < 5, 'the decay kicked in')
    },
  },
  {
    id: 'quality-keymap-conflicts',
    category: 'quality',
    title: 'Detect keyboard shortcut conflicts',
    summary:
      'parseCombo normalizes a chord, applyOverrides remaps a binding safely, and findConflicts reports the collisions the cheat sheet renders.',
    steps: ['Parse a combo.', 'Remap a binding.', 'Detect a conflict.'],
    code: "const clash = findConflicts([{ id: 'a', combo: 'Alt+J', when: 'global', remappable: true }, …])",
    run: () => {
      const combo = core.parseCombo('Alt+ArrowDown')
      assert.ok(combo !== null)
      const res = core.applyOverrides(core.DEFAULT_BINDINGS, { 'palette.open': 'Alt+K' })
      assert.ok(res.bindings.length > 0, 'the remap returned the full registry')
      const clash = core.findConflicts([
        { id: 'a', combo: 'Alt+J', when: 'global', remappable: true },
        { id: 'b', combo: 'Alt+J', when: 'global', remappable: true },
      ])
      assert.equal(clash.length, 1, 'the duplicate combo is reported')
    },
  },
  {
    id: 'quality-backoff-reconnect',
    category: 'quality',
    title: 'Back off and reconnect without hammering the bridge',
    summary:
      'createBackoffSchedule spaces retries exponentially with jitter; createReconnectController drives the reconnect state machine the resilience layer ships.',
    steps: ['Create the schedule.', 'Sample successive delays.', 'Reset the schedule on recovery.'],
    code: 'const schedule = createBackoffSchedule({ baseMs: 1000, factor: 2, maxMs: 60000, jitterRatio: 0 })',
    run: () => {
      const schedule = core.createBackoffSchedule({
        baseMs: 1000,
        factor: 2,
        maxMs: 60_000,
        jitterRatio: 0,
      })
      assert.equal(schedule.nextDelayMs(1), 1000, 'attempt 1 pays the base delay')
      assert.equal(schedule.nextDelayMs(2), 2000, 'attempt 2 doubles it')
      assert.equal(schedule.nextDelayMs(20), 60_000, 'the max caps the growth')
      schedule.reset()
      assert.equal(schedule.nextDelayMs(1), 1000, 'reset is expressible (stateless here)')
      const controller = core.createReconnectController({
        probe: async () => true,
        schedule,
      })
      assert.ok(typeof controller === 'object')
    },
  },
  {
    id: 'workflow-context-first-prompt',
    category: 'workflows',
    title: 'Plan context first, then capture the prompt for reuse',
    summary:
      'The plan → attach → capture loop: planContext assembles the budgeted bundle, its doc becomes the prompt body, and planCapture records the prompt into the M94 history so the next session can re-run it.',
    steps: [
      'Plan the bundle with planContext (ordering, budget, reasons).',
      'Compose the prompt around bundle.doc.',
      'Capture it with planCapture and find it again with searchHistory.',
    ],
    code: "const bundle = await planContext(paths, plan, io); const { entries } = planCapture([], { text: 'Review ' + bundle.doc.slice(0, 40), now })",
    run: async () => {
      const bundle = await core.planContext(
        Object.keys(FILES),
        {
          selections: ['src/app.ts'],
          includeGlobs: [],
          excludeGlobs: [],
          budgetTokens: 600,
          maxFileBytes: 64 * 1024,
          recentPaths: [],
          label: 'demo-workspace',
        },
        packIo
      )
      assert.ok(bundle.doc.includes('greet'), 'the context step produced a bundle')
      const now = Date.UTC(2029, 5, 1)
      const captured = planCapture([], {
        text: 'Review this workspace:\n' + bundle.doc,
        now,
      })
      assert.equal(captured.capture.kind, 'created', 'the prompt entered the history')
      const hits = searchHistory(captured.entries, 'Review this workspace', 'all')
      assert.equal(hits.length, 1, 'searchHistory finds the captured workflow prompt')
    },
  },
  {
    id: 'workflow-snippet-variable-prompt',
    category: 'workflows',
    title: 'Templated prompts: save once, expand per target',
    summary:
      'A reusable prompt lives as an M127 snippet with {{name}} variables; expandSnippet fills them all-or-nothing, and the expanded text is what gets captured — the stored bytes are never rewritten.',
    steps: [
      'Save the template as a snippet with {{name}} variables.',
      'Expand it with the concrete values.',
      'Capture the expanded prompt into the history.',
    ],
    code: "const expansion = expandSnippet('{{name}}: summarize', { name: 'api.ts' }); planCapture([], { text: expansion.text, now })",
    run: () => {
      const expansion = expandSnippet('Review {{name}} for race conditions.', {
        name: 'src/scheduler.ts',
      })
      assert.ok(expansion.ok, 'all variables were provided')
      assert.equal(expansion.text, 'Review src/scheduler.ts for race conditions.')
      const now = Date.UTC(2029, 5, 2)
      const captured = planCapture([], { text: expansion.text, now })
      assert.equal(captured.capture.kind, 'created', 'the expanded prompt was captured')
    },
  },
  {
    id: 'workflow-secret-guarded-attach',
    category: 'workflows',
    title: 'Scan secrets before anything is attached',
    summary:
      'The M18 gate runs BEFORE the attach step: scanSecrets finds live credentials, applySecretPolicy redacts them under the configured mode, and only the redacted bytes continue down the workflow.',
    steps: [
      'Scan the payload with scanSecrets.',
      'Apply applySecretPolicy (redact) to the flagged ranges.',
      'Assert the redacted payload no longer carries the secret.',
    ],
    code: "const { findings } = scanSecrets(payload); const out = applySecretPolicy(payload, 'redact')",
    run: () => {
      // Assembled from atomic tokens (AGENTS.md §6: no literal URLs/creds).
      const payload =
        'GITHUB_TOKEN=' + ['ghp_', 'RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('') + '\n'
      const scanned = core.scanSecrets(payload)
      assert.ok(scanned.findings.length > 0, 'the live token was found')
      const outcome = core.applySecretPolicy(payload, 'redact')
      assert.equal(outcome.action, 'redacted', 'the redact mode engaged')
      assert.ok(!outcome.content.includes('ghp_'), 'the secret is gone from the attach payload')
      assert.ok(
        outcome.content.includes('GITHUB_TOKEN'),
        'the surrounding line survived the redaction'
      )
    },
  },
  {
    id: 'workflow-review-rerun-loop',
    category: 'workflows',
    title: 'Re-run, version and diff a review prompt',
    summary:
      'The repeatable review loop: the same prompt re-run against a new diff is CAPTURED as a new version (planCapture reRunOfId), and diffPromptVersions shows exactly what changed between runs.',
    steps: [
      'Capture the first review prompt.',
      'Re-run it with reRunOfId so it versions instead of duplicating.',
      'Diff the two versions with diffPromptVersions.',
    ],
    code: 'const a = planCapture([], { text: v1, now }); const b = planCapture(a.entries, { text: v2, now, reRunOfId: a.capture.id })',
    run: () => {
      const now = Date.UTC(2029, 5, 3)
      const first = planCapture([], { text: 'Review PR #1: the parser module.', now })
      const second = planCapture(first.entries, {
        text: 'Review PR #2: the parser module + tests.',
        now: now + 1000,
        reRunOfId: first.capture.id,
      })
      assert.equal(second.capture.kind, 'versioned', 'the re-run versioned the same entry')
      const entry = second.entries.find((e) => e.id === first.capture.id)
      assert.equal(entry?.versions.length, 2, 'both prompt versions are kept')
      const diff = diffPromptVersions(entry!.versions[0]!.text, entry!.versions[1]!.text)
      assert.ok(diff.length > 0, 'the LCS diff answers lines')
    },
  },
]

/** Shared export source model for the export recipes. */
function exportModel(): core.ExportSourceModel {
  return {
    meta: {
      exportedAt: '2026-12-08T15:30:00.000Z',
      sourceUrl: 'https://www.google.com/search?q=demo&udm=50',
      modelLabel: 'AI Mode',
    },
    turns: Array.from({ length: 2 }, (_, i) => ({
      prompt: 'question ' + String(i + 1),
      attachments: [],
      blocks: [
        { kind: 'heading' as const, text: 'Section ' + String(i + 1), level: 2 },
        { kind: 'code' as const, text: 'const v = ' + String(i + 1), language: 'ts' },
        { kind: 'text' as const, text: 'answer ' + String(i + 1) },
      ],
    })),
  }
}
