/**
 * M113 example — the prompt rewrite assist without a browser.
 *
 * Drives the pure tables the background route and the rewrite card share:
 * the clarity checks (missing goal / constraints / expected output), the
 * deterministic scaffold engine (the user's prose preserved VERBATIM, the
 * code fences and @file // /skill tokens byte-identical — M113 acceptance
 * criterion "Rewrites preserve code and attachments verbatim."), the
 * verbatim guard over an AI-shaped reply, the M94 LCS diff the card
 * renders, the explicit accept/reject decision ("No change applied
 * without explicit accept."), the opt-in + 2 s deadline plan, and the
 * local accept/reject learning ledger.
 *
 * A real deployment runs the AI tier through the M105 `ai.run` seam with
 * the 2000 ms deadline; this example runs the identical pure path offline.
 *
 * Run: node examples/prompt-rewrite.mts
 */
import {
  analyzePromptClarity,
  buildRewritePrompt,
  buildScaffoldSuggestion,
  emptyRewriteFeedback,
  planRewriteDecision,
  planRewriteRun,
  recordFeedback,
  splitPromptSegments,
  tuneFindings,
  verifyVerbatimSegments,
  type RewriteFeedbackLedgerV1,
} from '../packages/extension/src/features/prompt-rewrite.ts'

// 1. The segmentation: prose vs the verbatim segments.
const DRAFT =
  'How do I write a retry loop for the service worker fetch handler?\n' +
  '```\nwhile (true) { await fetch(url) }\n```\n' +
  'keep @src/retry.ts working and use /skill tests'
for (const segment of splitPromptSegments(DRAFT)) {
  console.log(segment.kind.padEnd(11), JSON.stringify(segment.text.slice(0, 60)))
}

// 2. The clarity findings.
const analysis = analyzePromptClarity(DRAFT)
console.log(
  '\nfindings:',
  analysis.findings.map((f) => f.code)
)

// 3. The run plan: the opt-in gate and the 2 s deadline.
console.log(
  '\nrun plan (AI tier on, rewriter available):',
  planRewriteRun(
    { text: DRAFT, timeoutMs: 10_000 },
    {
      rewriteEnabled: true,
      aiEnabled: true,
      rewriter: 'available',
      promptApi: 'unavailable',
    }
  )
)
console.log(
  'run plan (offline):',
  planRewriteRun(
    { text: DRAFT },
    {
      rewriteEnabled: true,
      aiEnabled: false,
      rewriter: 'unavailable',
      promptApi: 'unavailable',
    }
  )
)
console.log(
  'run plan (opt-in off):',
  planRewriteRun(
    { text: DRAFT },
    {
      rewriteEnabled: false,
      aiEnabled: false,
      rewriter: 'unavailable',
      promptApi: 'unavailable',
    }
  )
)

// 4. The AI path's instruction template (verbatim-ruled, language-preserving).
console.log('\nAI prompt template:\n' + buildRewritePrompt(DRAFT, 'fr').split('\n')[0])

// 5. The verbatim guard over an AI-shaped reply: one that keeps every
// verbatim segment passes; one that dropped the code block fails.
const goodReply =
  'Goal:\nWrite a cancellable retry loop for the fetch handler.\n\n```\nwhile (true) { await fetch(url) }\n```\nkeep @src/retry.ts working and use /skill tests'
const badReply = 'Goal:\nA rewritten prompt with the code dropped.'
console.log('\nguard (kept verbatim):', verifyVerbatimSegments(DRAFT, goodReply))
console.log('guard (dropped code):', verifyVerbatimSegments(DRAFT, badReply))

// 6. The scaffold suggestion + the M94 LCS diff the card renders.
const suggestion = buildScaffoldSuggestion(DRAFT, {})
console.log('\nscaffold rationale:', suggestion?.rationale)
console.log('scaffold rewritten:\n' + (suggestion?.rewritten ?? ''))
console.log('\ndiff lines:')
for (const line of suggestion?.diff ?? []) {
  const mark = line.kind === 'added' ? '+ ' : line.kind === 'removed' ? '- ' : '  '
  console.log(mark + line.text)
}

// 7. Acceptance 1: the explicit decision — reject discards everything.
const accepted = planRewriteDecision('accept', suggestion!)
const rejected = planRewriteDecision('reject', suggestion!)
console.log(
  '\naccept:',
  accepted.action,
  '— text head:',
  JSON.stringify(accepted.text.split('\n')[0])
)
console.log('reject:', rejected.action, '— carries text?', 'text' in rejected)

// 8. The local learning ledger: rejections tune the style.
let ledger: RewriteFeedbackLedgerV1 = emptyRewriteFeedback()
ledger = recordFeedback(ledger, ['missing-goal'], true, 1)
for (let i = 2; i <= 5; i++) ledger = recordFeedback(ledger, ['missing-goal'], false, i)
for (let i = 1; i <= 5; i++) ledger = recordFeedback(ledger, ['missing-output'], true, i)
const tuned = tuneFindings(ledger, [
  { code: 'missing-goal' },
  { code: 'missing-constraints' },
  { code: 'missing-output' },
])
console.log('\nafter the ledger:', {
  kept: tuned.findings.map((f) => f.code),
  suppressed: tuned.suppressed,
  entries: ledger.entries.length,
})
