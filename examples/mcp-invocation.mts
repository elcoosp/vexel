/**
 * M98 example — MCP tools as user-invoked context, end to end without a
 * companion: the `@mcp:` reference grammar, the schema-driven argument
 * forms, the secret-gated result preview (size / findings / truncation),
 * the provenance header + the attachment/inline composers, the
 * metadata-only shortcuts ledger and the bounded retry ladder.
 *
 * Run: node examples/mcp-invocation.mts
 */

import {
  classifyMcpFailure,
  composeMcpAttachment,
  composeMcpInline,
  parseInvocationLedger,
  parseMcpInvocationRef,
  planArgumentForm,
  planMcpRetry,
  planMcpResultPreview,
  recordInvocation,
  serializeInvocationLedger,
  topInvocationShortcuts,
} from '../packages/core/src/mcp-invocation.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. "`@mcp:` provider with schema-driven argument forms."
section('1. the @mcp: reference grammar')
const ref = parseMcpInvocationRef('@mcp:fs-tools/read-file big repo')
if (!ref.ok) throw new Error(ref.reason)
console.log(
  'parsed: server=' +
    ref.ref.server +
    ' tool=' +
    ref.ref.tool +
    ' query=' +
    JSON.stringify(ref.query)
)
const broken = parseMcpInvocationRef('@mcp:fs/')
if (broken.ok) throw new Error('an empty tool segment must refuse')
console.log('@mcp:fs/ → refused (' + broken.reason + ')')

const form = planArgumentForm({
  type: 'object',
  properties: {
    path: { type: 'string', description: 'Workspace-relative path' },
    limit: { type: 'number', default: 10 },
    mode: { type: 'string', enum: ['text', 'symbol'] },
    filter: { type: 'object', description: 'Raw filter' },
  },
  required: ['path'],
})
if (!form.ok) throw new Error(form.reason)
console.log(
  'form fields: ' +
    form.fields.map((f) => f.name + ':' + f.kind + (f.required ? '*' : '')).join(', ')
)

// ---------------------------------------------------------------------------
// 2. "Result preview with size/secret scan and truncation."
section('2. the secret-gated result preview (M18 engine)')
const dirty = 'token: ghp_012345678901234567890123456789012345\n' + 'line\n'.repeat(200)
const preview = planMcpResultPreview({ text: dirty, isError: false })
console.log(
  'action=' +
    preview.action +
    ' findings=' +
    String(preview.findings.length) +
    ' size=' +
    String(preview.sizeBytes) +
    'B tokens~' +
    String(preview.tokensEst)
)
if (preview.text.includes('ghp_0123456789'))
  throw new Error('a secret survived the default preview')
console.log('the default redact mode scrubbed the token before insert')

const blocked = planMcpResultPreview({ text: dirty, isError: false, secretMode: 'block' })
if (blocked.text !== '') throw new Error('block mode must return empty content')
console.log('block mode → EMPTY content (the structural M18 guarantee)')

// ---------------------------------------------------------------------------
// 3. "Insert as attachment or inline with provenance header."
section('3. the provenance header (attachment + inline)')
const provenance = {
  server: ref.ref.server,
  tool: ref.ref.tool,
  calledAt: '2027-04-02T10:00:00.000Z',
  durationMs: 42,
  truncated: false,
}
const attachment = composeMcpAttachment({ provenance, text: 'const answer = 42\n' })
console.log('label: ' + attachment.label)
console.log(attachment.body.split('\n').slice(0, 2).join('\n'))
const inline = composeMcpInline({ provenance, text: 'the answer' })
if (!inline.startsWith('### MCP tool result:'))
  throw new Error('the inline body lost its provenance')
console.log('inline body keeps the same header (' + inline.split('\n')[0] + ')')

// ---------------------------------------------------------------------------
// 4. "Remember frequent invocations as shortcuts."
section('4. the metadata-only shortcuts ledger')
let ledger = parseInvocationLedger('')
ledger = recordInvocation(ledger, 'fs-tools', 'read-file', 1000)
ledger = recordInvocation(ledger, 'fs-tools', 'read-file', 2000)
ledger = recordInvocation(ledger, 'git', 'diff', 3000)
const raw = serializeInvocationLedger(ledger)
const round = parseInvocationLedger(raw)
const top = topInvocationShortcuts(round, 4)
console.log(
  'shortcuts: ' + top.map((s) => s.server + '/' + s.tool + ' ×' + String(s.count)).join(', ')
)
if (JSON.parse(raw).entries.some((e: { tool?: string }) => e.tool === undefined)) {
  throw new Error('the ledger must stay schema-shaped')
}
console.log('ledger carries names/counts only — no tool output, no arguments')

// ---------------------------------------------------------------------------
// 5. "Error handling and retries." (bounded, caller-driven)
section('5. the failure taxonomy + the bounded retry ladder')
const grant = classifyMcpFailure({ ok: false, error: { code: 'E_GRANT', message: 'no grant' } })
const timeout = classifyMcpFailure({
  ok: false,
  error: { code: 'E_TIMEOUT', message: 'tools/call timed out after 10000 ms' },
})
console.log('grant denial: kind=' + grant.kind + ' retryable=' + String(grant.retryable))
console.log('timeout:      kind=' + timeout.kind + ' retryable=' + String(timeout.retryable))
if (grant.retryable || !timeout.retryable) throw new Error('the taxonomy must be honest')
for (let attempt = 1; attempt <= 4; attempt++) {
  const plan = planMcpRetry(attempt)
  console.log(
    'attempt ' +
      String(attempt) +
      ' → ' +
      (plan.exhausted ? 'exhausted (report, do not retry)' : String(plan.delayMs) + ' ms')
  )
}
console.log('\nEvery step above is a pure planner: the surface fires on a user press —')
console.log('no background autonomous tool loops.')
