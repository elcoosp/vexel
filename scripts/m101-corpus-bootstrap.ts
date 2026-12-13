/**
 * M101 corpus bootstrap — pin the M101 fail-closed classes as seed entries
 * so `pnpm test:unit` replays them forever (the M26 corpus contract:
 * "Corpus repository with minimized failing cases, auto-added as regression
 * tests"). Every entry is verified through its target's run() before it is
 * written, so a class drift fails this script instead of shipping a wrong
 * expectation. Run once: node scripts/m101-corpus-bootstrap.ts
 */
import { writeCorpusEntry, ensureCorpusDirs } from '../packages/testkit/src/fuzz/corpus.ts'
import { getFuzzTarget } from '../packages/testkit/src/fuzz/targets.ts'

const ROOT = 'packages/testkit/corpus'
const enc = new TextEncoder()

interface Case {
  label: string
  input: Uint8Array
  expected: 'accepted' | 'typed-rejected'
  detail?: string
}

function frame(payload: Uint8Array, declaredLength?: number): Uint8Array {
  const frame = new Uint8Array(4 + payload.length)
  new DataView(frame.buffer).setUint32(0, declaredLength ?? payload.length, true)
  frame.set(payload, 4)
  return frame
}

function joinFrames(chunks: readonly Uint8Array[]): Uint8Array {
  const total = chunks.reduce((n, c) => n + c.length, 0)
  const out = new Uint8Array(total)
  let offset = 0
  for (const chunk of chunks) {
    out.set(chunk, offset)
    offset += chunk.length
  }
  return out
}

const HELLO = enc.encode('{"type":"hello","proto":{"major":1,"minor":1},"caps":[]}')

const CASES: Record<string, Case[]> = {
  'companion-framing': [
    { label: 'valid-hello-frame', input: frame(HELLO), expected: 'accepted' },
    {
      label: 'two-frames-back-to-back',
      input: joinFrames([frame(HELLO), frame(HELLO)]),
      expected: 'accepted',
    },
    { label: 'truncated-mid-payload', input: frame(HELLO).subarray(0, 8), expected: 'accepted' },
    {
      label: 'oversized-header-poisons',
      input: frame(new Uint8Array(0), 1_048_576 + 1),
      expected: 'typed-rejected',
    },
    { label: 'header-only-fragment', input: frame(HELLO).subarray(0, 6), expected: 'accepted' },
    { label: 'empty-stream', input: new Uint8Array(0), expected: 'accepted' },
    {
      label: 'max-cap-exact-frame',
      input: frame(enc.encode('{"type":"req","id":"r1","method":"fs.read"}')),
      expected: 'accepted',
    },
  ],
  'companion-envelope': [
    {
      label: 'valid-hello',
      input: enc.encode('{"type":"hello","proto":{"major":1,"minor":1},"caps":["fs.read"]}'),
      expected: 'accepted',
      detail: 'hello',
    },
    {
      label: 'valid-req',
      input: enc.encode('{"type":"req","id":"r1","method":"fs.read","params":{"path":"a.ts"}}'),
      expected: 'accepted',
      detail: 'req',
    },
    {
      label: 'valid-res-ok',
      input: enc.encode('{"type":"res","id":"r1","ok":true,"value":null}'),
      expected: 'accepted',
      detail: 'res',
    },
    {
      label: 'valid-res-err',
      input: enc.encode(
        '{"type":"res","id":"r1","ok":false,"error":{"code":"E_FS","message":"denied"}}'
      ),
      expected: 'accepted',
      detail: 'res',
    },
    {
      label: 'valid-stream',
      input: enc.encode('{"type":"stream","id":"r1","seq":0,"data":"AAAA"}'),
      expected: 'accepted',
      detail: 'stream',
    },
    {
      label: 'valid-event',
      input: enc.encode('{"type":"event","name":"workspace.changed","payload":[]}'),
      expected: 'accepted',
      detail: 'event',
    },
    {
      label: 'valid-reject',
      input: enc.encode('{"type":"reject","reason":"version"}'),
      expected: 'accepted',
      detail: 'reject',
    },
    { label: 'malformed-json', input: enc.encode('not json at all'), expected: 'typed-rejected' },
    {
      label: 'unknown-shape',
      input: enc.encode('{"type":"unknown-shape"}'),
      expected: 'typed-rejected',
    },
    {
      label: 'wrong-field-type',
      input: enc.encode('{"type":"stream","id":42,"seq":"0","data":null}'),
      expected: 'typed-rejected',
    },
    {
      label: 'truncated-utf8',
      input: new Uint8Array([0x7b, 0x22, 0x74, 0x79, 0xe4]),
      expected: 'typed-rejected',
    },
  ],
  'path-policy': [
    { label: 'clean-relative-path', input: enc.encode('src/a.ts'), expected: 'accepted' },
    { label: 'unicode-segments', input: enc.encode('docs/持久化/guide.md'), expected: 'accepted' },
    { label: 'traversal-deny', input: enc.encode('../escape'), expected: 'typed-rejected' },
    {
      // The bridge resolveSafePath contract: a leading separator is STRIPPED
      // (the caller's root sandboxes the result), so this stays acceptable.
      label: 'leading-separator-stripped',
      input: enc.encode('/abs/path'),
      expected: 'accepted',
    },
    {
      label: 'hidden-segment-deny',
      input: enc.encode('.ssh/id_ed25519'),
      expected: 'typed-rejected',
    },
    {
      // node_modules is NOT on the SEC-06 write deny list (it is excluded
      // from context selection, not from writes) — a plain nested path.
      label: 'plain-nested-path-accepted',
      input: enc.encode('node_modules/pkg/index.js'),
      expected: 'accepted',
    },
    {
      label: 'executable-ext-deny',
      input: enc.encode('deploy/run.sh'),
      expected: 'typed-rejected',
    },
    {
      label: 'long-normalized-path',
      input: enc.encode('deep/' + 'x'.repeat(96) + '/leaf.md'),
      expected: 'accepted',
    },
    {
      label: 'windows-separator-traversal',
      input: enc.encode('a\\..\\..\\b'),
      expected: 'typed-rejected',
    },
    { label: 'env-file-deny', input: enc.encode('project/.env'), expected: 'typed-rejected' },
  ],
  'patch-parse': [
    {
      label: 'begin-patch-update',
      input: enc.encode(
        '*** Begin Patch\n*** Update File: src/a.ts\n@@ -1,1 +1,2 @@\n old\n+new\n*** End Patch'
      ),
      expected: 'accepted',
    },
    {
      label: 'git-style-patch',
      input: enc.encode(
        'diff --git a/src/a.ts b/src/a.ts\n--- a/src/a.ts\n+++ b/src/a.ts\n@@ -1,2 +1,2 @@\n-x\n+y'
      ),
      expected: 'accepted',
    },
    {
      label: 'unified-style-patch',
      input: enc.encode('--- src/a.ts\n+++ src/a.ts\n@@ -3,0 +4,1 @@\n+tail'),
      expected: 'accepted',
    },
    {
      label: 'absolute-target-denied',
      input: enc.encode('*** Begin Patch\n*** Add File: /abs/target.ts\n+contents'),
      expected: 'typed-rejected',
    },
    {
      label: 'traversal-target-denied',
      input: enc.encode('*** Begin Patch\n*** Delete File: ../../escape\n*** End Patch'),
      expected: 'typed-rejected',
    },
    {
      label: 'plain-prose-zero-files',
      input: enc.encode('plain prose, no patch markers'),
      expected: 'accepted',
    },
    {
      label: 'hunk-only-document',
      input: enc.encode('@@ -0,0 +1,1 @@\n+hunk-only'),
      expected: 'accepted',
    },
    {
      label: 'backslash-path-denied',
      input: enc.encode('*** Begin Patch\n*** Update File: src\\win.ts\n+x'),
      expected: 'typed-rejected',
    },
  ],
}

