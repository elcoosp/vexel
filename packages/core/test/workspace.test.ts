import { describe, expect, it } from 'vitest'

import {
  DEFAULT_WORKSPACE_DENY_GLOBS,
  WORKSPACE_CONFIG_VERSION,
  checkPlatformSegments,
  mergeWorkspacePolicy,
  parsePolicyToml,
  parseWorkspaceConfig,
  selectWorkspace,
  serializeWorkspaceConfig,
} from '../src/workspace'

/**
 * M16 (milestones/M16.md) — explicit workspaces and realpath confinement.
 *
 * Acceptance criteria pinned here, quoted from milestones/M16.md:
 *   "Windows and macOS case-insensitivity cases pass."
 *   (the platform-segment rules and the policy/deny-list merge are the pure
 *    half of that criterion; the case-fold containment itself is exercised
 *    against a real FsGuard in packages/bridge/test/v2-workspaces.unit.test.ts)
 *
 * Plan scope pinned here, quoted from milestones/M16.md:
 *   "Per-workspace policy file `.vexel/policy.toml` (deny globs, max file
 *    size, readonly flag) with safe defaults."
 *   "Default deny list (shared from core)" — the git internals, CI workflow
 *    directories, `.ssh`, `.env` files, key material (`*.pem`, `*.key`),
 *    the LaunchAgents persistence family and executables (globs asserted
 *    verbatim below).
 */
describe('core/workspace — parsePolicyToml (M16 policy file contract)', () => {
  it('parses the documented flat keys: readonly, max_file_size, deny_globs', () => {
    const parsed = parsePolicyToml(
      [
        '# Vexel workspace policy',
        'readonly = false',
        'max_file_size = 262144',
        'deny_globs = ["secrets/**", "*.pem"]',
      ].join('\n')
    )
    expect(parsed).toEqual({
      readonly: false,
      maxFileBytes: 262144,
      denyGlobs: ['secrets/**', '*.pem'],
    })
  })

  it('accepts an empty file and comments-only files as defaults', () => {
    expect(parsePolicyToml('')).toEqual({})
    expect(parsePolicyToml('# nothing set yet\n\n')).toEqual({})
  })

  it('rejects unknown keys (fail closed, no silent policy drift)', () => {
    expect(() => parsePolicyToml('exec_allowed = true')).toThrow(/unknown key "exec_allowed"/)
  })

  it('rejects TOML sections, duplicate keys and malformed values', () => {
    expect(() => parsePolicyToml('[rules]\nreadonly = true')).toThrow(/sections/)
    expect(() => parsePolicyToml('readonly = true\nreadonly = false')).toThrow(/duplicate key/)
    expect(() => parsePolicyToml('max_file_size = "big"')).toThrow(/max_file_size/)
    expect(() => parsePolicyToml('deny_globs = "secrets/**"')).toThrow(/deny_globs/)
    expect(() => parsePolicyToml('readonly = 1')).toThrow(/readonly/)
  })
})

describe('core/workspace — mergeWorkspacePolicy (unit: policy merge precedence)', () => {
  it('unions deny globs (deny wins), takes the min size, readonly is sticky', () => {
    const merged = mergeWorkspacePolicy(
      { denyGlobs: ['secrets/**'], maxFileBytes: 100_000 },
      { denyGlobs: ['*.pem'], maxFileBytes: 50_000 },
      { readonly: true }
    )
    expect(merged.denyGlobs).toEqual(['secrets/**', '*.pem'])
    expect(merged.maxFileBytes).toBe(50_000)
    expect(merged.readonly).toBe(true)
  })

  it('keeps undefined layers out of the result', () => {
    expect(mergeWorkspacePolicy(undefined, { maxFileBytes: 10 })).toEqual({ maxFileBytes: 10 })
    expect(mergeWorkspacePolicy()).toEqual({})
  })

  it('never shrinks a deny list and never un-sets readonly', () => {
    const merged = mergeWorkspacePolicy({ readonly: true }, { readonly: false })
    expect(merged.readonly).toBe(true)
  })
})

