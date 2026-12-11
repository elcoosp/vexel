/**
 * M67 example — register, inspect, repair, uninstall the native host,
 * entirely inside a throwaway HOME (user-level, no sudo).
 *
 * Run: node examples/companion-install.mts
 */
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  installAll,
  registrationStatus,
  repairAll,
  uninstallAll,
} from '../packages/companion/src/install/installer.ts'
import { HOST_NAME } from '../packages/companion/src/install/targets.ts'

const home = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-m67-example-'))
const ports = {
  platform: 'linux' as const,
  home,
  env: {},
  // Dev extension id opt-in (the chromium-family store ids are not
  // published in this repo; the firefox gecko id is pinned official).
  devExtensionIds: ['abcdefghijklmnopabcdefghijklmnop'],
  binaryPath: '/opt/vexel/bin/vexel-companion',
  fs: {
    exists: async (p: string) => fs.existsSync(p),
    read: async (p: string) => (fs.existsSync(p) ? fs.readFileSync(p, 'utf8') : null),
    write: async (p: string, data: string) => {
      fs.mkdirSync(path.dirname(p), { recursive: true })
      fs.writeFileSync(p, data, { mode: 0o644 })
    },
    rm: async (p: string) => {
      fs.rmSync(p, { force: true })
    },
    mkdir: async (p: string) => {
      fs.mkdirSync(p, { recursive: true })
    },
  },
}

console.log('M67 install over a throwaway HOME (' + home + ')')
const ins = await installAll(ports)
console.log(
  '\ninstall →',
  ins.written,
  'manifests written,',
  ins.skipped,
  'skipped (other platforms)'
)

const status = await registrationStatus(ports)
const counts = status.reduce<Record<string, number>>((acc, r) => {
  acc[r.state] = (acc[r.state] ?? 0) + 1
  return acc
}, {})
console.log('status  →', JSON.stringify(counts))
const chromeManifest = path.join(
  home,
  '.config',
  'google-chrome',
  'NativeMessagingHosts',
  HOST_NAME + '.json'
)
console.log('\nchrome manifest:\n' + fs.readFileSync(chromeManifest, 'utf8'))

// Drift → repair (the M67 acceptance: "Repair fixes deliberately broken registrations")
const drifted = JSON.parse(fs.readFileSync(chromeManifest, 'utf8')) as { path: string }
drifted.path = '/gone/vexel-companion'
fs.writeFileSync(chromeManifest, JSON.stringify(drifted))
const before = await registrationStatus(ports)
console.log('after drift → chrome/native is', before.find((r) => r.browserId === 'chrome')?.state)
const rep = await repairAll(ports)
const after = await registrationStatus(ports)
console.log(
  'repair  →',
  rep.written,
  'rewritten; chrome/native is',
  after.find((r) => r.browserId === 'chrome')?.state
)

const removed = await uninstallAll(ports)
console.log('uninstall →', removed.removed, 'removed, verified:', removed.verified)
fs.rmSync(home, { recursive: true, force: true })
console.log('M67 example complete.')
