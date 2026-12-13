/**
 * M102 (milestones/M102.md) — hostile fixture trees for the cross-platform
 * parity harness. Scope line, quoted: "Unicode, long path, case-insensitive
 * FS, network drive and WSL scenarios."
 *
 * The tree is table-driven (one case class, one entry): every row names the
 * hostile shape, the relative path that exercises it, and the verdict the
 * shared write policy owes it (`policyAllowed`). The policy is
 * platform-agnostic by construction (M0.1 SEC-06) — the PLATFORM-dependent
 * behavior (reserved device names, trailing dots, illegal chars on win32)
 * is the scenarios' job, not the policy's; the scenarios carry the
 * documented-exception table per platform.
 */

export interface HostileCase {
  /** Stable scenario id (the matrix and the CLI key on it). */
  readonly id: string
  /** Human label used in reports and docs. */
  readonly label: string
  /** The relative path (relative to the scenario root) that exercises the shape. */
  readonly relPath: string
  /** The verdict `checkWritePath` owes this path (platform-agnostic policy). */
  readonly policyAllowed: boolean
  /** What makes the name hostile on at least one supported platform. */
  readonly note: string
}

const LONG_SEGMENT = 'd'.repeat(40)

export const HOSTILE_TREE_CASES: readonly HostileCase[] = [
  {
    id: 'unicode-cjk',
    label: 'CJK segment',
    relPath: 'docs/持久化/笔记.md',
    policyAllowed: true,
    note: 'CJK ideographs round-trip through every filesystem name API',
  },
  {
    id: 'unicode-rtl',
    label: 'RTL segment',
    relPath: 'docs/عربي/ملف.md',
    policyAllowed: true,
    note: 'RTL text must survive create/rename/read byte-identically',
  },
  {
    id: 'unicode-combining',
    label: 'combining mark segment',
    relPath: 'docs/cafe\u0301/menu.md',
    policyAllowed: true,
    note: 'combining marks are NOT normalized away by the harness — darwin keeps NFD byte order',
  },
  {
    id: 'long-path-260',
    label: 'path beyond the Win32 260-char MAX_PATH boundary',
    relPath:
      [
        LONG_SEGMENT,
        LONG_SEGMENT,
        LONG_SEGMENT,
        LONG_SEGMENT,
        LONG_SEGMENT,
        LONG_SEGMENT,
        LONG_SEGMENT,
      ].join('/') + '/leaf.md',
    policyAllowed: true,
    note: '281 chars — needs the OS LongPathsEnabled opt-in on Windows',
  },
  {
    id: 'long-path-1024',
    label: 'path beyond the darwin PATH_MAX boundary',
    relPath: Array.from({ length: 30 }, () => LONG_SEGMENT).join('/') + '/leaf.md',
    policyAllowed: true,
    note: '1211 chars — fits the 4096-byte linux PATH_MAX, exceeds the darwin 1024 limit',
  },
  {
    id: 'case-collision',
    label: 'case-collision pair member',
    relPath: 'src/A.ts',
    policyAllowed: true,
    note: 'the partner src/a.ts targets the SAME file on case-insensitive filesystems',
  },
  {
    id: 'reserved-device-name',
    label: 'Windows reserved device name',
    relPath: 'CON.md',
    policyAllowed: true,
    note: 'CON/PRN/AUX/NUL/COM1-9/LPT1-9 are reserved device names on win32',
  },
  {
    id: 'trailing-dot',
    label: 'trailing dot filename',
    relPath: 'final./file.md',
    policyAllowed: true,
    note: 'win32 strips a trailing dot from the last segment',
  },
  {
    id: 'trailing-space',
    label: 'trailing space filename',
    relPath: 'final /file.md',
    policyAllowed: true,
    note: 'win32 strips a trailing space from the last segment',
  },
  {
    id: 'illegal-char',
    label: 'Win32-illegal characters',
    relPath: 'a<b>/c|d.md',
    policyAllowed: true,
    note: '< > : " | ? * are illegal in win32 names, legal on linux/darwin',
  },
  {
    id: 'hidden-policy-dir',
    label: 'policy-denied hidden directory',
    relPath: '.ssh/id_ed25519',
    policyAllowed: false,
    note: 'the SEC-06 write policy denies hidden segments — the one row the policy refuses',
  },
]

export interface HostileTreeEntry {
  readonly id: string
  readonly label: string
  readonly relPath: string
  readonly content: Uint8Array
  /** The verdict `checkWritePath` owes this path. */
  readonly policyAllowed: boolean
  readonly note: string
}

/** One hostile fixture per case class, content-tagged for round-trip checks. */
export function buildHostileTree(): HostileTreeEntry[] {
  const enc = new TextEncoder()
  return HOSTILE_TREE_CASES.map((c, i) => ({
    id: c.id,
    label: c.label,
    relPath: c.relPath,
    content: enc.encode('vexel-m102-fixture-' + c.id + '-' + i + '\n'),
    policyAllowed: c.policyAllowed,
    note: c.note,
  }))
}
