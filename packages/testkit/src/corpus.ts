/**
 * M8 — the fixture corpus builders.
 *
 * Every page part is assembled from {@link ANCHORS}, which derives each
 * attribute/class from the adapter's selector table — the corpus carries no
 * new Google literal (see docs/adr/0005). The scenario table covers the
 * milestone matrix: 1-turn, 30-turn, streaming mid-way, truncated code,
 * heredoc, SQL, tables, citations, error states, dark theme, six UI
 * languages (en/fr/de/es/ja/ko), mobile viewport, composer variants and the
 * adapter's fallback paths.
 */
import { ANCHORS } from './anchors.ts'
import { buildFixtureFromHtml, type BuiltFixture } from './capture.ts'
import type { TurnState } from '../../extension/src/adapters/types.ts'

export interface TurnSpec {
  user: string
  answerHtml: string
  complete?: boolean
  zzy?: boolean
  attachments?: string[]
  /** Use only the FALLBACK turn handles (class + jsname, no data-scope-id). */
  fallbackHandles?: boolean
  /** Stamp the last-turn flag (dom-booster's anchor). */
  last?: boolean
}

export interface PageSpec {
  turns: TurnSpec[]
  composer?: 'textarea' | 'plaintext-only' | 'contenteditable' | 'none'
  theme?: 'light' | 'dark'
  rhsCol?: boolean
  lang?: string
  /**
   * M9 — model the streaming composer: the plate hosts the transient stop
   * affordance IN ADDITION to the send button (role + position, no text).
   */
  stopAffordance?: boolean
}

function attr(name: string, value: string): string {
  return name + '="' + value + '"'
}

function turnHtml(spec: TurnSpec, index: number): string {
  const openTag = spec.fallbackHandles
    ? '<div class="' +
      ANCHORS.turnClass +
      '" ' +
      attr(ANCHORS.turnFallback.name, ANCHORS.turnFallback.value) +
      '>'
    : '<div ' +
      [
        attr(ANCHORS.turn.name, ANCHORS.turn.value),
        ...(spec.last ? [attr(ANCHORS.lastTurn.name, ANCHORS.lastTurn.value)] : []),
        ...(spec.complete === false ? [] : [attr(ANCHORS.completeAttr, 'true')]),
      ].join(' ') +
      '>'
  const attachment =
    spec.attachments && spec.attachments.length > 0
      ? '<div ' +
        attr(ANCHORS.attachmentsContainer.name, ANCHORS.attachmentsContainer.value) +
        '>' +
        spec.attachments.map((a) => '<div role="listitem"><span>' + a + '</span></div>').join('') +
        '</div>'
      : ''
  const zzy = spec.zzy
    ? '<div ' + attr(ANCHORS.followingResponse.name, ANCHORS.followingResponse.value) + '></div>'
    : ''
  const inner =
    '<div ' +
    attr(ANCHORS.userPromptWrapper.name, ANCHORS.userPromptWrapper.value) +
    '>' +
    '<div ' +
    attr(ANCHORS.userText.name, ANCHORS.userText.value) +
    '>' +
    spec.user +
    '</div></div>' +
    attachment +
    '<div ' +
    attr(ANCHORS.answer.name, ANCHORS.answer.value) +
    ' ' +
    attr(ANCHORS.containerIdAttr, 'main-col') +
    '>' +
    spec.answerHtml +
    zzy +
    '</div>'
  return (openTag + inner + '</div>').replace(/\$\{i\}/g, String(index))
}

function composerHtml(kind: PageSpec['composer'], stopAffordance?: boolean): string {
  if (kind === 'none') return ''
  const plate =
    '<form role="search"><div ' +
    attr(ANCHORS.composerPlate.name, ANCHORS.composerPlate.value) +
    '>' +
    '<div class="' +
    ANCHORS.toolbarRowClass +
    '"><div class="' +
    ANCHORS.toolbarChipsClass +
    '"></div></div>'
  // M9: the streaming shape hosts the stop affordance next to the send
  // control — the plate's action-button count is the role+position signal.
  const stopButton = stopAffordance ? '<button type="button"></button>' : ''
  if (kind === 'textarea')
    return (
      plate +
      '<textarea aria-label="Composer"></textarea><button type="button"></button>' +
      stopButton +
      '</div></form>'
    )
  if (kind === 'plaintext-only')
    return (
      plate +
      '<div contenteditable="plaintext-only" role="textbox"></div><button type="button"></button>' +
      stopButton +
      '</div></form>'
    )
  return (
    plate +
    '<div contenteditable="true" role="textbox"></div><button type="button"></button>' +
    stopButton +
    '</div></form>'
  )
}

