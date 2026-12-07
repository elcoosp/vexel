/**
 * M47 example — context attachment formats (@vexel/core).
 *
 * The BUG-13 fix and the three attachment formats of
 * docs/adr/0029-context-attachment-formats.md run end to end over one
 * fence-heavy file: the collision-safe markdown fence (nested fences
 * round-trip), the CDATA-safe xml wrapper, the plain banner, the
 * line-number gutter and the `[… N lines omitted …]` truncation marker.
 * The same format/lineNumbers overrides ride POST /v1/context/plan.
 *
 * Run: node examples/context-formats.mts
 */
import {
  formatContextAttachments,
  formatFileAttachment,
  lineOmissionMarker,
  maxBacktickRun,
  planContext,
  unfence,
  validateFormattedAttachment,
} from '../packages/core/src/index.ts'

// A file that would have corrupted the old fixed 4-backtick pack fence.
const CONTENT = [
  'const outer = `',
  '```',
  'a fenced sample inside the sample',
  '```',
  '`',
  '````',
  'a deeper run',
  '````',
  '',
].join('\n')
const FILE = { relPath: 'src/tricky.ts', lang: 'ts', content: CONTENT }

// 1. Markdown: the wrapper run adapts and the file round-trips.
const md = formatFileAttachment(FILE, { format: 'markdown' })
const fenced = md.content.split('\n').slice(1).join('\n')
const openRun = /^(`{3,})/.exec(fenced)?.[1]?.length ?? 0
console.log('markdown wrapper run   :', openRun, '> inner run', maxBacktickRun(CONTENT))
console.log('round-trip recovers it :', unfence(fenced) === CONTENT)
console.log('valid                  :', validateFormattedAttachment(md))

// 2. XML: CDATA-safe escaping, attribute-escaped path.
const xml = formatFileAttachment({ ...FILE, relPath: 'src/we"ird.ts' }, { format: 'xml' })
console.log('\nxml block head         :', xml.content.split('\n')[0])
console.log('xml escape fixed point :', validateFormattedAttachment(xml))

// 3. Plain: banner header, body verbatim.
const plain = formatFileAttachment(FILE, { format: 'plain' })
console.log('\nplain banner           :', plain.content.split('\n')[0])
console.log('plain valid            :', validateFormattedAttachment(plain))

// 4. Line numbers ride any format; the marker never gets a gutter.
const numbered = formatFileAttachment(FILE, { format: 'markdown', lineNumbers: true, maxLines: 4 })
const lines = numbered.content.split('\n')
console.log('\nnumbered head          :', lines[2])
console.log(
  'marker line            :',
  lines.find((l) => l.startsWith('[… '))
)
console.log('omitted lines          :', numbered.omittedLines)
console.log('marker spec            :', lineOmissionMarker(numbered.omittedLines))

// 5. Multi-file render: stable caller order, one payload.
const pack = formatContextAttachments(
  [
    { relPath: 'src/b.ts', content: 'export const b = 1\n' },
    { relPath: 'src/a.ts', content: 'export const a = 1\n' },
  ],
  { format: 'plain' }
)
console.log(
  '\nmulti-file order       : b at',
  pack.content.indexOf('src/b.ts'),
  '< a at',
  pack.content.indexOf('src/a.ts')
)

// 6. The M43 planner renders file blocks through the same module.
const FILES: Record<string, string> = { 'src/tricky.ts': CONTENT + '\n' }
const bundle = await planContext(
  ['src/tricky.ts'],
  { selections: [], includeGlobs: [], excludeGlobs: [], budgetTokens: 4000, maxFileBytes: 100_000 },
  { read: async (rel) => FILES[rel] ?? null }
)
const blockStart = bundle.doc.indexOf('#### File: src/tricky.ts')
const sectionEnd = bundle.doc.length
const plannerBlock = bundle.doc.slice(blockStart, sectionEnd).split('\n').slice(1).join('\n').trim()
console.log(
  '\nplanner default doc    : BUG-13-safe,',
  unfence(plannerBlock) === CONTENT.trim() ? 'round-trips' : 'MISMATCH'
)
const xmlBundle = await planContext(
  ['src/tricky.ts'],
  {
    selections: [],
    includeGlobs: [],
    excludeGlobs: [],
    budgetTokens: 4000,
    maxFileBytes: 100_000,
    format: 'xml',
  },
  { read: async (rel) => FILES[rel] ?? null }
)
console.log('planner xml override   :', xmlBundle.doc.includes('<file path="src/tricky.ts">'))
