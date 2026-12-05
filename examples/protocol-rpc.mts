/**
 * M2 example — typed RPC end to end without a browser.
 *
 * Builds the same router `background.ts` installs, dispatches a catalogue
 * message with a verified sender, and shows the failure paths (foreign
 * sender, invalid payload) that SEC-13/PAT-05 close.
 *
 * Run: node examples/protocol-rpc.mts
 */
import { CATALOG, createMessageRouter, rpc } from '../packages/protocol/src/index.ts'

const EXT_ID = 'vexel-demo-extension'

// A background handler exactly like the ones in packages/extension/src/background.ts.
const router = createMessageRouter(
  {
    'bridge.health': () => ({
      ok: true,
      version: 1,
      capabilities: Object.keys(CATALOG).filter(
        (m) => m !== 'settings.get' && m !== 'settings.set'
      ),
    }),
    'fs.browse': ({ dir, query }: { dir: string; query?: string }) => ({
      rootLabel: 'demo-workspace',
      dir,
      entries: [
        { name: 'index.ts', relPath: 'src/index.ts', isDir: false },
        { name: 'util.py', relPath: 'src/util.py', isDir: false },
      ].filter((e) => !query || e.relPath.includes(query)),
    }),
  },
  { extensionId: EXT_ID }
)

function dispatch(message: unknown, senderId: string, tabUrl?: string): Promise<unknown> {
  return new Promise((resolve) => {
    const async = router(
      message,
      { id: senderId, tab: tabUrl ? { url: tabUrl } : undefined },
      (response) => resolve(response)
    )
    if (!async) resolve(undefined)
  })
}

// 1. Healthy call from the popup (no tab URL to verify).
const health = await dispatch({ vsn: 1, type: 'VEXEL_HEALTH' }, EXT_ID)
console.log('bridge.health ->', JSON.stringify(health))

// 2. Content-script sender on a supported origin.
const browse = await dispatch(
  { vsn: 1, type: 'BROWSE_DIR', dir: 'src', query: 'py' },
  EXT_ID,
  'https://www.google.com/search?udm=50'
)
console.log('fs.browse ->', JSON.stringify(browse))

// 3. SEC-13: a foreign extension id is denied before any handler runs.
const denied = await dispatch({ vsn: 1, type: 'BROWSE_DIR', dir: 'src' }, 'someone-else')
console.log('foreign sender ->', JSON.stringify(denied))

// 4. PAT-05: a payload failing the catalogue schema never reaches the handler.
const invalid = await dispatch({ vsn: 1, type: 'PACK_FOLDER', relPath: 42 }, EXT_ID)
console.log('invalid payload ->', JSON.stringify(invalid))

// 5. The client side of the same wire: rpc() validates before sending.
const clientResult = await rpc('fs.browse', { dir: 42 } as unknown as { dir: string })
console.log('client-side invalid payload ->', JSON.stringify(clientResult))