export function buildPage(spec: PageSpec): string {
  const theme = spec.theme === 'dark' ? ' class="dark"' : ''
  const rhs = spec.rhsCol
    ? '<div ' + attr(ANCHORS.rhsCol.name, ANCHORS.rhsCol.value) + '></div>'
    : ''
  const html =
    '<!doctype html><html lang="' +
    (spec.lang ?? 'en') +
    '"' +
    theme +
    '><head><meta charset="utf-8">' +
    '<title>AI Mode fixture</title></head><body>' +
    composerHtml(spec.composer ?? 'textarea', spec.stopAffordance) +
    spec.turns.map((t, i) => turnHtml(t, i)).join('') +
    rhs +
    '</body></html>'
  return html
}

function p(text: string): string {
  return '<p>' + text + '</p>'
}

function codeCard(lang: string, code: string): string {
  return (
    '<div ' +
    attr(ANCHORS.codeCardContainerAttr, 'card') +
    '><pre><code class="language-' +
    lang +
    '">' +
    code +
    '</code></pre></div>'
  )
}

/**
 * M49 (milestones/M49.md) — a code card carrying the observed data-layer
 * payload comment (`TgQPHd|||[[[lang, fullCode]]]`): the Wiz serialization
 * Google renders inside an HTML comment on the card, holding the FULL code
 * while the visible <pre> shows the truncated stream fragment. The
 * response model reads this carrier as the authoritative source
 * (provenance `authoritative`) and the canary now reports payload
 * coverage per fixture from these cards.
 */
function payloadCodeCard(lang: string, fullCode: string, visible: string): string {
  const payload = 'TgQPHd|||' + JSON.stringify([[lang, fullCode]])
  return (
    '<div ' +
    attr(ANCHORS.codeCardContainerAttr, 'card') +
    '><!--' +
    payload +
    '--><pre><code class="language-' +
    lang +
    '">' +
    visible +
    '</code></pre></div>'
  )
}

const LANG_TEXTS: Record<string, { user: string; answer: string }> = {
  en: { user: 'How do I pack a repo?', answer: 'Run the pack command.' },
  fr: { user: 'Comment empaqueter un dépôt ?', answer: 'Utilise la commande pack.' },
  de: { user: 'Wie packe ich ein Repo?', answer: 'Nutze den pack-Befehl.' },
  es: { user: '¿Cómo empaqueto un repositorio?', answer: 'Usa el comando pack.' },
  ja: { user: 'リポジトリをパックするには？', answer: 'pack コマンドを実行します。' },
  ko: { user: '저장소를 팩하려면?', answer: 'pack 명령을 실행하세요.' },
}

export interface CorpusScenario {
  scenario: string
  kind: string
  lang: string
  viewport: 'desktop' | 'mobile'
  theme: 'light' | 'dark'
  spec: PageSpec
  /** M9 — declared per-turn `adapter.turnState()` expectations (canary-verified). */
  turnStates?: TurnState[]
}

