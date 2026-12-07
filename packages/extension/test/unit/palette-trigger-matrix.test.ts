/**
 * M35 (milestones/M35.md) — the table-driven trigger matrix.
 *
 * Scope line pinned here (quoted verbatim):
 *   "Trigger rules: `/` only at line start or after newline, `@` after
 *    whitespace and not followed by an email-like pattern; Esc suppresses
 *    until next whitespace; per-user override of characters."
 * Acceptance criterion pinned here (quoted verbatim):
 *   "Typing paths or emails never opens the palette in the test matrix of
 *    100 strings."
 *
 * The matrix: 100+ composer prefixes, each labeled with what must happen.
 * Paths (command role) and emails (file role, email-like query) must NEVER
 * open the palette; file references like `@src/index.ts` and `@package.json`
 * must keep opening it (a bare dot with no slash is a filename, not a
 * domain — the email-like rule matches a TLD-looking final segment).
 */
import { describe, expect, it } from 'vitest'
import { matchPaletteTrigger } from '../../src/features/palette-trigger'

type Row = [text: string, expect: 'none' | 'command' | 'file']

const ROWS: Row[] = [
  // — Paths and commands (command role, 30 strings) —
  ['/review', 'command'],
  ['/pack', 'command'],
  ['/review-pr', 'command'],
  ['/sk install docker', 'none'],
  [' /usr/bin', 'none'],
  ['/usr/bin/env node', 'none'],
  [' /etc/hosts', 'none'],
  ['see /etc/hosts for details', 'none'],
  ['cd /var/log && tail -f', 'none'],
  ['cat /proc/cpuinfo', 'none'],
  ['ls /home/user', 'none'],
  ['cp src/index.ts /tmp', 'none'],
  ['rm -rf /', 'none'],
  ['path=/usr/local/bin', 'none'],
  ['version 1.2/3', 'none'],
  ['Fix this bug\n/refactor', 'command'],
  ['Refactor the loop\n/pack', 'command'],
  ['first\n\nsecond\n/review', 'command'],
  ['a/b', 'none'],
  ['3/4 fraction', 'none'],
  ['and/or', 'none'],
  ['he/she said', 'none'],
  ['URL: https://example.com/x', 'none'],
  ['join the #channel/slash', 'none'],
  ['w/m markup', 'none'],
  ['\n/help', 'command'],
  ['line one\nline two\n/skills', 'command'],
  ['  /leading spaces then newline\n/cmd', 'command'],
  ['//double slash comment', 'none'],
  ['/usr', 'command'],
  // — Mentions and file refs that MUST keep working (file role, 20) —
  ['@pack', 'file'],
  ['@src', 'file'],
  ['look at @src/index.ts', 'file'],
  ['check @packages/core/src/index.ts', 'file'],
  ['@README.md', 'file'],
  ['@package.json', 'file'],
  ['@tsconfig.json', 'file'],
  ['see @docs/adr/0019-palette-headless-machine.md', 'file'],
  ['@src/index.ts and @src/util.ts', 'file'],
  ['explain @main.rs', 'file'],
  ['read @.github/workflows/ci.yml', 'file'],
  ['@nested/path/with/dots/v1.2.final.tsx', 'file'],
  ['compare @a.ts @b.ts', 'file'],
  ['@LICENSE', 'file'],
  ['@Makefile', 'file'],
  ['@.env.example', 'file'],
  ['@old\n/new', 'command'],
  ['@src\n@lib', 'file'],
  ['hey @vexel-skills', 'file'],
  ['@fixtures/dom/page.html', 'file'],
  // — Emails must NEVER open the palette (file role suppressed, 40) —
  ['email me @ example.com', 'none'],
  ['reach me @ gmail.com', 'none'],
  ['user@host.io', 'none'],
  ['contact@example.com', 'none'],
  ['write to alice@wonderland.org', 'none'],
  ['bob.smith@company.co', 'none'],
  ['a@b.com', 'none'],
  ['x+y@gmail.com', 'none'],
  ['foo_bar@sub.domain.dev', 'none'],
  ['ping @cloudflare.com support', 'none'],
  ['mail @proton.me', 'none'],
  ['hi@y.z', 'none'],
  ['team@vexel.app', 'none'],
  ['admin@gov.uk', 'none'],
  ['sales@shop.io', 'none'],
  ['root@localhost.com', 'none'],
  ['me@123.cn', 'none'],
  ['jean@dupont.fr', 'none'],
  ['hans@mueller.de', 'none'],
  ['yuki@example.co.jp', 'none'],
  ['walker@texas.gov', 'none'],
  ['@gmail.com', 'none'],
  ['@outlook.com', 'none'],
  ['@example.org', 'none'],
  ['mailto:@service.email', 'none'],
  ['cc @site.online', 'none'],
  ['support@shop.tv', 'none'],
  ['abc@def.xyz', 'none'],
  ['test@test.test', 'none'],
  ['qa@qa.info', 'none'],
  ['dude@nice.ca', 'none'],
  ['straya@downunder.com.au', 'none'],
  ['big@corp.biz', 'none'],
  ['anon@tor.onion', 'none'],
  ['join@the.web', 'none'],
  ['two emails a@b.com and c@d.com', 'none'],
  ['email: hello@there.dev thanks', 'none'],
  ['@example.com or @example.org', 'none'],
  ['from: bot@noreply.github.com', 'none'],
  ['reply-to@lists.example.com', 'none'],
  ['subscribe@newsletter.cloud', 'none'],
  // — Noise: no trigger anywhere (10) —
  ['plain typing with no trigger at all in this string', 'none'],
  ['hello world', 'none'],
  ['', 'none'],
  ['   ', 'none'],
  ['just a question about @ symbols', 'none'],
  ['what is @ used for?', 'none'],
  ['trailing @', 'file'],
  ['@ ', 'none'],
  ['multiple spaces    @     then space', 'none'],
  ['emoji test 🎉 @after emoji', 'none'],
]

