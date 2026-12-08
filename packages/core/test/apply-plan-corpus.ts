/**
 * M54 labeled path corpus (milestones/M54.md, Test plan: "Labeled path
 * corpus"). Every case is a realistic AI-answer code block plus the
 * surrounding context the save drawer can see (first-line header comment,
 * nearby prose, recent folders, workspace file hints) and the exact path a
 * correct top-1 inference must produce. The accuracy gate lives in
 * apply-plan.test.ts (top-1 ≥ 85%, quoted there).
 */

import type { InferPathsContext } from '../src/apply-plan.ts'

export interface LabeledPathCase {
  name: string
  code: string
  expected: string
  ctx: InferPathsContext
}

const TS_BLOCK = 'export function formatDate(d: Date): string {\n  return d.toISOString()\n}\n'

export const APPLY_PATH_CORPUS: readonly LabeledPathCase[] = [
  // -- explicit-header: the block names its own target -----------------------
  {
    name: 'header labeled file path (ts)',
    code: '// file: src/utils/date.ts\n' + TS_BLOCK,
    expected: 'src/utils/date.ts',
    ctx: { lang: 'typescript' },
  },
  {
    name: 'header hash-labeled path (python)',
    code: '# path: scripts/backup.py\nimport os\nprint(os.name)\n',
    expected: 'scripts/backup.py',
    ctx: { lang: 'python' },
  },
  {
    name: 'header block-comment path (c)',
    code: '/* file: lib/math.h */\nint add(int a, int b);\n',
    expected: 'lib/math.h',
    ctx: { lang: 'c' },
  },
  {
    name: 'header html comment path',
    code: '<!-- file: templates/card.html -->\n<div class="card"></div>\n',
    expected: 'templates/card.html',
    ctx: { lang: 'html' },
  },
  {
    name: 'header bare comment path (no label)',
    code: '// src/config/settings.yml\ntheme: dark\n',
    expected: 'src/config/settings.yml',
    ctx: { lang: 'yaml' },
  },
  {
    name: 'header filename only gets the recent folder prefix',
    code: '// file: date.ts\n' + TS_BLOCK,
    expected: 'src/utils/date.ts',
    ctx: { lang: 'typescript', recentFolders: ['src/utils'] },
  },
  // -- nearby-text: the prose around the block names the target -------------
  {
    name: 'nearby backticked path in prose',
    code: 'export function useAuth() {\n  return { user: null }\n}\n',
    expected: 'src/hooks/useAuth.ts',
    ctx: {
      lang: 'typescript',
      nearbyText: 'To wire this in, update `src/hooks/useAuth.ts` and add the hook below.',
    },
  },
  {
    name: 'nearby labeled File: path',
    code: 'export async function getUser(id: string) {\n  return fetch(`/api/users/${id}`)\n}\n',
    expected: 'src/api/client.ts',
    ctx: {
      lang: 'typescript',
      nearbyText: 'File: src/api/client.ts\nDrop this in your data layer.',
    },
  },
  {
    name: 'nearby plain slash path wins over language default',
    code: '.theme-dark {\n  color-scheme: dark;\n}\n',
    expected: 'src/styles/theme.css',
    ctx: { lang: 'css', nearbyText: 'Create the file src/styles/theme.css and paste:' },
  },
  {
    name: 'nearby first-mentioned path ranks first',
    code: 'SELECT id FROM users;\n',
    expected: 'db/queries/users.sql',
    ctx: {
      lang: 'sql',
      nearbyText:
        'Save the first query as db/queries/users.sql and the second as db/queries/orders.sql.',
    },
  },
  {
    name: 'nearby Path= assignment label',
    code: 'def retry(fn):\n    return fn\n',
    expected: 'tools/retry.py',
    ctx: { lang: 'python', nearbyText: 'path=tools/retry.py — a tiny retry helper.' },
  },
  // -- workspace-symbol: the block lands in an existing workspace file ------
  {
    name: 'workspace file declares the block symbol',
    code: TS_BLOCK,
    expected: 'src/format.ts',
    ctx: {
      lang: 'typescript',
      workspaceFiles: [{ relPath: 'src/format.ts', symbols: ['formatDate', 'formatDateTime'] }],
    },
  },
  {
    name: 'workspace symbol match beats language default',
    code: 'export function parseArgs(argv: string[]): Record<string, string> {\n  return {}\n}\n',
    expected: 'src/cli/args.ts',
    ctx: {
      lang: 'typescript',
      workspaceFiles: [{ relPath: 'src/cli/args.ts', symbols: ['parseArgs'] }],
    },
  },
  {
    name: 'workspace content similarity (excerpt mentions the symbol)',
    code: 'export function slugify(input: string): string {\n  return input.trim().toLowerCase()\n}\n',
    expected: 'src/text/slug.ts',
    ctx: {
      lang: 'typescript',
      workspaceFiles: [
        { relPath: 'src/text/slug.ts', content: '// slugify helpers, kept tiny on purpose\n' },
        { relPath: 'src/other.ts', symbols: ['unrelatedThing'] },
      ],
    },
  },
  {
    name: 'workspace basename stem matches the block symbol',
    code: 'export function renderMarkdown(md: string): string {\n  return md\n}\n',
    expected: 'lib/render-markdown.ts',
    ctx: {
      lang: 'typescript',
      workspaceFiles: [{ relPath: 'lib/render-markdown.ts', content: '' }],
    },
  },
  // -- language-default: no stronger signal ---------------------------------
  {
    name: 'language default for python',
    code: 'print("hello")\n',
    expected: 'script.py',
    ctx: { lang: 'python' },
  },
  {
    name: 'language default for typescript',
    code: 'const x = 1\n',
    expected: 'index.ts',
    ctx: { lang: 'typescript' },
  },
  {
    name: 'language default prefixed with the recent folder',
    code: 'def main():\n    pass\n',
    expected: 'scripts/script.py',
    ctx: { lang: 'python', recentFolders: ['scripts'] },
  },
  {
    name: 'unknown language falls back to snippet.txt',
    code: 'SET Something On;\n',
    expected: 'snippet.txt',
    ctx: { lang: 'weirdlang' },
  },
  // -- ranking interactions --------------------------------------------------
  {
    name: 'explicit header beats a workspace symbol match',
    code: '// file: src/new-location.ts\n' + TS_BLOCK,
    expected: 'src/new-location.ts',
    ctx: {
      lang: 'typescript',
      workspaceFiles: [{ relPath: 'src/format.ts', symbols: ['formatDate'] }],
    },
  },
  {
    name: 'shebang is not a header path',
    code: '#!/usr/bin/env python3\nprint("cli")\n',
    expected: 'script.py',
    ctx: { lang: 'python', nearbyText: 'save this CLI entry point somewhere' },
  },
  {
    name: 'nearby decoy prose without any path keeps the default',
    code: 'const answer = 42\nexport { answer }\n',
    expected: 'index.ts',
    ctx: { lang: 'typescript', nearbyText: 'This module exports the answer constant.' },
  },
  {
    name: 'workspace decoy does not outrank a nearby path',
    code: 'export function throttle(fn: () => void): () => void {\n  return fn\n}\n',
    expected: 'src/timing.ts',
    ctx: {
      lang: 'typescript',
      nearbyText: 'Add this next to your other timing helpers in `src/timing.ts`.',
      workspaceFiles: [{ relPath: 'src/throttle.ts', symbols: ['unrelated'] }],
    },
  },
]