const BASE: CorpusScenario[] = [
  {
    scenario: 'basic-1-turn',
    kind: 'basic',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: LANG_TEXTS.en.user,
          answerHtml: p(LANG_TEXTS.en.answer) + codeCard('python', 'print(&quot;hello&quot;)'),
        },
      ],
    },
  },
  {
    scenario: 'basic-2-turn',
    kind: 'basic',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        { user: LANG_TEXTS.en.user, answerHtml: p(LANG_TEXTS.en.answer) },
        { user: 'Second question about vite config', answerHtml: p('Second answer with details.') },
      ],
    },
  },
  {
    scenario: 'streaming-midway',
    kind: 'streaming',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        { user: 'First question', answerHtml: p('First complete answer.') },
        { user: 'Second question', answerHtml: p('Partial answer still…'), complete: false },
      ],
    },
  },
  {
    scenario: 'streaming-quiescent',
    kind: 'streaming',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [{ user: 'Question', answerHtml: p('Answer not yet finalized.'), complete: false }],
      // No zzy anywhere: the frame is genuinely mid-stream.
    },
  },
  {
    // M9 — the stop affordance is the frame evidence for the streaming
    // state: the plate hosts the transient stop control next to send while
    // the second turn streams. turnStates are evaluated quiesced.
    scenario: 'streaming-affordance',
    kind: 'streaming',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    turnStates: ['complete', 'streaming'],
    spec: {
      composer: 'textarea',
      stopAffordance: true,
      turns: [
        { user: 'First question', answerHtml: p('First complete answer.') },
        { user: 'Second question', answerHtml: p('Partial answer still…'), complete: false },
      ],
    },
  },
  {
    // M9 — the user pressed stop: the affordance reverted to send, no
    // completion stamp, page quiesced → the turn is idle (never streaming).
    scenario: 'stopped-by-user',
    kind: 'streaming',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    turnStates: ['idle'],
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Interrupted question',
          answerHtml: p('Partial answer, stopped.'),
          complete: false,
        },
      ],
    },
  },
  {
    scenario: 'streaming-fallback-handles',
    kind: 'streaming',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Fallback turn',
          answerHtml: p('Turn without the primary attribute.'),
          fallbackHandles: true,
          complete: false,
        },
        // (no zzy — see streaming-quiescent)
      ],
    },
  },
  {
    scenario: 'code-truncated',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Give me a script',
          answerHtml: codeCard('python', 'import os\n\ndef run(path):\n    return os.p'),
        },
      ],
    },
  },
  {
    scenario: 'code-heredoc',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Deploy script',
          answerHtml: codeCard('bash', 'cat &lt;&lt; EOF\nexport FOO=1\nEOF\n\necho done'),
        },
      ],
    },
  },
  {
    scenario: 'code-sql',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Top users query',
          answerHtml: codeCard(
            'sql',
            'SELECT id, count(*) FROM events\nGROUP BY id\nORDER BY 2 DESC\nLIMIT 10;'
          ),
        },
      ],
    },
  },
  {
    scenario: 'code-json',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Config sample',
          answerHtml: codeCard(
            'json',
            '{\n  &quot;name&quot;: &quot;demo&quot;,\n  &quot;pack&quot;: true\n}'
          ),
        },
      ],
    },
  },
  {
    // M49 — the data-layer payload carrier: the visible fragment is
    // truncated, the comment payload holds the full code.
    scenario: 'code-payload',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Give me the full build script',
          answerHtml:
            p('Here is the complete script.') +
            payloadCodeCard(
              'python',
              'import os\n\ndef run(path):\n    for entry in sorted(os.listdir(path)):\n        print(entry)\n\nif __name__ == "__main__":\n    run(".")',
              'import os\n\ndef run(path):'
            ),
        },
      ],
    },
  },
  {
    // M49 — a mixed turn: one payload-backed card plus one plain card, so
    // the coverage math counts both provenances in one fixture.
    scenario: 'code-payload-mixed',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Show both variants',
          answerHtml:
            p('Two blocks follow.') +
            payloadCodeCard(
              'rust',
              'fn main() {\n    let paths = vec!["a", "b"];\n    for p in paths {\n        println!("{p}");\n    }\n}',
              'fn main() {'
            ) +
            codeCard('json', '{\n  &quot;ok&quot;: true\n}'),
        },
      ],
    },
  },
  {
    scenario: 'code-rust',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Rust snippet',
          answerHtml: codeCard('rust', 'fn main() {\n    println!(&quot;pack&quot;);\n}'),
        },
      ],
    },
  },
  {
    scenario: 'code-multi-3',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Three snippets',
          answerHtml:
            codeCard('ts', 'const a: number = 1;') +
            p('And two more.') +
            codeCard('css', 'body { margin: 0; }') +
            codeCard('html', '&lt;div&gt;ok&lt;/div&gt;'),
        },
      ],
    },
  },
  {
    scenario: 'code-long-block',
    kind: 'code',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Long block',
          answerHtml: codeCard(
            'python',
            Array.from({ length: 120 }, (_, i) => 'line_' + i + ' = ' + i).join('\n')
          ),
        },
      ],
    },
  },
  {
    scenario: 'table-answer',
    kind: 'basic',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Compare the commands',
          answerHtml:
            p('Here is a comparison.') +
            '<table><tr><th>Command</th><th>Use</th></tr><tr><td>pack</td><td>bundle</td></tr>' +
            '<tr><td>export</td><td>save</td></tr></table>',
        },
      ],
    },
  },
  {
    scenario: 'citations-answer',
    kind: 'basic',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Cite your sources',
          answerHtml:
            p('Answer with sources.') +
            '<div role="list"><div role="listitem">source one</div><div role="listitem">source two</div></div>',
        },
      ],
    },
  },
  {
    scenario: 'error-state',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Broken question',
          answerHtml: '<div role="alert">An error occurred while generating. Try again.</div>',
        },
      ],
    },
  },
  {
    scenario: 'dark-theme-basic',
    kind: 'theme',
    lang: 'en',
    viewport: 'desktop',
    theme: 'dark',
    spec: {
      composer: 'textarea',
      theme: 'dark',
      turns: [
        {
          user: LANG_TEXTS.en.user,
          answerHtml: p(LANG_TEXTS.en.answer) + codeCard('python', 'print(1)'),
        },
      ],
    },
  },
  {
    scenario: 'dark-theme-streaming',
    kind: 'theme',
    lang: 'en',
    viewport: 'desktop',
    theme: 'dark',
    spec: {
      composer: 'textarea',
      theme: 'dark',
      turns: [
        { user: 'Q', answerHtml: p('A') },
        { user: 'Next', answerHtml: p('…'), complete: false },
      ],
    },
  },
  {
    scenario: 'mobile-basic',
    kind: 'viewport',
    lang: 'en',
    viewport: 'mobile',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [{ user: LANG_TEXTS.en.user, answerHtml: p(LANG_TEXTS.en.answer) }],
    },
  },
  {
    scenario: 'mobile-streaming',
    kind: 'viewport',
    lang: 'en',
    viewport: 'mobile',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [{ user: 'Q on mobile', answerHtml: p('A on mobile…'), complete: false }],
    },
  },
  {
    scenario: 'composer-plaintext-only',
    kind: 'composer',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: { composer: 'plaintext-only', turns: [{ user: 'Q', answerHtml: p('A') }] },
  },
  {
    scenario: 'composer-contenteditable',
    kind: 'composer',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: { composer: 'contenteditable', turns: [{ user: 'Q', answerHtml: p('A') }] },
  },
  {
    scenario: 'composer-no-turns',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: { composer: 'textarea', turns: [] },
  },
  {
    scenario: 'user-prompt-only',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [{ user: 'Prompt without an answer yet', answerHtml: '' }],
    },
  },
  {
    scenario: 'rich-answer',
    kind: 'basic',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Explain with structure',
          answerHtml:
            '<h3>Overview</h3>' +
            p('Intro with ' + '<code>pack</code>' + ' inline.') +
            '<ul><li>Outer<ul><li>Inner</li></ul></li></ul>' +
            '<blockquote>Quoted guidance.</blockquote>' +
            '<h3>Steps</h3><ol><li>One</li><li>Two</li></ol>',
        },
      ],
    },
  },
  {
    scenario: 'attachments-prompt',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Review this log',
          answerHtml: p('The log shows a failure.'),
          attachments: ['ci-failure.log', 'stacktrace.txt'],
        },
      ],
    },
  },
  {
    scenario: 'last-turn-flag',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        { user: 'Earlier', answerHtml: p('Earlier answer.') },
        { user: 'Latest', answerHtml: p('Latest answer.'), last: true },
      ],
    },
  },
  {
    scenario: 'rhs-col-present',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      rhsCol: true,
      turns: [{ user: 'Q', answerHtml: p('A') }],
    },
  },
  {
    scenario: 'response-chunk-boundary',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: 'Chunked answer',
          answerHtml:
            '<div ' +
            attr(ANCHORS.responseChunkAttr, '1') +
            '>' +
            p('Chunk one.') +
            '</div>' +
            '<div ' +
            attr(ANCHORS.responseChunkAttr, '2') +
            '>' +
            codeCard('go', 'func main() {}') +
            '</div>',
        },
      ],
    },
  },
  {
    scenario: 'following-response-marker',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        // The zzy marker below/inside a finished turn proves completion even
        // while data-complete has not been stamped (adapter's second rule).
        {
          user: 'Finished turn',
          answerHtml:
            p('Answer.') +
            '<div ' +
            attr(ANCHORS.followingResponse.name, ANCHORS.followingResponse.value) +
            '></div>',
        },
      ],
    },
  },
  {
    scenario: 'not-ai-mode-page',
    kind: 'edge',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: { composer: 'none', turns: [] },
  },
  {
    scenario: 'long-12-turn',
    kind: 'long',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: Array.from({ length: 12 }, (_, i) => ({
        user: 'Question ' + i + ' about ${i}',
        answerHtml: p('Answer ' + i + '.') + (i % 4 === 0 ? codeCard('python', 'print(${i})') : ''),
      })),
    },
  },
  {
    scenario: 'long-30-turn',
    kind: 'long',
    lang: 'en',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: Array.from({ length: 30 }, (_, i) => ({
        user: 'Question ' + i + ' about ${i}',
        answerHtml:
          p('Answer ' + i + ' with details about vite config.') +
          (i % 3 === 0 ? codeCard('python', 'print(${i})') : ''),
      })),
    },
  },
  {
    scenario: 'mixed-multilingual',
    kind: 'locale',
    lang: 'ja',
    viewport: 'desktop',
    theme: 'light',
    spec: {
      composer: 'textarea',
      turns: [
        {
          user: LANG_TEXTS.en.user,
          answerHtml: p(LANG_TEXTS.ja.answer) + codeCard('python', 'print(2)'),
        },
        { user: LANG_TEXTS.ko.user, answerHtml: p(LANG_TEXTS.es.answer) },
      ],
    },
  },
]

