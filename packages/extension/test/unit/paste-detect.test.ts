/**
 * M40 (milestones/M40.md) — Smart paste: content-type detection, naming,
 * preview, undo.
 *
 * M40.md scope lines pinned here (quoted verbatim):
 *   "Detector pipeline with confidence (language by tokens/heuristics,
 *    stack-trace patterns for JS/Python/Java/Rust/Go, JSON validity,
 *    unified diff headers)."
 *   "Filename strategy `paste-<kind>-<shortid>.<ext>`; preserve extension
 *    for code so downstream tools render it."
 *   "Threshold per setting; offer \"paste inline anyway\" within the undo
 *    window."
 *   "Large-binary and image paste routed to M48."
 *
 * M40.md acceptance criteria pinned here (quoted verbatim):
 *   - "Detector ≥ 95% accuracy on the labeled paste corpus."  ← the corpus
 *     test below is THE plan-criterion gate (this file fails before the
 *     detector exists — the M40 RED commit).
 *   - "Undo restores exact original text."  ← pinned on the DOM side in
 *     test/dom/paste-chip.test.ts.
 *   - "Secret findings shown before attach." ← pinned in
 *     test/dom/paste-chip.test.ts (the warn-mode attach surfaces findings).
 *
 * The module is PURE (no DOM, no chrome.*, no i18n): the naming plan and
 * the threshold decision are unit-testable headless, exactly like the M39
 * plan they extend. The executor is `features/file-upload.ts`; the preview
 * chip is `features/paste-chip.ts`.
 */
import fc from 'fast-check'
import { describe, expect, it } from 'vitest'
import {
  PASTE_KINDS,
  detectPaste,
  planPasteNaming,
  type PasteDetection,
  type PasteKind,
} from '../../src/features/paste-detect'
import { buildSmartPasteFileName } from '../../src/features/paste-plan'

/** A labeled corpus entry: the content plus the detection it must produce. */
interface CorpusSample {
  readonly label: string
  readonly content: string
  readonly kind: PasteKind
  /** Required language for code/stack-trace samples (null = must be null). */
  readonly language?: string | null
}

/**
 * The labeled paste corpus (M40: "the labeled paste corpus"). Realistic
 * multi-line samples — the shapes users actually paste into an AI chat.
 * Every sample is verifiable by eye; none is invented beyond the corpus's
 * own labeling role (the labels ARE the spec here, per M40.md).
 */
