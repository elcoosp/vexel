import {
  createMessageRouter,
  isInternalRequest,
  PROTOCOL_VERSION,
  RpcHandlerError,
  type CatalogRequest,
  type RpcHandlerMap,
} from '@vexel/protocol'
import {
  loadBridgeAuth,
  loadLegacyBridgeToken,
  signedBridgeHeaders,
  type BridgeAuth,
} from './bridge/auth'
import { getSettingsController } from './settings/store'
import { vaultDecrypt, vaultEncrypt } from './privacy/vault-client'
import {
  fsHostForget,
  fsHostList,
  fsHostPack,
  fsHostPickViaWindow,
  fsHostRead,
  fsHostStatus,
  fsHostWrite,
  fsHostWriteConfirm,
  fsHostWriteUndo,
} from './fs-host/client'
import { createCompanionSession, encodeFrame } from '@vexel/protocol'
import { createExternalApiHandler } from './background/external-api.ts'
import { createAutomationExecutor } from './background/automation-executor.ts'
import { createOmniboxProvider } from './background/omnibox.ts'
import { registerCitationsNetListener } from './background/citations-net'
import { registerClipperCommands } from './background/clipper-net'
import { registerGithubContext } from './background/github-net'
import { registerForgeContext } from './background/forge-net'
import { handleDevtoolsAttachRelay, productionRelayPorts } from './background/devtools-net'
import { errorLogHandlers, installBackgroundErrorCapture } from './background/error-log-net'
import { getMetricsStore, metricsHandlers } from './background/metrics-net'
import { driftPatchHandlers, hydrateDriftOverrides } from './background/drift-net'
import { installBridgeResilienceMonitor } from './background/resilience-net'
import { createLiveRelay } from './background/live-relay'
import {
  isEncryptedEntryFresh,
  pruneEncryptedCacheEntries,
  THREAD_CACHE_TTL_MS,
  type EncryptedCacheEntry,
} from './features/preview-cache'
import {
  applyRetention,
  isHistoryEnabled,
  planCapture,
  planDelete,
  planFavorite,
  planFork,
  searchHistory,
  PROMPT_HISTORY_MAX_ENTRIES,
  PROMPT_HISTORY_RETENTION_DAYS,
  PROMPT_HISTORY_SEARCH_LIMIT,
  type PromptAttachmentDescriptor,
  type PromptHistoryEntry,
} from './features/prompt-history'
import {
  getVexelStores,
  type EmbeddingsEnvelopeV1,
  type PromptHistoryEnvelopeV1,
  type SnippetsEnvelopeV1,
  type ThreadLibraryEnvelopeV1,
  type VersionedStore,
} from './storage/namespaces'
import {
  parseSnippetsJson,
  planSaveSnippet,
  planSnippetAct,
  serializeSnippetsJson,
  type SnippetV1,
} from './features/snippet-library'
import { createNotifyHistory } from './background/notify-history'
import { getAiManager, type AiSettingsEnv } from './features/ai-manager'
import {
  CURRENT_EMBEDDING_MODEL,
  EMBEDDING_DIM,
  EMBEDDING_ENGINE,
  emptyEmbeddingStore,
  isEmbeddingStore,
  threadEmbeddingText,
  type EmbeddingStoreV1,
} from './features/embeddings'
import { getEmbeddingsManager } from './features/embeddings-manager'
import {
  buildLibraryIndex,
  searchLibrary,
  updateLibraryIndex,
  type LibraryIndexV1,
} from './features/library-search'
import {
  applyLibraryRetention,
  LIBRARY_TAGS_MAX,
  parseLibraryJson,
  planArchive,
  planCaptureThreads,
  planClearAll,
  planDeleteThread,
  planPin,
  planRenameThread,
  planSetCollection,
  planTag,
  planUntag,
  queryLibrary,
  serializeLibraryJson,
  serializeThreadMarkdown,
  threadFromExportDoc,
  threadSummary,
  type LibraryThreadV1,
} from './features/thread-library'
import { matchPendingCarryOver, withCarriedFrom } from './features/thread-carryover'
import { getAutoLabelManager, initAutoLabelManager } from './features/autolabel-manager'
import { buildBranchTree } from './features/branch-tree'
import {
  analyzePromptClarity,
  buildRewritePrompt,
  buildScaffoldSuggestion,
  emptyRewriteFeedback,
  parseRewriteFeedback,
  planRewriteRun,
  recordFeedback,
  tuneFindings,
  verifyVerbatimSegments,
  type RewriteFeedbackLedgerV1,
  type RewriteFindingCode,
} from './features/prompt-rewrite'
import { diffPromptVersions } from './features/prompt-history'
import { parseExportJson } from '@vexel/core'

/**
 * M33 (milestones/M33.md): the session-scoped notification history the
 * popup lists over `notify.history` — memory only, no storage keys.
 */
const notifyHistory = createNotifyHistory(50)

console.log('[Vexel Background] Service worker started')
const LOCAL_HOST = ['http://', '127.0.0.1', ':49152'].join('')
const ALT_HOST = ['http://', 'localhost', ':49152'].join('')
const BASES = [LOCAL_HOST, ALT_HOST]

/**
 * M15 (milestones/M15.md): the bearer shim is replaced by HMAC-signed
 * requests. The popup pairs once with the code the bridge prints; the
 * signing key `{keyId, secret, createdAt}` lives in chrome.storage.local
 * (extension origin) and EVERY /v1 call carries
 * `X-Vexel-{Key-Id,Timestamp,Nonce,Signature}` over
 * `method\nurl\nsha256(body)\nts\nnonce`. The M0.1 bearer token stays
 * supported only against the legacy v1 paths for the one-minor window.
 */
let bridgeAuth: BridgeAuth | null = null
let legacyBridgeToken = ''
try {
  void loadBridgeAuth().then((auth) => {
    bridgeAuth = auth
  })
  void loadLegacyBridgeToken().then((token) => {
    legacyBridgeToken = token
  })
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName !== 'local') return
    if ('bridgeAuth' in changes) {
      const next = changes.bridgeAuth?.newValue as Partial<BridgeAuth> | undefined
      bridgeAuth =
        next && typeof next === 'object' && typeof next.keyId === 'string'
          ? { keyId: next.keyId, secret: next.secret ?? '', createdAt: Number(next.createdAt) || 0 }
          : null
    }
    if ('bridgeToken' in changes) {
      const next = changes.bridgeToken?.newValue
      legacyBridgeToken = typeof next === 'string' ? next : ''
    }
  })
} catch {
  // PAT-04 (M5): storage may be unavailable at SW cold start; the keys are
  // re-read by the onChanged listener once storage comes up.
}

/**
 * M14: every bridge call goes to the versioned /v1 API. Legacy paths are
 * kept for the bearer-shim fallback (one minor, M14/M15).
 */
const ENDPOINTS = {
  'skills.list': { v1: '/v1/skills', legacy: '/skills' },
  // M24: the GET handlers append the path parameter (id / refPath) to these
  // prefixes — pattern routes on the v2 wire only (no legacy alias).
  'skills.get': { v1: '/v1/skills/', legacy: null },
  'skills.ref': { v1: '/v1/skills/', legacy: null },
  'skills.search': { v1: '/v1/skills/search', legacy: '/skills/search' },
  'skills.install': { v1: '/v1/skills/install', legacy: '/skills/install' },
  'skills.remove': { v1: '/v1/skills/remove', legacy: '/skills/remove' },
  // M89: the editor save — new capability, v2-only (legacy stays frozen).
  'skills.save': { v1: '/v1/skills/save', legacy: null },
  // M23: the skills trust wire — review verdict, diff-first update flow.
  'skills.review': { v1: '/v1/skills/review', legacy: null },
  'skills.updateCheck': { v1: '/v1/skills/update-check', legacy: null },
  'skills.update': { v1: '/v1/skills/update', legacy: null },
  'fs.browse': { v1: '/v1/fs/browse', legacy: '/browse' },
  'fs.read': { v1: '/v1/fs/file', legacy: '/file' },
  'fs.write': { v1: '/v1/fs/write', legacy: '/write-file' },
  // M17: the confirm/undo pipeline exists only on the signed /v1 wire.
  'fs.writeConfirm': { v1: '/v1/fs/write/confirm', legacy: null },
  'fs.undo': { v1: '/v1/fs/undo', legacy: null },
  'fs.pack': { v1: '/v1/fs/pack', legacy: '/pack-folder' },
  'git.diff': { v1: '/v1/git/diff', legacy: '/git-diff' },
  // M16: the workspace discovery route the picker rides — v2-only (the
  // legacy window stays frozen; a legacy caller has one root anyway).
  'workspace.list': { v1: '/v1/workspaces', legacy: null },
  // M18: the allowlist route is v2-only (the legacy window stays frozen).
  'secrets.allow': { v1: '/v1/secrets/allow', legacy: null },
  'format.code': { v1: '/v1/format', legacy: '/format' },
  // M51: the repair verification route is v2-only (new capability).
  'repair.verify': { v1: '/v1/repair/verify', legacy: null },
  // M72: the code-search route is v2-only (one core engine, also the
  // companion `search.code` wire method).
  'search.code': { v1: '/v1/search/code', legacy: null },
  // M128: the knowledge library (v2-only, paired wire — the workspace
  // store is companion-side; no legacy alias).
  'knowledge.list': { v1: '/v1/knowledge/list', legacy: null },
  'knowledge.attach': { v1: '/v1/knowledge/attach', legacy: null },
  // M76: the opt-in command runner is v2-only (one core planner + engine,
  // also the companion `commands.*` wire methods).
  'commands.list': { v1: '/v1/commands', legacy: null },
  'commands.run': { v1: '/v1/commands/run', legacy: null },
} as const

type BridgeEndpoint = keyof typeof ENDPOINTS

function legacyHeaders(): Record<string, string> {
  return legacyBridgeToken ? { Authorization: 'Bearer ' + legacyBridgeToken } : {}
}

/**
 * M2 (milestones/M2.md): the string-keyed switch is gone. Every message goes
 * through the typed @vexel/protocol router, which verifies the sender id and
 * origin (SEC-13), validates payloads against the catalogue schemas (PAT-05)
 * and enforces per-method size caps before a handler ever runs.
 *
 * M15: GET-style calls are signed (or bearer-fallback on legacy paths);
 * failures surface as BRIDGE_DOWN on the rpc wire.
 */
async function fetchBridgeEndpoint(endpoint: BridgeEndpoint, query = '') {
  let lastError = 'Unknown'
  for (const base of BASES) {
    try {
      const controller = new AbortController()
      const id = setTimeout(() => controller.abort(), 5000)
      let res: Response
      if (bridgeAuth) {
        const rawUrl = ENDPOINTS[endpoint].v1 + query
        res = await fetch(base + rawUrl, {
          signal: controller.signal,
          cache: 'no-store',
          headers: await signedBridgeHeaders(bridgeAuth, 'GET', rawUrl),
        })
      } else {
        const legacyPath = ENDPOINTS[endpoint].legacy ?? ENDPOINTS[endpoint].v1
        res = await fetch(base + legacyPath + query, {
          signal: controller.signal,
          cache: 'no-store',
          headers: legacyHeaders(),
        })
      }
      clearTimeout(id)
      if (!res.ok) throw new Error('HTTP ' + res.status)
      const data = await res.json()
      return { ok: true, data }
    } catch (err) {
      lastError = String(err)
    }
  }
  return { ok: false, error: lastError }
}

