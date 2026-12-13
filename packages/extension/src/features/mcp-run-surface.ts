/**
 * mcp-run-surface — the M98 MCP tools runner (DOM half).
 *
 * M98 (milestones/M98.md): "Let users invoke MCP tools/resources from the
 * palette and insert the results into the composer after review; no
 * background autonomous tool loops."
 *
 * Scope tasks pinned here (quoted verbatim):
 *   - "`@mcp:` provider with schema-driven argument forms." — the panel
 *     lists the ready servers (mcp.status) and their tool catalog
 *     (mcp.tools); selecting a tool renders the argument form the core
 *     planner derived from its inputSchema (string/number/boolean/enum
 *     inputs, unsupported types as a validated JSON textarea).
 *   - "Result preview with size/secret scan and truncation." — a run
 *     renders the core preview plan (size, token estimate, findings, the
 *     redact/block banner) BEFORE anything is inserted; nothing reaches
 *     the composer without the explicit insert press.
 *   - "Insert as attachment or inline with provenance header." — the two
 *     insert buttons compose through the core composers; the payload
 *     always starts with the provenance header line.
 *   - "Remember frequent invocations as shortcuts." — a successful run
 *     records one ledger entry (metadata only) and the quick rows fill
 *     the selection back in.
 *   - "Error handling and retries." — failures render the honest outcome
 *     kind; a retryable one offers ONE retry button that plans the bounded
 *     ladder (the press schedules it — never a background loop).
 *
 * "Every invocation is user-initiated." is the structural pin: the ONLY
 * path that calls `port.call` is the Run press (or the Enter key inside
 * the form — a user gesture), the retry press, or a shortcut click followed
 * by a press. Mounting, server/tool selection and preview rendering never
 * invoke anything.
 *
 * All copy rides Lingui; every interactive element is a real labeled
 * control inside the host's existing data-vexel-ui subtree.
 */
import { t } from '@lingui/core/macro'
import {
  composeMcpAttachment,
  composeMcpInline,
  parseInvocationLedger,
  planMcpResultPreview,
  serializeInvocationLedger,
  type McpInvocationLedger,
  type SecretMode,
} from '@vexel/core'
import {
  planMcpServersLoad,
  planMcpToolsLoad,
  planMcpInvocationOutcome,
  planMcpShortcutRows,
  recordShortcut,
  emptyShortcutLedger,
  companionMcpPort,
  type McpPort,
  type McpShortcutRow,
  type McpToolRow,
} from './mcp-run.ts'
import type { NotifyFn } from './notify.ts'
import { getVexelStores, type McpInvocationsV1 } from '../storage/namespaces.ts'

export interface McpLedgerPorts {
  load(): Promise<unknown>
  save(doc: unknown): Promise<void>
}

export interface McpRunSurfaceOptions {
  /**
   * The M97 companion port (the three user-initiated calls). Absent, the
   * real port binds over Native Messaging at mount; a context without the
   * native host renders the honest error line instead of a dead panel.
   */
  port?: McpPort
  /** The composer sink: the payload, inline vs attach, the label. */
  onInsert: (payload: string, mode: 'inline' | 'attach', label: string) => void
  notify?: NotifyFn
  announce?: (message: string) => void
  /** The M18 mode for the composed payload (default 'redact'). */
  secretMode?: SecretMode
  /** The shortcut ledger ports (default: the VexelStores recents store). */
  ledger?: McpLedgerPorts
  /** Injectable clock (tests). */
  now?: () => number
  /** A typed `@mcp:server/tool` reference the palette pre-fills from. */
  initialQuery?: string
}

const RETRY_MAX = 3

function runnerPanel(): HTMLDivElement {
  const panel = document.createElement('div')
  panel.setAttribute('data-vexel-mcp-runner', 'true')
  Object.assign(panel.style, {
    marginTop: '8px',
    padding: '8px',
    border: '1px solid #dadce0',
    borderRadius: '8px',
    background: '#f8f9fa',
    display: 'flex',
    flexDirection: 'column',
    gap: '6px',
    maxHeight: '340px',
    overflowY: 'auto',
  } satisfies Partial<CSSStyleDeclaration>)
  return panel
}

