/**
 * github-net — the M166 GitHub context (DOM tests).
 *
 *   M166 (milestones/M166.md): "Content script on github.com (optional
 *   permission) producing context via DOM and API…" / "Privacy controls
 *   and private repo warnings."
 *
 * Test plan line "Fixture pages." → the named fixture pages below (pull
 * diff, actions log, file, private badge); "Security tests." → the fail-closed
 * visibility (an unread badge composes as private-confirm-required) and
 * the secret scan riding the compose (the pure suite).
 *
 * The harvest corpus shapes are the canary: GitHub DOM changes land here
 * first as a failing harvest, never as a silently wrong attach.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  handleGithubContextCommand,
  harvestGithubContext,
  GITHUB_CONTEXT_MESSAGE_TYPE,
  type GithubContextPorts,
  type GithubRawHarvest,
} from '../../src/background/github-net'
import { isGithubContextPresentMessage } from '../../src/features/github-receiver'

// Ambient document swapping (the harvester reads the ambient globals).
const globals = globalThis as unknown as {
  document?: Document
  location?: unknown
}
let savedDocument: Document | null = null
let savedLocation: unknown = null

function useDom(html: string, path: string): void {
  const dom = parseHTML(html)
  savedDocument = globals.document
  savedLocation = (globals as { location?: unknown }).location
  globals.document = dom.document as unknown as Document
  ;(globals as { location: unknown }).location = { pathname: path }
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  if (savedLocation !== undefined) (globals as { location: unknown }).location = savedLocation
  savedDocument = null
  savedLocation = undefined
}

const PR_PAGE = `<!doctype html><html><head><title>Fix the overflow · acme/widget#128</title></head>
<body><div data-testid="repo-header"><span title="Label: Private">Private</span></div>
<table class="diff-table">
<tr><td class="blob-num">1</td><td class="blob-code"> keep me</td></tr>
<tr><td class="blob-num">2</td><td class="blob-code">-const a = 1</td></tr>
<tr><td class="blob-num">3</td><td class="blob-code">+const a = 2</td></tr>
</table></body></html>`

const ACTIONS_PAGE = `<!doctype html><html><head><title>ci · run 815 · acme/widget</title></head>
<body><div data-testid="repo-header"></div>
<div data-testid="log-line">2026-01-01T00:00:00Z ##[group]Run build</div>
<div data-testid="log-line">2026-01-01T00:00:01Z node build.js</div>
<div data-testid="log-line">2026-01-01T00:00:02Z ##[endgroup]</div>
<div data-testid="log-line">2026-01-01T00:00:03Z ##[group]Run deploy</div>
<div data-testid="log-line">2026-01-01T00:00:04Z ##[error]Process completed with exit code 1.</div>
<div data-testid="log-line">2026-01-01T00:00:05Z ##[endgroup]</div>
</body></html>`

const FILE_PAGE = `<!doctype html><html><head><title>a.ts · acme/widget</title></head>
<body><div data-testid="repo-header"></div>
<div data-testid="blob-code">export const a = 1</div>
<div data-testid="blob-code">export const b = 2</div>
</body></html>`

describe('M166 the harvester over the fixture corpus', () => {
  afterEach(restoreDom)

  it('harvests the PR diff with the private badge', () => {
    useDom(PR_PAGE, '/acme/widget/pull/128')
    const raw = harvestGithubContext()
    expect(raw.kind).toBe('pull')
    expect(raw.privateBadge).toBe(true)
    expect(raw.facts.diff).toContain('-const a = 1')
    expect(raw.facts.diff).toContain('+const a = 2')
    expect(raw.title).toContain('Fix the overflow')
  })

  it('harvests the failing Actions log lines', () => {
    useDom(ACTIONS_PAGE, '/acme/widget/actions/runs/815')
    const raw = harvestGithubContext()
    expect(raw.kind).toBe('actions')
    expect(raw.facts.log).toContain('##[group]Run build')
    expect(raw.facts.log).toContain('##[error]Process completed with exit code 1.')
  })

  it('harvests the blob lines on a file page', () => {
    useDom(FILE_PAGE, '/acme/widget/blob/main/src/a.ts')
    const raw = harvestGithubContext()
    expect(raw.kind).toBe('file')
    expect(raw.facts.file).toContain('export const a = 1')
    expect(raw.facts.file).toContain('export const b = 2')
  })
})

function basePorts(
  over: Partial<GithubContextPorts>,
  harvest: GithubRawHarvest
): GithubContextPorts {
  return {
    githubEnabled: async () => true,
    permissionsContains: async () => true,
    tabsQuery: async (query: Record<string, unknown>) =>
      query['active'] !== undefined
        ? [{ id: 7, url: 'https://github.com/acme/widget/pull/128' }]
        : [
            { id: 7, url: 'https://github.com/acme/widget/pull/128' },
            { id: 9, url: 'https://www.google.com/search?udm=50' },
          ],
    executeScript: async () => [{ result: harvest }],
    probeRepoVisibility: async () => null,
    focusAssistantTab: async () => true,
    sendToTab: async () => undefined,
    ...over,
  }
}

describe('M166 the handler over the ports (the background gate chain)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const PR_HARVEST: GithubRawHarvest = {
    title: 'Fix the overflow',
    kind: 'pull',
    privateBadge: true,
    facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n-const a = 1\n+const a = 2\n' },
  }

  it('composes, focuses the assistant tab and broadcasts (no send)', async () => {
    const sent: unknown[] = []
    const refused = await handleGithubContextCommand(basePorts({}, PR_HARVEST), false)
    expect(refused).toMatchObject({ ok: false, reason: 'private-confirm-required' })
    const outcome = await handleGithubContextCommand(
      basePorts(
        {
          sendToTab: async (_tabId, message) => {
            sent.push(message)
            return undefined
          },
        },
        PR_HARVEST
      ),
      true
    )
    expect(outcome).toMatchObject({ ok: true, focused: true, requiresConfirmation: true })
    expect(sent.length).toBeGreaterThan(0)
    const message = sent[0] as { type: string; payload: string; requiresConfirmation: boolean }
    expect(message.type).toBe(GITHUB_CONTEXT_MESSAGE_TYPE)
    expect(isGithubContextPresentMessage(message)).toBe(true)
    expect(message.payload).toContain('Provenance: github.com/acme/widget/pull/128')
    expect(message.payload).toContain('private repository')
    // No send member rides the wire message.
    expect(message['send']).toBeUndefined()
  })

  it('fail-closed chain: disabled, ungranted, non-github and unharvestable', async () => {
    expect(
      await handleGithubContextCommand(basePorts({ githubEnabled: async () => false }, PR_HARVEST))
    ).toMatchObject({ ok: false, reason: 'disabled' })
    expect(
      await handleGithubContextCommand(
        basePorts({ permissionsContains: async () => false }, PR_HARVEST)
      )
    ).toMatchObject({ ok: false, reason: 'permission-required' })
    expect(
      await handleGithubContextCommand(
        basePorts(
          {
            tabsQuery: async () => [{ id: 7, url: 'https://gitlab.com/acme/widget/pull/1' }],
          },
          PR_HARVEST
        )
      )
    ).toMatchObject({ ok: false, reason: 'not-a-context-page' })
    expect(
      await handleGithubContextCommand(
        basePorts(
          {
            executeScript: async () => {
              throw new Error('refused')
            },
          },
          PR_HARVEST
        )
      )
    ).toMatchObject({ ok: false, reason: 'not-a-context-page' })
  })

  it('a public repo composes without the private warning', async () => {
    const sent: unknown[] = []
    const outcome = await handleGithubContextCommand(
      basePorts(
        {
          probeRepoVisibility: async () => 'public',
          sendToTab: async (_tabId, message) => {
            sent.push(message)
            return undefined
          },
        },
        { ...PR_HARVEST, privateBadge: false }
      )
    )
    expect(outcome).toMatchObject({ ok: true, requiresConfirmation: false })
    const message = sent[0] as { payload: string; requiresConfirmation: boolean }
    expect(message.requiresConfirmation).toBe(false)
    expect(message.payload).not.toContain('private repository')
  })
})
