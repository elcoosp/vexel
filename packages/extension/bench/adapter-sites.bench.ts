/**
 * M156/M157/M158/M159 budget bench (milestones/M156.md, milestones/M157.md,
 * milestones/M158.md, milestones/M159.md) — the site adapters beyond AI
 * Mode.
 *
 * The registry dispatch and the new adapters run on every boot and inside
 * the feature `when` predicates, and the conformance suite re-runs over
 * the new fixture corpora — the cost must stay invisible. Measures, over
 * 400 iterations each, the p95 of (per adapter, gemini today; chatgpt
 * joins with M157, claude with M158, perplexity with M159):
 * 1. the host dispatch (`detectAdapterFromUrl`) — runs in the loader gate
 *    and the boot registry,
 * 2. adapter construction over a fixture document,
 * 3. `turns()` over the multi-turn fixture,
 * 4. `responseModel()` over the same fixture,
 * 5. the full conformance run over the adapter.
 *
 * Budgets (aligned with adapter.bench / adapter-sdk.bench): the URL
 * dispatch ≤ 0.02 ms p95 (M7 `when`-predicate budget), construction and
 * single adapter queries ≤ 0.5 ms p95, the response model ≤ 0.5 ms p95,
 * the full conformance run ≤ 5 ms p95.
 *
 * Run: `pnpm bench` (root) or `node packages/extension/bench/adapter-sites.bench.ts`.
 */
import { readFileSync } from 'node:fs'
import path from 'node:path'
import { performance } from 'node:perf_hooks'

import { parseHTML } from 'linkedom'

import { createChatGptAdapter, detectChatGptFromUrl } from '../src/adapters/chatgpt/index.ts'
import { createClaudeAdapter, detectClaudeFromUrl } from '../src/adapters/claude/index.ts'
import { createGeminiAdapter, detectGeminiFromUrl } from '../src/adapters/gemini/index.ts'
import {
  createPerplexityAdapter,
  detectPerplexityFromUrl,
} from '../src/adapters/perplexity/index.ts'
import { detectAdapterFromUrl } from '../src/adapters/registry.ts'
import type { SiteAdapter } from '../src/adapters/types.ts'
import { toV2 } from '../src/adapters/v2/contract.ts'
import { runConformance } from '../src/adapters/v2/conformance.ts'

const ITERATIONS = 400

function percentile(samples: number[], p: number): number {
  const sorted = [...samples].sort((a, b) => a - b)
  return sorted[Math.min(sorted.length - 1, Math.floor((sorted.length * p) / 100))] ?? 0
}

function measure(fn: () => void): number[] {
  const samples: number[] = []
  for (let i = 0; i < ITERATIONS; i++) {
    const t0 = performance.now()
    fn()
    samples.push(performance.now() - t0)
  }
  return samples
}

function check(name: string, samples: number[], budgetMs: number): void {
  const p95 = percentile(samples, 95)
  const verdict = p95 <= budgetMs ? 'OK' : 'FAIL'
  console.log(`${verdict}  ${name}: p95 ${p95.toFixed(4)} ms (budget ${budgetMs} ms)`)
  if (p95 > budgetMs) process.exitCode = 1
}

const FIXTURES = path.resolve(import.meta.dirname, '../../testkit/fixtures')

/** The gemini corpus shape (packages/testkit/fixtures, M156). */
function geminiDoc(turns: number): Document {
  const parts: string[] = []
  for (let i = 0; i < turns; i++) {
    parts.push(
      `<user-query data-turn-visible="true"><query-text>Question ${i} about vite config</query-text></user-query>` +
        `<model-response><response-container><message-content>` +
        `<p>Answer ${i} with details about vite config.</p>` +
        `<div class="code-container"><pre><code class="language-python">print(${i})</code></pre></div>` +
        `</message-content><div class="response-footer"><button data-test-id="copy-button"></button></div>` +
        `</response-container></model-response>`
    )
  }
  return parseHTML(
    `<!doctype html><html><body><chat-window><conversation-container>${parts.join('')}</conversation-container>` +
      `<input-area-container><rich-textarea><div class="ql-editor" contenteditable="true" role="textbox"></div></rich-textarea>` +
      `<div class="button-container"><button aria-label="Send message"></button></div></input-area-container>` +
      `</chat-window></body></html>`
  ).document
}

