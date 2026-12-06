/**
 * M26 corpus bootstrap — pin the M23 fail-closed classes as minimized
 * failing cases so `pnpm test:unit` replays them forever (milestones/M26.md:
 * "Corpus repository with minimized failing cases, auto-added as regression
 * tests"). Run once: node scripts/m26-corpus-bootstrap.ts
 */
import { gzipSync } from 'node:zlib'
import { writeCorpusEntry, ensureCorpusDirs } from '../packages/testkit/src/fuzz/corpus.ts'
import { craftUstarEntry } from '../packages/testkit/src/fuzz/targets.ts'

const ROOT = 'packages/testkit/corpus'
const enc = new TextEncoder()
const END = new Uint8Array(1024)

function tar(...entries: Uint8Array[]): Uint8Array {
  const total = entries.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of entries) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

function add(
  target: string,
  kind: 'seed' | 'crash',
  label: string,
  input: Uint8Array,
  expectedOutcome: string,
  meta: Record<string, unknown>
): void {
  writeCorpusEntry(ROOT, target, kind, label, input, expectedOutcome, meta)
}

ensureCorpusDirs(ROOT, 'protocol-validate')
ensureCorpusDirs(ROOT, 'tarball-parse')

// --- tarball-parse: every M23 fail-closed class, pinned ---
const cases: Array<[string, Uint8Array, string]> = [
  [
    'traversal-path',
    gzipSync(tar(craftUstarEntry('repo/../../etc/passwd', enc.encode('x')), END)),
    'tarball: path traversal in archive',
  ],
  [
    'executable-entry',
    gzipSync(tar(craftUstarEntry('repo/run.sh', enc.encode('echo'), 0o755), END)),
    'tarball: executable file rejected (no executables)',
  ],
  [
    'dotfile-entry',
    gzipSync(tar(craftUstarEntry('repo/.hidden', enc.encode('x')), END)),
    'tarball: dotfile in archive',
  ],
  [
    'gnu-longname',
    gzipSync(tar(craftUstarEntry('repo/' + 'a'.repeat(140) + '.md', enc.encode('x')), END)),
    'tarball: GNU longname/longlink entries are not accepted',
  ],
  ['not-gzip', enc.encode('plainly not gzip at all'), 'tarball: payload is not valid gzip'],
  [
    'absolute-path',
    gzipSync(tar(craftUstarEntry('/etc/shadow', enc.encode('x')), END)),
    'tarball: absolute path in archive',
  ],
  [
    'link-entry',
    gzipSync(tar(craftUstarEntry('repo/ln', enc.encode('x'), 0o644, '2'), END)),
    'tarball: link/device entries are not allowed (no symlinks)',
  ],
]
for (const [label, input, message] of cases) {
  add('tarball-parse', 'crash', 'pin-' + label, input, 'typed-rejected', {
    expectedMessage: message,
    origin: 'm26-corpus-bootstrap',
  })
}
add(
  'tarball-parse',
  'seed',
  'pin-valid-skill-archive',
  gzipSync(
    tar(
      craftUstarEntry('repo/SKILL.md', enc.encode('# skill\n')),
      craftUstarEntry('repo/references/guide.md', enc.encode('guide\n')),
      END
    )
  ),
  'accepted',
  { origin: 'm26-corpus-bootstrap' }
)

// --- protocol-validate: typed rejection shapes, pinned ---
add('protocol-validate', 'crash', 'pin-not-json', enc.encode('{not json'), 'typed-rejected', {
  detail: 'json parse phase fails closed',
  origin: 'm26-corpus-bootstrap',
})
add(
  'protocol-validate',
  'crash',
  'pin-unknown-method',
  new Uint8Array([0xfe, 0, 123]),
  'typed-rejected',
  {
    detail: 'method selector out of range',
    origin: 'm26-corpus-bootstrap',
  }
)
add('protocol-validate', 'crash', 'pin-wrong-shape', enc.encode('{"id":5}'), 'typed-rejected', {
  detail: 'valid JSON, validator reports issues (ok:false)',
  origin: 'm26-corpus-bootstrap',
})

console.log('corpus pinned: 7 tarball fail-closed cases + 1 valid seed, 3 protocol cases')
