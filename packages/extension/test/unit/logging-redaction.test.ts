/**
 * M5 (milestones/M5.md) — structured logging with privacy-safe redaction.
 *
 * M5.md scope pins:
 *   "Implement `log.{debug,info,warn,error}(scope, msg, data)` with redaction
 *   of paths/prompts by default, ring buffer of 2,000 entries, level from
 *   settings."
 *
 * Acceptance criterion pinned here:
 *   - "Diagnostics bundle contains no prompt text, file contents or absolute
 *     paths (snapshot test with canary strings)." — the REDACTION layer is
 *     the first line of defense, so the canaries are pinned here on the
 *     logger itself; diagnostics-bundle.test.ts pins them again on the bundle.
 *
 * Budget pinned by the bench: "< 5 µs per disabled call; ring buffer <= 1 MB".
 */
import { describe, expect, it } from 'vitest'
import { createLogger, redactValue, type LogEntry } from '../../src/logging/logger'

const CANARY_PROMPT = 'PROMPT-CANARY-how-do-i-parse-xml'
const CANARY_ANSWER = 'ANSWER-CANARY-the-full-file-contents'
const CANARY_PATH_UNIX = '/home/alice/secret-project/credentials.env'
const CANARY_PATH_MAC = '/Users/alice/Library/LaunchAgents/com.evil.plist'
const CANARY_PATH_WIN = 'C:\\Users\\alice\\Desktop\\taxes.xlsx'

describe('M5 — logger redaction scrubs canaries before anything is stored', () => {
  it('redacts absolute unix/mac/windows paths inside data strings', () => {
    for (const canary of [CANARY_PATH_UNIX, CANARY_PATH_MAC, CANARY_PATH_WIN]) {
      const entry = redactValue({ note: 'probe ' + canary })
      expect(JSON.stringify(entry), canary).not.toContain(canary)
      expect(JSON.stringify(entry)).toContain('[path]')
    }
  })

  it('drops prompt/answer/file-content shaped keys entirely', () => {
    const entry = redactValue({
      prompt: CANARY_PROMPT,
      answerMarkdown: CANARY_ANSWER,
      content: CANARY_ANSWER,
      code: CANARY_ANSWER,
      scope: 'repair',
    })
    const text = JSON.stringify(entry)
    expect(text).not.toContain(CANARY_PROMPT)
    expect(text).not.toContain(CANARY_ANSWER)
    expect(text).toContain('repair')
  })

  it('redacts inside nested objects and arrays with depth and length caps', () => {
    const deep = { a: { b: { c: { d: { e: { secret: CANARY_PATH_UNIX } } } } } }
    const entry = redactValue(deep)
    expect(JSON.stringify(entry)).not.toContain(CANARY_PATH_UNIX)
    const big = redactValue({ list: Array.from({ length: 200 }, (_, i) => 'item' + i) })
    expect((big as { list: string[] }).list.length).toBeLessThanOrEqual(50)
    const long = redactValue({ note: 'x'.repeat(5000) + CANARY_PATH_UNIX })
    expect(JSON.stringify(long).length).toBeLessThan(3000)
  })

  it('keeps the entry shape: {t, level, scope, msg, data?} in a bounded ring', () => {
    const entries: LogEntry[] = []
    const logger = createLogger({
      getLevel: () => 'debug',
      maxEntries: 2000,
      onAppend: (entry) => entries.push(entry),
      now: () => 42,
    })
    logger.info('scope', 'hello', { k: 1 })
    expect(entries).toHaveLength(1)
    expect(entries[0]).toMatchObject({ t: 42, level: 'info', scope: 'scope', msg: 'hello' })
    expect(entries[0].data).toEqual({ k: 1 })
  })

  it('the ring holds at most maxEntries (2,000 per plan) and drops the oldest', () => {
    const logger = createLogger({ getLevel: () => 'debug', maxEntries: 2000, now: () => 1 })
    for (let i = 0; i < 2100; i++) {
      logger.debug('scope', 'entry ' + i)
    }
    expect(logger.size()).toBe(2000)
    expect(logger.dump(5).map((e) => e.msg)).toEqual([
      'entry 2095',
      'entry 2096',
      'entry 2097',
      'entry 2098',
      'entry 2099',
    ])
  })

  it('level gate: debug/info dropped under warn, error always kept', () => {
    const logger = createLogger({ getLevel: () => 'warn', now: () => 1 })
    logger.debug('s', 'd')
    logger.info('s', 'i')
    logger.warn('s', 'w')
    logger.error('s', 'e')
    expect(logger.dump(10).map((e) => e.level)).toEqual(['warn', 'error'])
  })

  it("level 'off' silences everything (settings.advanced.debugLogging drives the level)", () => {
    let level = 'warn'
    const logger = createLogger({ getLevel: () => level, now: () => 1 })
    logger.error('s', 'kept')
    level = 'off'
    logger.error('s', 'dropped')
    expect(logger.dump(10).map((e) => e.msg)).toEqual(['kept'])
  })

  it('lazy formatting: a data thunk is never evaluated when the level gate is off', () => {
    let evaluated = false
    const logger = createLogger({ getLevel: () => 'error', now: () => 1 })
    logger.debug('s', 'd', () => {
      evaluated = true
      return { x: 1 }
    })
    logger.warn('s', 'w', () => {
      evaluated = true
      return { x: 1 }
    })
    expect(evaluated).toBe(false)
    logger.error('s', 'e', () => {
      evaluated = true
      return { path: CANARY_PATH_UNIX }
    })
    expect(evaluated).toBe(true)
    expect(JSON.stringify(logger.dump(1))).not.toContain(CANARY_PATH_UNIX)
  })

  it('English-only developer logs: the logger never localizes (scope+msg pass through)', () => {
    const logger = createLogger({ getLevel: () => 'debug', now: () => 1 })
    logger.warn('repair', 'formatter chain exhausted', { engines: 3 })
    expect(logger.dump(1)[0]?.msg).toBe('formatter chain exhausted')
  })
})