function titleRow(): HTMLDivElement {
  const row = document.createElement('div')
  row.textContent = t`MCP tools (user-invoked)`
  Object.assign(row.style, {
    fontSize: '11px',
    fontWeight: '600',
    color: '#5f6368',
    textTransform: 'uppercase',
    letterSpacing: '0.4px',
  } satisfies Partial<CSSStyleDeclaration>)
  return row
}

function infoLine(text: string, color = '#80868b'): HTMLDivElement {
  const line = document.createElement('div')
  line.textContent = text
  line.style.color = color
  line.style.fontSize = '11px'
  return line
}

function selectServer(servers: { name: string; state: string }[]): HTMLSelectElement {
  const select = document.createElement('select')
  select.setAttribute('data-vexel-mcp-server', 'true')
  select.setAttribute('aria-label', t`MCP server`)
  Object.assign(select.style, {
    fontSize: '12px',
    padding: '4px 6px',
    border: '1px solid #dadce0',
    borderRadius: '6px',
    background: '#fff',
  } satisfies Partial<CSSStyleDeclaration>)
  for (const server of servers) {
    const option = document.createElement('option')
    option.value = server.name
    option.textContent = server.name + (server.state !== 'ready' ? ' (' + server.state + ')' : '')
    option.disabled = server.state !== 'ready'
    select.appendChild(option)
  }
  return select
}

function toolButton(row: McpToolRow, onPick: (row: McpToolRow) => void): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('data-vexel-mcp-tool', row.name)
  btn.setAttribute('aria-label', t`Invoke MCP tool` + ' ' + row.server + '/' + row.name)
  Object.assign(btn.style, {
    appearance: 'none',
    border: '1px solid #dadce0',
    borderRadius: '8px',
    background: '#fff',
    textAlign: 'left',
    padding: '5px 8px',
    fontSize: '12px',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>)
  const risk = row.risk === 'low' ? '·' : row.risk === 'elevated' ? '!' : '!!'
  btn.textContent = risk + ' ' + row.name + (row.description !== '' ? ' — ' + row.description : '')
  btn.addEventListener('click', () => onPick(row))
  return btn
}

function argumentInput(field: {
  name: string
  kind: string
  required: boolean
  description: string
  options: readonly string[]
  default: string | number | boolean | null
}): HTMLInputElement | HTMLTextAreaElement | HTMLSelectElement {
  const label = field.name + (field.required ? '' : ' ' + t`(optional)`)
  if (field.kind === 'boolean') {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.name = field.name
    input.setAttribute('data-vexel-mcp-arg', field.name)
    input.setAttribute('aria-label', label)
    input.checked = field.default === true
    return input
  }
  if (field.kind === 'enum') {
    const select = document.createElement('select')
    select.name = field.name
    select.setAttribute('data-vexel-mcp-arg', field.name)
    select.setAttribute('aria-label', label)
    for (const option of field.options) {
      const opt = document.createElement('option')
      opt.value = option
      opt.textContent = option
      select.appendChild(opt)
    }
    return select
  }
  if (field.kind === 'json') {
    const area = document.createElement('textarea')
    area.name = field.name
    area.setAttribute('data-vexel-mcp-arg', field.name)
    area.setAttribute('aria-label', label + ' (JSON)')
    area.rows = 2
    area.placeholder = '{…}'
    return area
  }
  const input = document.createElement('input')
  input.name = field.name
  input.setAttribute('data-vexel-mcp-arg', field.name)
  input.setAttribute('aria-label', label)
  input.type = field.kind === 'number' ? 'number' : 'text'
  if (typeof field.default === 'string' || typeof field.default === 'number') {
    input.value = String(field.default)
  }
  if (field.description !== '') input.title = field.description
  return input
}

export interface McpRunnerHandle {
  readonly panel: HTMLDivElement
  destroy(): void
}

/**
 * Mount the runner panel into `host` (the drawer body or the palette
 * popover) and render the server/tool/form/preview flow. Returns the
 * handle so the caller can remove it again.
 */