describe('M35 — trigger matrix (≥ 100 strings, paths/emails never open)', () => {
  it('classifies every row exactly as the plan requires', () => {
    expect(ROWS.length).toBeGreaterThanOrEqual(100)
    for (const [text, want] of ROWS) {
      const match = matchPaletteTrigger(text)
      if (want === 'none') {
        expect(match, JSON.stringify(text)).toBeNull()
      } else if (want === 'command') {
        expect(match?.symbol, JSON.stringify(text)).toBe('/')
      } else {
        expect(match?.symbol, JSON.stringify(text)).toBe('@')
      }
    }
  })

  it('emails are suppressed as soon as the query turns domain-like', () => {
    // The trigger fires while the query is not yet email-like…
    expect(matchPaletteTrigger('email me @g')).not.toBeNull()
    expect(matchPaletteTrigger('email me @gmail')).not.toBeNull()
    expect(matchPaletteTrigger('email me @gmail.c')).not.toBeNull()
    // …and drops the moment it looks like the domain half of an address.
    expect(matchPaletteTrigger('email me @gmail.com')).toBeNull()
    expect(matchPaletteTrigger('contact @example.org today')).toBeNull()
    // …but typing a slash re-opens the file trigger immediately.
    expect(matchPaletteTrigger('email me @gmail.com/src')?.symbol).toBe('@')
  })

  it('the Esc handshake and settings overrides still win (M0.3/M4 parity)', () => {
    expect(matchPaletteTrigger('/review', { suppressEsc: true })).toBeNull()
    expect(matchPaletteTrigger('/review', { mode: 'off' })).toBeNull()
    expect(matchPaletteTrigger('$review', { triggerCharacters: '$@' })?.symbol).toBe('$')
    expect(matchPaletteTrigger('at @email.com', { triggerCharacters: '$@' })).toBeNull()
  })
})
