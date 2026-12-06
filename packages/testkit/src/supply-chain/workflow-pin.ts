/**
 * M22 (milestones/M22.md) — workflow action pinning gate.
 *
 * "CI fails on unpinned action" — every third-party `uses:` in
 * `.github/workflows/*.yml` must point at a full 40-hex commit SHA. Tag refs
 * (`@v4`) and branch refs (`@main`) are mutable and were the PAT-11 finding.
 * Local composite actions (`uses: ./path`) and `docker://` image refs are out
 * of scope here (images are pinned by the registry digest policy instead).
 */

export interface WorkflowFile {
  path: string
  content: string
}

export interface PinViolation {
  workflow: string
  action: string
  ref: string
  line: number
  reason: string
}

const SHA40 = /^[0-9a-f]{40}$/

/** One `uses:` directive: `owner/repo(/subpath)?@ref`. */
const USES_RE = /^\s*(?:-\s+)*uses:\s*(\S+)\s*$/

/**
 * Returns every unpinned third-party action across the given workflow files.
 * Pure and offline: the CI job feeds it the real checked-out workflows, the
 * tests feed it fixtures (including the intentionally-unpinned self-test).
 */
export function checkWorkflowPinning(files: readonly WorkflowFile[]): PinViolation[] {
  const violations: PinViolation[] = []
  for (const file of files) {
    const lines = file.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const match = lines[i].match(USES_RE)
      if (!match) continue
      const target = match[1]
      if (target.startsWith('./') || target.startsWith('docker://')) continue
      const at = target.lastIndexOf('@')
      if (at <= 0 || at === target.length - 1) {
        violations.push({
          workflow: file.path,
          action: target,
          ref: '',
          line: i + 1,
          reason: 'uses directive has no @ref — pin a full 40-hex commit SHA',
        })
        continue
      }
      const action = target.slice(0, at)
      const ref = target.slice(at + 1)
      if (!SHA40.test(ref)) {
        violations.push({
          workflow: file.path,
          action,
          ref,
          line: i + 1,
          reason: SHA40.test(ref.toLowerCase())
            ? 'ref looks like a SHA but is not 40 hex chars — pin the full commit SHA'
            : 'mutable ref (tag/branch) — pin a full 40-hex commit SHA',
        })
      }
    }
  }
  return violations
}
