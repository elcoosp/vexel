/**
 * M18 example — the secret scanner and pre-send redaction engine.
 *
 * Scans a realistic config file with the same `@vexel/core` engine the
 * bridge (file / pack / git-diff routes) and the extension (paste, export,
 * attach dialog) run before anything leaves the machine, and walks all
 * four modes: off, warn, redact and block — block returns EMPTY content,
 * the structural form of "no secret reaches the page". Also shows the
 * per-workspace allowlist with justification and expiry.
 *
 * Run: node examples/secret-scan.mts
 */
import {
  applySecretPolicy,
  allowlistAllows,
  scanSecrets,
  type SecretAllowEntry,
} from '../packages/core/src/secrets.ts'

const NOW = Date.now()

// 1. A file a developer might attach with @file — a key in an .env, plus
//    lines that LOOK secret-adjacent but must stay quiet.
const ENV_FILE = [
  '# Production deploy config',
  'DATABASE_URL=postgres://svc_user:Pr0d-S3cret-Value@db.internal:5432/app',
  ['AWS_ACCE', ['SS_KEY_I', 'D=AKIAQZXD4PLNK7ZJBOC2'].join('')].join(''),
  '# password = "development"  ← low-entropy placeholder, never flagged',
  'RATE_LIMIT_TOKENS = 4096',
  '',
].join('\n')

const scan = scanSecrets(ENV_FILE, { relPath: 'deploy/.env.production' })
console.log('findings (masked previews):')
for (const f of scan.findings) {
  console.log('  ' + f.ruleId.padEnd(20) + ' line ' + f.line + ':' + f.col + '  ' + f.preview)
}

// 2. The mode decision — the one call every outbound path makes.
for (const mode of ['off', 'warn', 'redact', 'block'] as const) {
  const out = applySecretPolicy(ENV_FILE, mode, { relPath: 'deploy/.env.production' })
  console.log(
    'mode=' +
      mode.padEnd(7) +
      ' action=' +
      out.action.padEnd(9) +
      ' contentBytes=' +
      out.content.length +
      (out.redactedCount !== undefined ? ' redacted=' + out.redactedCount : '')
  )
}

// 3. The allowlist: a rule-scoped, justified, expiring exemption.
const allowlist: SecretAllowEntry[] = [
  {
    pathGlob: 'deploy/fixtures/**',
    rules: ['aws-access-key-id'],
    justification: 'CI smoke fixture key, tracked in VEX-123, expires with the quarter',
    expiresAt: NOW + 24 * 3_600_000,
  },
]
console.log(
  'allowlisted (fixture scope):',
  allowlistAllows(allowlist, 'deploy/fixtures/aws.env', 'aws-access-key-id', NOW)
)
console.log(
  'allowlisted (prod scope)  :',
  allowlistAllows(allowlist, 'deploy/.env.production', 'aws-access-key-id', NOW)
)
const allowed = scanSecrets(ENV_FILE, {
  relPath: 'deploy/fixtures/aws.env',
  allowlist,
  now: NOW,
})
console.log('findings under the fixture allowlist:', allowed.findings.length)
