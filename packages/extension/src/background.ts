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
} from './fs-host/client'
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
  type PromptHistoryEnvelopeV1,
  type VersionedStore,
} from './storage/namespaces'
import { createNotifyHistory } from './background/notify-history'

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
  // M18: the allowlist route is v2-only (the legacy window stays frozen).
  'secrets.allow': { v1: '/v1/secrets/allow', legacy: null },
  'format.code': { v1: '/v1/format', legacy: '/format' },
  // M51: the repair verification route is v2-only (new capability).
  'repair.verify': { v1: '/v1/repair/verify', legacy: null },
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
  'fs.packLocal',
  'fs.forget',
  // M48: the region-screenshot capture (activeTab, user-gesture driven).
  'intake.capture',
]

const handlers: RpcHandlerMap = {
  'skills.list': () => fetchBridgeData('skills.list'),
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
  'fs.browse': ({ dir, query }: CatalogRequest<'fs.browse'>) =>
    fetchBridgeData(
      'fs.browse',
      '?dir=' + encodeURIComponent(dir) + '&q=' + encodeURIComponent(query ?? '')
    ),
  'fs.read': ({ relPath }: CatalogRequest<'fs.read'>) =>
    fetchBridgeData('fs.read', '?path=' + encodeURIComponent(relPath)),
  'fs.write': ({ relPath, content }: CatalogRequest<'fs.write'>) =>
    postBridgeData('fs.write', { relPath, content }, 8000),
  /**
   * M17 (milestones/M17.md): an overwrite answer is a needs-confirm plan —
   * the drawer shows the diff and posts the plan id here to apply it.
   */
  'fs.writeConfirm': ({ planId }: CatalogRequest<'fs.writeConfirm'>) =>
    postBridgeData('fs.writeConfirm', { planId }, 15000),
  /** M17: one-step undo of a journaled write (restores bytes exactly). */
  'fs.undo': ({ journalId, ws }: CatalogRequest<'fs.undo'>) =>
    postBridgeData('fs.undo', { journalId, ws }, 15000),
  'fs.pack': ({ relPath }: CatalogRequest<'fs.pack'>) =>
    fetchBridgeData('fs.pack', '?path=' + encodeURIComponent(relPath)),
  'git.diff': ({ dir }: CatalogRequest<'git.diff'>) =>
    fetchBridgeData('git.diff', '?dir=' + encodeURIComponent(dir)),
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
  'fs.packLocal': async ({ relPath }: CatalogRequest<'fs.packLocal'>) => {
    const result = await fsHostPack(relPath)
    if (!result) throw new RpcHandlerError('BRIDGE_DOWN', 'The folder host is unavailable')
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

const route = createMessageRouter(handlers, { extensionId: () => chrome.runtime.id })

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
  // M20/M21: internal service pages (vault, fs-host) answer their own
  // channel; the catalogue router must not race them with INVALID.
  if (isInternalRequest(message)) return false
  return route(message, sender, sendResponse)
})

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

try {
  chrome.runtime.setUninstallURL(UNINSTALL_FEEDBACK_URL)
} catch {
  // Ignore if unsupported in current browser context
}
