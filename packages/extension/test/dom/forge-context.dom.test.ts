/**
 * forge-net — the M167 forge context (DOM tests).
 *
 *   M167 (milestones/M167.md): "Fixtures and canaries." / acceptance:
 *   "Canary live."
 *
 * Test plan line "Fixtures." → the named fixture pages below (a GitLab
 * MR diff with a note, a Bitbucket PR diff, a Gitea issue thread and
 * commit, a pipeline log); "Security tests." → the fail-closed
 * visibility (the forges carry no GitHub-style badge — an unknown probe
 * answer composes as private-confirm-required) and the secret scan
 * riding the compose (the pure suite).
 *
 * The harvest corpus shapes are the canary: forge DOM changes land here
 * first as a failing harvest, never as a silently wrong attach.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { parseHTML } from 'linkedom'
import {
  FORGE_CONTEXT_MESSAGE_TYPE,
  handleForgeContextCommand,
  harvestForgeContext,
  type ForgeContextPorts,
  type ForgeRawHarvest,
} from '../../src/background/forge-net'
import { isForgeContextPresentMessage } from '../../src/features/forge-receiver'

// Ambient document swapping (the harvester reads the ambient globals).
const globals = globalThis as unknown as {
  document?: Document
  location?: unknown
}
let savedDocument: Document | null = null
let savedLocation: unknown = null

function useDom(html: string, path: string, host: string): void {
  const dom = parseHTML(html)
  savedDocument = globals.document
  savedLocation = (globals as { location?: unknown }).location
  globals.document = dom.document as unknown as Document
  ;(globals as { location: unknown }).location = { pathname: path, hostname: host }
}

function restoreDom(): void {
  if (savedDocument !== null) globals.document = savedDocument
  if (savedLocation !== undefined) (globals as { location: unknown }).location = savedLocation
  savedDocument = null
  savedLocation = undefined
}

const GITLAB_MR_PAGE = `<!doctype html><html><head><title>Fix the overflow · acme/widget!128</title></head>
<body><div data-testid="repo-header"></div>
<table class="diff">
<tr><td class="line_content"> keep me</td></tr>
<tr><td class="line_content">-const a = 1</td></tr>
<tr><td class="line_content">+const a = 2</td></tr>
</table>
<div class="note"><span class="author-link">gl-user</span><div class="note-body">please rebase</div></div>
</body></html>`

const GITLAB_ISSUE_PAGE = `<!doctype html><html><head><title>Crash on save · Issue #42 · acme/widget</title></head>
<body><div data-testid="repo-header"></div>
<div class="note"><span class="author-link">gl-user</span><div class="note-body">please attach the crash log</div></div>
</body></html>`

const GITLAB_PIPELINE_PAGE = `<!doctype html><html><head><title>pipeline 9912 · acme/widget</title></head>
<body><div data-testid="repo-header"></div>
<div class="job-log">2026-01-01T00:00:00Z section_start:1:build
2026-01-01T00:00:01Z make all
2026-01-01T00:00:02Z section_end:2:build
2026-01-01T00:00:03Z section_start:3:deploy
2026-01-01T00:00:04Z ERROR: Job failed: deploy refused
2026-01-01T00:00:05Z section_end:5:deploy</div>
</body></html>`

const BITBUCKET_PR_PAGE = `<!doctype html><html><head><title>Fix the overflow · pull request #7 · acme/widget</title></head>
<body><div class="repo-header"></div>
<table class="diff">
<tr class="diff-line"><td class="diff-line-content">-const a = 1</td></tr>
<tr class="diff-line"><td class="diff-line-content">+const a = 2</td></tr>
</table></body></html>`

const GITEA_ISSUE_PAGE = `<!doctype html><html><head><title>Crash on save · Issue #42 · acme/widget</title></head>
<body><div class="repo-header"></div>
<div class="comment"><span class="author">gt-user</span><div class="render-content">crash log attached</div></div>
</body></html>`

describe('M167 the harvester over the fixture corpus (the canary)', () => {
  afterEach(restoreDom)

  it('harvests the GitLab MR diff and note through the gitlab recipe', () => {
    useDom(GITLAB_MR_PAGE, '/acme/widget/-/merge_requests/128', 'gitlab.com')
    const raw = harvestForgeContext()
    expect(raw.provider).toBe('gitlab')
    expect(raw.kind).toBe('pull')
    expect(raw.privateBadge).toBe(false)
    expect(raw.facts.diff).toContain('-const a = 1')
    expect(raw.facts.diff).toContain('+const a = 2')
    expect(raw.title).toContain('Fix the overflow')
  })

  it('harvests the GitLab issue thread through the gitlab recipe', () => {
    useDom(GITLAB_ISSUE_PAGE, '/acme/widget/-/issues/42', 'gitlab.com')
    const raw = harvestForgeContext()
    expect(raw.provider).toBe('gitlab')
    expect(raw.kind).toBe('issue')
    expect(raw.facts.comments).toEqual([{ author: 'gl-user', body: 'please attach the crash log' }])
  })

  it('harvests the GitLab pipeline log', () => {
    useDom(GITLAB_PIPELINE_PAGE, '/acme/widget/-/pipelines/9912', 'gitlab.com')
    const raw = harvestForgeContext()
    expect(raw.kind).toBe('ci')
    expect(raw.facts.log).toContain('ERROR: Job failed: deploy refused')
  })

  it('harvests the Bitbucket PR diff through the bitbucket recipe', () => {
    useDom(BITBUCKET_PR_PAGE, '/acme/widget/pull-requests/7', 'bitbucket.org')
    const raw = harvestForgeContext()
    expect(raw.provider).toBe('bitbucket')
    expect(raw.kind).toBe('pull')
    expect(raw.facts.diff).toContain('+const a = 2')
  })

  it('harvests the Gitea issue thread through the gitea recipe', () => {
    useDom(GITEA_ISSUE_PAGE, '/acme/widget/issues/42', 'gitea.com')
    const raw = harvestForgeContext()
    expect(raw.provider).toBe('gitea')
    expect(raw.kind).toBe('issue')
    expect(raw.facts.comments).toEqual([{ author: 'gt-user', body: 'crash log attached' }])
  })
})

function basePorts(over: Partial<ForgeContextPorts>, harvest: ForgeRawHarvest): ForgeContextPorts {
  return {
    forgeEnabled: async () => true,
    permissionsContains: async () => true,
    tabsQuery: async (query: Record<string, unknown>) =>
      query['active'] !== undefined
        ? [{ id: 7, url: 'https://gitlab.com/acme/widget/-/merge_requests/128' }]
        : [
            { id: 7, url: 'https://gitlab.com/acme/widget/-/merge_requests/128' },
            { id: 9, url: 'https://www.google.com/search?udm=50' },
          ],
    executeScript: async () => [{ result: harvest }],
    probeRepoVisibility: async () => null,
    focusAssistantTab: async () => true,
    sendToTab: async () => undefined,
    ...over,
  }
}

describe('M167 the handler over the ports (the background gate chain)', () => {
  afterEach(() => {
    vi.restoreAllMocks()
  })

  const GITLAB_HARVEST: ForgeRawHarvest = {
    title: 'Fix the overflow',
    provider: 'gitlab',
    kind: 'pull',
    privateBadge: false,
    facts: { diff: 'diff --git a/src/a.ts b/src/a.ts\n-const a = 1\n+const a = 2\n' },
  }

  it("acceptance: 'No tokens in browser storage.' — visibility fails closed, the compose refuses then confirms", async () => {
    const sent: unknown[] = []
    // The forges carry no GitHub-style badge and the probe answers
    // unknown → private → the FIRST gesture refuses.
    const refused = await handleForgeContextCommand(basePorts({}, GITLAB_HARVEST), false)
    expect(refused).toMatchObject({ ok: false, reason: 'private-confirm-required' })
    const outcome = await handleForgeContextCommand(
      basePorts(
        {
          sendToTab: async (_tabId, message) => {
            sent.push(message)
            return undefined
          },
        },
        GITLAB_HARVEST
      ),
      true
    )
    expect(outcome).toMatchObject({ ok: true, focused: true, requiresConfirmation: true })
    expect(sent.length).toBeGreaterThan(0)
    const message = sent[0] as { type: string; payload: string; requiresConfirmation: boolean }
    expect(message.type).toBe(FORGE_CONTEXT_MESSAGE_TYPE)
    expect(isForgeContextPresentMessage(message)).toBe(true)
    expect(message.payload).toContain('Provenance: gitlab.com/acme/widget/-/merge_requests/128')
    expect(message.payload).toContain('private repository')
    // No send member rides the wire message, and no token bytes exist
    // anywhere on it.
    expect(message['send']).toBeUndefined()
    expect(JSON.stringify(message)).not.toContain('glpat-')
  })

  it('fail-closed chain: disabled, ungranted, non-forge and unharvestable', async () => {
    expect(
      await handleForgeContextCommand(
        basePorts({ forgeEnabled: async () => false }, GITLAB_HARVEST)
      )
    ).toMatchObject({ ok: false, reason: 'disabled' })
    expect(
      await handleForgeContextCommand(
        basePorts({ permissionsContains: async () => false }, GITLAB_HARVEST)
      )
    ).toMatchObject({ ok: false, reason: 'permission-required' })
    expect(
      await handleForgeContextCommand(
        basePorts(
          {
            tabsQuery: async () => [{ id: 7, url: 'https://github.com/acme/widget/pull/1' }],
          },
          GITLAB_HARVEST
        )
      )
    ).toMatchObject({ ok: false, reason: 'not-a-context-page' })
    expect(
      await handleForgeContextCommand(
        basePorts(
          {
            executeScript: async () => {
              throw new Error('refused')
            },
          },
          GITLAB_HARVEST
        )
      )
    ).toMatchObject({ ok: false, reason: 'not-a-context-page' })
  })

  it('a public probe answer composes without the private warning', async () => {
    const sent: unknown[] = []
    const outcome = await handleForgeContextCommand(
      basePorts(
        {
          probeRepoVisibility: async () => 'public',
          sendToTab: async (_tabId, message) => {
            sent.push(message)
            return undefined
          },
        },
        GITLAB_HARVEST
      )
    )
    expect(outcome).toMatchObject({ ok: true, requiresConfirmation: false })
    const message = sent[0] as { payload: string; requiresConfirmation: boolean }
    expect(message.requiresConfirmation).toBe(false)
    expect(message.payload).not.toContain('private repository')
  })
})
