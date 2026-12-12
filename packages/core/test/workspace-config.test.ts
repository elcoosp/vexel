/**
 * M70 (milestones/M70.md) — the `.vexel/config.toml` workspace policy file
 * (pure half).
 *
 * "`.vexel/config.toml` schema: deny globs, commands, formatters, size
 * caps, readonly." The M16 `.vexel/policy.toml` subset stays valid; the M70
 * file is the wider schema layered over it with deny-wins precedence. Same
 * discipline as the M16 parser: flat keys only, unknown keys, duplicate
 * keys, sections and multi-line values fail closed — a typo can never
 * silently widen a workspace.
 */
import { describe, expect, it } from 'vitest'
import { mergeWorkspaceConfig, parseConfigToml, policyToConfig } from '../src/workspace-config.ts'
import { mergeWorkspacePolicy, parsePolicyToml } from '../src/workspace.ts'

describe('M70 .vexel/config.toml — the five documented keys', () => {
  it('parses deny globs, commands, formatters, size caps and readonly', () => {
    const cfg = parseConfigToml(
      [
        'readonly = false',
        'max_file_size = 524288',
        'deny_globs = ["dist/**", "**/*.snap"]',
        'commands_allow = ["pnpm test", "pnpm lint"]',
        'formatter = "prettier"',
      ].join('\n')
    )
    expect(cfg.readonly).toBe(false)
    expect(cfg.maxFileBytes).toBe(524288)
    expect(cfg.denyGlobs).toEqual(['dist/**', '**/*.snap'])
    expect(cfg.commandsAllow).toEqual(['pnpm test', 'pnpm lint'])
    expect(cfg.formatter).toBe('prettier')
  })

  it('an absent file parses to an empty policy (safe defaults)', () => {
    expect(parseConfigToml('')).toEqual({})
  })

  it('fails closed on unknown keys, duplicate keys, sections and bad values', () => {
    expect(() => parseConfigToml('nope = true')).toThrow(/unknown key/)
    expect(() => parseConfigToml('readonly = true\nreadonly = true')).toThrow(/duplicate/)
    expect(() => parseConfigToml('[table]\nreadonly = true')).toThrow(/sections/)
    expect(() => parseConfigToml('max_file_size = -1')).toThrow(/max_file_size/)
    expect(() => parseConfigToml('formatter = 7')).toThrow(/formatter/)
    expect(() => parseConfigToml('commands_allow = ["pnpm test", 3]')).toThrow(/commands_allow/)
    expect(() => parseConfigToml('deny_globs = "dist/**"')).toThrow(/deny_globs/)
  })
})

describe('M70 config merge — deny-wins over the M16 policy.toml layer', () => {
  it('unions deny globs, takes the minimum size cap and keeps readonly sticky', () => {
    const m16 = parsePolicyToml('readonly = true\nmax_file_size = 100000')
    const m70 = parseConfigToml(
      'readonly = false\nmax_file_size = 200000\ndeny_globs = ["secrets/**"]'
    )
    const merged = mergeWorkspaceConfig(policyToConfig(m16), m70)
    expect(merged.readonly).toBe(true) // sticky: a later layer cannot un-set it
    expect(merged.maxFileBytes).toBe(100000) // minimum wins
    expect(merged.denyGlobs).toEqual(['secrets/**'])
  })

  it('unions command allowlists and lets the later layer pick the formatter', () => {
    const base = parseConfigToml('commands_allow = ["pnpm test"]\nformatter = "alejandra"')
    const override = parseConfigToml('commands_allow = ["pnpm lint"]\nformatter = "prettier"')
    const merged = mergeWorkspaceConfig(base, override)
    expect(merged.commandsAllow).toEqual(['pnpm test', 'pnpm lint'])
    expect(merged.formatter).toBe('prettier')
  })

  it('the M16 policy module merge still accepts a converted M70 layer (one policy surface)', () => {
    const policy = parsePolicyToml('deny_globs = ["a/**"]')
    const cfg = policyToConfig(policy)
    const back = mergeWorkspaceConfig(cfg)
    expect(back.denyGlobs).toEqual(['a/**'])
    // The M16 merge and the M70 merge agree on the shared fields.
    const m16Merged = mergeWorkspacePolicy(policy)
    expect(m16Merged.denyGlobs).toEqual(back.denyGlobs)
  })
})

describe('M76 command definitions — the command_<name> family', () => {
  it('parses argv, cwd, env and timeout into a named definition', () => {
    const cfg = parseConfigToml(
      [
        'commands_allow = ["pnpm"]',
        'command_test = ["pnpm", "vitest", "run"]',
        'command_test_cwd = "packages/core"',
        'command_test_env = ["CI", "PATH"]',
        'command_test_timeout_ms = 90000',
      ].join('\n')
    )
    expect(cfg.commands?.['test']).toEqual({
      argv: ['pnpm', 'vitest', 'run'],
      cwd: 'packages/core',
      env: ['CI', 'PATH'],
      timeoutMs: 90000,
    })
  })

  it('parses several commands and merges them name-wise (later layer wins)', () => {
    const base = parseConfigToml('command_test = ["pnpm", "test"]')
    const override = parseConfigToml('command_test = ["pnpm", "-w", "test"]')
    const merged = mergeWorkspaceConfig(base, override)
    expect(merged.commands?.['test'].argv).toEqual(['pnpm', '-w', 'test'])
    const union = mergeWorkspaceConfig(base, parseConfigToml('command_lint = ["pnpm", "lint"]'))
    expect(Object.keys(union.commands ?? {}).sort()).toEqual(['lint', 'test'])
  })

  it('rejects an empty argv, an escaping cwd and a zero timeout', () => {
    expect(() => parseConfigToml('command_bad = []')).toThrow(/1\.\.32/)
    expect(() => parseConfigToml('command_bad = ["x"]\ncommand_bad_cwd = "../up"')).toThrow(
      /safe relative path/
    )
    expect(() => parseConfigToml('command_bad = ["x"]\ncommand_bad_timeout_ms = 0')).toThrow(
      /positive integer/
    )
    expect(() => parseConfigToml('command_bad_cwd = ["/abs"]')).toThrow(/double-quoted/)
  })

  it('keeps unknown keys and sections failing closed around the family', () => {
    expect(() => parseConfigToml('command_Bad = ["x"]')).toThrow(/unknown key/)
    expect(() => parseConfigToml('commands = ["x"]')).toThrow(/unknown key/)
    expect(() => parseConfigToml('[commands]\ncommand_test = ["x"]')).toThrow(
      /sections are not supported/
    )
    expect(() => parseConfigToml('command_test = ["x"]\ncommand_test = ["y"]')).toThrow(
      /duplicate key/
    )
  })
})
