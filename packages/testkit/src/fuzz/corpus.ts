/**
 * M26 (milestones/M26.md) — the corpus repository.
 *
 * Scope line, quoted: "Corpus repository with minimized failing cases,
 * auto-added as regression tests." Layout under `packages/testkit/corpus/`:
 *
 *   <target>/seeds/<label>.json    coverage seeds the fuzzer grew
 *   <target>/crashes/<label>.json  minimized failing cases (post-fix, they
 *                                  replay as typed fail-closed rejections)
 *
 * One self-describing JSON file per case (`input` hex-encoded) so the corpus
 * is reviewable in diffs. Replay lives in `testkit/test/fuzz-corpus.test.ts`,
 * which runs inside `pnpm test:unit` — the milestone's acceptance criterion.
 */
import fs from 'node:fs'
import path from 'node:path'

export type CorpusKind = 'seed' | 'crash'

export interface CorpusEntry {
  readonly file: string
  readonly kind: CorpusKind
  /** Outcome the entry must replay to (a regression changes this). */
  readonly expectedOutcome: string
  readonly input: Uint8Array
  readonly meta: Record<string, unknown>
}

interface CorpusFile {
  readonly kind: CorpusKind
  readonly expectedOutcome: string
  readonly input: string
  readonly meta?: Record<string, unknown>
}

export function corpusDirs(root: string, target: string): { seeds: string; crashes: string } {
  return { seeds: path.join(root, target, 'seeds'), crashes: path.join(root, target, 'crashes') }
}

export function ensureCorpusDirs(root: string, target: string): void {
  const dirs = corpusDirs(root, target)
  fs.mkdirSync(dirs.seeds, { recursive: true })
  fs.mkdirSync(dirs.crashes, { recursive: true })
}

export function writeCorpusEntry(
  root: string,
  target: string,
  kind: CorpusKind,
  label: string,
  input: Uint8Array,
  expectedOutcome: string,
  meta: Record<string, unknown>
): string {
  ensureCorpusDirs(root, target)
  const file = path.join(
    corpusDirs(root, target)[kind === 'seed' ? 'seeds' : 'crashes'],
    label + '.json'
  )
  const record: CorpusFile = {
    kind,
    expectedOutcome,
    input: Buffer.from(input).toString('hex'),
    meta,
  }
  fs.writeFileSync(file, JSON.stringify(record, null, 1) + '\n')
  return file
}

function loadDir(dir: string, kind: CorpusKind): CorpusEntry[] {
  const entries: CorpusEntry[] = []
  let files: string[]
  try {
    files = fs.readdirSync(dir)
  } catch {
    return entries
  }
  for (const file of files) {
    if (!file.endsWith('.json')) continue
    const full = path.join(dir, file)
    try {
      const parsed = JSON.parse(fs.readFileSync(full, 'utf8')) as CorpusFile
      entries.push({
        file: path.relative(path.dirname(dir), full),
        kind: parsed.kind ?? kind,
        expectedOutcome: parsed.expectedOutcome,
        input: Uint8Array.from(Buffer.from(parsed.input, 'hex')),
        meta: parsed.meta ?? {},
      })
    } catch (err) {
      throw new Error('fuzz/corpus: unreadable entry ' + full + ' — ' + String(err))
    }
  }
  return entries
}

export function loadCorpusEntries(root: string, target: string): CorpusEntry[] {
  const dirs = corpusDirs(root, target)
  return [...loadDir(dirs.seeds, 'seed'), ...loadDir(dirs.crashes, 'crash')]
}