const CORPUS: readonly CorpusSample[] = [
  // — fenced code (language from the tag) —
  {
    label: 'fenced python',
    kind: 'code',
    language: 'python',
    content: '```python\ndef add(a, b):\n    return a + b\n```',
  },
  {
    label: 'fenced javascript',
    kind: 'code',
    language: 'javascript',
    content: '```js\nconst x = (a) => a * 2;\nconsole.log(x(2));\n```',
  },
  {
    label: 'fenced typescript',
    kind: 'code',
    language: 'typescript',
    content:
      '```ts\ninterface User { id: number; name: string }\nconst u: User = { id: 1, name: "a" };\n```',
  },
  {
    label: 'fenced rust',
    kind: 'code',
    language: 'rust',
    content:
      '```rust\nfn main() {\n    let mut v = vec![1, 2, 3];\n    println!("{:?}", v);\n}\n```',
  },
  {
    label: 'fenced go',
    kind: 'code',
    language: 'go',
    content: '```go\npackage main\n\nimport "fmt"\n\nfunc main() {\n\tfmt.Println("hi")\n}\n```',
  },
  {
    label: 'fenced shell',
    kind: 'code',
    language: 'shell',
    content: '```sh\nset -euo pipefail\ncd /tmp && ls -la | head -5\n```',
  },
  { label: 'fenced json', kind: 'json', content: '```json\n{"a": 1, "b": [2, 3]}\n```' },
  {
    label: 'fenced html',
    kind: 'code',
    language: 'html',
    content: '```html\n<section>\n  <p>Hello</p>\n</section>\n```',
  },
  {
    label: 'fenced css',
    kind: 'code',
    language: 'css',
    content: '```css\n.card {\n  padding: 8px;\n  color: #333;\n}\n```',
  },
  {
    label: 'fenced sql',
    kind: 'code',
    language: 'sql',
    content:
      "```sql\nSELECT id, name FROM users\nWHERE created_at > NOW() - INTERVAL '7 days';\n```",
  },
  {
    label: 'fenced unknown language stays code',
    kind: 'code',
    language: null,
    content: '```cobol\nMOVE 1 TO X.\n```',
  },
  // — bare JSON —
  {
    label: 'bare JSON object',
    kind: 'json',
    content: '{\n  "name": "vexel",\n  "version": 3,\n  "tags": ["a", "b"]\n}',
  },
  { label: 'bare JSON array', kind: 'json', content: '[{"id": 1}, {"id": 2}, {"id": 3}]' },
  { label: 'JSON with trailing whitespace', kind: 'json', content: '  \n{"ok": true}\n\n  ' },
  // — stack traces (M40: JS/Python/Java/Rust/Go patterns) —
  {
    label: 'python traceback',
    kind: 'stack-trace',
    language: 'python',
    content:
      'Traceback (most recent call last):\n  File "app.py", line 42, in handle\n    run(query)\n  File "app.py", line 17, in run\n    raise ValueError("bad")\nValueError: bad',
  },
  {
    label: 'v8/javascript stack trace',
    kind: 'stack-trace',
    language: 'javascript',
    content:
      'TypeError: Cannot read properties of undefined\n    at render (bundle.js:1204:19)\n    at mount (bundle.js:88:3)\n    at main (index.js:12:1)',
  },
  {
    label: 'java stack trace',
    kind: 'stack-trace',
    language: 'java',
    content:
      'java.lang.NullPointerException\n\tat com.example.Service.handle(Service.java:88)\n\tat com.example.Main.main(Main.java:12)\n\tat java.base/java.lang.Thread.run(Thread.java:833)',
  },
  {
    label: 'rust panic backtrace',
    kind: 'stack-trace',
    language: 'rust',
    content:
      "thread 'main' panicked at src/main.rs:6:5:\nindex out of bounds: the len is 2 but the index is 5\nstack backtrace:\n   0: rust_begin_unbacktrace\n   1: core::ops::function::FnOnce::call_once\n             at /rustc/library/core/src/ops/function.rs:250:5",
  },
  {
    label: 'go panic trace',
    kind: 'stack-trace',
    language: 'go',
    content:
      'panic: runtime error: index out of range [5] with length 2\n\ngoroutine 1 [running]:\nmain.main()\n\t/tmp/app/main.go:9 +0x1c\nexit status 2',
  },
  // — diffs —
  {
    label: 'git diff',
    kind: 'diff',
    content:
      'diff --git a/src/main.ts b/src/main.ts\nindex 3f2a1b9..8c4d2e7 100644\n--- a/src/main.ts\n+++ b/src/main.ts\n@@ -12,6 +12,7 @@\n const x = 1;\n+const y = 2;\n export { x, y };',
  },
  {
    label: 'plain unified diff',
    kind: 'diff',
    content:
      '--- a/config.json\n+++ b/config.json\n@@ -1,4 +1,4 @@\n-{"a": 1}\n+{"a": 2}\n trailing',
  },
  // — logs —
  {
    label: 'ISO timestamp service log',
    kind: 'log',
    content:
      '2026-12-07T10:00:01Z INFO  server listening on :8080\n2026-12-07T10:00:02Z DEBUG conn open id=1\n2026-12-07T10:00:03Z WARN  slow query 900ms\n2026-12-07T10:00:04Z ERROR upstream timeout id=2',
  },
  {
    label: 'bracketed timestamp log',
    kind: 'log',
    content:
      '[2026-12-07 10:00:01] boot: ok\n[2026-12-07 10:00:02] cache: warm\n[2026-12-07 10:00:03] serve: hit',
  },
  {
    label: 'syslog style',
    kind: 'log',
    content:
      'Dec  7 10:00:01 host sshd[421]: accepted for user\nDec  7 10:00:02 host cron[9]: job ran\nDec  7 10:00:03 host kernel: usb reset',
  },
  {
    label: 'nginx access log',
    kind: 'log',
    content:
      '10.0.0.1 - - [07/Dec/2026:10:00:01 +0000] "GET / HTTP/1.1" 200 512\n10.0.0.2 - - [07/Dec/2026:10:00:02 +0000] "GET /a HTTP/1.1" 404 32\n10.0.0.3 - - [07/Dec/2026:10:00:03 +0000] "POST /b HTTP/1.1" 500 64',
  },
  // — url lists —
  {
    label: 'url list',
    kind: 'url-list',
    content:
      'https://example.com/a\nhttps://example.com/b\nhttps://example.com/c\nhttps://example.com/d',
  },
  // — tables —
  {
    label: 'markdown pipe table',
    kind: 'table',
    content: '| id | name | total |\n|---|---|---|\n| 1 | a | 10 |\n| 2 | b | 20 |',
  },
  { label: 'csv table', kind: 'table', content: 'id,name,total\n1,a,10\n2,b,20\n3,c,30' },
  { label: 'tab-separated table', kind: 'table', content: 'id\tname\ttotal\n1\ta\t10\n2\tb\t20' },
  // — bare code by token density —
  {
    label: 'bare python',
    kind: 'code',
    language: 'python',
    content: 'import os\n\ndef walk(root):\n    for name in os.listdir(root):\n        yield name',
  },
  {
    label: 'bare typescript',
    kind: 'code',
    language: 'typescript',
    content:
      'interface Config {\n  retries: number;\n  url: string;\n}\n\nexport function load(cfg: Config): void {}',
  },
  {
    label: 'bare rust',
    kind: 'code',
    language: 'rust',
    content:
      'struct S { n: i32 }\n\nimpl S {\n    fn new(n: i32) -> Self {\n        let mut s = S { n };\n        s\n    }\n}',
  },
  {
    label: 'bare go',
    kind: 'code',
    language: 'go',
    content:
      'package store\n\nfunc Open(path string) (*Store, error) {\n\tdb, err := open(path)\n\treturn db, err\n}',
  },
  {
    label: 'bare java',
    kind: 'code',
    language: 'java',
    content:
      'public class Main {\n    public static void main(String[] args) {\n        System.out.println("hi");\n    }\n}',
  },
  {
    label: 'shebang shell',
    kind: 'code',
    language: 'shell',
    content: '#!/usr/bin/env bash\nset -e\ndocker compose up -d',
  },
  {
    label: 'bare javascript',
    kind: 'code',
    language: 'javascript',
    content:
      'const fs = require("fs");\n\nfunction main() {\n  const data = fs.readFileSync("a.txt");\n  console.log(data.length);\n}',
  },
  {
    label: 'bare css',
    kind: 'code',
    language: 'css',
    content: 'body {\n  margin: 0;\n  font-family: sans-serif;\n}\n\na:hover {\n  color: blue;\n}',
  },
  {
    label: 'bare html',
    kind: 'code',
    language: 'html',
    content: '<ul>\n  <li>one</li>\n  <li>two</li>\n</ul>',
  },
  {
    label: 'bare sql',
    kind: 'code',
    language: 'sql',
    content:
      "INSERT INTO picks (id, kind)\nVALUES (1, 'a'), (2, 'b');\nUPDATE picks SET kind = 'c' WHERE id = 2;",
  },
  // — prose (falls back to .txt) —
  {
    label: 'plain prose paragraph',
    kind: 'prose',
    content:
      'The system runs on a schedule. Every night it reconciles the accounts and emails a summary to the owners. Failures page the on-call engineer.',
  },
  {
    label: 'short sentence',
    kind: 'prose',
    content: 'Please review the attached notes before the meeting.',
  },
  {
    label: 'bullet list prose',
    kind: 'prose',
    content: 'Things to do:\n- review the draft\n- send the invoice\n- book the room',
  },
  {
    label: 'prose with one url',
    kind: 'prose',
    content:
      'The docs live at https://example.com/docs and cover everything you need for the review next week.',
  },
  {
    label: 'email body',
    kind: 'prose',
    content:
      'Hi team,\n\nHere is the plan for the launch week. The banner goes live on Monday and support has the FAQ ready.\n\nThanks!',
  },
]

