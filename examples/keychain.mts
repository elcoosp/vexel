/**
 * M86 example — the OS keychain seam end to end, without the extension:
 * the reference grammar, the backend planner (this host: the encrypted-
 * file fallback — headless, no secret service), a REAL encrypted-file
 * round trip (scrypt + AES-256-GCM, 0600, plaintext canary on the stored
 * bytes), the rotation reminders, the canary scan, and the removal plan
 * the delete confirmation carries.
 *
 * Run: node examples/keychain.mts
 */

import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import {
  assertNoSecretValue,
  formatSecretRef,
  maskSecret,
  parseSecretRef,
  planKeychainBackend,
  planRotationReminder,
  planSecretRemoval,
} from '../packages/core/src/secret-refs.ts'
import { createEncryptedFileKeychain } from '../packages/companion/src/keychain.ts'

const section = (title: string): void => console.log('\n== ' + title + ' ==')

// ---------------------------------------------------------------------------
// 1. The reference grammar ("Secret reference API (`secret://github/default`)")
section('1. the reference grammar')
const ref = formatSecretRef('github', 'default')
console.log('ref      :', ref)
for (const candidate of ['ghp_rawtoken', 'secret://github', 'secret://github/a/b', ref]) {
  const parsed = parseSecretRef(candidate)
  console.log('  ' + (parsed.ok ? 'ok  ' : 'nope') + ' ' + candidate)
}

// ---------------------------------------------------------------------------
// 2. The backend planner ("Works on all three OSes.")
section('2. the backend plan (this host has no secret service)')
console.log(
  'darwin + security CLI :',
  planKeychainBackend('darwin', { hasSecurityCli: true }).backend
)
console.log(
  'win32 + cred manager  :',
  planKeychainBackend('win32', { hasCredentialManager: true }).backend
)
console.log(
  'linux, no secret-tool :',
  planKeychainBackend('linux', { hasSecretTool: false }).backend
)

// ---------------------------------------------------------------------------
// 3. The encrypted-file fallback — a REAL round trip
section('3. the encrypted-file round trip (scrypt + AES-256-GCM, 0600)')
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vexel-example-keychain-'))
const filePath = path.join(dir, 'secrets.json')
const keychain = createEncryptedFileKeychain({ filePath, passphrase: 'example-passphrase' })
const VALUE = 'ghp_supersecretvalue'
await keychain.put(ref, VALUE)
console.log('mode   :', '0' + (fs.statSync(filePath).mode & 0o777).toString(8))
const raw = fs.readFileSync(filePath, 'utf8')
const canary = assertNoSecretValue(raw, [VALUE])
console.log(
  'canary on the stored bytes:',
  canary.ok ? 'PASS (no plaintext in the persisted bytes)' : 'FAIL: ' + canary.reason
)
console.log('test   :', JSON.stringify(await keychain.test(ref)))
console.log(
  'get    :',
  (await keychain.get(ref)) === VALUE ? 'the value decrypts (companion-internal only)' : 'FAIL'
)

// ---------------------------------------------------------------------------
// 4. Rotation reminders ("Rotation reminders.")
section('4. the rotation plan')
for (const [label, last] of [
  ['fresh   ', '2028-06-20T00:00:00.000Z'],
  ['aging   ', '2028-04-12T00:00:00.000Z'],
  ['unknown ', undefined],
] as const) {
  const plan = planRotationReminder({ lastRotatedAt: last, now: '2028-07-01T00:00:00.000Z' })
  console.log(label, plan.action, plan.reason ?? '')
}

// ---------------------------------------------------------------------------
// 5. The removal plan ("Removing a secret revokes dependent features gracefully.")
section('5. the removal plan')
const removal = planSecretRemoval(ref, ['task-capture.issue', 'git-workflow.pr'])
console.log('revoke :', removal.revoke)
console.log('notes  :', removal.notes)
console.log('unnamed dependents:', planSecretRemoval(ref, []).reason)

// ---------------------------------------------------------------------------
// 6. The masked-input discipline
section('6. what the extension renders')
console.log('masked :', maskSecret(), '(the value never crosses back out)')