/** Language variants for the basic and streaming scenarios (six UI locales). */
export function buildScenarioTable(): CorpusScenario[] {
  const table: CorpusScenario[] = [...BASE]
  for (const lang of ['fr', 'de', 'es', 'ja', 'ko'] as const) {
    const t = LANG_TEXTS[lang]
    table.push({
      scenario: 'basic-2-turn-' + lang,
      kind: 'locale',
      lang,
      viewport: 'desktop',
      theme: 'light',
      spec: {
        composer: 'textarea',
        turns: [
          {
            user: t.user,
            answerHtml: p(t.answer) + codeCard('python', 'print(&quot;salut&quot;)'),
          },
          { user: t.user + ' (2)', answerHtml: p(t.answer + ' (2)') },
        ],
      },
    })
    table.push({
      scenario: 'streaming-midway-' + lang,
      kind: 'locale',
      lang,
      viewport: 'desktop',
      theme: 'light',
      spec: {
        composer: 'textarea',
        turns: [
          { user: t.user, answerHtml: p(t.answer) },
          { user: t.user + ' (2)', answerHtml: p(t.answer + '…'), complete: false },
        ],
      },
    })
    // M9 locale matrix: the stopped-by-user state per UI locale — quiesced,
    // send affordance, no completion stamp → every turn idle in every
    // locale (the detector never reads the localized text).
    table.push({
      scenario: 'stopped-by-user-' + lang,
      kind: 'locale',
      lang,
      viewport: 'desktop',
      theme: 'light',
      turnStates: ['idle'],
      spec: {
        composer: 'textarea',
        turns: [{ user: t.user, answerHtml: p(t.answer + '…'), complete: false }],
      },
    })
  }
  return table
}

export function buildAllFixtures(): BuiltFixture[] {
  return buildScenarioTable().map((s) =>
    buildFixtureFromHtml(buildPage(s.spec), {
      scenario: s.scenario,
      kind: s.kind,
      lang: s.lang,
      viewport: s.viewport,
      theme: s.theme,
      ...(s.turnStates ? { turnStates: s.turnStates } : {}),
    })
  )
}