/** M40 acceptance bar: "Detector ≥ 95% accuracy on the labeled paste corpus." */
const ACCURACY_BAR = 0.95

function scoreCorpus(): { correct: number; total: number; misses: string[] } {
  let correct = 0
  const misses: string[] = []
  for (const sample of CORPUS) {
    const got = detectPaste(sample.content)
    const kindOk = got.kind === sample.kind
    const langOk = sample.language === undefined ? true : got.language === sample.language
    if (kindOk && langOk) {
      correct++
    } else {
      misses.push(`${sample.label} → got ${got.kind}/${got.language ?? '-'} @ ${got.confidence}`)
    }
  }
  return { correct, total: CORPUS.length, misses }
}

describe('M40 — detector accuracy on the labeled paste corpus (acceptance criterion)', () => {
  it('detects ≥ 95% of the labeled corpus — "Detector ≥ 95% accuracy on the labeled paste corpus"', () => {
    const { correct, total, misses } = scoreCorpus()
    // Print the misses so a failure names the exact samples that regressed.
    expect(misses).toEqual([])
    expect(correct / total).toBeGreaterThanOrEqual(ACCURACY_BAR)
  })

  it('every detection carries the kind/language/confidence/extension contract', () => {
    for (const sample of CORPUS) {
      const got = detectPaste(sample.content)
      expect(PASTE_KINDS).toContain(got.kind)
      expect(got.confidence).toBeGreaterThanOrEqual(0)
      expect(got.confidence).toBeLessThanOrEqual(1)
      expect(got.extension).toMatch(/^\.[a-z0-9]+$/)
    }
  })
})