/** The chatgpt corpus shape (packages/testkit/fixtures, M157). */
function chatgptDoc(turns: number): Document {
  const parts: string[] = []
  for (let i = 0; i < turns; i++) {
    parts.push(
      `<article data-testid="conversation-turn-${i + 1}">` +
        `<div data-message-author-role="user" data-message-id="m-${2 * i + 1}"><div class="whitespace-pre-wrap">Question ${i} about vite config</div></div>` +
        `<div data-message-author-role="assistant" data-message-id="m-${2 * i + 2}"><div class="markdown">` +
        `<p>Answer ${i} with details about vite config.</p>` +
        `<div class="code-block-container"><pre><code class="language-python">print(${i})</code></pre></div>` +
        `</div></div>` +
        `<div class="conversation-actions"><button data-testid="copy-turn-action-button"></button></div>` +
        `</article>`
    )
  }
  return parseHTML(
    `<!doctype html><html><body><main class="chat-thread">${parts.join('')}` +
      `<form><div id="prompt-textarea" contenteditable="true" role="textbox"></div>` +
      `<button data-testid="send-button"></button></form></main></body></html>`
  ).document
}

/** The claude corpus shape (packages/testkit/fixtures, M158): flat sibling
 * messages — the turn root IS the assistant message, paired with the
 * preceding user message. */
function claudeDoc(turns: number): Document {
  const parts: string[] = []
  for (let i = 0; i < turns; i++) {
    parts.push(
      `<div data-testid="user-message"><div class="font-user-message">Question ${i} about vite config</div></div>` +
        `<div data-testid="assistant-message"><div class="font-claude-message">` +
        `<p>Answer ${i} with details about vite config.</p>` +
        `<div class="code-block-container"><pre><code class="language-python">print(${i})</code></pre></div>` +
        `</div><div data-testid="message-actions"><button data-testid="copy-action"></button></div>` +
        `</div>`
    )
  }
  return parseHTML(
    `<!doctype html><html><body><main class="conversation-container">${parts.join('')}` +
      `<form><div class="ProseMirror" contenteditable="true" role="textbox"></div>` +
      `<button data-testid="send-button"></button></form></main></body></html>`
  ).document
}

/** The perplexity corpus shape (packages/testkit/fixtures, M159): one
 * thread item per exchange (query + answer + action row), the citation
 * tray inside the answer body. */
function perplexityDoc(turns: number): Document {
  const parts: string[] = []
  for (let i = 0; i < turns; i++) {
    parts.push(
      `<div data-testid="thread-item">` +
        `<div data-testid="thread-item-query">Question ${i} about vite config</div>` +
        `<div data-testid="thread-item-answer"><p>Answer ${i} with details about vite config.</p>` +
        `<div class="code-block-container"><pre><code class="language-python">print(${i})</code></pre></div>` +
        `<div data-testid="citation-sources" role="list"><div role="listitem">` +
        `<a href="/source/vite-${i}">Vite source ${i}</a></div></div>` +
        `</div>` +
        `<div data-testid="thread-item-actions"><button data-testid="copy-action"></button></div>` +
        `</div>`
    )
  }
  return parseHTML(
    `<!doctype html><html><body><main class="thread-container">${parts.join('')}` +
      `<form><div data-testid="composer-textbox" contenteditable="true" role="textbox"></div>` +
      `<button data-testid="submit-button"></button></form></main></body></html>`
  ).document
}

// ---------------------------------------------------------------------------
// M156 — the gemini adapter
// ---------------------------------------------------------------------------

// 1. The host dispatch (the loader gate mirrors this rule).
check(
  'detectAdapterFromUrl (gemini host)',
  measure(() => detectAdapterFromUrl('https://gemini.google.com/app')),
  0.02
)
check(
  'detectGeminiFromUrl (account path)',
  measure(() => detectGeminiFromUrl('https://gemini.google.com/u/1/app')),
  0.02
)