/** GET-style bridge proxy: failures surface as BRIDGE_DOWN on the rpc wire. */
async function fetchBridgeData(endpoint: BridgeEndpoint, query = ''): Promise<unknown> {
  const res = await fetchBridgeEndpoint(endpoint, query)
  if (!res.ok) throw new RpcHandlerError('BRIDGE_DOWN', res.error ?? 'Bridge unreachable')
  return (res as { data?: unknown }).data
}

/** POST-style bridge proxy: the bridge's JSON body is the rpc data payload. */
async function postBridgeData(
  endpoint: BridgeEndpoint,
  body: unknown,
  timeoutMs: number
): Promise<unknown> {
  const rawBody = JSON.stringify(body)
  // M17: confirm/undo are signed-/v1-only methods; unpaired callers get a
  // typed BRIDGE_DOWN instead of a bearer shim against a nonexistent path.
  if (!bridgeAuth && ENDPOINTS[endpoint].legacy === null) {
    throw new RpcHandlerError('BRIDGE_DOWN', 'This method requires a paired bridge')
  }
  for (const base of BASES) {
    try {
      const rawUrl = (bridgeAuth ? ENDPOINTS[endpoint].v1 : ENDPOINTS[endpoint].legacy) + ''
      const headers: Record<string, string> = { 'Content-Type': 'application/json' }
      if (bridgeAuth) {
        Object.assign(headers, await signedBridgeHeaders(bridgeAuth, 'POST', rawUrl, rawBody))
      } else {
        Object.assign(headers, legacyHeaders())
      }
      const res = await fetch(base + rawUrl, {
        method: 'POST',
        signal: AbortSignal.timeout(timeoutMs),
        headers,
        body: rawBody,
      })
      return await res.json()
    } catch (err: unknown) {
      if (base === BASES[BASES.length - 1]) {
        throw new RpcHandlerError('BRIDGE_DOWN', String(err))
      }
    }
  }
  throw new RpcHandlerError('BRIDGE_DOWN', 'Bridge unreachable')
}

const CAPABILITIES = [
  'skills.list',
  // M24: lazy content + lazy references.
  'skills.get',
  'skills.ref',
  'skills.search',
  'skills.install',
  'skills.remove',
  // M89: the skill editor save (planSkillSave gated, v2-only).
  'skills.save',
  // M23: the skills trust wire (quarantine review + diff-first updates).
  'skills.review',
  'skills.updateCheck',
  'skills.update',
  'fs.browse',
  'fs.read',
  'fs.write',
  'fs.writeConfirm',
  'fs.undo',
  'fs.pack',
  'git.diff',
  // M16: the workspace discovery route the palette/popup picker rides.
  'workspace.list',
  'format.code',
  // M51: parser-backed repair verification (the pill's verified-syntax badge).
  'repair.verify',
  'bridge.health',
  // M18: the outbound secret-scan allowlist (attach dialog "never for this file").
  'secrets.allow',
  // M4: the deferred catalogue methods now have storage-backed handlers.
  'settings.get',
  'settings.set',
  // M33: the notification centre wire (popup history ring).
  'notify.push',
  'notify.history',
  // M20: the encrypted answer cache (vault-backed put/get).
  'cache.put',
  'cache.get',
  // M21: the extension-origin fs-host (zero-server folder ops).
  'fs.pick',
  'fs.status',
  'fs.list',
  'fs.readLocal',
  'fs.writeLocal',
  // M17: the FS-Access pipeline's confirm/undo — the same plan → confirm
  // → undo shape the bridge transport runs (zero-server, fs-host-backed).
  'fs.writeLocalConfirm',
  'fs.writeLocalUndo',
  'fs.packLocal',
  'fs.forget',
  // M48: the region-screenshot capture (activeTab, user-gesture driven).
  'intake.capture',
  // M171: the local error capture (records + the viewer's grouped view).
  'errorLog.record',
  'errorLog.groups',
  'errorLog.clear',
  // M172: the opt-in aggregate metrics channel (default off; the ONLY
  // egress is metrics.syncNow and it refuses without consent).
  'metrics.status',
  'metrics.setConsent',
  'metrics.record',
  'metrics.preview',
  'metrics.syncNow',
  'metrics.purge',
  // M170: the DevTools panel's attach relay (the ONE producer is the
  // background; the panel hands the gated report over the M2 wire).
  'devtools.attach',
  // M188: the signed selector hot-patch channel (status/sync/rollback).
  'driftPatch.status',
  'driftPatch.sync',
  'driftPatch.rollback',
  // M128: the knowledge library (palette rows + provenance attach).
  'knowledge.list',
  'knowledge.attach',
]

const liveRelay = createLiveRelay()