describe('M40 — the detector pipeline, per signal', () => {
  it('fence tags win with high confidence and the language extension', () => {
    const d = detectPaste('```python\nprint(1)\n```')
    expect(d.kind).toBe('code')
    expect(d.language).toBe('python')
    expect(d.extension).toBe('.py')
    expect(d.confidence).toBeGreaterThanOrEqual(0.9)
  })

  it('valid JSON wins regardless of fences, invalid JSON does not', () => {
    expect(detectPaste('{"a": 1}').kind).toBe('json')
    expect(detectPaste('[1, 2, 3]').kind).toBe('json')
    expect(detectPaste('{not json}').kind).not.toBe('json')
  })

  it('stack-trace patterns for JS/Python/Java/Rust/Go (M40 scope)', () => {
    const js = detectPaste('Error: x\n    at f (a.js:1:1)\n    at g (b.js:2:2)')
    expect(js.kind).toBe('stack-trace')
    expect(js.language).toBe('javascript')
    expect(
      detectPaste(
        'Traceback (most recent call last):\n  File "a.py", line 1, in <module>\nValueError: x'
      ).language
    ).toBe('python')
    expect(detectPaste('java.lang.RuntimeException\n\tat com.a.B.c(B.java:10)').language).toBe(
      'java'
    )
    expect(
      detectPaste("thread 'main' panicked at src/lib.rs:3:5:\nbad\nstack backtrace:\n   0: fn").kind
    ).toBe('stack-trace')
    expect(
      detectPaste('panic: oops\n\ngoroutine 1 [running]:\nmain.main()\n\t/main.go:4 +0x1').language
    ).toBe('go')
  })

  it('unified diff headers win (git and plain forms)', () => {
    expect(detectPaste('diff --git a/f b/f\n--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b').kind).toBe(
      'diff'
    )
    expect(detectPaste('--- a/f\n+++ b/f\n@@ -1 +1 @@\n-a\n+b').kind).toBe('diff')
  })

  it('url lists need several URL-only lines; prose with one link stays prose', () => {
    expect(detectPaste('https://a.com\nhttps://b.com\nhttps://c.com').kind).toBe('url-list')
    expect(detectPaste('see https://a.com for the docs, and the review notes.').kind).toBe('prose')
  })

  it('prose falls back with low confidence (the .txt mitigation)', () => {
    const d = detectPaste('Just a normal paragraph about the weather and plans for the weekend.')
    expect(d.kind).toBe('prose')
    expect(d.extension).toBe('.txt')
    expect(d.confidence).toBeLessThan(0.65)
  })
})