// 2. Adapter construction over the fixture corpus shape (the document is
//    pre-built — the parser cost is the fixture pipeline's, not the
//    adapter's).
const constructionDoc = geminiDoc(2)
check(
  'createGeminiAdapter (fixture document)',
  measure(() => createGeminiAdapter({ doc: constructionDoc }).dispose()),
  0.5
)

// 3. The adapter queries on the hot paths (features poll turns per frame).
const gemini = createGeminiAdapter({ doc: geminiDoc(30) })
gemini.detect()
check(
  'gemini turns() (30-turn fixture)',
  measure(() => gemini.turns()),
  0.5
)
check(
  'gemini codeCards() (30-turn fixture)',
  measure(() => gemini.codeCards()),
  0.5
)
// The M49 budget: per-turn build ≤ 0.5 ms p95, a 30-turn thread model
// ≤ 5 ms p95 (response-model.bench.ts) — the full model follows the
// 30-turn budget, not the per-turn one.
check(
  'gemini responseModel() (30-turn fixture)',
  measure(() => gemini.responseModel()),
  5
)

// 4. The conformance run over the committed gemini fixture (CI re-runs it
//    on every bootstrap — the M155 budget applies unchanged).
const geminiFixtureDoc = parseHTML(
  readFileSync(path.join(FIXTURES, 'gemini-basic-2-turn.html'), 'utf8')
).document
const geminiFixtureAdapter: SiteAdapter = createGeminiAdapter({ doc: geminiFixtureDoc })
check(
  'runConformance (gemini adapter, one fixture)',
  measure(() => runConformance(toV2(geminiFixtureAdapter))),
  5
)
gemini.dispose()
geminiFixtureAdapter.dispose()

// ---------------------------------------------------------------------------
// M157 — the chatgpt adapter
// ---------------------------------------------------------------------------

// 1. The host dispatch (the loader gate mirrors this rule).
check(
  'detectAdapterFromUrl (chatgpt host)',
  measure(() => detectAdapterFromUrl('https://chatgpt.com/c/abc123')),
  0.02
)
check(
  'detectChatGptFromUrl (legacy redirect host)',
  measure(() => detectChatGptFromUrl('https://chat.openai.com/')),
  0.02
)

// 2. Adapter construction over the fixture corpus shape (the document is
//    pre-built — the parser cost is the fixture pipeline's, not the
//    adapter's).
const chatgptConstructionDoc = chatgptDoc(2)
check(
  'createChatGptAdapter (fixture document)',
  measure(() => createChatGptAdapter({ doc: chatgptConstructionDoc }).dispose()),
  0.5
)

// 3. The adapter queries on the hot paths (features poll turns per frame).
const chatgpt = createChatGptAdapter({ doc: chatgptDoc(30) })
chatgpt.detect()
check(
  'chatgpt turns() (30-turn fixture)',
  measure(() => chatgpt.turns()),
  0.5
)
check(
  'chatgpt codeCards() (30-turn fixture)',
  measure(() => chatgpt.codeCards()),
  0.5
)
// The M49 budget: per-turn build ≤ 0.5 ms p95, a 30-turn thread model
// ≤ 5 ms p95 (response-model.bench.ts) — the full model follows the
// 30-turn budget, not the per-turn one.
check(
  'chatgpt responseModel() (30-turn fixture)',
  measure(() => chatgpt.responseModel()),
  5
)

// 4. The conformance run over the committed chatgpt fixture (CI re-runs it
//    on every bootstrap — the M155 budget applies unchanged).
const chatgptFixtureDoc = parseHTML(
  readFileSync(path.join(FIXTURES, 'chatgpt-basic-2-turn.html'), 'utf8')
).document
const chatgptFixtureAdapter: SiteAdapter = createChatGptAdapter({ doc: chatgptFixtureDoc })
check(
  'runConformance (chatgpt adapter, one fixture)',
  measure(() => runConformance(toV2(chatgptFixtureAdapter))),
  5
)
chatgpt.dispose()
chatgptFixtureAdapter.dispose()

// ---------------------------------------------------------------------------
// M158 — the claude adapter
// ---------------------------------------------------------------------------

// 1. The host dispatch (the loader gate mirrors this rule).
check(
  'detectAdapterFromUrl (claude host)',
  measure(() => detectAdapterFromUrl('https://claude.ai/chat/abc123')),
  0.02
)
check(
  'detectClaudeFromUrl (chat path)',
  measure(() => detectClaudeFromUrl('https://claude.ai/chat/abc123')),
  0.02
)

