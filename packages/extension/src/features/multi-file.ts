import { t } from '@lingui/core/macro'
import '../i18n'
// M56 (milestones/M56.md): multi-file answers — "Grouping by inferred paths
// and headers; tree view with status badges. Batch apply with ordering and
// rollback of the whole batch on failure. Zip export with preserved
// structure." Every decision (detection, grouping, the atomic batch gate,
// rollback ordering, the zip bytes) comes from the shared pure engine in
// @vexel/core; this surface only renders the tree and drives the bridge
// pipeline (fs.write → fs.writeConfirm → fs.undo), so "A 12-file answer
// applies atomically or not at all" holds on every transport that journals
// its writes.
import {
  buildFileTree,
  buildZip,
  planBatchApply,
  planMultiFileAnswer,
  runBatchApply,
  unifiedDiff,
  type BatchExecutor,
  type BatchWriteOutcome,
  type BatchWriteStep,
  type MultiFileBlock,
} from '@vexel/core'
import { rpc } from '@vexel/protocol'
import { looksLikePatch } from '@vexel/core'
import { decideOutboundScan, findingsSummary } from './secrets-scan'
import type { NotifyFn } from './notify-queue'

/**
 * Collect the code blocks of one answer (the turn root) in answer order:
 * header text feeds the M54 nearby-text ranking, `language-` classes carry
 * the language. Patch-shaped blocks are excluded — they carry their own
 * per-hunk flow (M55) — and Vexel UI is never treated as answer content.
 */
export function collectTurnBlocks(turnRoot: HTMLElement): MultiFileBlock[] {
  const blocks: MultiFileBlock[] = []
  const seen = new Set<string>()
  const pres = Array.from(turnRoot.querySelectorAll('pre'))
  for (const pre of pres) {
    if (pre.closest('[data-vexel-ui]')) continue
    const codeEl = pre.querySelector('code')
    if (!codeEl) continue
    const code = codeEl.textContent || ''
    if (code.trim().length === 0) continue
    if (code.includes('<FollowUp>') && code.includes('</FollowUp>')) continue
    if (looksLikePatch(code.trim())) continue
    const key = code.trim()
    if (seen.has(key)) continue
    seen.add(key)
    const langClass = Array.from(codeEl.classList).find((c) => c.startsWith('language-'))
    let heading = ''
    let prev: Element | null = pre.previousElementSibling
    for (let step = 0; step < 2 && prev; step++) {
      const text = (prev.textContent || '').trim()
      if (text) {
        heading = text.length > 160 ? text.slice(0, 160) : text
        break
      }
      prev = prev.previousElementSibling
    }
    blocks.push({
      code,
      lang: langClass ? langClass.slice('language-'.length).toLowerCase() : '',
      heading,
    })
  }
  return blocks
}

export interface MultiFilePanelDeps {
  notify: NotifyFn
  /** Every committed write is a Vexel write — the M54 merge-base mirror. */
  onWritten?: (relPath: string, content: string) => void
  /** Close the host drawer after a successful batch (code-save owns it). */
  onClose?: () => void
}

interface PanelFile {
  relPath: string
  code: string
  blockIndex: number
}

/**
 * Mount the M56 panel into an open save drawer: the tree with status
 * badges, the duplicate/suspicious warnings, Apply all (the atomic batch
 * gate + rollback live in core) and Download zip. Returns null when the
 * answer is not multi-file — the single-block drawer stays unchanged.
 */