export function mountMcpRunner(host: HTMLElement, opts: McpRunSurfaceOptions): McpRunnerHandle {
  const now = opts.now ?? Date.now
  const panel = runnerPanel()
  host.appendChild(panel)
  panel.appendChild(titleRow())

  let boundPort: McpPort
  try {
    boundPort = opts.port ?? companionMcpPort()
  } catch (err: unknown) {
    panel.appendChild(
      infoLine(
        t`MCP tools need the companion native host (` +
          String(err instanceof Error ? err.message : err) +
          ')',
        '#b3261e'
      )
    )
    return {
      panel,
      destroy() {
        panel.remove()
      },
    }
  }
  const activePort: McpPort = boundPort

  // -- state ---------------------------------------------------------------
  let servers: { name: string; state: string }[] = []
  let tools: readonly McpToolRow[] = []
  let selectedTool: McpToolRow | null = null
  let shortcuts: readonly McpShortcutRow[] = []
  let attempt = 1
  let destroyed = false

  const ledgerPorts: McpLedgerPorts = opts.ledger ?? defaultLedgerPorts()

  const rowsHost = document.createElement('div')
  rowsHost.style.display = 'flex'
  rowsHost.style.flexDirection = 'column'
  rowsHost.style.gap = '6px'
  panel.appendChild(rowsHost)

  function renderShortcuts(): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-shortcuts]')
    if (old !== null) old.remove()
    if (shortcuts.length === 0) return
    const wrap = document.createElement('div')
    wrap.setAttribute('data-vexel-mcp-shortcuts', 'true')
    wrap.style.display = 'flex'
    wrap.style.flexWrap = 'wrap'
    wrap.style.gap = '4px'
    wrap.appendChild(infoLine(t`Frequent:`))
    for (const row of shortcuts) {
      const btn = document.createElement('button')
      btn.type = 'button'
      btn.setAttribute('data-vexel-mcp-shortcut', row.ref)
      btn.setAttribute('aria-label', t`Fill` + ' ' + row.ref)
      Object.assign(btn.style, {
        appearance: 'none',
        border: '1px solid #dadce0',
        borderRadius: '999px',
        background: '#fff',
        fontSize: '11px',
        padding: '2px 8px',
        cursor: 'pointer',
      } satisfies Partial<CSSStyleDeclaration>)
      btn.textContent = row.ref + ' ×' + String(row.count)
      btn.addEventListener('click', () => {
        const select = rowsHost.querySelector('[data-vexel-mcp-server]') as HTMLSelectElement | null
        if (
          select !== null &&
          select.querySelector('option[value="' + row.server + '"]') !== null
        ) {
          const option = select.querySelector('option[value="' + row.server + '"]')
          option?.setAttribute('selected', 'selected')
          void loadTools(row.server, row.tool)
        }
      })
      wrap.appendChild(btn)
    }
    rowsHost.insertBefore(wrap, rowsHost.firstChild)
  }

  function renderStatusLine(text: string, color?: string): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-status]')
    if (old !== null) old.remove()
    const line = infoLine(text, color)
    line.setAttribute('data-vexel-mcp-status', 'true')
    rowsHost.appendChild(line)
  }

  function renderForm(): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-form]')
    if (old !== null) old.remove()
    if (selectedTool === null) return
    const form = document.createElement('form')
    form.setAttribute('data-vexel-mcp-form', 'true')
    Object.assign(form.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '6px',
    } satisfies Partial<CSSStyleDeclaration>)
    const fields = selectedTool.form.ok ? selectedTool.form.fields : []
    if (fields.length === 0) {
      form.appendChild(infoLine(t`This tool takes no arguments`))
    }
    for (const field of fields) {
      const row = document.createElement('label')
      row.style.display = 'flex'
      row.style.flexDirection = 'column'
      row.style.gap = '2px'
      row.style.fontSize = '11px'
      row.style.color = '#3c4043'
      const caption = document.createElement('span')
      caption.textContent =
        field.name +
        (field.required ? ' *' : '') +
        (field.description !== '' ? ' — ' + field.description : '')
      row.appendChild(caption)
      row.appendChild(argumentInput(field))
      form.appendChild(row)
    }
    const run = document.createElement('button')
    run.type = 'button'
    run.setAttribute('data-vexel-mcp-run', 'true')
    run.textContent = t`Run tool`
    Object.assign(run.style, {
      appearance: 'none',
      border: '1px solid #dadce0',
      borderRadius: '999px',
      background: '#fff',
      fontSize: '12px',
      padding: '5px 12px',
      cursor: 'pointer',
      alignSelf: 'flex-start',
    } satisfies Partial<CSSStyleDeclaration>)
    const submit = (): void => {
      void runSelected(1)
    }
    run.addEventListener('click', submit)
    // Enter inside the form runs too (a user gesture — the same path).
    form.addEventListener('keydown', (ev) => {
      if ((ev as KeyboardEvent).key === 'Enter') {
        ev.preventDefault()
        submit()
      }
    })
    form.appendChild(run)
    rowsHost.appendChild(form)
  }

  function renderPreview(
    preview: ReturnType<typeof planMcpResultPreview>,
    server: string,
    tool: string,
    durationMs: number
  ): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-preview]')
    if (old !== null) old.remove()
    const wrap = document.createElement('div')
    wrap.setAttribute('data-vexel-mcp-preview', 'true')
    Object.assign(wrap.style, {
      display: 'flex',
      flexDirection: 'column',
      gap: '4px',
      padding: '6px',
      border: '1px solid #dadce0',
      borderRadius: '8px',
      background: '#fff',
    } satisfies Partial<CSSStyleDeclaration>)
    const headline = infoLine(
      (preview.ok ? '' : t`tool error · `) +
        String(preview.sizeBytes) +
        ' B · ~' +
        String(preview.tokensEst) +
        ' tokens' +
        (preview.truncated ? ' · ' + t`truncated` : ''),
      preview.ok ? '#5f6368' : '#b3261e'
    )
    wrap.appendChild(headline)
    if (preview.action === 'blocked') {
      wrap.appendChild(infoLine(preview.reason, '#b3261e'))
    } else if (preview.action === 'redacted') {
      wrap.appendChild(infoLine(preview.reason, '#b06000'))
    } else if (preview.findings.length > 0) {
      wrap.appendChild(infoLine(t`Review the findings before inserting`, '#b06000'))
    }
    const code = document.createElement('pre')
    code.setAttribute('data-vexel-mcp-preview-text', 'true')
    Object.assign(code.style, {
      margin: '0',
      maxHeight: '110px',
      overflow: 'auto',
      fontSize: '11px',
      whiteSpace: 'pre-wrap',
      color: '#202124',
    } satisfies Partial<CSSStyleDeclaration>)
    code.textContent = preview.previewText
    wrap.appendChild(code)
    if (preview.action !== 'blocked') {
      const buttons = document.createElement('div')
      buttons.style.display = 'flex'
      buttons.style.gap = '6px'
      const inline = document.createElement('button')
      inline.type = 'button'
      inline.setAttribute('data-vexel-mcp-insert', 'inline')
      inline.textContent = t`Insert inline`
      const attach = document.createElement('button')
      attach.type = 'button'
      attach.setAttribute('data-vexel-mcp-insert', 'attach')
      attach.textContent = t`Attach as file`
      for (const [btn, mode] of [
        [inline, 'inline'],
        [attach, 'attach'],
      ] as const) {
        Object.assign(btn.style, {
          appearance: 'none',
          border: '1px solid #dadce0',
          borderRadius: '999px',
          background: '#fff',
          fontSize: '12px',
          padding: '4px 10px',
          cursor: 'pointer',
        } satisfies Partial<CSSStyleDeclaration>)
        btn.addEventListener('click', () => {
          const provenance = {
            server,
            tool,
            calledAt: new Date(now()).toISOString(),
            durationMs,
            truncated: preview.truncated,
          }
          if (mode === 'attach') {
            const composed = composeMcpAttachment({ provenance, text: preview.text })
            opts.onInsert(composed.body, 'attach', composed.label)
          } else {
            opts.onInsert(composeMcpInline({ provenance, text: preview.text }), 'inline', tool)
          }
          opts.notify?.({ title: t`MCP result inserted`, kind: 'success' })
        })
        buttons.appendChild(btn)
      }
      wrap.appendChild(buttons)
    }
    rowsHost.appendChild(wrap)
  }

  function renderRetry(
    outcome: ReturnType<typeof planMcpInvocationOutcome>,
    server: string,
    tool: string,
    args: Record<string, unknown>
  ): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-retry]')
    if (old !== null) old.remove()
    if (!outcome.retryable || attempt > RETRY_MAX) return
    const wrap = document.createElement('div')
    wrap.setAttribute('data-vexel-mcp-retry', 'true')
    wrap.style.display = 'flex'
    wrap.style.gap = '6px'
    wrap.style.alignItems = 'center'
    wrap.appendChild(
      infoLine(
        t`Attempt` + ' ' + String(attempt) + '/' + String(RETRY_MAX) + ' — ' + outcome.detail,
        '#b3261e'
      )
    )
    const btn = document.createElement('button')
    btn.type = 'button'
    btn.setAttribute('data-vexel-mcp-retry-btn', 'true')
    btn.textContent = t`Retry`
    Object.assign(btn.style, {
      appearance: 'none',
      border: '1px solid #dadce0',
      borderRadius: '999px',
      background: '#fff',
      fontSize: '12px',
      padding: '4px 10px',
      cursor: 'pointer',
    } satisfies Partial<CSSStyleDeclaration>)
    btn.addEventListener('click', () => {
      // The press schedules ONE bounded attempt — never a background loop.
      const delay = outcome.retryDelayMs
      window.setTimeout(() => {
        if (!destroyed) void runSelected(attempt + 1, server, tool, args)
      }, delay)
    })
    wrap.appendChild(btn)
    rowsHost.appendChild(wrap)
  }

  function collectArgs(): Record<string, unknown> {
    const args: Record<string, unknown> = {}
    if (selectedTool === null || !selectedTool.form.ok) return args
    for (const field of selectedTool.form.fields) {
      const input = rowsHost.querySelector('[data-vexel-mcp-arg="' + field.name + '"]') as
        | HTMLInputElement
        | HTMLTextAreaElement
        | HTMLSelectElement
        | null
      if (input === null) continue
      if (input instanceof HTMLInputElement && input.type === 'checkbox') {
        if (input.checked) args[field.name] = true
        continue
      }
      const raw = input.value
      if (raw === '') continue
      if (field.kind === 'number') {
        const num = Number(raw)
        if (Number.isFinite(num)) args[field.name] = num
        continue
      }
      if (field.kind === 'json') {
        try {
          args[field.name] = JSON.parse(raw) as unknown
        } catch {
          // An invalid JSON field stays out of the arguments; the Run
          // proceeds with the rest (the tool re-asks if it needs it).
        }
        continue
      }
      args[field.name] = raw
    }
    return args
  }

  /** The selected server — read from the option attribute (linkedom-safe). */
  function selectedServerName(): string {
    const select = rowsHost.querySelector('[data-vexel-mcp-server]') as HTMLSelectElement | null
    if (select === null) return ''
    const selected =
      select.querySelector('option[selected]') ??
      select.querySelector('option:checked') ??
      select.querySelector('option')
    return selected?.getAttribute('value') ?? ''
  }

  async function runSelected(
    attemptIn: number,
    serverOverride?: string,
    toolOverride?: string,
    argsOverride?: Record<string, unknown>
  ): Promise<void> {
    const server = serverOverride ?? selectedServerName()
    const tool = toolOverride ?? selectedTool?.name ?? ''
    if (server === '' || tool === '') return
    attempt = attemptIn
    renderStatusLine(t`Running…`)
    const started = now()
    let res: Awaited<ReturnType<McpPort['call']>>
    try {
      res = await activePort.call(server, tool, argsOverride ?? collectArgs())
    } catch (err: unknown) {
      res = {
        ok: false,
        error: { code: 'E_CONNECT', message: String(err instanceof Error ? err.message : err) },
      }
    }
    if (destroyed) return
    const durationMs = Math.max(1, now() - started)
    const outcome = planMcpInvocationOutcome(res, attemptIn)
    if (outcome.kind === 'success' || outcome.kind === 'tool-error') {
      attempt = 1
      const oldRetry = rowsHost.querySelector('[data-vexel-mcp-retry]')
      if (oldRetry !== null) oldRetry.remove()
      renderStatusLine(
        outcome.kind === 'success' ? '' : t`The tool reported an error`,
        outcome.kind === 'success' ? undefined : '#b3261e'
      )
      const preview = planMcpResultPreview({
        text: outcome.text,
        isError: outcome.isError,
        secretMode: opts.secretMode ?? 'redact',
      })
      renderPreview(preview, server, tool, durationMs)
      if (outcome.kind === 'success') {
        await recordAndSaveShortcuts(server, tool)
      }
      opts.announce?.(server + '/' + tool + ' — ' + String(preview.sizeBytes) + ' B')
      return
    }
    renderStatusLine(outcome.detail, '#b3261e')
    if (outcome.kind === 'grant') {
      renderStatusLine(t`Grant denied — review the capability policy and try again`, '#b3261e')
      return
    }
    renderRetry(outcome, server, tool, argsOverride ?? collectArgs())
  }

  async function recordAndSaveShortcuts(server: string, tool: string): Promise<void> {
    try {
      const raw = await ledgerPorts.load()
      const ledger: McpInvocationLedger =
        raw === null || raw === undefined
          ? emptyShortcutLedger()
          : parseInvocationLedger(JSON.stringify(raw))
      const updated = recordShortcut(ledger, server, tool, now())
      await ledgerPorts.save(JSON.parse(serializeInvocationLedger(updated)) as unknown)
      shortcuts = planMcpShortcutRows(updated)
      renderShortcuts()
    } catch {
      // A ledger failure never breaks the invocation flow (the shortcuts
      // are a convenience, not a source of truth).
    }
  }

  async function loadTools(server: string, preselect?: string): Promise<void> {
    renderStatusLine(t`Loading tools…`)
    let res: Awaited<ReturnType<McpPort['tools']>>
    try {
      res = await activePort.tools(server)
    } catch (err: unknown) {
      res = {
        ok: false,
        error: { code: 'E_CONNECT', message: String(err instanceof Error ? err.message : err) },
      }
    }
    if (destroyed) return
    const load = planMcpToolsLoad(server, res)
    if (!load.ok) {
      renderStatusLine(load.message, '#b3261e')
      return
    }
    tools = load.tools
    selectedTool = null
    renderToolRows(preselect)
    renderStatusLine('')
  }

  function renderToolRows(preselect?: string): void {
    const old = rowsHost.querySelector('[data-vexel-mcp-tools]')
    if (old !== null) old.remove()
    const wrap = document.createElement('div')
    wrap.setAttribute('data-vexel-mcp-tools', 'true')
    wrap.style.display = 'flex'
    wrap.style.flexDirection = 'column'
    wrap.style.gap = '4px'
    if (tools.length === 0) {
      wrap.appendChild(infoLine(t`No tools cataloged for this server`))
    }
    for (const row of tools) {
      wrap.appendChild(
        toolButton(row, (picked) => {
          selectedTool = picked
          renderForm()
        })
      )
    }
    rowsHost.insertBefore(wrap, rowsHost.querySelector('[data-vexel-mcp-form]'))
    if (preselect !== undefined) {
      const match = tools.find((tool) => tool.name === preselect)
      if (match !== undefined) {
        selectedTool = match
        renderForm()
      }
    }
  }

  async function boot(): Promise<void> {
    renderStatusLine(t`Loading MCP servers…`)
    let res: Awaited<ReturnType<McpPort['status']>>
    try {
      res = await activePort.status()
    } catch (err: unknown) {
      res = {
        ok: false,
        error: { code: 'E_CONNECT', message: String(err instanceof Error ? err.message : err) },
      }
    }
    if (destroyed) return
    const load = planMcpServersLoad(res)
    if (!load.ok) {
      renderStatusLine(load.message, '#b3261e')
      return
    }
    servers = load.servers.map((s) => ({ name: s.name, state: s.state }))
    if (servers.length === 0) {
      renderStatusLine(t`No MCP servers configured — add entries to the companion mcp.json`)
      return
    }
    const select = selectServer(servers)
    select.addEventListener('change', () => {
      void loadTools(select.value)
    })
    rowsHost.insertBefore(select, rowsHost.querySelector('[data-vexel-mcp-status]'))
    // The typed `@mcp:server/tool` reference pre-fills the selection.
    let initial: { server: string; tool: string } | null = null
    if (opts.initialQuery !== undefined) {
      const parsed = parseMcpQuerySafe(opts.initialQuery)
      if (parsed !== null) initial = parsed
    }
    const firstServer =
      initial !== null && servers.some((s) => s.name === initial?.server)
        ? initial.server
        : (load.ready[0]?.name ?? servers[0]?.name ?? '')
    if (firstServer !== '') {
      // linkedom's select.value is getter-only; the selected state rides
      // the option attribute (the portable DOM spelling).
      const option = select.querySelector('option[value="' + firstServer + '"]')
      option?.setAttribute('selected', 'selected')
    }
    try {
      const raw = await ledgerPorts.load()
      shortcuts = planMcpShortcutRows(
        raw === null || raw === undefined
          ? emptyShortcutLedger()
          : parseInvocationLedger(JSON.stringify(raw))
      )
    } catch {
      shortcuts = []
    }
    renderShortcuts()
    await loadTools(firstServer, initial?.tool)
  }

  function parseMcpQuerySafe(raw: string): { server: string; tool: string } | null {
    // Local, dependency-light parse (the core grammar lives in core; the
    // pre-fill is a convenience — an invalid query simply leaves the
    // default selection).
    const match = /^@mcp:([a-z0-9][a-z0-9-]*)(?:\/([a-z0-9][a-z0-9-]*))?/.exec(raw)
    if (match === null) return null
    return { server: match[1] ?? '', tool: match[2] ?? '' }
  }

  void boot()

  return {
    panel,
    destroy() {
      destroyed = true
      panel.remove()
    },
  }
}