// 2. Adapter construction over the fixture corpus shape (the document is
//    pre-built — the parser cost is the fixture pipeline's, not the
//    adapter's).
const claudeConstructionDoc = claudeDoc(2)
check(
  'createClaudeAdapter (fixture document)',
  measure(() => createClaudeAdapter({ doc: claudeConstructionDoc }).dispose()),
  0.5
)

// 3. The adapter queries on the hot paths (features poll turns per frame).
const claude = createClaudeAdapter({ doc: claudeDoc(30) })
claude.detect()
check(
  'claude turns() (30-turn fixture)',
  measure(() => claude.turns()),
  0.5
)
check(
  'claude codeCards() (30-turn fixture)',
  measure(() => claude.codeCards()),
  0.5
)
// The M49 budget: per-turn build ≤ 0.5 ms p95, a 30-turn thread model
// ≤ 5 ms p95 (response-model.bench.ts) — the full model follows the
// 30-turn budget, not the per-turn one.
check(
  'claude responseModel() (30-turn fixture)',
  measure(() => claude.responseModel()),
  5
)

// 4. The conformance run over the committed claude fixture (CI re-runs it
//    on every bootstrap — the M155 budget applies unchanged).
const claudeFixtureDoc = parseHTML(
  readFileSync(path.join(FIXTURES, 'claude-basic-2-turn.html'), 'utf8')
).document
const claudeFixtureAdapter: SiteAdapter = createClaudeAdapter({ doc: claudeFixtureDoc })
check(
  'runConformance (claude adapter, one fixture)',
  measure(() => runConformance(toV2(claudeFixtureAdapter))),
  5
)
claude.dispose()
claudeFixtureAdapter.dispose()

// ---------------------------------------------------------------------------
// M159 — the perplexity adapter
// ---------------------------------------------------------------------------

// 1. The host dispatch (the loader gate mirrors this rule).
check(
  'detectAdapterFromUrl (perplexity host)',
  measure(() => detectAdapterFromUrl('https://perplexity.ai/search?q=vite')),
  0.02
)
check(
  'detectPerplexityFromUrl (search path)',
  measure(() => detectPerplexityFromUrl('https://perplexity.ai/search?q=vite')),
  0.02
)

// 2. Adapter construction over the fixture corpus shape (the document is
//    pre-built — the parser cost is the fixture pipeline's, not the
//    adapter's).
const perplexityConstructionDoc = perplexityDoc(2)
check(
  'createPerplexityAdapter (fixture document)',
  measure(() => createPerplexityAdapter({ doc: perplexityConstructionDoc }).dispose()),
  0.5
)

// 3. The adapter queries on the hot paths (features poll turns per frame).
const perplexity = createPerplexityAdapter({ doc: perplexityDoc(30) })
perplexity.detect()
check(
  'perplexity turns() (30-turn fixture)',
  measure(() => perplexity.turns()),
  0.5
)
check(
  'perplexity codeCards() (30-turn fixture)',
  measure(() => perplexity.codeCards()),
  0.5
)
// The M49 budget: per-turn build ≤ 0.5 ms p95, a 30-turn thread model
// ≤ 5 ms p95 (response-model.bench.ts) — the full model follows the
// 30-turn budget, not the per-turn one.
check(
  'perplexity responseModel() (30-turn fixture)',
  measure(() => perplexity.responseModel()),
  5
)

// 4. The conformance run over the committed perplexity fixture (CI re-runs
//    it on every bootstrap — the M155 budget applies unchanged).
const perplexityFixtureDoc = parseHTML(
  readFileSync(path.join(FIXTURES, 'perplexity-basic-2-turn.html'), 'utf8')
).document
const perplexityFixtureAdapter: SiteAdapter = createPerplexityAdapter({ doc: perplexityFixtureDoc })
check(
  'runConformance (perplexity adapter, one fixture)',
  measure(() => runConformance(toV2(perplexityFixtureAdapter))),
  5
)
perplexity.dispose()
perplexityFixtureAdapter.dispose()