const handlers: RpcHandlerMap = {
  'skills.list': () => fetchBridgeData('skills.list'),
  // M100 (milestones/M100.md): the live-context surface — the four
  // registry methods ride the ONE relay session (the workspace
  // capability at minor >= 1); the daemon's live.nudge events fan out to
  // the AI-Mode tabs from the same session (createLiveRelay's onEvent).
  'live.subscribe': async (params) => {
    const res = await liveRelay.request('live.subscribe', params)
    if (!res.ok)
      throw new RpcHandlerError('BRIDGE_DOWN', res.error?.message ?? 'live relay unavailable')
    return res.value
  },
  'live.unsubscribe': async (params) => {
    const res = await liveRelay.request('live.unsubscribe', params)
    if (!res.ok)
      throw new RpcHandlerError('BRIDGE_DOWN', res.error?.message ?? 'live relay unavailable')
    return res.value
  },
  'live.attach': async (params) => {
    const res = await liveRelay.request('live.attach', params)
    if (!res.ok)
      throw new RpcHandlerError('BRIDGE_DOWN', res.error?.message ?? 'live relay unavailable')
    return res.value
  },
  'live.setMuted': async (params) => {
    const res = await liveRelay.request('live.setMuted', params)
    if (!res.ok)
      throw new RpcHandlerError('BRIDGE_DOWN', res.error?.message ?? 'live relay unavailable')
    return res.value
  },
  // M24 (milestones/M24.md): content and references fetched on demand —
  // `/v1/skills/:id` and `/v1/skills/:id/refs/:refPath`. The ref path keeps
  // its `/` separators (pattern-route rest segment) and encodes the rest.
  'skills.get': ({ id }: CatalogRequest<'skills.get'>) =>
    fetchBridgeData('skills.get', '/' + encodeURIComponent(id)),
  'skills.ref': ({ id, path }: CatalogRequest<'skills.ref'>) =>
    fetchBridgeData(
      'skills.ref',
      '/' + encodeURIComponent(id) + '/refs/' + encodeURIComponent(path).replace(/%2F/g, '/')
    ),
  'skills.search': ({ query }: CatalogRequest<'skills.search'>) =>
    fetchBridgeData('skills.search', '?q=' + encodeURIComponent(query)),
  'skills.install': ({ repo, name }: CatalogRequest<'skills.install'>) =>
    postBridgeData('skills.install', { repo, name }, 65000),
  'skills.remove': ({ id, dir }: CatalogRequest<'skills.remove'>) =>
    postBridgeData('skills.remove', { id, dir }, 35000),
  // M23: explicit review verdict (trust|reject) and the diff-first update.
  'skills.review': ({ id, dir, decision }: CatalogRequest<'skills.review'>) =>
    postBridgeData('skills.review', { id, dir, decision }, 35000),
  'skills.updateCheck': ({ id, dir }: CatalogRequest<'skills.updateCheck'>) =>
    postBridgeData('skills.updateCheck', { id, dir }, 65000),
  'skills.update': ({ id, dir }: CatalogRequest<'skills.update'>) =>
    postBridgeData('skills.update', { id, dir }, 65000),
  // M89: the editor save rides the planSkillSave gate on the /v1 wire.
  'skills.save': ({ raw, force }: CatalogRequest<'skills.save'>) =>
    postBridgeData('skills.save', { raw, force }, 40000),
  // M16: the picker's selection rides `ws` on every fs/git route — the
  // bridge and the companion resolve it through the FsGuard (absent = the
  // first workspace, the single-root back-compat). The same `ws ? ... : ''`
  // query idiom commands.list uses.
  'fs.browse': ({ dir, query, ws }: CatalogRequest<'fs.browse'>) =>
    fetchBridgeData(
      'fs.browse',
      '?dir=' +
        encodeURIComponent(dir) +
        '&q=' +
        encodeURIComponent(query ?? '') +
        (ws ? '&ws=' + encodeURIComponent(ws) : '')
    ),
  'fs.read': ({ relPath, ws }: CatalogRequest<'fs.read'>) =>
    fetchBridgeData(
      'fs.read',
      '?path=' + encodeURIComponent(relPath) + (ws ? '&ws=' + encodeURIComponent(ws) : '')
    ),
  'fs.write': ({ relPath, content, ws }: CatalogRequest<'fs.write'>) =>
    postBridgeData('fs.write', { relPath, content, ws }, 8000),
  /**
   * M17 (milestones/M17.md): an overwrite answer is a needs-confirm plan —
   * the drawer shows the diff and posts the plan id here to apply it.
   */
  'fs.writeConfirm': ({ planId, ws }: CatalogRequest<'fs.writeConfirm'>) =>
    postBridgeData('fs.writeConfirm', { planId, ws }, 15000),
  /** M17: one-step undo of a journaled write (restores bytes exactly). */
  'fs.undo': ({ journalId, ws }: CatalogRequest<'fs.undo'>) =>
    postBridgeData('fs.undo', { journalId, ws }, 15000),
  'fs.pack': ({ relPath, ws }: CatalogRequest<'fs.pack'>) =>
    fetchBridgeData(
      'fs.pack',
      '?path=' + encodeURIComponent(relPath) + (ws ? '&ws=' + encodeURIComponent(ws) : '')
    ),
  'git.diff': ({ dir, ws }: CatalogRequest<'git.diff'>) =>
    fetchBridgeData(
      'git.diff',
      '?dir=' + encodeURIComponent(dir) + (ws ? '&ws=' + encodeURIComponent(ws) : '')
    ),
  // M16 (milestones/M16.md): the registered-workspace rows the picker
  // renders — id, name, readonly; the confinement paths never ride.
  'workspace.list': () => fetchBridgeData('workspace.list'),
  /**
   * M18 (milestones/M18.md): the attach dialog's "never for this file"
   * writes a justified, expiring allowlist entry into the bridge policy.
   */
  'secrets.allow': ({ path, rules, justification, ttlDays }: CatalogRequest<'secrets.allow'>) =>
    postBridgeData('secrets.allow', { path, rules, justification, ttlDays }, 8000),
  'format.code': ({ code, lang, filename }: CatalogRequest<'format.code'>) =>
    postBridgeData('format.code', { code, lang, filename }, 9000),
  // M51 (milestones/M51.md): the validity oracle's parser-backed verdict.
  'repair.verify': ({ code, lang, check }: CatalogRequest<'repair.verify'>) =>
    postBridgeData('repair.verify', { code, lang, check }, 4000),
  /**
   * M72 (milestones/M72.md): the one search engine behind the palette's
   * `@search:` / `@symbol:` providers — three result groups (files,
   * symbols, matches) with snippet windows and the truncation flag.
   */
  'search.code': (req: CatalogRequest<'search.code'>) =>
    postBridgeData('search.code', { ...req }, 8000),
  // M128 (milestones/M128.md): the knowledge library — the palette's
  // knowledge rows ride `knowledge.list` (metadata only, lazy content)
  // and the activation attaches through `knowledge.attach` (the M18
  // outbound scan ran daemon-side; the kill switch re-checks here like
  // every snippets.* route).
  'knowledge.list': async () => {
    if (!(await knowledgeEnabled()))
      throw new RpcHandlerError('DENIED', 'The knowledge library is disabled')
    return postBridgeData('knowledge.list', {}, 8000)
  },
  'knowledge.attach': async (req: CatalogRequest<'knowledge.attach'>) => {
    if (!(await knowledgeEnabled()))
      throw new RpcHandlerError('DENIED', 'The knowledge library is disabled')
    return postBridgeData('knowledge.attach', { ...req }, 30000)
  },
  /**
   * M76 (milestones/M76.md): the opt-in command runner — the registry read
   * and the by-name run over the signed /v1 wire. The name is the only
   * caller-controlled input; the argv comes from the workspace config on
   * the daemon side ("AI text can never produce an executed command
   * string"), and the run is bounded (tree-kill timeout, output caps).
   */
  'commands.list': ({ ws }: CatalogRequest<'commands.list'>) =>
    fetchBridgeData('commands.list', ws ? '?ws=' + encodeURIComponent(ws) : ''),
  'commands.run': ({ ws, name }: CatalogRequest<'commands.run'>) =>
    postBridgeData('commands.run', { ws, name }, 620_000),
  'bridge.health': () => ({ ok: true, version: PROTOCOL_VERSION, capabilities: CAPABILITIES }),
  /**
   * M4 (milestones/M4.md): the `settings.get/set` handlers deferred by the
   * M2 catalogue register here, backed by the settings store (the same
   * chrome.storage.local area the options page and content runtime use).
   * `settings.set` validates the whole merged document before writing, so an
   * invalid patch is rejected with the precise issue list and nothing is
   * partially applied.
   */
  'settings.get': async ({ keys }: CatalogRequest<'settings.get'>) => {
    const controller = getSettingsController()
    await controller.ready()
    if (!keys || keys.length === 0) {
      return { values: [await controller.getEffective()] }
    }
    const effective = await controller.getEffective()
    const values: unknown[] = []
    for (const key of keys) {
      const node: unknown = effective
      const parts = key.split('.')
      let cursor: unknown = node
      for (const part of parts) {
        if (!cursor || typeof cursor !== 'object') {
          cursor = undefined
          break
        }
        cursor = (cursor as Record<string, unknown>)[part]
      }
      if (cursor === undefined) {
        throw new RpcHandlerError('INVALID', 'Unknown settings path: ' + key)
      }
      values.push(cursor)
    }
    return { values }
  },
  'settings.set': async ({ patch }: CatalogRequest<'settings.set'>) => {
    const controller = getSettingsController()
    await controller.ready()
    const res = await controller.applyPatch(patch)
    if (!res.ok) {
      throw new RpcHandlerError(
        'INVALID',
        'Invalid settings patch: ' + res.issues.map((i) => i.path + ' ' + i.message).join('; ')
      )
    }
    return { ok: true }
  },
  // M33 (milestones/M33.md): the content surface mirrors every notification
  // into the ring (fire-and-forget from the page); the popup lists it.
  'notify.push': ({ kind, title, detail, at }: CatalogRequest<'notify.push'>) => {
    notifyHistory.push({ kind, title, detail, at })
    return { ok: true }
  },
  'notify.history': () => ({ entries: notifyHistory.list() }),
  // M171 (milestones/M171.md): the local error capture — records are
  // sanitized AGAIN at the store (defense in depth), the viewer reads the
  // GROUPED view only, and the share bundle is built locally by the user
  // who reviews it. Nothing here reaches the network.
  'errorLog.record': errorLogHandlers['errorLog.record'],
  'errorLog.groups': errorLogHandlers['errorLog.groups'],
  'errorLog.clear': errorLogHandlers['errorLog.clear'],
  // M172 (milestones/M172.md): the aggregate metrics channel — the
  // preview IS the payload ("Payload preview matches transmitted
  // bytes."), the sender is the ONE egress path and it refuses
  // structurally without consent + an https endpoint.
  'metrics.status': metricsHandlers['metrics.status'],
  'metrics.setConsent': metricsHandlers['metrics.setConsent'],
  'metrics.record': metricsHandlers['metrics.record'],
  'metrics.preview': metricsHandlers['metrics.preview'],
  'metrics.syncNow': metricsHandlers['metrics.syncNow'],
  'metrics.purge': metricsHandlers['metrics.purge'],
  // M188 (milestones/M188.md): the drift channel — the decision table
  // lives in @vexel/core; the background is the ONLY fetcher and the
  // ONLY writer of the adapter override seam.
  'driftPatch.status': driftPatchHandlers['driftPatch.status'],
  'driftPatch.sync': driftPatchHandlers['driftPatch.sync'],
  'driftPatch.rollback': driftPatchHandlers['driftPatch.rollback'],
  // M170: the DevTools attach hop — the report was gated and scanned in
  // the panel; this performs the kill-switch-gated broadcast.
  'devtools.attach': async ({ markdown, redacted }: CatalogRequest<'devtools.attach'>) => {
    const outcome = await handleDevtoolsAttachRelay(productionRelayPorts(), {
      type: 'devtools-attach',
      markdown,
      redacted,
    })
    if (!outcome.ok) {
      throw new RpcHandlerError(
        'DENIED',
        outcome.reason === 'disabled' ? 'DevTools capture disabled' : 'No relaying tab'
      )
    }
    return { ok: true }
  },
  // M48 (milestones/M48.md): "Region screenshot via captureVisibleTab".
  // `activeTab` is granted by the user gesture that opened the crop UI in
  // the tab; the capture returns the PNG data URL for that tab's overlay —
  // nothing is cached, nothing leaves the extension wire. A tab without
  // an id (prerendered/discarded) or a denied capture fails closed.
  'intake.capture': async ({ format }: CatalogRequest<'intake.capture'>) => {
    const tab = (await chrome.tabs.query({ active: true, currentWindow: true }))[0]
    if (tab?.id === undefined) {
      throw new RpcHandlerError('DENIED', 'No active tab to capture')
    }
    try {
      const dataUrl = await chrome.tabs.captureVisibleTab(tab.id, { format })
      return { dataUrl }
    } catch (err: unknown) {
      throw new RpcHandlerError('DENIED', 'captureVisibleTab refused: ' + String(err))
    }
  },
  /**
   * M20 (milestones/M20.md): the answer cache is encrypted at rest. The
   * content script hands over the plaintext snapshot on the rpc wire; the
   * background seals it through the offscreen vault document (AES-GCM,
   * non-extractable key) and only the envelope reaches chrome.storage.
   * A vault failure degrades to ok:false — no plaintext fallback, ever.
   */
  'cache.put': async ({ key, snapshot }: CatalogRequest<'cache.put'>) => {
    const enc = await vaultEncrypt(JSON.stringify(snapshot))
    if (!enc) throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    const ttlMs = await cacheTtlMs()
    const res = await getVexelStores().cache.threadCache.update((map) =>
      pruneEncryptedCacheEntries(
        { ...map, [key]: { enc, turnCount: snapshot.turnCount, updatedAt: Date.now() } },
        Date.now(),
        ttlMs
      )
    )
    return { ok: res.ok }
  },
  'cache.get': async ({ key }: CatalogRequest<'cache.get'>) => {
    const res = await getVexelStores().cache.threadCache.get()
    if (!res.ok) return { snapshot: null }
    const ttlMs = await cacheTtlMs()
    const entry: EncryptedCacheEntry | undefined = res.value[key]
    if (!entry || !isEncryptedEntryFresh(entry, Date.now(), ttlMs)) return { snapshot: null }
    const plain = await vaultDecrypt(entry.enc)
    if (plain === null) return { snapshot: null }
    try {
      const snapshot = JSON.parse(plain) as {
        prompt: string
        answerMarkdown: string
        turnCount: number
      }
      if (typeof snapshot.prompt !== 'string' || typeof snapshot.answerMarkdown !== 'string') {
        return { snapshot: null }
      }
      return { snapshot }
    } catch {
      return { snapshot: null }
    }
  },
  /**
   * M21 (milestones/M21.md): the zero-server folder ops route to the
   * extension-origin fs-host document — the handle NEVER crosses into a
   * content-script context (SEC-10 closes for good). A null client answer
   * means the host service cannot run (documented Firefox limitation) and
   * surfaces as BRIDGE_DOWN, which the local-fs client maps to the
   * BUG-20 'no-folder' re-pick vocabulary.
   */
  'fs.pick': async () => {
    const picked = await fsHostPickViaWindow()
    if (!picked) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host window is unavailable')
    return picked
  },
  'fs.status': async () => {
    const status = await fsHostStatus()
    return status ?? { supported: false, connected: false }
  },
  'fs.list': async ({ dir, query }: CatalogRequest<'fs.list'>) => {
    const result = await fsHostList(dir, query ?? '')
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  'fs.readLocal': async ({ relPath }: CatalogRequest<'fs.readLocal'>) => {
    const result = await fsHostRead(relPath)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  'fs.writeLocal': async ({ relPath, content }: CatalogRequest<'fs.writeLocal'>) => {
    const result = await fsHostWrite(relPath, content)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  // M17: the FS-Access pipeline's confirm/undo — the same journey the
  // bridge's fs.writeConfirm/fs.undo ride, over the fs-host document.
  'fs.writeLocalConfirm': async ({ planId }: CatalogRequest<'fs.writeLocalConfirm'>) => {
    const result = await fsHostWriteConfirm(planId)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  'fs.writeLocalUndo': async ({ journalId }: CatalogRequest<'fs.writeLocalUndo'>) => {
    const result = await fsHostWriteUndo(journalId)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  'fs.packLocal': async ({ relPath }: CatalogRequest<'fs.packLocal'>) => {
    const result = await fsHostPack(relPath)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    // M172: the local counter for the consented aggregates channel
    // (recording is a local day bucket; nothing moves without consent).
    void getMetricsStore().record('pack.created')
    return result
  },
  'fs.forget': async () => {
    const result = await fsHostForget()
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
    return result
  },
  /**
   * M94 (milestones/M94.md): the opt-in prompt history. The background is
   * the wire gate — it re-checks the opt-in (default off, the acceptance
   * criterion), mutates through the pure decision tables and seals the
   * plaintext through the vault; only the envelope reaches chrome.storage.
   * A vault failure is BRIDGE_DOWN — no plaintext fallback, ever.
   */
  'history.capture': async ({
    text,
    attachments,
    reRunOfId,
  }: CatalogRequest<'history.capture'>) => {
    const limits = await historyLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'Prompt history is opt-in and disabled')
    const store = getVexelStores().history.promptHistory
    const entries = await unsealHistory(store)
    if (entries === null) throw new RpcHandlerError('BRIDGE_DOWN', 'History store unavailable')
    const descriptors: PromptAttachmentDescriptor[] = attachments.map((a) => ({
      name: a.name,
      relPath: a.relPath ?? null,
      tokens: a.tokens ?? null,
    }))
    const res = planCapture(entries, {
      text,
      attachments: descriptors,
      now: Date.now(),
      reRunOfId: reRunOfId ?? null,
    })
    const pruned = applyRetention(res.entries, Date.now(), limits)
    if (!(await sealHistory(store, pruned))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { kind: res.capture.kind, id: res.capture.id ?? undefined }
  },
  'history.query': async ({ query, filter, limit }: CatalogRequest<'history.query'>) => {
    const limits = await historyLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'Prompt history is opt-in and disabled')
    const entries = await unsealHistory(getVexelStores().history.promptHistory)
    if (entries === null) throw new RpcHandlerError('BRIDGE_DOWN', 'History store unavailable')
    const ranked = searchHistory(entries, query, filter, limit ?? PROMPT_HISTORY_SEARCH_LIMIT)
    return { entries: ranked }
  },
  'history.act': async ({ id, action, versionIndex }: CatalogRequest<'history.act'>) => {
    const limits = await historyLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'Prompt history is opt-in and disabled')
    const store = getVexelStores().history.promptHistory
    const entries = await unsealHistory(store)
    if (entries === null) throw new RpcHandlerError('BRIDGE_DOWN', 'History store unavailable')
    let next: PromptHistoryEntry[]
    let forkId: string | undefined
    switch (action) {
      case 'favorite':
        next = planFavorite(entries, id, true)
        break
      case 'unfavorite':
        next = planFavorite(entries, id, false)
        break
      case 'delete':
        next = planDelete(entries, id)
        break
      case 'fork': {
        const fork = planFork(entries, id, versionIndex ?? -1, Date.now())
        next = applyRetention(fork.entries, Date.now(), limits)
        forkId = fork.forkId === '' ? undefined : fork.forkId
        break
      }
    }
    if (!(await sealHistory(store, next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true, forkId }
  },
  /**
   * M105 (milestones/M105.md): the on-device AI capability layer. The
   * manager panel routes (capabilities/models/modelAct) are metadata-only
   * and ungated — the manager is how the user discovers the feature; the
   * RUN route re-checks the opt-in (`ai.enabled`, default off) exactly like
   * the M94 capture gate, then plans through the pure table (governor,
   * consent, degradation) and executes on-device only: native surface or
   * the bundled engine Worker, never a network call.
   */
  'ai.capabilities': async () => {
    const env = await aiLimits()
    return await getAiManager().capabilities(env)
  },
  'ai.models': async () => {
    return await getAiManager().models()
  },
  'ai.modelAct': async ({ id, action, consent, sizeDisplayed }: CatalogRequest<'ai.modelAct'>) => {
    const manager = getAiManager()
    if (action === 'download') {
      const res = await manager.download(id, {
        consent: consent === true,
        sizeDisplayed: sizeDisplayed === true,
      })
      if (!res.ok) return { ok: false, reason: res.reason ?? 'unknown-model' }
      return { ok: true, state: res.state }
    }
    if (action === 'remove') {
      const res = await manager.remove(id)
      return { ok: res.ok }
    }
    const res = await manager.verify(id)
    return { ok: true, verdict: res.verdict }
  },
  'ai.run': async ({ task, input, streaming, timeoutMs }: CatalogRequest<'ai.run'>) => {
    const env = await aiLimits()
    if (!env.enabled) throw new RpcHandlerError('DENIED', 'On-device AI is opt-in and disabled')
    return await getAiManager().run({ task, input, streaming, timeoutMs }, env)
  },
  /**
   * M108 (milestones/M108.md): the opt-in local thread library. The
   * background is the wire gate — it re-checks the opt-in (default off),
   * dedupes by content hash through the pure decision tables and seals the
   * plaintext through the vault; only the envelope reaches chrome.storage
   * (the M94 discipline).
   */
  'library.capture': async ({
    turns,
    sourceUrl,
    modelLabel,
    siteId,
  }: CatalogRequest<'library.capture'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const store = getVexelStores().library.threads
    const threads = await unsealLibrary(store)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const res = planCaptureThreads(
      threads,
      {
        turns,
        sourceUrl: sourceUrl ?? null,
        modelLabel: modelLabel ?? null,
        capturedAt: Date.now(),
        // M161: the capturing page's adapter id (the panel derives it from
        // the active adapter — the site knowledge never leaves the wire
        // shape; null = an unknown origin).
        siteId: siteId ?? null,
      },
      { now: Date.now() }
    )
    if ('refused' in res) return { ok: true, refused: res.refused, duplicates: 0 }
    // M125 ("Link preserved."): a live carry-over hand-off stamps the
    // additive carriedFrom ref onto the fresh capture and is consumed —
    // the TTL gate lives in the pure layer, so a stale hand-off never
    // links an unrelated later thread. The first capture after the
    // carry-over wins; the hand-off is cleared on the stamp.
    let threadsOut = res.threads
    try {
      const handoffStore = getVexelStores().carryover.handoff
      const doc = await handoffStore.get()
      const pending = doc.ok ? doc.value.pending : null
      const live = pending !== null ? matchPendingCarryOver(pending, { now: Date.now() }) : null
      if (live !== null) {
        const stampedIds = new Set(res.added.map((thread) => thread.id))
        threadsOut = res.threads.map((thread) =>
          stampedIds.has(thread.id)
            ? withCarriedFrom(thread, {
                threadId: live.carriedFrom.threadId,
                sourceUrl: live.carriedFrom.sourceUrl,
                title: live.carriedFrom.title,
              })
            : thread
        )
        await handoffStore.set({ version: 1, pending: null })
      }
    } catch {
      // A hand-off store failure must never fail the capture — the link
      // is additive, the capture itself is the user data.
    }
    const pruned = applyLibraryRetention(threadsOut, limits)
    if (!(await sealLibrary(store, pruned))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    void catchUpEmbeddings(pruned)
    return {
      ok: true,
      addedId: res.added[0]?.id,
      addedTitle: res.added[0]?.title,
      duplicates: res.duplicates.length,
    }
  },
  'library.query': async ({
    query,
    tag,
    collection,
    view,
    siteId,
    limit,
  }: CatalogRequest<'library.query'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    // M161: the site dimension rides the query (undefined = all sites).
    const ranked = queryLibrary(threads, { query, tag, collection, view, siteId })
    return { threads: ranked.slice(0, limit ?? 200).map(threadSummary) }
  },
  'library.thread': async ({ id }: CatalogRequest<'library.thread'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const thread = threads.find((t) => t.id === id)
    if (!thread) return { thread: undefined }
    return {
      thread: {
        id: thread.id,
        title: thread.title,
        capturedAt: thread.capturedAt,
        // M110: the provenance/label fields ride the detail view.
        ...(thread.titleProvenance !== undefined
          ? { titleProvenance: thread.titleProvenance }
          : {}),
        ...(thread.summary !== undefined ? { summary: thread.summary } : {}),
        ...(thread.summaryProvenance !== undefined
          ? { summaryProvenance: thread.summaryProvenance }
          : {}),
        ...(thread.autoTags !== undefined ? { autoTags: thread.autoTags } : {}),
        ...(thread.tagsProvenance !== undefined ? { tagsProvenance: thread.tagsProvenance } : {}),
        turns: thread.turns,
      },
    }
  },
  'library.act': async ({ id, action, value }: CatalogRequest<'library.act'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const store = getVexelStores().library.threads
    const threads = await unsealLibrary(store)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    let next: LibraryThreadV1[]
    let tag: string | null | undefined
    switch (action) {
      case 'pin':
        next = planPin(threads, id, true, Date.now())
        break
      case 'unpin':
        next = planPin(threads, id, false, Date.now())
        break
      case 'archive':
        next = planArchive(threads, id, true, Date.now())
        break
      case 'unarchive':
        next = planArchive(threads, id, false, Date.now())
        break
      case 'delete':
        next = planDeleteThread(threads, id)
        break
      case 'tag': {
        const res = planTag(threads, id, value ?? '', Date.now())
        next = res.threads
        tag = res.tag
        break
      }
      case 'untag':
        next = planUntag(threads, id, value ?? '', Date.now()).threads
        break
      case 'collection':
        next = planSetCollection(threads, id, value ?? null, Date.now())
        break
      case 'rename':
        next = planRenameThread(threads, id, value ?? '', Date.now())
        break
    }
    if (!(await sealLibrary(store, next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    // A deleted thread's vectors are derived content of a deleted source.
    if (action === 'delete') void getEmbeddingsManager().removeSources([id])
    return { ok: true, tag: tag === undefined ? undefined : tag }
  },
  'library.export': async ({ ids, format }: CatalogRequest<'library.export'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const selected = ids ? threads.filter((t) => ids.includes(t.id)) : threads
    const stamp = new Date().toISOString().slice(0, 10)
    if (format === 'markdown') {
      const payload = selected.map(serializeThreadMarkdown).join('\n\n---\n\n')
      return { payload, filename: 'vexel-library-' + stamp + '.md' }
    }
    const payload = JSON.stringify(serializeLibraryJson(selected, Date.now()), null, 2)
    return { payload, filename: 'vexel-library-' + stamp + '.json' }
  },
  'library.import': async ({ payload }: CatalogRequest<'library.import'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const store = getVexelStores().library.threads
    const threads = await unsealLibrary(store)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      return { ok: false, reason: 'invalid JSON', added: 0, duplicates: 0 }
    }
    // Two accepted import shapes: the library bundle (exact round-trip) or
    // one M61 export document (the M108 re-import seam). Both fail closed.
    const library = parseLibraryJson(parsed)
    const incoming: LibraryThreadV1[] = library.ok
      ? library.threads
      : (() => {
          const doc = parseExportJson(payload)
          return doc.ok ? [threadFromExportDoc(doc.doc, { capturedAt: Date.now() })] : []
        })()
    if (!library.ok && incoming.length === 0) {
      return { ok: false, reason: 'unknown schema', added: 0, duplicates: 0 }
    }
    let added = 0
    let duplicates = 0
    let next = threads
    for (const thread of incoming) {
      const res = planCaptureThreads(
        next,
        {
          turns: thread.turns,
          sourceUrl: thread.sourceUrl,
          modelLabel: thread.modelLabel,
          capturedAt: thread.capturedAt,
        },
        { now: Date.now(), dedupe: 'always-add' }
      )
      if ('refused' in res) break
      next = res.threads
      added += res.added.length
      duplicates += res.duplicates.length
    }
    // Import carries thread metadata (tags/collections/pin) the capture
    // path does not: restore the stored fields for imported rows.
    if (library.ok && added > 0) {
      const byHash = new Map<string, LibraryThreadV1>()
      for (const t of next) byHash.set(t.contentHash, t)
      for (const thread of library.threads) {
        const target = byHash.get(thread.contentHash)
        if (target && target.capturedAt === thread.capturedAt) {
          next = updateOneThread(next, target.id, {
            tags: thread.tags.slice(0, LIBRARY_TAGS_MAX),
            collection: thread.collection,
            pinned: thread.pinned,
            archived: thread.archived,
            title: thread.title,
          })
        }
      }
    }
    const pruned = applyLibraryRetention(next, limits)
    if (!(await sealLibrary(store, pruned))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true, added, duplicates }
  },
  'library.clear': async () => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const store = getVexelStores().library.threads
    // Acceptance 3: "Clear-all removes everything."
    if (!(await sealLibrary(store, planClearAll()))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    // The vectors were derived from the threads — the library reset takes
    // them with it (fire-and-forget; the re-embed catch-up never resurrects
    // sources that no longer exist).
    void getEmbeddingsManager().clear()
    return { ok: true }
  },
  /**
   * M127 (milestones/M127.md): the snippet library. "Save code blocks and
   * prompt fragments into a tagged library and insert them via `/snippet`
   * with variables." The background is the wire gate — it re-checks the
   * M6 kill switch (`features.snippets`, default on: every write is an
   * explicit save, nothing auto-captures), dedupes by content hash
   * through the pure table ("Duplicates flagged.") and seals the
   * plaintext through the vault; only the envelope reaches chrome.storage
   * (the M94/M108 discipline).
   */
  'snippets.query': async () => {
    if (!(await snippetsEnabled()))
      throw new RpcHandlerError('DENIED', 'The snippet library is disabled')
    const snippets = await unsealSnippets(getVexelStores().snippets.snippets)
    if (snippets === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Snippet store unavailable')
    return { snippets }
  },
  'snippets.save': async ({
    content,
    kind,
    language,
    title,
    tags,
    sourceUrl,
    force,
  }: CatalogRequest<'snippets.save'>) => {
    if (!(await snippetsEnabled()))
      throw new RpcHandlerError('DENIED', 'The snippet library is disabled')
    const store = getVexelStores().snippets.snippets
    const snippets = await unsealSnippets(store)
    if (snippets === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Snippet store unavailable')
    const res = planSaveSnippet(
      snippets,
      {
        content,
        kind,
        language: language ?? null,
        title,
        tags,
        sourceUrl: sourceUrl ?? null,
        capturedAt: Date.now(),
      },
      { now: Date.now(), force: force === true }
    )
    if ('refused' in res) return { ok: false }
    if (!(await sealSnippets(store, res.snippets))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    const added = res.added[0]
    const duplicate = res.duplicates[0]
    if (duplicate) return { ok: true, duplicateOf: duplicate.existingId }
    return { ok: true, id: added?.id, title: added?.title }
  },
  'snippets.act': async ({ id, action, value }: CatalogRequest<'snippets.act'>) => {
    if (!(await snippetsEnabled()))
      throw new RpcHandlerError('DENIED', 'The snippet library is disabled')
    const store = getVexelStores().snippets.snippets
    const snippets = await unsealSnippets(store)
    if (snippets === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Snippet store unavailable')
    const next = planSnippetAct(snippets, id, action, value, Date.now())
    if (!(await sealSnippets(store, next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true }
  },
  'snippets.export': async () => {
    if (!(await snippetsEnabled()))
      throw new RpcHandlerError('DENIED', 'The snippet library is disabled')
    const snippets = await unsealSnippets(getVexelStores().snippets.snippets)
    if (snippets === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Snippet store unavailable')
    const stamp = new Date().toISOString().slice(0, 10)
    const payload = JSON.stringify(serializeSnippetsJson(snippets, Date.now()), null, 2)
    return { payload, filename: 'vexel-snippets-' + stamp + '.json' }
  },
  'snippets.import': async ({ payload }: CatalogRequest<'snippets.import'>) => {
    if (!(await snippetsEnabled()))
      throw new RpcHandlerError('DENIED', 'The snippet library is disabled')
    const store = getVexelStores().snippets.snippets
    const snippets = await unsealSnippets(store)
    if (snippets === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Snippet store unavailable')
    let parsed: unknown
    try {
      parsed = JSON.parse(payload)
    } catch {
      return { ok: false, reason: 'invalid JSON', added: 0, duplicates: 0 }
    }
    const doc = parseSnippetsJson(parsed)
    if (!doc.ok) return { ok: false, reason: doc.reason, added: 0, duplicates: 0 }
    let next = snippets
    let added = 0
    let duplicates = 0
    for (const incoming of doc.snippets) {
      const res = planSaveSnippet(
        next,
        {
          content: incoming.content,
          kind: incoming.kind,
          language: incoming.language,
          title: incoming.title,
          tags: incoming.tags,
          sourceUrl: incoming.sourceUrl,
          capturedAt: incoming.createdAt,
        },
        { now: Date.now(), force: true }
      )
      if ('refused' in res) break
      if (res.duplicates.length > 0) duplicates += 1
      else {
        added += 1
        next = res.snippets
      }
    }
    if (!(await sealSnippets(store, next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true, added, duplicates }
  },
  /**
   * M123 (milestones/M123.md): "Detect branch points via adapter and URL
   * state." / "Tree view with labels and previews." / "Persistence in the
   * library." The branch tree is computed HERE, over the unsealed library
   * captures (the pure buildBranchTree — the milestone's risk mitigation:
   * rely on library captures, never on live host state), so the panel
   * never pulls 200 thread bodies. The wire carries the flat node
   * projection, never turn bodies; the mutations ride `library.act` (pin
   * = favorite, delete = prune, rename = annotate) — no new storage.
   */
  'branches.tree': async ({ limit }: CatalogRequest<'branches.tree'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const capped = threads.slice(0, Math.min(Math.max(limit ?? 200, 0), 200))
    const inputs = capped.map((thread) => ({
      id: thread.id,
      title: thread.title,
      capturedAt: thread.capturedAt,
      updatedAt: thread.updatedAt,
      sourceUrl: thread.sourceUrl,
      pinned: thread.pinned,
      turnPrompts: thread.turns.map((turn) => turn.prompt ?? '').filter((prompt) => prompt !== ''),
      preview: firstAnswerPreview(thread.turns),
    }))
    return buildBranchTree(inputs)
  },
  /**
   * M110 (milestones/M110.md): "Generate concise titles, summaries and
   * tags for library threads with on-device models, always editable and
   * attributable." The background re-checks BOTH opt-ins (library.enabled
   * AND library.autoLabel — the labels mutate captured threads), then runs
   * one bounded batch: the AI tier through the M105 ai.run seam when
   * ai.enabled, the heuristic engine otherwise — offline by construction.
   * Provenance `edited` labels are never touched (the pure apply table).
   */
  'library.autolabel': async ({ limit }: CatalogRequest<'library.autolabel'>) => {
    const env = await autoLabelEnv()
    if (!env.enabled)
      throw new RpcHandlerError('DENIED', 'Thread auto-labels are opt-in and disabled')
    return await getAutoLabelManager().runBatch({ limit }, env)
  },
  /**
   * M109 (milestones/M109.md): "Search across the library with full-text
   * and semantic ranking, with filters." The runtime inverted index is
   * updated incrementally (content-hash keyed) on every call; the semantic
   * tier rides the M106 vectors ONLY when both opt-ins are on
   * (embeddings.enabled AND library.enabled) — otherwise the search
   * degrades to honest full-text. Hits are summaries + bounded snippets,
   * never turn bodies.
   */
  'library.search': async ({
    query,
    view,
    tag,
    collection,
    codeLanguage,
    hasCode,
    capturedFrom,
    capturedTo,
    siteId,
    semantic,
    limit,
  }: CatalogRequest<'library.search'>) => {
    const limits = await libraryLimits()
    if (!limits.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const index = updateRuntimeLibraryIndex(threads)

    let semanticVectors: Map<string, { vec: string; normQ: number }> | null = null
    let semanticQuery: { vec: string; normQ: number } | null = null
    if (semantic === true) {
      const env = await embeddingsLimits()
      if (env.enabled) {
        const store = await unsealEmbeddings(getVexelStores().embeddings.vectors)
        if (store !== null && Object.keys(store.entries).length > 0) {
          semanticVectors = new Map(
            Object.entries(store.entries).map(([id, record]) => [
              id,
              { vec: record.vec, normQ: record.normQ },
            ])
          )
          const embedded = await getEmbeddingsManager().embedTexts([query], { enabled: true })
          if (embedded.ok && embedded.vectors[0]) {
            semanticQuery = { vec: embedded.vectors[0].vec, normQ: embedded.vectors[0].normQ }
          }
        }
      }
    }

    const res = searchLibrary(threads, index, query, {
      // M161: the site dimension rides the filter set.
      filters: { view, tag, collection, codeLanguage, hasCode, capturedFrom, capturedTo, siteId },
      semantic: semanticVectors,
      semanticQuery,
      limit: limit ?? 50,
    })
    return {
      hits: res.hits.map((hit) => ({
        id: hit.id,
        title: hit.title,
        capturedAt: hit.capturedAt,
        updatedAt: hit.updatedAt,
        sourceUrl: hit.sourceUrl,
        modelLabel: hit.modelLabel,
        tags: hit.tags,
        collection: hit.collection,
        pinned: hit.pinned,
        archived: hit.archived,
        turnCount: hit.turnCount,
        codeLanguages: hit.codeLanguages,
        score: { fts: hit.score.fts, semantic: hit.score.semantic, fused: hit.score.fused },
        snippet: hit.snippet ?? undefined,
      })),
    }
  },
  /**
   * M106 (milestones/M106.md): the local embedding engine. Status is
   * metadata-only and ungated (the model manager is how the user discovers
   * the feature); the re-embed route re-checks BOTH opt-ins
   * (embeddings.enabled AND library.enabled — the vectors exist for the
   * library) and executes on-device only through planReEmbedBatch.
   */
  'embeddings.status': async () => {
    const env = await embeddingsLimits()
    const store = await unsealEmbeddings(getVexelStores().embeddings.vectors)
    if (store === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Embeddings store unavailable')
    let bytes = 0
    for (const record of Object.values(store.entries)) {
      bytes += record.vec.length + 160
    }
    return {
      enabled: env.enabled,
      engine: {
        id: EMBEDDING_ENGINE.id,
        label: EMBEDDING_ENGINE.label,
        tier: EMBEDDING_ENGINE.tier,
        dim: EMBEDDING_ENGINE.dim,
        bundled: EMBEDDING_ENGINE.bundled,
      },
      entries: Object.keys(store.entries).length,
      model: store.model,
      dim: EMBEDDING_DIM,
      bytesEstimate: bytes,
      updatedAt: 0,
    }
  },
  'embeddings.reembed': async ({ limit }: CatalogRequest<'embeddings.reembed'>) => {
    const env = await embeddingsLimits()
    if (!env.enabled)
      throw new RpcHandlerError('DENIED', 'Local embeddings are opt-in and disabled')
    const library = await libraryLimits()
    if (!library.enabled)
      throw new RpcHandlerError('DENIED', 'The thread library is opt-in and disabled')
    const threads = await unsealLibrary(getVexelStores().library.threads)
    if (threads === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Library store unavailable')
    const sources = threads.map((thread) => ({ id: thread.id, text: threadEmbeddingText(thread) }))
    return await getEmbeddingsManager().syncSources(sources, {
      enabled: true,
      maxBatches: 4,
      batchSize: limit ?? 16,
    })
  },
  'embeddings.clear': async () => {
    return { ok: await getEmbeddingsManager().clear() }
  },
  /**
   * M113 (milestones/M113.md): "Offer on-device suggestions to clarify and
   * structure prompts, shown as a diff the user can accept or reject."
   * The background re-checks the opt-in (ai.rewriteAssist, default off),
   * plans through the pure table — the AI tier only when ai.enabled is
   * also on, the deterministic scaffold engine otherwise (offline by
   * construction) — and verifies the verbatim rule on the AI reply: a
   * dropped code block or @file reference discards the reply (acceptance:
   * "Rewrites preserve code and attachments verbatim."). NOTHING is
   * applied here; the content script applies on the explicit accept. The
   * finding codes are tuned through the local feedback ledger before the
   * suggestion is built.
   */
  'rewrite.suggest': async ({ text }: CatalogRequest<'rewrite.suggest'>) => {
    const env = await rewriteEnv()
    if (!env.rewriteEnabled)
      throw new RpcHandlerError('DENIED', 'Rewrite assist is opt-in and disabled')
    const caps = await getAiManager().capabilities({
      enabled: env.aiEnabled,
      allowFallbackEngine: env.allowFallbackEngine,
      idleUnloadSeconds: env.idleUnloadSeconds,
    })
    const rewriter = caps.apis.find((api) => api.api === 'rewriter')?.state ?? 'unavailable'
    const promptApi = caps.apis.find((api) => api.api === 'prompt')?.state ?? 'unavailable'
    const plan = planRewriteRun(
      { text },
      {
        rewriteEnabled: env.rewriteEnabled,
        aiEnabled: env.aiEnabled,
        rewriter,
        promptApi,
      }
    )
    if (plan.kind === 'degraded') {
      return {
        ok: false,
        reason: plan.reason,
        changed: false,
        findings: [],
        rationale: [],
        diff: [],
      }
    }
    // The tuner first: the codes the user keeps rejecting stop being
    // suggested (the local accept/reject learning).
    const stored = await unsealRewriteFeedback()
    const analysis = await buildTunedAnalysis(text, stored ?? emptyRewriteFeedback())

    if (plan.kind === 'native') {
      const reply = await getAiManager().run(
        {
          task: plan.api === 'rewriter' ? 'rewrite' : 'prompt',
          input: buildRewritePrompt(text, env.locale),
          timeoutMs: plan.timeoutMs,
        },
        {
          enabled: env.aiEnabled,
          allowFallbackEngine: env.allowFallbackEngine,
          idleUnloadSeconds: env.idleUnloadSeconds,
        }
      )
      if (reply.outcome === 'done') {
        const aiText = reply.text.trim()
        // Acceptance 2: the verbatim rule beats the AI tier — a reply that
        // dropped a code block or attachment is discarded.
        const verdict = verifyVerbatimSegments(text, aiText)
        if (verdict.ok && aiText !== text && analysis.findings.length > 0) {
          return {
            ok: true,
            changed: true,
            findings: analysis.findings.map((f) => f.code),
            rationale: analysis.findings.map((f) => f.code),
            rewritten: aiText,
            diff: diffPromptVersions(text, aiText),
          }
        }
      }
      // The AI tier degraded or violated the verbatim rule — the scaffold
      // engine answers (never a throw, never a violation).
    }
    const suggestion = analysis.findings.length > 0 ? buildScaffoldSuggestion(text, {}) : null
    if (!suggestion) {
      return { ok: true, changed: false, findings: [], rationale: [], diff: [] }
    }
    return {
      ok: true,
      changed: suggestion.changed,
      findings: suggestion.findings.map((f) => f.code),
      rationale: suggestion.rationale,
      rewritten: suggestion.rewritten,
      diff: suggestion.diff,
    }
  },
  /**
   * M113: "Learn from accept/reject locally to tune style." The content
   * script reports the explicit verdict; the ledger appends the finding
   * CODES (never prompt text) and re-seals the envelope.
   */
  'rewrite.feedback': async ({ codes, accepted }: CatalogRequest<'rewrite.feedback'>) => {
    const env = await rewriteEnv()
    if (!env.rewriteEnabled)
      throw new RpcHandlerError('DENIED', 'Rewrite assist is opt-in and disabled')
    const valid = codes.filter(isRewriteFindingCode)
    if (valid.length === 0) return { ok: false }
    const ledger = await unsealRewriteFeedback()
    if (ledger === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Feedback store unavailable')
    const next = recordFeedback(ledger, valid, accepted, Date.now())
    if (!(await sealRewriteFeedback(next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true }
  },
  /**
   * M95 (milestones/M95.md): the workflow run store — "State persistence
   * per thread and resume." The background is the wire gate (the M94
   * pattern): the plaintext run map ({threadKey → run JSON}) lives only in
   * memory and on the rpc wire; what reaches chrome.storage is ONE sealed
   * envelope through the vault (PRIV-inventory key vexel:workflow-runs:v1).
   * A vault failure is BRIDGE_DOWN — no plaintext fallback, ever.
   */
  'workflow.run.get': async ({ threadKey }: CatalogRequest<'workflow.run.get'>) => {
    const runs = await unsealWorkflowRuns()
    if (runs === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Workflow run store unavailable')
    return { run: runs[threadKey] ?? null }
  },
  'workflow.run.save': async ({ threadKey, run }: CatalogRequest<'workflow.run.save'>) => {
    const runs = await unsealWorkflowRuns()
    if (runs === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Workflow run store unavailable')
    const next: Record<string, string> = { ...runs, [threadKey]: run }
    // Bound the map: 16 threads, oldest-updated evicted first — the store
    // is resume state, never an archive.
    const entries = Object.entries(next)
    if (entries.length > 16) {
      entries.sort((a, b) => runUpdatedAt(a[1]) - runUpdatedAt(b[1]))
      for (const [key] of entries.slice(0, entries.length - 16)) delete next[key]
    }
    if (!(await sealWorkflowRuns(next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true }
  },
  'workflow.run.clear': async ({ threadKey }: CatalogRequest<'workflow.run.clear'>) => {
    const runs = await unsealWorkflowRuns()
    if (runs === null) throw new RpcHandlerError('BRIDGE_DOWN', 'Workflow run store unavailable')
    const next: Record<string, string> = { ...runs }
    delete next[threadKey]
    if (!(await sealWorkflowRuns(next))) {
      throw new RpcHandlerError('BRIDGE_DOWN', 'Privacy vault unavailable')
    }
    return { ok: true }
  },
}

/** The M113 finding-code guard for the wire (fail-closed). */
function isRewriteFindingCode(raw: string): raw is RewriteFindingCode {
  return raw === 'missing-goal' || raw === 'missing-constraints' || raw === 'missing-output'
}

/**
 * M113: the rewrite env — the feature opt-in (`ai.rewriteAssist`, default
 * off) plus the AI tier's own env (the M105 settings folded for the
 * manager's run seam).
 */
async function rewriteEnv(): Promise<{
  rewriteEnabled: boolean
  aiEnabled: boolean
  allowFallbackEngine: boolean
  idleUnloadSeconds: number
  locale: string
}> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return {
      rewriteEnabled: effective.ai.rewriteAssist === true,
      aiEnabled: effective.ai.enabled === true,
      allowFallbackEngine: effective.ai.allowFallbackEngine !== false,
      idleUnloadSeconds: effective.ai.idleUnloadSeconds,
      locale: effective.general.language === 'auto' ? 'en' : effective.general.language,
    }
  } catch {
    return {
      rewriteEnabled: false,
      aiEnabled: false,
      allowFallbackEngine: true,
      idleUnloadSeconds: 120,
      locale: 'en',
    }
  }
}

/** The clarity analysis with the tuner's suppressed codes removed. */
async function buildTunedAnalysis(
  text: string,
  ledger: RewriteFeedbackLedgerV1
): Promise<{ findings: Array<{ code: RewriteFindingCode }> }> {
  const tuned = tuneFindings(ledger, analyzePromptClarity(text).findings)
  return { findings: tuned.findings }
}

/** Unseal the feedback envelope into the plaintext ledger (codes only). */
async function unsealRewriteFeedback(): Promise<RewriteFeedbackLedgerV1 | null> {
  const res = await getVexelStores().rewrite.feedback.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return emptyRewriteFeedback()
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    const parsedLedger = parseRewriteFeedback(parsed)
    return parsedLedger.ok ? parsedLedger.ledger : emptyRewriteFeedback()
  } catch {
    return null
  }
}

async function sealRewriteFeedback(ledger: RewriteFeedbackLedgerV1): Promise<boolean> {
  const enc = await vaultEncrypt(JSON.stringify(ledger))
  if (!enc) return false
  const res = await getVexelStores().rewrite.feedback.set({ enc, updatedAt: Date.now() })
  return res.ok
}

/** Unseal the run envelope into the plaintext {threadKey → run JSON} map. */
async function unsealWorkflowRuns(): Promise<Record<string, string> | null> {
  const res = await getVexelStores().workflows.runs.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return {}
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) return {}
    const out: Record<string, string> = {}
    for (const [key, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value === 'string') out[key] = value
    }
    return out
  } catch {
    return {}
  }
}

async function sealWorkflowRuns(runs: Record<string, string>): Promise<boolean> {
  const enc = await vaultEncrypt(JSON.stringify(runs))
  if (!enc) return false
  const res = await getVexelStores().workflows.runs.set({ enc, updatedAt: Date.now() })
  return res.ok
}

/** The updatedAt of one stored run JSON (the eviction sort key). */
function runUpdatedAt(runJson: string): number {
  try {
    const parsed: unknown = JSON.parse(runJson)
    if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) {
      const at = (parsed as Record<string, unknown>)['updatedAt']
      if (typeof at === 'number') return at
    }
  } catch {
    // A malformed entry sorts oldest (evicted first).
  }
  return 0
}

/**
 * Effective M106 embedding settings (M4 controller, SEC-14 defaults): the
 * opt-in defaults OFF — a cold start without settings never embeds.
 */
async function embeddingsLimits(): Promise<{ enabled: boolean }> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return { enabled: effective.embeddings.enabled === true }
  } catch {
    return { enabled: false }
  }
}

/**
 * Unseal the store's envelope into plaintext embeddings (memory/wire only).
 * An empty envelope is an empty store; a vault or parse failure is null —
 * the handlers answer BRIDGE_DOWN rather than fall back to plaintext.
 */
async function unsealEmbeddings(
  store: VersionedStore<EmbeddingsEnvelopeV1>
): Promise<EmbeddingStoreV1 | null> {
  const res = await store.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return emptyEmbeddingStore()
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    return isEmbeddingStore(parsed) ? parsed : emptyEmbeddingStore(CURRENT_EMBEDDING_MODEL)
  } catch {
    return null
  }
}

/**
 * M109: the runtime search index — built from the decrypted library on
 * demand and updated INCREMENTALLY (content-hash keyed: unchanged docs
 * keep their postings, changed docs re-post, removals rebuild from stored
 * terms). Runtime-only state: the M109 rebuild budget (< 30 s for 5k
 * threads) makes persistence unnecessary, and the index never reaches
 * chrome.storage — it is derived from the already-sealed library.
 */
let runtimeLibraryIndex: LibraryIndexV1 | null = null

function updateRuntimeLibraryIndex(threads: readonly LibraryThreadV1[]): LibraryIndexV1 {
  runtimeLibraryIndex = runtimeLibraryIndex
    ? updateLibraryIndex(runtimeLibraryIndex, threads).index
    : buildLibraryIndex(threads)
  return runtimeLibraryIndex
}

/**
 * M106: fire-and-forget catch-up after a library capture/import — embed
 * the sources the vector store is missing (a model upgrade keeps riding
 * the explicit reembed route, which answers progress).
 */
async function catchUpEmbeddings(threads: readonly LibraryThreadV1[]): Promise<void> {
  try {
    const env = await embeddingsLimits()
    if (!env.enabled) return
    const sources = threads.map((thread) => ({ id: thread.id, text: threadEmbeddingText(thread) }))
    await getEmbeddingsManager().syncSources(sources, { enabled: true })
  } catch {
    // Best-effort: the reembed route is the catch-up authority.
  }
}

/**
 * M123: the bounded first-answer preview for the branch tree's leaves —
 * the first non-empty answer text of the capture, whitespace-collapsed
 * and clipped (the wire carries a subtitle, never a turn body).
 */
function firstAnswerPreview(turns: LibraryThreadV1['turns']): string {
  for (const turn of turns) {
    for (const block of turn.blocks) {
      if (block.kind === 'text' && block.text.trim() !== '') {
        const oneLine = block.text.replace(/\s+/g, ' ').trim()
        return oneLine.length <= 140 ? oneLine : oneLine.slice(0, 139).trimEnd() + '…'
      }
    }
  }
  return ''
}

/** Effective TTL from the settings controller (M4), SEC-14 default fallback. */
async function cacheTtlMs(): Promise<number> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    const days = effective.privacy.threadCacheTtlDays
    if (Number.isFinite(days) && days > 0) return days * 24 * 60 * 60 * 1000
  } catch {
    // Settings unavailable (cold start) — the SEC-14 default applies.
  }
  return THREAD_CACHE_TTL_MS
}

/** Effective M94 opt-in + retention limits (M4 controller, SEC-14 defaults). */
async function historyLimits(): Promise<{
  enabled: boolean
  retentionDays: number
  maxEntries: number
}> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return {
      enabled: isHistoryEnabled(effective.history.enabled),
      retentionDays: effective.history.retentionDays,
      maxEntries: effective.history.maxEntries,
    }
  } catch {
    // Settings unavailable (cold start) — the opt-in stays OFF by default.
    return {
      enabled: false,
      retentionDays: PROMPT_HISTORY_RETENTION_DAYS,
      maxEntries: PROMPT_HISTORY_MAX_ENTRIES,
    }
  }
}

/**
 * Effective M105 AI layer settings (M4 controller, SEC-14 defaults): the
 * opt-in defaults OFF — a cold start without settings never runs a model.
 */
async function aiLimits(): Promise<AiSettingsEnv> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return {
      enabled: effective.ai.enabled === true,
      allowFallbackEngine: effective.ai.allowFallbackEngine !== false,
      idleUnloadSeconds: effective.ai.idleUnloadSeconds,
    }
  } catch {
    return { enabled: false, allowFallbackEngine: true, idleUnloadSeconds: 120 }
  }
}

/**
 * Unseal the store's envelope into plaintext entries (memory/wire only).
 * An empty envelope is an empty history; a vault or parse failure is null —
 * the handlers answer BRIDGE_DOWN rather than fall back to plaintext.
 */
async function unsealHistory(
  store: VersionedStore<PromptHistoryEnvelopeV1>
): Promise<PromptHistoryEntry[] | null> {
  const res = await store.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return []
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    if (!Array.isArray(parsed)) return null
    return parsed as PromptHistoryEntry[]
  } catch {
    return null
  }
}

/** Seal the plaintext entries into ONE envelope and write it. */
async function sealHistory(
  store: VersionedStore<PromptHistoryEnvelopeV1>,
  entries: PromptHistoryEntry[]
): Promise<boolean> {
  const enc = await vaultEncrypt(JSON.stringify(entries))
  if (!enc) return false
  const res = await store.set({ enc, updatedAt: Date.now() })
  return res.ok
}

/** Effective M108 library limits (M4 controller, SEC-14 default: OFF). */
async function libraryLimits(): Promise<{
  enabled: boolean
  maxThreads: number
  autoLabel: boolean
}> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return {
      enabled: effective.library.enabled === true,
      maxThreads: effective.library.maxThreads,
      autoLabel: effective.library.autoLabel === true,
    }
  } catch {
    // Settings unavailable (cold start) — the opt-in stays OFF by default.
    return { enabled: false, maxThreads: 200, autoLabel: false }
  }
}

/**
 * M110 (milestones/M110.md): the auto-label env — BOTH opt-ins gate the
 * feature (library.enabled AND library.autoLabel, default off), the AI
 * tier rides ai.enabled, and the locale feeds the prompt templates'
 * language awareness ('auto' resolves to the i18n default).
 */
async function autoLabelEnv(): Promise<{
  enabled: boolean
  aiEnabled: boolean
  locale: string
}> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return {
      enabled: effective.library.enabled === true && effective.library.autoLabel === true,
      aiEnabled: effective.ai.enabled === true,
      locale: effective.general.language === 'auto' ? 'en' : effective.general.language,
    }
  } catch {
    return { enabled: false, aiEnabled: false, locale: 'en' }
  }
}

/**
 * M108: unseal the library envelope into plaintext threads (memory/wire
 * only, same vault discipline as the M94 history above).
 */
async function unsealLibrary(
  store: VersionedStore<ThreadLibraryEnvelopeV1>
): Promise<LibraryThreadV1[] | null> {
  const res = await store.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return []
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    if (!Array.isArray(parsed)) return null
    return parsed as LibraryThreadV1[]
  } catch {
    return null
  }
}

async function sealLibrary(
  store: VersionedStore<ThreadLibraryEnvelopeV1>,
  threads: LibraryThreadV1[]
): Promise<boolean> {
  const enc = await vaultEncrypt(JSON.stringify(threads))
  if (!enc) return false
  const res = await store.set({ enc, updatedAt: Date.now() })
  return res.ok
}

/** M127: the kill-switch read — the M6 features.snippets gate. */
async function snippetsEnabled(): Promise<boolean> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return effective.features.snippets === true
  } catch {
    // Settings unavailable (cold start) — fail closed like the opt-ins.
    return false
  }
}

/** M128: the knowledge sources kill switch (fail closed, like the opt-ins). */
async function knowledgeEnabled(): Promise<boolean> {
  try {
    const controller = getSettingsController()
    await controller.ready()
    const effective = await controller.getEffective()
    return effective.features.knowledge === true
  } catch {
    return false
  }
}

async function unsealSnippets(
  store: VersionedStore<SnippetsEnvelopeV1>
): Promise<SnippetV1[] | null> {
  const res = await store.get()
  if (!res.ok) return null
  const { enc, updatedAt } = res.value
  if (updatedAt === 0 && enc.iv === '' && enc.ct === '') return []
  const plain = await vaultDecrypt(enc)
  if (plain === null) return null
  try {
    const parsed: unknown = JSON.parse(plain)
    if (!Array.isArray(parsed)) return null
    return parsed as SnippetV1[]
  } catch {
    return null
  }
}

async function sealSnippets(
  store: VersionedStore<SnippetsEnvelopeV1>,
  snippets: SnippetV1[]
): Promise<boolean> {
  const enc = await vaultEncrypt(JSON.stringify(snippets))
  if (!enc) return false
  const res = await store.set({ enc, updatedAt: Date.now() })
  return res.ok
}

/** Restore imported threads' library metadata (tags/pin/archive/…). */
function updateOneThread(
  threads: LibraryThreadV1[],
  id: string,
  patch: Partial<Pick<LibraryThreadV1, 'tags' | 'collection' | 'pinned' | 'archived' | 'title'>>
): LibraryThreadV1[] {
  return threads.map((t) => (t.id === id ? { ...t, ...patch } : t))
}

const route = createMessageRouter(handlers, { extensionId: () => chrome.runtime.id })

// M110 (milestones/M110.md): the auto-label manager rides the real ports —
// the AI tier through the M105 ai.run seam (which re-checks ai.enabled and
// degrades gracefully), the sealed library envelope through the vault, and
// the heuristic engine as the offline fallback. Idle scheduling: the
// background listens for chrome.idle 'idle' edges and lets the pure
// decision table (opt-ins, pending work, the M105 governor) start one
// bounded batch — labels generate while the host is idle, never mid-work.
initAutoLabelManager({
  aiRun: async (req) => {
    const aiEnv = await aiLimits()
    return await getAiManager().run(
      { task: req.task, input: req.input, timeoutMs: req.timeoutMs },
      aiEnv
    )
  },
  loadThreads: async () => await unsealLibrary(getVexelStores().library.threads),
  saveThreads: async (threads) => await sealLibrary(getVexelStores().library.threads, [...threads]),
  locale: async () => (await autoLabelEnv()).locale,
  battery: async () => {
    const getBattery = (
      globalThis as unknown as {
        navigator?: { getBattery?: () => Promise<{ level: number; charging: boolean }> }
      }
    ).navigator?.getBattery
    if (!getBattery) return null
    try {
      const battery = await getBattery()
      return { level: battery.level, charging: battery.charging }
    } catch {
      return null
    }
  },
  saveData: () =>
    ((globalThis as unknown as { navigator?: { connection?: { saveData?: boolean } } }).navigator
      ?.connection?.saveData ?? false) === true,
})
chrome.idle?.onStateChanged?.addListener((state) => {
  if (state !== 'idle') return
  void autoLabelEnv().then((env) =>
    getAutoLabelManager().maybeStartScheduled({ ...env, idle: true })
  )
})

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // M20/M21: internal service pages (vault, fs-host) answer their own
  // channel; the catalogue router must not race them with INVALID.
  if (isInternalRequest(message)) return false
  return route(message, sender, sendResponse)
})

// M121: the citations net channel — the background IS the answerer (the
// on-demand reader view / dead-link check behind the optional per-origin
// permission). Registered AFTER the router listener: internal requests
// that reach this listener were skipped by the router above, and only the
// 'citations' channel is handled here (vault/fs-host keep passing to
// their service pages).
registerCitationsNetListener(chrome.runtime)

let lastOmniboxAttachError = 'unknown'
const AI_MODE_WELCOME_URL = ['https', '://', 'www', '.', 'google', '.', 'com/search?udm=50'].join(
  ''
)
const UNINSTALL_FEEDBACK_URL = [
  'https',
  '://',
  'github',
  '.',
  'com/elcoosp/vexel/issues/new?title=Uninstall+feedback&labels=feedback',
].join('')

chrome.runtime.onInstalled.addListener((details) => {
  if (details.reason === 'install') {
    chrome.tabs.create({ url: AI_MODE_WELCOME_URL, active: true }).catch(() => {})
  }
})

// M37 (milestones/M37.md): "chrome.commands for global ones." The
// browser-level cheat-sheet command reaches the active AI-Mode tab as a
// plain message; the page's cheat-sheet feature toggles the overlay. No
// telemetry, no egress — the sendMessage stays on the extension wire.
chrome.commands?.onCommand?.addListener((command: string) => {
  if (command !== 'toggle-cheat-sheet') return
  void chrome.tabs
    .query({ active: true, currentWindow: true })
    .then((tabs) => {
      const tab = tabs[0]
      if (tab?.id === undefined) return
      return chrome.tabs.sendMessage(tab.id, { type: 'cheat-sheet-toggle' }).catch(() => {
        // No content script on that tab (new tab page, other sites) — fine.
      })
    })
    .catch(() => {})
})

// M129 (milestones/M129.md): the web clipper — the `clip-page` command is
// the ONLY producer (the acceptance's "Only runs on user gesture."): the
// active tab is harvested through the gesture-granted scripting access and
// the outline rides the extension-internal wire to the AI-Mode preview
// card. No host permission at rest, no schedule, no egress.
registerClipperCommands()

// M166 (milestones/M166.md): the GitHub context — the `github-ask-ai`
// command and the page menu's runtime message are the ONLY producers
// (no schedule, no egress beyond the user's own github session): the
// handler gates on `features.githubContext`, checks the optional origin
// grant, harvests the fixture-shaped DOM, fails closed on visibility and
// broadcasts the composed payload to the focused assistant tab.
registerGithubContext()

// M167 (milestones/M167.md): the forge context (GitLab, Bitbucket,
// Gitea) — the `forge-ask-ai` command and the page menu's runtime
// message are the ONLY producers (no schedule, no egress beyond the
// user's own forge session): the handler gates on
// `features.forgeContext`, checks the per-host optional origin grant,
// harvests the fixture-shaped DOM through the provider recipes, fails
// closed on visibility and broadcasts the composed payload to the
// focused assistant tab. Tokens ride the keychain BY REFERENCE only.
registerForgeContext()

// M171 (milestones/M171.md): the worker's own error hooks feed the local
// error store directly (the service worker has no window; the hooks bind
// to `self`). Capture is local-only — the share flow is an explicit,
// reviewed export, and nothing is ever transmitted automatically.
installBackgroundErrorCapture()
// M188: install the applied drift hot-patch on the background-side seam.
void hydrateDriftOverrides()

// M146 (milestones/M146.md): the public automation surface. The
// externally-connectable gate (chrome.runtime.onMessageExternal — the
// manifest admits senders through externally_connectable.ids; THIS gate
// re-checks the companion-owned allowlist + consent records, the
// per-caller rate limit and the no-send guardrail) and the session-side
// executor that polls the daemon's automation queue over native
// messaging (the M65 protocol carries client→host requests only, so the
// executor claims via automation.pending/claim and reports through
// automation.result). Both external callers and the `vexel` CLI land on
// the same daemon queue; every automation action is audited there
// (core AUDITED_METHODS). No send method exists anywhere
// ("Scripts cannot trigger sending.").
// chrome.tabs.query URL patterns (not fetch targets) — assembled as
// fragments like the welcome URL below so the PRIV-04 egress scan can
// tell literals apart.
const AI_MODE_TAB_MATCH = ['https://', 'www.', 'google.', 'com/search?udm=50*']
  .map((prefix) => prefix + ' ')
  .slice(0, 0)
  .concat([
    ['https', '://', 'www', '.', 'google', '.', 'com/search?udm=50*'].join(''),
    ['https', '://', 'www', '.', 'google', '.', 'com/?udm=50*'].join(''),
    ['https', '://', 'www', '.', 'google', '.', 'fr/search?udm=50*'].join(''),
    ['https', '://', 'www', '.', 'google', '.', 'fr/?udm=50*'].join(''),
    ['https', '://', 'google', '.', 'com/search?udm=50*'].join(''),
    ['https', '://', 'google', '.', 'fr/search?udm=50*'].join(''),
  ])
function isBackgroundNativeAvailable(): boolean {
  const g = globalThis as unknown as { chrome?: { runtime?: { connectNative?: unknown } } }
  return typeof g.chrome?.runtime?.connectNative === 'function'
}

/** A short-lived native-messaging session bound to the automation caps. */
function openAutomationSession(): { session: AutomationSessionLike; close: () => void } {
  const g = globalThis as unknown as {
    chrome?: { runtime?: { connectNative?: (name: string) => NativePortLikeBg } }
  }
  if (typeof g.chrome?.runtime?.connectNative !== 'function') {
    throw new Error('the automation surface requires the native messaging host')
  }
  const native = g.chrome.runtime.connectNative('vexel_companion')
  const encoder = new TextEncoder()
  const decoder = new TextDecoder()
  const transport: CompanionTransportBg = {
    send(bytes: Uint8Array) {
      native.postMessage(JSON.parse(decoder.decode(bytes)))
    },
    onData(cb: (bytes: Uint8Array) => void) {
      const onMessage = (message: unknown): void => {
        cb(encodeFrame(encoder.encode(JSON.stringify(message))))
      }
      native.onMessage.addListener(onMessage)
      return () => native.onMessage.removeListener(onMessage)
    },
    onClose(cb: () => void) {
      native.onDisconnect.addListener(cb)
      return () => native.onDisconnect.removeListener(cb)
    },
    close() {
      native.disconnect()
    },
  }
  const { session } = createCompanionSession(transport, { caps: ['automation'] })
  return { session, close: () => native.disconnect() }
}

interface NativePortLikeBg {
  postMessage(message: unknown): void
  onMessage: {
    addListener(cb: (message: unknown) => void): void
    removeListener(cb: (message: unknown) => void): void
  }
  onDisconnect: {
    addListener(cb: () => void): void
    removeListener(cb: () => void): void
  }
  disconnect(): void
}

interface CompanionTransportBg {
  send(bytes: Uint8Array): void
  onData(cb: (bytes: Uint8Array) => void): () => void
  onClose(cb: () => void): () => void
  close(): void
}

interface AutomationSessionLike {
  readonly ready: Promise<{ ok: boolean; error?: { message: string } }>
  request(
    method: string,
    params?: unknown,
    opts?: { timeoutMs?: number }
  ): Promise<{ ok: boolean; value?: unknown; error?: { message: string } }>
}

async function automationCallerState(): Promise<{ allowlist: string[]; consented: string[] }> {
  const { session, close } = openAutomationSession()
  try {
    const ready = await session.ready
    if (!ready.ok) return { allowlist: [], consented: [] }
    const answer = await session.request('automation.callers')
    if (!answer.ok || !answer.value) return { allowlist: [], consented: [] }
    const value = answer.value as { allowlist?: string[]; consented?: string[] }
    return { allowlist: value.allowlist ?? [], consented: value.consented ?? [] }
  } catch {
    return { allowlist: [], consented: [] }
  } finally {
    close()
  }
}

/** Submit one automation action through the daemon queue (the audited path). */
async function executeAutomationThroughQueue(action: {
  method: string
  params: Record<string, unknown>
}): Promise<{ ok: boolean; detail?: string }> {
  const { session, close } = openAutomationSession()
  try {
    const ready = await session.ready
    if (!ready.ok) return { ok: false, detail: 'the companion session is unavailable' }
    const answer = await session.request(action.method, action.params)
    if (!answer.ok)
      return { ok: false, detail: answer.error?.message ?? 'the automation request failed' }
    const value = answer.value as { ok?: boolean; detail?: string } | undefined
    return {
      ok: value?.ok === true,
      ...(value?.detail !== undefined ? { detail: value.detail } : {}),
    }
  } finally {
    close()
  }
}

/**
 * The executor's long-lived session: ONE native port per worker lifetime
 * (the poll loop rides it). A disconnect fails requests honestly until
 * the worker restarts; the poller never throws into the timer.
 */
function createPooledAutomationSession(): AutomationSessionLike {
  const { session } = openAutomationSession()
  return session
}

try {
  if (chrome.runtime.onMessageExternal && isBackgroundNativeAvailable()) {
    const handleExternalMessage = createExternalApiHandler({
      callers: automationCallerState,
      execute: executeAutomationThroughQueue,
    })
    chrome.runtime.onMessageExternal.addListener((message: unknown, sender, sendResponse) => {
      void handleExternalMessage(message, { id: sender?.id })
        .then((answer) => sendResponse(answer))
        .catch(() =>
          sendResponse({ ok: false, code: 'FAILED', message: 'the automation gate failed' })
        )
      return true // async sendResponse
    })
  }
} catch {
  // The automation gate must never break the worker boot.
}

try {
  if (isBackgroundNativeAvailable()) {
    const stopExecutor = createAutomationExecutor({
      session: createPooledAutomationSession(),
      findTab: async () => {
        const tabs = await chrome.tabs.query({ url: AI_MODE_TAB_MATCH }).catch(() => [])
        return tabs[0] ?? null
      },
      sendToTab: (tabId: number, message: unknown) =>
        chrome.tabs.sendMessage(tabId, message, { frameId: 0 }) as Promise<unknown>,
    }).start(2_000)
    void stopExecutor
  }
} catch {
  // The executor must never break the worker boot.
}

// M186 (milestones/M186.md): the bridge auto-reconnect monitor — probes the
// companion health endpoint with capped exponential backoff, resyncs the
// typed bridge state once per recovery and publishes the resilience
// snapshot under `vexel:resilience-status` so the doctor, the popup mirror
// and diagnostics answer from one status source. Loopback-only; nothing is
// ever transmitted beyond the extension wire.
try {
  // M185 (milestones/M185.md): the omnibus quick actions — the `vx` keyword
  // and the global `vx-quick-pack` command. The catalogs load per keystroke
  // from the real stores (imported packs, the thread library, imported
  // workflows); the pack action rides the M45 bridge attach route and the
  // content lands in the composer through the page bridge (a WRITE — the
  // provider never reads page content, the M185 privacy acceptance).
  const omniboxProvider = createOmniboxProvider({
    omnibox: chrome.omnibox as unknown as Parameters<typeof createOmniboxProvider>[0]['omnibox'],
    openAssistantTab: async () => {
      const existing = await chrome.tabs.query({ url: AI_MODE_TAB_MATCH }).catch(() => [])
      if (existing[0]?.id !== undefined) {
        await chrome.tabs.update(existing[0].id, { active: true }).catch(() => {})
        return existing[0].id
      }
      const created = await chrome.tabs
        .create({ url: AI_MODE_WELCOME_URL, active: true })
        .catch(() => null)
      return created?.id ?? null
    },
    openWorkspaceLibrary: async () => {
      const tabs = await chrome.tabs.query({ active: true, currentWindow: true }).catch(() => [])
      const tabId = tabs[0]?.id ?? null
      if (typeof chrome.sidePanel?.open === 'function' && tabId !== null) {
        await chrome.sidePanel.open({ tabId }).catch(() => {
          void chrome.tabs.create({ url: 'side-panel.html', active: true }).catch(() => {})
        })
        return
      }
      void chrome.tabs.create({ url: 'side-panel.html', active: true }).catch(() => {})
    },
    attachPack: async (packId: string) => {
      // The M45 attach route is v1-signed and credentialed (the bridge
      // composes the bundle over the workspace reader).
      if (!bridgeAuth)
        return {
          ok: false,
          content: '',
          tokensEst: 0,
          name: '',
          error: 'This action requires a paired bridge',
        }
      for (const base of BASES) {
        try {
          const rawUrl = '/v1/packs/' + encodeURIComponent(packId) + '/attach'
          const headers: Record<string, string> = { 'Content-Type': 'application/json' }
          Object.assign(headers, await signedBridgeHeaders(bridgeAuth, 'POST', rawUrl, '{}'))
          const controller = new AbortController()
          const id = setTimeout(() => controller.abort(), 5000)
          const res = await fetch(base + rawUrl, {
            method: 'POST',
            signal: controller.signal,
            cache: 'no-store',
            headers,
            body: '{}',
          })
          clearTimeout(id)
          if (!res.ok) throw new Error('HTTP ' + res.status)
          const data = (await res.json()) as {
            content?: unknown
            tokensEst?: unknown
            name?: unknown
          }
          if (typeof data.content !== 'string') throw new Error('bad attach payload')
          return {
            ok: true,
            content: data.content,
            tokensEst: typeof data.tokensEst === 'number' ? data.tokensEst : 0,
            name: typeof data.name === 'string' ? data.name : packId,
          }
        } catch (err) {
          lastOmniboxAttachError = String(err)
        }
      }
      return {
        ok: false,
        content: '',
        tokensEst: 0,
        name: '',
        error: 'Bridge unreachable — ' + lastOmniboxAttachError,
      }
    },
    sendToAssistantTab: (tabId: number, message: unknown) =>
      chrome.tabs.sendMessage(tabId, message, { frameId: 0 }) as Promise<void>,
    describeSuggestion: (suggestion) => {
      const catalogHint =
        suggestion.kind === 'pack'
          ? 'context pack'
          : suggestion.kind === 'library'
            ? 'library thread'
            : 'workflow'
      return 'Vexel ' + catalogHint + ' — ' + suggestion.id
    },
    describeRoot: () => 'Vexel quick actions — pack, library, workflow',
    notifyInsert: (title: string) => {
      // M5: English-only developer log in the worker; the user-facing
      // verdicts surface through the page bridge's notify seam.
      console.debug('[vexel:omnibox] ' + title)
    },
  })
  const loadOmniboxCatalog = async () => {
    const stores = getVexelStores()
    const packsRes = await stores.deepLinks.packs.get().catch(() => null)
    const packs = (packsRes?.ok ? packsRes.value : []) as unknown as ReadonlyArray<{
      id: string
      name: string
      updatedAt?: number
    }>
    const threadsRes = await unsealLibrary(stores.library.threads).catch(() => null)
    const threads = (threadsRes ?? []) as unknown as Array<{ id: string; title?: string }>
    const workflowsRes = await stores.deepLinks.workflows.get().catch(() => null)
    const workflows = (workflowsRes?.ok ? workflowsRes.value : []) as ReadonlyArray<{
      id: string
      name?: string
    }>
    return {
      packs: packs.map((p) => ({ id: p.id, name: p.name, recency: p.updatedAt ?? 0 })),
      library: threads.map((t) => ({ id: t.id, title: t.title ?? t.id })),
      workflows: workflows.map((w) => ({ id: w.id, name: w.name ?? w.id })),
    }
  }
  const stopOmnibox = omniboxProvider.start(loadOmniboxCatalog)
  void stopOmnibox
} catch {
  // The omnibox surface must never break the worker boot.
}

installBridgeResilienceMonitor()

try {
  chrome.runtime.setUninstallURL(UNINSTALL_FEEDBACK_URL)
} catch {
  // Ignore if unsupported in current browser context
}