function defaultLedgerPorts(): McpLedgerPorts {
  // The M3 store facade degrades to in-memory ports outside MV3, so a
  // static import is safe here (the surface only mounts where the storage
  // facade already boots).
  const stores = getVexelStores()
  return {
    async load() {
      const res = await stores.recents.mcpInvocations.get()
      return res.ok ? res.value : null
    },
    async save(doc: unknown) {
      if (typeof doc === 'object' && doc !== null && 'schema' in doc && 'entries' in doc) {
        await stores.recents.mcpInvocations.set(doc as McpInvocationsV1)
      }
    },
  }
}

/**
 * Toggle-style mount for the palette header (the M76 command-picker
 * pattern): the first call mounts the runner panel into `container`, the
 * second removes it. The panel is self-contained; closing the palette
 * removes it with the popover.
 */
export function mountMcpPicker(
  container: HTMLElement,
  opts: McpRunSurfaceOptions & { initialQuery?: string }
): () => void {
  let panel: HTMLDivElement | null = null
  return () => {
    if (panel) {
      panel.remove()
      panel = null
      return
    }
    const runner = mountMcpRunner(container, opts)
    panel = runner.panel
  }
}

/**
 * Mount the MCP tools button next to the drawer's save/run controls (the
 * M76 "run button next to apply" pattern) and open the runner on demand.
 * Returns the button; the caller inserts it into its row exactly like the
 * command runner's.
 */
export function mountMcpDrawerButton(
  drawer: HTMLElement,
  opts: McpRunSurfaceOptions
): HTMLButtonElement {
  const btn = document.createElement('button')
  btn.type = 'button'
  btn.setAttribute('data-vexel-mcp-drawer-run', 'true')
  btn.setAttribute('aria-haspopup', 'true')
  Object.assign(btn.style, {
    appearance: 'none',
    border: '1px solid #dadce0',
    borderRadius: '999px',
    background: '#fff',
    padding: '4px 12px',
    fontSize: '12px',
    fontWeight: '500',
    color: '#3c4043',
    cursor: 'pointer',
  } satisfies Partial<CSSStyleDeclaration>)
  btn.textContent = t`Tools`

  const toggle = mountMcpPicker(drawer, opts)
  btn.addEventListener('click', (e) => {
    e.preventDefault()
    e.stopPropagation()
    const expanded = btn.getAttribute('aria-expanded') === 'true'
    toggle()
    btn.setAttribute('aria-expanded', expanded ? 'false' : 'true')
  })

  return btn
}