const targetNames = Object.keys(CASES)
for (const name of targetNames) ensureCorpusDirs(ROOT, name)

// M101 F-1 crash pins: the hunk-only `diff --git` route carried hostile
// guess paths straight to the parsed target until checkPatchPath guarded it.
// Pinned here as crash-kind corpus entries so the corpus replays the typed
// rejection forever (the M26 corpus contract).
const CRASH_PINS: Record<string, Array<{ label: string; input: Uint8Array }>> = {
  'patch-parse': [
    {
      label: 'pin-git-guess-absolute-target',
      input: enc.encode('diff --git a//abs/path.ts b//abs/path.ts\n@@ -1,1 +1,1 @@\n x'),
    },
    {
      label: 'pin-git-guess-traversal-target',
      input: enc.encode('diff --git a/../../escape.ts b/../../escape.ts\n@@ -1,1 +1,1 @@\n x'),
    },
  ],
}

let written = 0
for (const [name, cases] of Object.entries(CASES)) {
  const target = getFuzzTarget(name)
  for (const entry of cases) {
    const observed = target.run(entry.input)
    if (observed.outcome !== entry.expected) {
      throw new Error(
        `m101-corpus: ${name}/${entry.label} expected ${entry.expected} but target answered ${observed.outcome} (${String(observed.detail)})`
      )
    }
    writeCorpusEntry(ROOT, name, 'seed', entry.label, entry.input, observed.outcome, {
      origin: 'm101-corpus-bootstrap',
      detail: observed.detail ?? null,
    })
    written += 1
  }
}
for (const [name, pins] of Object.entries(CRASH_PINS)) {
  const target = getFuzzTarget(name)
  for (const pin of pins) {
    const observed = target.run(pin.input)
    if (observed.outcome !== 'typed-rejected') {
      throw new Error(
        `m101-corpus: ${name}/${pin.label} must replay as a typed rejection, got ${observed.outcome}`
      )
    }
    writeCorpusEntry(ROOT, name, 'crash', pin.label, pin.input, observed.outcome, {
      origin: 'm101-corpus-bootstrap',
      finding: 'M101 F-1 (diff --git guess paths bypassed checkPatchPath)',
      detail: observed.detail ?? null,
    })
    written += 1
  }
}
console.log(`m101-corpus: wrote ${written} verified entries across ${targetNames.length} targets`)