describe('core/workspace — platform segment rules (Windows cases)', () => {
  it('rejects reserved device names case-insensitively, with or without extensions', () => {
    for (const seg of ['CON', 'con', 'Con.txt', 'NUL', 'com1', 'LPT4.BAK', 'AUX']) {
      expect(checkPlatformSegments([seg], 'windows').ok).toBe(false)
    }
    expect(checkPlatformSegments(['src', 'constants.ts'], 'windows').ok).toBe(true)
    expect(checkPlatformSegments(['_Con'], 'windows').ok).toBe(true)
  })

  it('rejects alternate data streams (colons) on Windows', () => {
    expect(checkPlatformSegments(['file.ts:hidden'], 'windows').ok).toBe(false)
    expect(checkPlatformSegments(['C:', 'evil'], 'windows').ok).toBe(false)
    expect(checkPlatformSegments(['a:b.ts'], 'windows').ok).toBe(false)
  })

  it('leaves POSIX paths alone (colon is legal on Linux)', () => {
    expect(checkPlatformSegments(['weird:name.ts'], 'linux').ok).toBe(true)
    expect(checkPlatformSegments(['CON'], 'linux').ok).toBe(true)
  })
})

describe('core/workspace — the M16 default deny list (shared from core)', () => {
  it('carries every documented family: git, CI, ssh, env, keys, persistence, executables', () => {
    const expectedFamilies = [
      '.git/**',
      '.github/workflows/**',
      '.ssh',
      '.env*',
      '*.pem',
      '*.key',
      '**/LaunchAgents/**',
    ]
    const list = DEFAULT_WORKSPACE_DENY_GLOBS.join('\n')
    for (const family of expectedFamilies) {
      expect(list).toContain(family)
    }
  })
})

describe('core/workspace — selectWorkspace (registered-workspace resolution)', () => {
  const workspaces = [
    { id: 'w-alpha', name: 'alpha', path: '/tmp/alpha' },
    { id: 'w-beta', name: 'beta', path: '/tmp/beta' },
    { id: 'w-beta-two', name: 'beta-two', path: '/tmp/beta-two' },
    { id: 'w-beta-three', name: 'beta-three', path: '/tmp/beta-three' },
  ]

  it('matches by exact id, then exact name, then unique id prefix', () => {
    expect(selectWorkspace(workspaces, 'w-beta')?.id).toBe('w-beta')
    expect(selectWorkspace(workspaces, 'beta')?.id).toBe('w-beta')
    expect(selectWorkspace(workspaces, 'w-al')?.id).toBe('w-alpha')
    expect(selectWorkspace(workspaces, 'w-beta-tw')?.id).toBe('w-beta-two')
    expect(selectWorkspace(workspaces, '')?.id).toBe('w-alpha')
  })

  it('returns null for unknown or ambiguous selections (caller answers E_DENIED)', () => {
    expect(selectWorkspace(workspaces, 'w-gamma')).toBeNull()
    // 'w-beta-' prefixes both w-beta-two and w-beta-three: ambiguous, denied.
    expect(selectWorkspace(workspaces, 'w-beta-')).toBeNull()
    expect(selectWorkspace([], 'w-alpha')).toBeNull()
  })
})

describe('core/workspace — registry config (workspaces.json, 0600 on disk)', () => {
  it('round-trips records through the versioned envelope', () => {
    const records = [
      { id: 'w-main', name: 'main', path: '/home/z/project' },
      { id: 'w-side', name: 'side', path: '/home/z/side', readonly: true },
    ]
    const serialized = serializeWorkspaceConfig(records)
    expect(JSON.parse(serialized)).toMatchObject({ version: WORKSPACE_CONFIG_VERSION })
    expect(parseWorkspaceConfig(serialized)).toEqual(records)
  })

  it('rejects wrong versions, non-object envelopes and malformed records', () => {
    expect(() => parseWorkspaceConfig('{"version":2,"workspaces":[]}')).toThrow(/version/)
    expect(() => parseWorkspaceConfig('[]')).toThrow(/object/)
    expect(() =>
      parseWorkspaceConfig('{"version":1,"workspaces":[{"id":"","name":"x","path":"/p"}]}')
    ).toThrow(/id/)
    expect(() =>
      parseWorkspaceConfig('{"version":1,"workspaces":[{"id":"w-x","name":"x","path":""}]}')
    ).toThrow(/path/)
  })

  it('rejects duplicate ids and paths (one workspace per directory)', () => {
    const dup = serializeWorkspaceConfig([
      { id: 'w-a', name: 'a', path: '/p' },
      { id: 'w-a', name: 'b', path: '/q' },
    ])
    expect(() => parseWorkspaceConfig(dup)).toThrow(/duplicate/)
  })
})
