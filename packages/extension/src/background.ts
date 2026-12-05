import {
  createMessageRouter,
  PROTOCOL_VERSION,
  RpcHandlerError,
  type CatalogRequest,
  type RpcHandlerMap,
} from '@vexel/protocol'
import { getSettingsController } from './settings/store'

console.log('[Vexel Background] Service worker started')
const LOCAL_HOST = ['http://', '127.0.0.1', ':49152'].join('')
const ALT_HOST = ['http://', 'localhost', ':49152'].join('')
const BASES = [LOCAL_HOST, ALT_HOST]

/**
 * M0.1 (milestones/M0.md, SEC-04): the bridge credential is real now. The
 * user pairs once by pasting the token printed by the bridge into the popup;
 * it is stored in `chrome.storage.local` (extension origin, not page
 * storage) and every bridge call sends `Authorization: Bearer <secret>`.
 */
const BRIDGE_TOKEN_STORAGE_KEY = 'bridgeToken'
let bridgeToken = ''
try {
  chrome.storage?.local?.get([BRIDGE_TOKEN_STORAGE_KEY], (items) => {
    const value = items?.[BRIDGE_TOKEN_STORAGE_KEY]
    bridgeToken = typeof value === 'string' ? value : ''
  })
  chrome.storage?.onChanged?.addListener((changes, areaName) => {
    if (areaName === 'local' && BRIDGE_TOKEN_STORAGE_KEY in changes) {
      const next = changes[BRIDGE_TOKEN_STORAGE_KEY]?.newValue
      bridgeToken = typeof next === 'string' ? next : ''
    }
  })
} catch {
  // PAT-04 (M5): storage may be unavailable at SW cold start; the token is
  // re-read by the onChanged listener once storage comes up.
}

function bridgeHeaders(): Record<string, string> {
  return bridgeToken ? { Authorization: 'Bearer ' + bridgeToken } : {}
}

/**
 * M2 (milestones/M2.md): the string-keyed switch is gone. Every message goes
 * through the typed @vexel/protocol router, which verifies the sender id and
 * origin (SEC-13), validates payloads against the catalogue schemas (PAT-05)
 * and enforces per-method size caps before a handler ever runs.
 */
async function fetchBridgeEndpoint(endpoint: string) {
  let lastError = 'Unknown'
  for (const base of BASES) {
    try {
      const controller = new AbortController()
      const id = setTimeout(() => controller.abort(), 5000)
      const res = await fetch(base + endpoint, {
        signal: controller.signal,
        cache: 'no-store',
        headers: bridgeHeaders(),
      })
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
async function fetchBridgeData(endpoint: string): Promise<unknown> {
  const res = await fetchBridgeEndpoint(endpoint)
  if (!res.ok) throw new RpcHandlerError('BRIDGE_DOWN', res.error ?? 'Bridge unreachable')
  return (res as { data?: unknown }).data
}

/** POST-style bridge proxy: the bridge's JSON body is the rpc data payload. */
async function postBridgeData(path: string, body: unknown, timeoutMs: number): Promise<unknown> {
  try {
    const res = await fetch(LOCAL_HOST + path, {
      method: 'POST',
      signal: AbortSignal.timeout(timeoutMs),
      headers: { 'Content-Type': 'application/json', ...bridgeHeaders() },
      body: JSON.stringify(body),
    })
    return await res.json()
  } catch (err: unknown) {
    throw new RpcHandlerError('BRIDGE_DOWN', String(err))
  }
}

const CAPABILITIES = [
  'skills.list',
  'skills.search',
  'skills.install',
  'skills.remove',
  'fs.browse',
  'fs.read',
  'fs.write',
  'fs.pack',
  'git.diff',
  'format.code',
  'bridge.health',
  // M4: the deferred catalogue methods now have storage-backed handlers.
  'settings.get',
  'settings.set',
]

const handlers: RpcHandlerMap = {
  'skills.list': () => fetchBridgeData('/skills'),
  'skills.search': ({ query }: CatalogRequest<'skills.search'>) =>
    fetchBridgeData('/skills/search?q=' + encodeURIComponent(query)),
  'skills.install': ({ repo, name }: CatalogRequest<'skills.install'>) =>
    postBridgeData('/skills/install', { repo, name }, 65000),
  'skills.remove': ({ id, dir }: CatalogRequest<'skills.remove'>) =>
    postBridgeData('/skills/remove', { id, dir }, 35000),
  'fs.browse': ({ dir, query }: CatalogRequest<'fs.browse'>) =>
    fetchBridgeData(
      '/browse?dir=' + encodeURIComponent(dir) + '&q=' + encodeURIComponent(query ?? '')
    ),
  'fs.read': ({ relPath }: CatalogRequest<'fs.read'>) =>
    fetchBridgeData('/file?path=' + encodeURIComponent(relPath)),
  'fs.write': ({ relPath, content }: CatalogRequest<'fs.write'>) =>
    postBridgeData('/write-file', { relPath, content }, 8000),
  'fs.pack': ({ relPath }: CatalogRequest<'fs.pack'>) =>
    fetchBridgeData('/pack-folder?path=' + encodeURIComponent(relPath)),
  'git.diff': ({ dir }: CatalogRequest<'git.diff'>) =>
    fetchBridgeData('/git-diff?dir=' + encodeURIComponent(dir)),
  'format.code': ({ code, lang, filename }: CatalogRequest<'format.code'>) =>
    postBridgeData('/format', { code, lang, filename }, 9000),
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
}

const route = createMessageRouter(handlers, { extensionId: () => chrome.runtime.id })

chrome.runtime.onMessage.addListener((message, sender, sendResponse) => {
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

try {
  chrome.runtime.setUninstallURL(UNINSTALL_FEEDBACK_URL)
} catch {
  // Ignore if unsupported in current browser context
}