export function mountMultiFilePanel(
  drawer: HTMLElement,
  blocks: readonly MultiFileBlock[],
  deps: MultiFilePanelDeps
): HTMLElement | null {
  const answer = planMultiFileAnswer(blocks)
  if (!answer.multiFile) return null
  const files: PanelFile[] = answer.files.map((f) => ({
    relPath: f.relPath,
    code: blocks[f.blockIndex]?.code ?? '',
    blockIndex: f.blockIndex,
  }))

  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-ui', 'true')
  Object.assign(panel.style, {
    display: 'flex',
    flexDirection: 'column',
    gap: '8px',
    width: '100%',
    marginTop: '10px',
    paddingTop: '10px',
    borderTop: '1px solid #e8eaed',
  })

  const titleRow = document.createElement('div')
  Object.assign(titleRow.style, {
    display: 'flex',
    alignItems: 'center',
    justifyContent: 'space-between',
    gap: '8px',
  })
  const title = document.createElement('span')
  title.textContent = t`Multi-file answer`
  Object.assign(title.style, { fontSize: '12px', fontWeight: '600', color: '#1f1f1f' })
  const countChip = document.createElement('span')
  countChip.textContent = t`${files.length} files`
  Object.assign(countChip.style, {
    fontSize: '10px',
    fontWeight: '600',
    padding: '1px 8px',
    borderRadius: '999px',
    backgroundColor: '#e8f0fe',
    color: '#1967d2',
  })
  titleRow.append(title, countChip)
  panel.appendChild(titleRow)

  // Tree view with status badges. Disk state fills in async — until the
  // reads settle the rows render without a badge (never a wrong one).
  const diskByPath = new Map<string, string | null>()
  const tree = buildFileTree(files.map((f) => f.relPath))
  const treeBox = document.createElement('div')
  treeBox.setAttribute('role', 'tree')
  Object.assign(treeBox.style, {
    display: 'flex',
    flexDirection: 'column',
    gap: '2px',
    maxHeight: '180px',
    overflowY: 'auto',
    padding: '6px',
    borderRadius: '8px',
    backgroundColor: '#f8f9fa',
    border: '1px solid #e8eaed',
  })
  const badgeFor = (relPath: string): HTMLElement => {
    const badge = document.createElement('span')
    const disk = diskByPath.get(relPath)
    Object.assign(badge.style, {
      fontSize: '9px',
      fontWeight: '600',
      padding: '1px 6px',
      borderRadius: '5px',
      flexShrink: '0',
    })
    if (disk === undefined) {
      badge.style.display = 'none'
      return badge
    }
    if (disk === null) {
      badge.textContent = t`New`
      Object.assign(badge.style, { backgroundColor: '#e6f4ea', color: '#137333' })
    } else {
      badge.textContent = t`Overwrite`
      Object.assign(badge.style, { backgroundColor: '#fef7e0', color: '#b06000' })
    }
    return badge
  }
  const renderRow = (relPath: string, depth: number, isDir: boolean, name: string): HTMLElement => {
    const row = document.createElement('div')
    row.setAttribute('role', isDir ? 'treeitem' : 'treeitem leaf')
    Object.assign(row.style, {
      display: 'flex',
      alignItems: 'center',
      gap: '6px',
      paddingLeft: String(6 + depth * 14) + 'px',
      fontSize: '11px',
      fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
      color: '#3c4043',
      minWidth: '0',
    })
    const nameSpan = document.createElement('span')
    nameSpan.textContent = isDir ? name + '/' : name
    nameSpan.style.overflow = 'hidden'
    nameSpan.style.textOverflow = 'ellipsis'
    nameSpan.style.whiteSpace = 'nowrap'
    row.appendChild(nameSpan)
    if (!isDir) row.appendChild(badgeFor(relPath))
    return row
  }
  const renderTree = (): void => {
    treeBox.replaceChildren()
    const walk = (nodes: ReturnType<typeof buildFileTree>, depth: number): void => {
      for (const node of nodes) {
        treeBox.appendChild(renderRow(node.path, depth, node.kind === 'dir', node.name))
        if (node.children) walk(node.children, depth + 1)
      }
    }
    walk(tree, 0)
  }
  renderTree()
  panel.appendChild(treeBox)

  // Warnings ("Warn on suspicious paths and duplicates") — translated kind
  // label over the core's stable message.
  const warningLabels: Record<string, string> = {
    'duplicate-target': t`Duplicate target`,
    'suspicious-path': t`Suspicious path`,
    'policy-blocked': t`Policy refuses`,
  }
  if (answer.warnings.length > 0) {
    for (const warning of answer.warnings) {
      const row = document.createElement('div')
      Object.assign(row.style, {
        display: 'flex',
        gap: '6px',
        alignItems: 'baseline',
        fontSize: '10.5px',
        color: '#b06000',
        minWidth: '0',
      })
      const kind = document.createElement('span')
      kind.textContent = warningLabels[warning.kind] ?? warning.kind
      Object.assign(kind.style, { fontWeight: '600', flexShrink: '0' })
      const message = document.createElement('span')
      message.textContent = warning.message
      message.style.overflow = 'hidden'
      message.style.textOverflow = 'ellipsis'
      row.append(kind, message)
      panel.appendChild(row)
    }
  }

  // Per-file M17 overwrite previews, collapsed by default: the Apply-all
  // click is the explicit confirmation for exactly these diffs.
  const detailsByPath = new Map<string, HTMLElement>()

  const fetchDiskState = async (): Promise<void> => {
    await Promise.all(
      files.map(async (file) => {
        try {
          const res = await rpc('fs.read', { relPath: file.relPath })
          const content =
            res.ok && typeof res.value?.content === 'string' ? res.value.content : null
          // An empty read answers "missing" for apply purposes (the M54
          // disk-state rule: an empty disk file counts as new).
          diskByPath.set(file.relPath, content === '' ? null : content)
        } catch {
          diskByPath.set(file.relPath, null)
        }
        const disk = diskByPath.get(file.relPath)
        if (typeof disk === 'string' && disk !== file.code) {
          const details = document.createElement('details')
          Object.assign(details.style, { fontSize: '10.5px', color: '#5f6368' })
          const summary = document.createElement('summary')
          summary.textContent = t`Diff preview: ${file.relPath}`
          const diffPre = document.createElement('pre')
          diffPre.textContent = unifiedDiff(disk, file.code, {
            fromLabel: 'a/' + file.relPath,
            toLabel: 'b/' + file.relPath,
          })
          Object.assign(diffPre.style, {
            margin: '4px 0',
            padding: '6px',
            maxHeight: '120px',
            overflow: 'auto',
            background: '#f8f9fa',
            border: '1px solid #dadce0',
            borderRadius: '6px',
            fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace',
            fontSize: '10px',
            whiteSpace: 'pre',
          })
          details.append(summary, diffPre)
          detailsByPath.set(file.relPath, details)
        }
      })
    )
    renderTree()
    for (const details of detailsByPath.values()) panel.appendChild(details)
    panel.appendChild(btnRow)
    if (pendingNote) panel.appendChild(pendingNote)
    diskReady = true
    pendingNote.remove()
    applyBtn.removeAttribute('disabled')
  }
  void fetchDiskState()

  const btnRow = document.createElement('div')
  Object.assign(btnRow.style, { display: 'flex', gap: '8px' })
  const applyBtn = document.createElement('button')
  applyBtn.type = 'button'
  applyBtn.textContent = t`Apply all`
  applyBtn.setAttribute('aria-label', t`Apply every file of this answer as one atomic batch`)
  Object.assign(applyBtn.style, {
    flex: '1',
    padding: '6px 10px',
    borderRadius: '8px',
    border: 'none',
    backgroundColor: '#1a73e8',
    color: '#fff',
    fontSize: '12px',
    fontWeight: '600',
    cursor: 'pointer',
  })
  const zipBtn = document.createElement('button')
  zipBtn.type = 'button'
  zipBtn.textContent = t`Download zip`
  zipBtn.setAttribute('aria-label', t`Download the files of this answer as one zip archive`)
  Object.assign(zipBtn.style, {
    flex: '1',
    padding: '6px 10px',
    borderRadius: '8px',
    border: '1px solid #dadce0',
    backgroundColor: '#fff',
    color: '#1a73e8',
    fontSize: '12px',
    fontWeight: '600',
    cursor: 'pointer',
  })
  btnRow.append(applyBtn, zipBtn)

  const pendingNote = document.createElement('div')
  pendingNote.textContent = t`Reading disk state…`
  pendingNote.style.fontSize = '10.5px'
  pendingNote.style.color = '#5f6368'

  // The batch plan reads the disk state first — Apply-all stays disabled
  // until every read settled (a wrong `before` would break the undo plan).
  let diskReady = false
  applyBtn.setAttribute('disabled', 'true')

  const setBusy = (busy: boolean): void => {
    if (busy) {
      applyBtn.setAttribute('disabled', 'true')
      applyBtn.style.opacity = '0.7'
      zipBtn.setAttribute('disabled', 'true')
    } else {
      applyBtn.removeAttribute('disabled')
      applyBtn.style.opacity = '1'
      zipBtn.removeAttribute('disabled')
    }
  }

  /**
   * The batch executor over the bridge pipeline. Every write rides
   * fs.write → (needs-confirm → fs.writeConfirm) and returns the M17
   * journal id; core owns the ordering and the reverse rollback. The
   * batch is bridge-only: a mid-batch transport failure rolls the batch
   * back instead of mixing an unjournaled local writer into it.
   */
  const bridgeExecutor: BatchExecutor = {
    write: async (step: BatchWriteStep): Promise<BatchWriteOutcome> => {
      const res = await rpc('fs.write', { relPath: step.relPath, content: step.after })
      if (!res.ok) return { ok: false, error: res.error.message }
      const data = res.value
      if (data.error === 'E_DENIED') return { ok: false, error: data.message ?? 'denied by policy' }
      if (data.status === 'needs-confirm' && typeof data.planId === 'string') {
        const conf = await rpc('fs.writeConfirm', { planId: data.planId })
        if (!conf.ok) return { ok: false, error: conf.error.message }
        if (!conf.value.ok) return { ok: false, error: conf.value.message ?? 'confirm denied' }
        return { ok: true, journalId: conf.value.journalId }
      }
      if (!data.ok) return { ok: false, error: data.error ?? 'write failed' }
      return { ok: true, journalId: data.journalId }
    },
    undo: async (journalId: string): Promise<boolean> => {
      const res = await rpc('fs.undo', { journalId, ws: undefined })
      return res.ok && res.value.ok
    },
  }

  applyBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    if (!diskReady) return
    const entries = files.map((file) => ({
      relPath: file.relPath,
      after: file.code,
      before: diskByPath.get(file.relPath) ?? null,
    }))
    const plan = planBatchApply({ entries })
    if (!plan.ok) {
      deps.notify({
        title: t`Apply all blocked by policy: ${plan.refusals.map((r) => r.relPath).join(', ')}`,
        kind: 'error',
      })
      return
    }
    setBusy(true)
    const progress = deps.notify({
      title: t`Applying ${plan.writes.length} files…`,
      kind: 'progress',
    })
    void runBatchApply(plan, bridgeExecutor).then((outcome) => {
      progress.dismiss()
      if (outcome.failed) {
        deps.notify({
          title: t`Batch failed at ${outcome.failed.relPath} — rolled back ${outcome.undone.length} files`,
          kind: 'error',
        })
        setBusy(false)
        return
      }
      for (const file of files) {
        const committed = outcome.committed.includes(file.relPath)
        if (committed) deps.onWritten?.(file.relPath, file.code)
      }
      // Undo-all = reverse-order fs.undo over the journaled writes (the
      // M17 journal ring), surfaced as one notification action (M33).
      const journalsReversed = [...outcome.journals.entries()].reverse()
      deps.notify({
        title: t`Applied ${outcome.committed.length} files`,
        kind: 'success',
        actions:
          journalsReversed.length > 0
            ? [
                {
                  label: t`Undo all`,
                  run: () => {
                    void Promise.all(
                      journalsReversed.map(([, journalId]) => bridgeExecutor.undo(journalId))
                    ).then((results) => {
                      if (results.every(Boolean))
                        deps.notify({ title: t`Batch undone`, kind: 'info' })
                      else deps.notify({ title: t`Undo failed for some files`, kind: 'error' })
                    })
                  },
                },
              ]
            : undefined,
      })
      deps.onClose?.()
    })
  })

  zipBtn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    // The zip leaves the page like every export: the M18 outbound scan
    // (warn default — findings surface, content proceeds).
    const findings = files.flatMap((file) => decideOutboundScan(file.code, 'warn').findings)
    if (findings.length > 0) {
      deps.notify({
        title: t`Zip may contain secrets: ${findingsSummary(findings)}`,
        kind: 'warning',
      })
    }
    const zip = buildZip(files.map((file) => ({ relPath: file.relPath, content: file.code })))
    if (zip.entries.length === 0) {
      deps.notify({ title: t`Nothing safe to archive — every path was refused`, kind: 'error' })
      return
    }
    if (zip.refused.length > 0) {
      deps.notify({
        title: t`Skipped ${zip.refused.length} unsafe path(s): ${zip.refused
          .map((r) => r.relPath)
          .join(', ')}`,
        kind: 'warning',
      })
    }
    const blob = new Blob([zip.bytes as BlobPart], { type: 'application/zip' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = 'vexel-answer-' + String(files.length) + '-files.zip'
    document.body.appendChild(a)
    a.click()
    a.remove()
    URL.revokeObjectURL(url)
    deps.notify({ title: t`Zip downloaded (${zip.entries.length} files)`, kind: 'success' })
  })

  // The panel attaches itself to the host drawer (the mountPatchApply
  // convention) so the caller only stamps its panel marker.
  drawer.appendChild(panel)
  return panel
}