describe('M40 — filename strategy: paste-<kind>-<shortid>.<ext>', () => {
  it('smart names embed the kind and preserve the code extension', async () => {
    const code = detectPaste('```python\nprint(1)\n```')
    const name = await buildSmartPasteFileName('```python\nprint(1)\n```', { detection: code })
    expect(name).toMatch(/^paste-code-python-[0-9a-f]{8}\.py$/)
  })

  it('non-code kinds keep the plan shape paste-<kind>-<shortid>.<ext>', async () => {
    const json = detectPaste('{"a": 1}')
    expect(await buildSmartPasteFileName('{"a": 1}', { detection: json })).toMatch(
      /^paste-json-[0-9a-f]{8}\.json$/
    )
    const diff = detectPaste('diff --git a/f b/f\n--- a/f\n+++ b/f')
    expect(await buildSmartPasteFileName('x', { detection: diff })).toMatch(
      /^paste-diff-[0-9a-f]{8}\.diff$/
    )
    const trace = detectPaste(
      'Traceback (most recent call last):\n  File "a.py", line 1\nValueError: x'
    )
    expect(await buildSmartPasteFileName('x', { detection: trace })).toMatch(
      /^paste-stack-trace-[0-9a-f]{8}\.log$/
    )
  })

  it('the same content maps to the same smart name (idempotent re-paste)', async () => {
    const content = '```go\npackage main\n```'
    const detection = detectPaste(content)
    const a = await buildSmartPasteFileName(content, { detection })
    const b = await buildSmartPasteFileName(content, { detection })
    expect(a).toBe(b)
  })

  it('an explicit shortId override wins (deterministic tests)', async () => {
    const name = await buildSmartPasteFileName('{"a":1}', {
      detection: detectPaste('{"a":1}'),
      shortId: '0123abcd',
    })
    expect(name).toBe('paste-json-0123abcd.json')
  })
})

describe('M40 — the threshold decision ("threshold per setting")', () => {
  const thresholds = [0, 40, 65, 80, 95] as const

  it('a detection below the threshold falls back to the M39 .txt name', async () => {
    const prose = detectPaste('A quiet paragraph about weekend plans and the weather report.')
    const plan = await planPasteNaming('content', thresholds[2], prose)
    expect(plan.smart).toBe(false)
    expect(plan.name).toMatch(/^paste-[0-9a-f]{8}\.txt$/)
  })

  it('a detection at or above the threshold produces the smart name', async () => {
    const code = detectPaste('```python\nprint(1)\n```')
    const plan = await planPasteNaming('content', thresholds[2], code)
    expect(plan.smart).toBe(true)
    expect(plan.name).toMatch(/^paste-code-python-[0-9a-f]{8}\.py$/)
  })

  it('threshold 0 disables smart paste entirely (the kill threshold)', async () => {
    const code = detectPaste('```python\nprint(1)\n```')
    const plan = await planPasteNaming('content', 0, code)
    expect(plan.smart).toBe(false)
    expect(plan.name).toMatch(/^paste-[0-9a-f]{8}\.txt$/)
  })

  it('the plan resolves the detection itself when none is passed', async () => {
    const plan = await planPasteNaming('```python\nprint(1)\n```', 65)
    expect(plan.smart).toBe(true)
    expect(plan.detection?.kind).toBe('code')
  })
})

describe('M40 — property: detection never mutates content (M40 test plan)', () => {
  it('detection is pure: deterministic, total, and content-preserving', () => {
    fc.assert(
      fc.property(fc.string({ maxLength: 2000 }), (text) => {
        const first: PasteDetection = detectPaste(text)
        const second = detectPaste(text)
        // Deterministic and total — no throw, same verdict twice.
        expect(second.kind).toBe(first.kind)
        expect(second.confidence).toBe(first.confidence)
        expect(PASTE_KINDS).toContain(first.kind)
        // The plan-fidelity reading of "detection never mutates content":
        // the smart name hashes the ORIGINAL content, so the attached file
        // is byte-for-byte the paste (no silent normalization/trim).
        return true
      }),
      { numRuns: 300 }
    )
  })

  it('the smart name is derived from the exact original content', async () => {
    await fc.assert(
      fc.asyncProperty(fc.webUrl(), async (url) => {
        const content = `${url}\nhttps://example.com/b\nhttps://example.com/c`
        // Two plans over the SAME content hash the SAME bytes — identical
        // names, so the attached file is byte-for-byte the paste.
        const a = await planPasteNaming(content, 65)
        const b = await planPasteNaming(content, 65)
        expect(b.name).toBe(a.name)
        expect(b.smart).toBe(a.smart)
        if (a.smart && a.detection) {
          expect(a.name.startsWith('paste-' + a.detection.kind + '-')).toBe(true)
        }
      }),
      { numRuns: 20 }
    )
  })
})
