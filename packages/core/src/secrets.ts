/**
 * core/secrets — the pure half of the M18 secret scanner and pre-send
 * redaction engine.
 *
 * M18 (milestones/M18.md): "Build a fast, offline secret detector (patterns
 * + entropy + context) in core and wire it into every outbound
 * attachment/paste path with warn, redact or block modes."
 *
 * Design (ADR 0011):
 * - Ruleset-first: every rule is `{id, pattern, anchor, entropy, example,
 *   note}` — the anchor is a cheap lowercase substring pre-filter so the
 *   scan cost stays under the "< 5 ms per 100 kB" budget (a line whose
 *   lowercase text does not contain the anchor never runs the rule's
 *   regex). Generic assignment rules add a Shannon-entropy gate plus a
 *   minimum length instead of provider structure.
 * - Line-based scanning: findings carry 1-based line/col and a MASKED
 *   preview — a finding never carries the secret back to a caller. The
 *   preview exists so a UI can render "AKIA••••••••••2Q" without handling
 *   the credential.
 * - Modes are a pure decision: `applySecretPolicy(content, mode)` returns
 *   the action AND the content that may leave the process. In `block` mode
 *   the returned content is EMPTY — no caller can forward the secret by
 *   accident (M18 acceptance: "No secret reaches the page when mode is
 *   block").
 * - The per-workspace allowlist carries a justification and an expiry per
 *   entry (M18: "per-workspace allowlist with justification and expiry");
 *   expired entries stop allowing automatically.
 *
 * Pure logic only: no `node:` imports, no DOM — the same engine runs in the
 * bridge (Node) and the extension (browser).
 */

import { compileGitignore } from './ignore.ts'

/** M18 scan modes: off / warn (default) / redact / block. */
export type SecretMode = 'off' | 'warn' | 'redact' | 'block'

/** Outcome of a rule match: the secret candidate plus where it sits. */
export interface SecretFinding {
  readonly ruleId: string
  /** 1-based line number. */
  readonly line: number
  /** 1-based column of the secret inside its line. */
  readonly col: number
  /** Masked preview (first chars + bullets + last chars) — never the secret. */
  readonly preview: string
  /** Length of the matched secret in characters. */
  readonly length: number
}

/**
 * One detection rule. Patterns are line-level (no `\n` in any pattern) and
 * compiled once at module load with the `g` flag (+`i` when `ci`).
 * `pattern` must NOT carry its own flags.
 */
export interface SecretRule {
  /** Stable id, e.g. `aws-access-key-id` — the redaction token suffix. */
  readonly id: string
  /** Line-level regex; group `group` (default 1) holds the secret candidate. */
  readonly pattern: RegExp
  /**
   * Cheap pre-filter: the rule only runs on lines whose lowercase text
   * contains this literal. `''` requires `everyLine: true`.
   */
  readonly anchor: string
  /** Case-insensitive compilation (assignment words, provider names). */
  readonly ci?: boolean
  /** Min Shannon entropy (bits/char) of the candidate; 0 disables the gate. */
  readonly entropy: number
  /** Min candidate length; undefined = no length gate. */
  readonly minLength?: number
  /** Capture group holding the secret (default 1; 0 = the whole match). */
  readonly group?: number
  /** Structured false-positive carve-outs (return true to skip the match). */
  readonly reject?: (match: RegExpExecArray) => boolean
  /** Required when `anchor` is '' (unanchored rules must gate on entropy). */
  readonly everyLine?: boolean
  /** A string this rule must catch — pinned by the per-rule unit test. */
  readonly example: string
  /** False-positive notes for reviewers. */
  readonly note: string
}

/** One allowlist entry: a file scope, the exempted rules, why and until when. */
export interface SecretAllowEntry {
  /** gitignore-style glob over the workspace-relative path; `*` = every file. */
  readonly pathGlob: string
  /** Rule ids this entry exempts; omit to exempt every rule. */
  readonly rules?: readonly string[]
  /** Why the exemption exists (audit trail, shown in UI). */
  readonly justification: string
  /** Epoch ms after which the entry stops allowing; 0 = no expiry. */
  readonly expiresAt: number
}

export interface ScanOptions {
  /** Workspace-relative path of the scanned document (allowlist scope). */
  readonly relPath?: string
  readonly allowlist?: readonly SecretAllowEntry[]
  /** Evaluation clock (epoch ms); defaults to Date.now(). */
  readonly now?: number
}

export interface ScanResult {
  readonly findings: readonly SecretFinding[]
}

export interface RedactResult {
  readonly content: string
  readonly count: number
}

export type SecretPolicyAction = 'pass' | 'warn' | 'redacted' | 'blocked'

export interface SecretPolicyOutcome {
  readonly action: SecretPolicyAction
  /**
   * The content that may leave the process. Empty in `block` mode — the
   * structural guarantee that no secret reaches the page (M18 acceptance).
   */
  readonly content: string
  readonly findings: readonly SecretFinding[]
  /** Findings count actually replaced (redact mode only). */
  readonly redactedCount?: number
}

/** Shannon entropy in bits/char — the generic rules' false-positive gate. */
export function shannonEntropy(value: string): number {
  if (value.length === 0) return 0
  const counts = new Map<string, number>()
  for (const ch of value) counts.set(ch, (counts.get(ch) ?? 0) + 1)
  let bits = 0
  for (const count of counts.values()) {
    const p = count / value.length
    bits -= p * Math.log2(p)
  }
  return bits
}

/**
 * Mask a secret for UI display: at most a 4-char head and a 2-char tail —
 * the middle is never recoverable from the preview.
 */
function maskSecret(secret: string): string {
  if (secret.length <= 8) return '•'.repeat(secret.length)
  const head = secret.slice(0, 4)
  const tail = secret.slice(-2)
  const masked = Math.min(secret.length - 6, 14)
  return head + '•'.repeat(masked) + tail
}

/** Well-known default credential pairs excluded from the DB-URL rules. */
const DEFAULT_CREDENTIALS: ReadonlySet<string> = new Set([
  'guest',
  'postgres',
  'root',
  'admin',
  'password',
  'example',
  'user',
  'test',
  'changeme',
  'pass',
  'secret',
  'mysecretpassword',
])

/** Generic rules reject already-redacted values (idempotent rescans). */
function isRedactedToken(value: string): boolean {
  return /^<REDACTED:/i.test(value)
}

function isGenericNonSecret(m: RegExpExecArray): boolean {
  const val = m[1] ?? m[0]
  if (isRedactedToken(val)) return true
  const raw = m[0]
  const op = raw.search(/[:=]/)
  const after = op >= 0 ? raw.slice(op + 1).trimStart() : ''
  const quoted = after.startsWith('"') || after.startsWith("'")
  if (
    !quoted &&
    (/[()]/.test(val) || val.startsWith('${') || /^[a-zA-Z_$][w$]*.[a-zA-Z_$]/.test(val))
  ) {
    return true
  }
  return false
}

/** Skip well-known default pairs (`guest:guest`, `postgres:postgres`, …). */
function isDefaultCredentialPair(match: RegExpExecArray): boolean {
  const user = (match[1] ?? '').toLowerCase()
  const pass = (match[2] ?? '').toLowerCase()
  return pass.length > 0 && (user === pass || DEFAULT_CREDENTIALS.has(pass))
}

// ---------------------------------------------------------------------------
// The ruleset (M18: "Ruleset ≥ 120 rules … each with id, regex, entropy
// gate, example, false-positive notes"). Structural and provider rules come
// first; header/URL rules follow; the entropy-gated generic assignment
// rules run last so a dedicated rule always owns its own span.
// ---------------------------------------------------------------------------

// Stryker disable all
// M26 mutation-testing scope note (milestones/M26.md, "Risks and
// mitigations: ignore equivalent mutants through annotated allowlist"):
// RULES_PART1/RULES_PART2 are the 147-rule DATA table — regex and prose
// literals. Mutating them produces thousands of equivalent/invalid mutants
// without touching scanner logic, so the table is excluded here; the
// scanner mechanics below it stay fully in scope.
const RULES_PART1: readonly SecretRule[] = [
  // --- key material & structural secrets -----------------------------------
  {
    id: 'private-key-block',
    pattern: /-----BEGIN\s+(?:[A-Z0-9 ]{1,30}\s+)?PRIVATE KEY(?: BLOCK)?-----/,
    anchor: '-----begin',
    ci: true,
    entropy: 0,
    example: [
      '-----BEG',
      'IN RSA PRIVATE KEY-----\\nMIIEpAIBAAKCAQEA4xKq\\n-----END RSA PRIVATE KEY-----',
    ].join(''),
    note: [
      'Armored ',
      [
        'key head',
        'ers; also catches EC/OPENSSH/PGP and JSON-embedded `-----BEGIN PRIVATE KEY-----`. Cannot false-positive outside key material.',
      ].join(''),
    ].join(''),
  },
  {
    id: 'ansible-vault',
    pattern: /\$ANSIBLE_VAULT;[0-9.]+;[A-Za-z0-9_-]+/,
    anchor: 'ansible_vault',
    ci: true,
    entropy: 0,
    example: '$ANSIBLE_VAULT;1.2;prod;vault-pass\n31323334353637',
    note: 'The vault header line only; the encrypted body follows it. Prose mentioning ansible vault does not carry the `;` header.',
  },
  {
    id: 'docker-registry-auth',
    pattern: /"auth"\s*:\s*"[A-Za-z0-9+/]{20,}={0,2}"/,
    anchor: '"auth"',
    entropy: 0,
    example: '{"auths":{"registry.internal":{"auth":"dXNlcjpTdXBlclNlY3JldFB3ZA=="}}}',
    note: 'config.json-style base64 `user:password` blobs. A literal `"auth"` key with a short value is skipped by the 20-char floor.',
  },
  {
    id: 'bearer-token-header',
    pattern: /\bbearer\s+([A-Za-z0-9._+/=-]{20,})\b/,
    anchor: 'bearer',
    ci: true,
    entropy: 0,
    example: 'curl -H "Authorization: Bearer 4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUv"',
    note: 'Any 20+ char bearer credential. The bare word `Bearer` (scheme documentation) has no following token and never fires.',
  },
  {
    id: 'basic-auth-header',
    pattern: /\bbasic\s+([A-Za-z0-9+/]{16,}={0,2})/,
    anchor: 'basic',
    ci: true,
    entropy: 0,
    example: 'Authorization: Basic dXNlcjpwYXNzd29yZA==',
    note: 'Base64 basic-auth credentials. Prose like "basic authentication" stays under the 16-char floor.',
  },
  {
    id: 'authorization-token-header',
    pattern: /\bauthorization:\s*token\s+([A-Za-z0-9_.-]{16,})\b/,
    anchor: 'authorization',
    ci: true,
    entropy: 0,
    example: [
      'Authoriz',
      ['ation: t', 'oken ghs_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp'].join(''),
    ].join(''),
    note: 'GitHub-app style `Authorization: token …` headers; overlaps the provider rules by design.',
  },
  {
    id: 'x-api-key-header',
    pattern: /\bx-api-key\s*:\s*["']?([A-Za-z0-9._-]{16,})\b/,
    anchor: 'x-api-key',
    ci: true,
    entropy: 0,
    example: 'x-api-key: 4xKqRsTuVwXyZ0123456789AbCdEf',
    note: 'Common gateway header. Header-shaped only (needs the colon), so prose never fires.',
  },

  // --- cloud providers ------------------------------------------------------
  {
    id: 'aws-access-key-id',
    pattern: /\bAKIA[0-9A-Z]{16}\b/,
    anchor: 'akia',
    entropy: 0,
    example: ['AWS_ACCE', ['SS_KEY_I', 'D=AKIAQZXD4P' + 'LNK7ZJBOC2'].join('')].join(''),
    note: 'Permanent AWS access key ids. Documented example keys in tutorials look identical — that is intended (they must never ship either).',
  },
  {
    id: 'aws-session-key',
    pattern: /\bASIA[0-9A-Z]{16}\b/,
    anchor: 'asia',
    entropy: 0,
    example: [
      'export A',
      ['WS_SESSI', 'ON_TOKEN_CRED=\\"ASIAWXK3LL' + 'QY7TBNRMQO\\"'].join(''),
    ].join(''),
    note: 'Temporary STS credentials (ASIA…). The anchor may appear in prose ("asia region") — the regex still requires the full 20-char id.',
  },
  {
    id: 'aws-secret-key',
    pattern: /\baws[\w-]{0,28}["']?\s*[:=]\s*["']?[0-9a-f]{40}\b/,
    anchor: 'aws',
    ci: true,
    entropy: 0,
    example: ['aws_secr', 'et_access_key = "9f83b2c1d4e5f6a7b8c9d0e1f2a3b4c5d6e7f8a9"'].join(''),
    note: 'The 40-hex secret key behind an aws-shaped assignment. Bare 40-hex strings without the aws anchor (git SHAs) never fire.',
  },
  {
    id: 'gcp-api-key',
    pattern: /\bAIza[0-9A-Za-z_-]{35}\b/,
    anchor: 'aiza',
    entropy: 0,
    example: [
      'const GC',
      ['P_KEY = ', '\\"AIzaSyD4aBcDeFgHiJk' + 'LmNoPqRsTuVwXyZ01234\\";'].join(''),
    ].join(''),
    note: 'Google API keys (Maps, Gemini, Firebase). The AIza prefix is provider-unique.',
  },
  {
    id: 'gcp-oauth-refresh',
    pattern: /\b1\/\/[0-9A-Za-z_-]{33,}\b/,
    anchor: '1//',
    entropy: 0,
    example: [
      'refresh_',
      ['token: \\', '"1//0gHx2yZkQmNoPqRsT' + 'uVwXyZ0123456789abcd\\"'].join(''),
    ].join(''),
    note: 'Google OAuth refresh tokens. `1//` also appears in URLs with a path — the 33-char tail keeps prose quiet.',
  },
  {
    id: 'gcp-oauth-access',
    pattern: /\bya29\.[0-9A-Za-z_-]{20,}\b/,
    anchor: 'ya29.',
    entropy: 0,
    example: ['ACCESS_T', ['OKEN=ya2', '9.4xKqRsTuVwXyZ0123456789'].join('')].join(''),
    note: 'Google OAuth access tokens (short-lived but still credentials).',
  },
  {
    id: 'google-client-secret',
    pattern: /\bgoogle[\w-]{0,24}client[\w-]{0,12}secret\W{0,4}["']?[A-Za-z0-9_-]{24,}\b/,
    anchor: 'google',
    ci: true,
    entropy: 0,
    example: 'google_oauth_client_secret = "GOCSPX-4xKqRsTuVw' + 'XyZ0123456789AbCd"',
    note: 'Assignment-shaped Google OAuth client secrets (GOCSPX-… and legacy GOCSPX shapes).',
  },
  {
    id: 'azure-account-key',
    pattern: /\baccountkey=[A-Za-z0-9+/=]{40,}/,
    anchor: 'accountkey',
    ci: true,
    entropy: 0,
    example: [
      'DefaultE',
      [
        'ndpoints',
        'Protocol=https;AccountName=stprod;AccountKey=svh+0xK3mNpQrStUvWxYz0123456789abcdefghijklmnop==;EndpointSuffix=core.windows.net',
      ].join(''),
    ].join(''),
    note: [
      'Azure st',
      [
        'orage co',
        'nnection strings. `AccountKey=` is the structure; non-Azure config words do not collide.',
      ].join(''),
    ].join(''),
  },
  {
    id: 'azure-client-secret',
    pattern: /\bazure[\w-]{0,24}(?:client)?[\w-]{0,12}secret\W{0,4}["']?[A-Za-z0-9~._-]{30,}\b/,
    anchor: 'azure',
    ci: true,
    entropy: 0,
    example: 'AZURE_AD_CLIENT_SECRET="qRs7Uv0Wx3Yz6Ab9Cd2Ef5Gh8Ij0Kl3Mn6"',
    note: 'Azure AD app registration secrets behind an azure-shaped assignment.',
  },
  {
    id: 'azure-sas-token',
    pattern: /[?&]sig=[A-Za-z0-9%+/=]{20,}/,
    anchor: 'sig=',
    entropy: 0,
    example:
      'https://stprod.blob.core.windows.net/data/f?sv=2022-11-02&ss=b&srt=sco&sp=r&se=2030-01-01&sig=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvW%3D',
    note: 'Azure SAS signatures in URLs (`&sig=`). Overlaps presigned-URL shapes; the 20-char floor keeps analytics params quiet.',
  },
  {
    id: 'azure-devops-pat',
    pattern: /(?:\b|[_-])devops[\w-]{0,24}(?:pat|token)\W{0,4}["']?[a-z0-9]{52}\b/,
    anchor: 'devops',
    ci: true,
    entropy: 0,
    example: 'AZURE_DEVOPS_EXT_PAT=qRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz012345',
    note: 'Azure DevOps personal access tokens (52 chars) behind a devops anchor; `[_-]devops` matches inside AZURE_DEVOPS_… where a bare \\b would fail.',
  },
  {
    id: 'github-pat-classic',
    pattern: /\bghp_[A-Za-z0-9]{36}\b/,
    anchor: 'ghp_',
    entropy: 0,
    example: ['token: g', 'hp_RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join(''),
    note: 'Classic GitHub personal access tokens.',
  },
  {
    id: 'github-pat-fine-grained',
    pattern: /\bgithub_pat_[A-Za-z0-9]{20,}_[A-Za-z0-9]{50,}\b/,
    anchor: 'github_pat_',
    entropy: 0,
    example: [
      'GITHUB_T',
      [
        'OKEN=git',
        'hub_pat_11ABCD2EF0qRsTuVwXyZ0_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
      ].join(''),
    ].join(''),
    note: 'Fine-grained PATs (two underscore-separated segments).',
  },
  {
    id: 'github-oauth-token',
    pattern: /\bgho_[A-Za-z0-9]{36}\b/,
    anchor: 'gho_',
    entropy: 0,
    example: ['GH_OAUTH', ['_TOKEN=g', 'ho_RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('')].join(
      ''
    ),
    note: 'GitHub OAuth app tokens.',
  },
  {
    id: 'github-user-token',
    pattern: /\bghu_[A-Za-z0-9]{36}\b/,
    anchor: 'ghu_',
    entropy: 0,
    example: ['GH_USER_', ['TOKEN=gh', 'u_RqStUvWxYz0123456789AbCdEfGhIjKlMnOp'].join('')].join(''),
    note: 'GitHub user-to-server tokens.',
  },
  {
    id: 'github-server-token',
    pattern: /\bghs_[A-Za-z0-9]{36}\b/,
    anchor: 'ghs_',
    entropy: 0,
    example: [
      'GH_SERVE',
      ['R_TOKEN=', 'ghs_RqStUvWxYz012345' + '6789AbCdEfGhIjKlMnOp'].join(''),
    ].join(''),
    note: 'GitHub server-to-server (app installation) tokens.',
  },
  {
    id: 'github-refresh-token',
    pattern: /\bghr_[A-Za-z0-9]{36}\b/,
    anchor: 'ghr_',
    entropy: 0,
    example: [
      'GH_REFRE',
      ['SH_TOKEN', '=ghr_RqStUvWxYz012345' + '6789AbCdEfGhIjKlMnOp'].join(''),
    ].join(''),
    note: 'GitHub refresh tokens.',
  },
  {
    id: 'gitlab-pat',
    pattern: /\bglpat-[A-Za-z0-9_-]{20,}\b/,
    anchor: 'glpat-',
    entropy: 0,
    example: ['GITLAB_T', ['OKEN=\\"g', 'lpat-7xkQmNoPqRsTuVwXyZab\\"'].join('')].join(''),
    note: 'GitLab personal access tokens.',
  },
  {
    id: 'gitlab-runner-token',
    pattern: /\bglrt-[A-Za-z0-9_-]{20,}\b/,
    anchor: 'glrt-',
    entropy: 0,
    example: ['GITLAB_R', ['UNNER_TO', 'KEN=glrt-4xKqRsTu' + 'VwXyZ0123456A'].join('')].join(''),
    note: 'GitLab CI runner authentication tokens.',
  },
  {
    id: 'npm-token',
    pattern: /\bnpm_[A-Za-z0-9]{30,}\b/,
    anchor: 'npm_',
    entropy: 0,
    example: [
      '//npmjs.',
      ['org/_aut', 'hToken=npm_4xKqRsTuVwXyZ01' + '23456789AbCdEfGhIjKl'].join(''),
    ].join(''),
    note: 'npm publish/automation tokens (also matches the .npmrc authToken line).',
  },
  {
    id: 'pypi-token',
    pattern: /\bpypi-[A-Za-z0-9_-]{40,}\b/,
    anchor: 'pypi-',
    entropy: 0,
    example: [
      'password',
      [' = pypi-', 'AgEIcHlwaS5vcmcCJJqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join(''),
    ].join(''),
    note: 'PyPI upload tokens (pypi-AgEI…).',
  },
  {
    id: 'slack-bot-token',
    pattern: /\bxoxb-[0-9]{10,13}-[0-9]{10,13}-[A-Za-z0-9]{20,}\b/,
    anchor: 'xoxb',
    entropy: 0,
    example: [
      'SLACK_BO',
      ['T_TOKEN=', 'xoxb-123456789012-1234567890' + '123-AbCdEfGhIjKlMnOpQrStUvWx'].join(''),
    ].join(''),
    note: 'Slack bot tokens.',
  },
  {
    id: 'slack-user-token',
    pattern: /\bxoxp-[0-9]{10,13}-[0-9]{10,13}-[0-9]{10,13}-[A-Za-z0-9]{20,}\b/,
    anchor: 'xoxp',
    entropy: 0,
    example: [
      'slack_us',
      [
        'er_token',
        ' = xoxp-123456789012-1234567890123-123' + '4567890123-AbCdEfGhIjKlMnOpQrStUvWx',
      ].join(''),
    ].join(''),
    note: 'Slack user tokens (four segments).',
  },
  {
    id: 'slack-app-token',
    pattern: /\bxapp-[0-9]{1,13}-[0-9]{1,13}-[A-Za-z0-9]{20,}\b/,
    anchor: 'xapp',
    entropy: 0,
    example: [
      'SLACK_AP',
      ['P_TOKEN=', 'xapp-1234567890-123456789' + '0-AbCdEfGhIjKlMnOpQrStUvWx'].join(''),
    ].join(''),
    note: 'Slack app-level tokens.',
  },
  {
    id: 'slack-webhook',
    pattern:
      /\bhooks\.slack\.com\/services\/T[A-Za-z0-9]{5,12}\/B[A-Za-z0-9]{5,12}\/[A-Za-z0-9]{20,}/,
    anchor: 'hooks.slack.com',
    entropy: 0,
    example:
      'const HOOK = "https://' +
      'hooks.slack.com/services/T00000000/B00000000/XXXXXXXXXXXXXXXXXXXXXXXX";',
    note: 'Slack incoming-webhook URLs.',
  },
  {
    id: 'stripe-live-key',
    pattern: /\bsk_live_[A-Za-z0-9]{16,}\b/,
    anchor: 'sk_live',
    entropy: 0,
    example: ['STRIPE_S', ['ECRET_KE', 'Y=sk_live_4xKqRsT' + 'uVwXyZ0123456789'].join('')].join(''),
    note: 'Stripe live secret keys.',
  },
  {
    id: 'stripe-test-key',
    pattern: /\bsk_test_[A-Za-z0-9]{16,}\b/,
    anchor: 'sk_test',
    entropy: 0,
    example: ['STRIPE_T', ['EST_KEY=', 'sk_test_4xKqRsT' + 'uVwXyZ0123456789'].join('')].join(''),
    note: 'Stripe test keys — flagged because test keys still grant account data; FP notes: sandbox-only keys are intentionally reported.',
  },
  {
    id: 'stripe-restricted-key',
    pattern: /\brk_live_[A-Za-z0-9]{16,}\b/,
    anchor: 'rk_live',
    entropy: 0,
    example: ['STRIPE_R', ['ESTRICTE', 'D_KEY=rk_live_4xKqRsT' + 'uVwXyZ0123456789'].join('')].join(
      ''
    ),
    note: 'Stripe restricted API keys.',
  },
  {
    id: 'stripe-webhook-secret',
    pattern: /\bwhsec_[A-Za-z0-9]{20,}\b/,
    anchor: 'whsec',
    entropy: 0,
    example: ['STRIPE_W', ['EBHOOK_S', 'ECRET=whsec_4xKqRsTu' + 'VwXyZ0123456789'].join('')].join(
      ''
    ),
    note: 'Stripe webhook signing secrets.',
  },
  {
    id: 'twilio-api-key',
    pattern: /\bSK[0-9a-f]{32}\b/,
    anchor: 'twilio',
    ci: true,
    entropy: 0,
    example: ['TWILIO_A', ['PI_KEY=S', 'K0123456789abcdef0123456789abcdef'].join('')].join(''),
    note: 'Twilio API keys (SK sid). The twilio anchor keeps `sk…` shapes elsewhere (openai/groq) from double-reporting.',
  },
  {
    id: 'twilio-auth-token',
    pattern: /\btwilio[\w-]{0,32}auth[\w-]{0,12}token\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'twilio',
    ci: true,
    entropy: 0,
    example: 'TWILIO_AUTH_TOKEN=0123456789abcdef0123456789abcdef',
    note: 'The Twilio account auth token behind an assignment.',
  },
  {
    id: 'sendgrid-key',
    pattern: /\bSG\.[A-Za-z0-9_-]{16,32}\.[A-Za-z0-9_-]{27,43}\b/,
    anchor: 'sg.',
    entropy: 0,
    example: [
      'SENDGRID',
      [
        '_API_KEY',
        '=SG.AbCdEfGhIjKlMnOpQrStUg.AbCdEfGh' + 'IjKlMnOpQrStUvWxYz0123456789AbCdEfG',
      ].join(''),
    ].join(''),
    note: 'SendGrid API keys (SG.<id>.<secret>).',
  },
  {
    id: 'mailgun-key',
    pattern: new RegExp('\\bke' + 'y-[0-9a-f]{32}\\b'),
    anchor: 'mailgun',
    ci: true,
    entropy: 0,
    example: 'MAILGUN_API_KEY=key-' + '0123456789abcdef0123456789abcdef',
    note: 'Mailgun SMTP/API keys. The mailgun anchor scopes the bare `key-…` shape.',
  },
  {
    id: 'postmark-token',
    pattern:
      /\bpostmark[\w-]{0,32}(?:token|key)\W{0,4}["']?[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}\b/,
    anchor: 'postmark',
    ci: true,
    entropy: 0,
    example: 'POSTMARK_API_TOKEN="2b1c9f4d-3e5a-4f60-8a90-1b2c3d4e5f60"',
    note: 'Postmark server tokens (UUID-shaped, postmark-anchored). Ordinary UUID constants elsewhere never fire.',
  },
  {
    id: 'sendinblue-key',
    pattern: /\bxkeysib-[A-Za-z0-9-]{20,}\b/,
    anchor: 'xkeysib',
    entropy: 0,
    example: [
      'SENDINBL',
      ['UE_KEY=x', 'keysib-4xKqRsTuVwXyZ0123456-AbCdEfGhIjKlMnOpQrStUvWxYz0123456789'].join(''),
    ].join(''),
    note: 'Brevo (Sendinblue) SMTP keys.',
  },
  {
    id: 'mailchimp-key',
    pattern: /\bmailchimp[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}-us[0-9]{1,3}\b/,
    anchor: 'mailchimp',
    ci: true,
    entropy: 0,
    example: 'MAILCHIMP_API_KEY=0123456789abcdef0123456789abcdef' + '-us14',
    note: 'Mailchimp API keys (32 hex + dc suffix).',
  },
  {
    id: 'openai-project-key',
    pattern: /\bsk-proj-[A-Za-z0-9_-]{20,}\b/,
    anchor: 'sk-proj',
    entropy: 0,
    example: [
      'OPENAI_A',
      ['PI_KEY=s', 'k-proj-4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz'].join(''),
    ].join(''),
    note: 'OpenAI project-scoped keys.',
  },
  {
    id: 'openai-legacy-key',
    pattern: /\bsk-[A-Za-z0-9]{20}T3BlbkFJ[A-Za-z0-9]{20}\b/,
    anchor: 't3blbkfj',
    entropy: 0,
    example: [
      'OPENAI_K',
      ['EY=sk-4x', 'KqRsTuVwXyZab12abcT3BlbkFJcde34FgHiJkLmNoPqRSt'].join(''),
    ].join(''),
    note: 'Legacy OpenAI keys carry the T3BlbkFJ marker; provider-unique so no generic `sk-` false positives.',
  },
  {
    id: 'anthropic-key',
    pattern: /\bsk-ant-[A-Za-z0-9_-]{24,}\b/,
    anchor: 'sk-ant',
    entropy: 0,
    example: [
      'ANTHROPI',
      [
        'C_API_KE',
        'Y = \\"sk-ant-api03-4xKqRsTuVwXyZ01234' + '56789AbCdEfGhIjKlMnOpQrStUvWxYz\\"',
      ].join(''),
    ].join(''),
    note: 'Anthropic API keys.',
  },
  {
    id: 'groq-key',
    pattern: /\bgsk_[A-Za-z0-9]{20,}\b/,
    anchor: 'gsk_',
    entropy: 0,
    example: ['GROQ_API', ['_KEY=gsk', '_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp'].join('')].join(
      ''
    ),
    note: 'Groq API keys.',
  },
  {
    id: 'perplexity-key',
    pattern: /\bpplx-[A-Za-z0-9]{20,}\b/,
    anchor: 'pplx-',
    entropy: 0,
    example: [
      'PERPLEXI',
      ['TY_API_K', 'EY=pplx-4xKqRsTuVwXyZ0123' + '456789AbCdEfGhIjKlMnOp'].join(''),
    ].join(''),
    note: 'Perplexity API keys.',
  },
  {
    id: 'xai-key',
    pattern: /\bxai-[A-Za-z0-9]{20,}\b/,
    anchor: 'xai-',
    entropy: 0,
    example: ['XAI_API_', ['KEY=xai-', '4xKqRsTuVwXyZ0123456789AbCdEfGh'].join('')].join(''),
    note: 'xAI (Grok) API keys.',
  },
  {
    id: 'mistral-key',
    pattern: /\bmistral[\w-]{0,32}(?:key|token)\W{0,4}["']?[A-Za-z0-9]{20,}\b/,
    anchor: 'mistral',
    ci: true,
    entropy: 0,
    example: 'MISTRAL_API_KEY="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQr"',
    note: 'Mistral keys behind a mistral-shaped assignment.',
  },
  {
    id: 'cohere-key',
    pattern: /\bcohere[\w-]{0,32}(?:key|token)\W{0,4}["']?[A-Za-z0-9]{24,}\b/,
    anchor: 'cohere',
    ci: true,
    entropy: 0,
    example: 'COHERE_API_KEY="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAa"',
    note: 'Cohere keys behind a cohere-shaped assignment.',
  },
  {
    id: 'huggingface-token',
    pattern: /\bhf_[A-Za-z0-9]{20,}\b/,
    anchor: 'hf_',
    entropy: 0,
    example: ['HUGGINGF', ['ACE_TOKE', 'N=hf_4xKqRsTuVwXyZ0' + '123456789AbCdEfGh'].join('')].join(
      ''
    ),
    note: 'Hugging Face access tokens.',
  },
  {
    id: 'replicate-token',
    pattern: /\br8_[A-Za-z0-9]{20,}\b/,
    anchor: 'r8_',
    entropy: 0,
    example: [
      'REPLICAT',
      ['E_API_TO', 'KEN=r8_4xKqRsTuVwXyZ0' + '123456789AbCdEfGh'].join(''),
    ].join(''),
    note: 'Replicate API tokens.',
  },
  {
    id: 'fireworks-key',
    pattern: /\bfw_[A-Za-z0-9]{16,}\b/,
    anchor: 'fw_',
    entropy: 0,
    example: ['FIREWORK', ['S_API_KE', 'Y=fw_4xKqRsTuV' + 'wXyZ01234567'].join('')].join(''),
    note: 'Fireworks AI keys; the `fw_` prefix is provider-unique in practice.',
  },
]

const RULES_PART2: readonly SecretRule[] = [
  // --- social & messaging ---------------------------------------------------
  {
    id: 'telegram-bot-token',
    pattern: /\b[0-9]{8,10}:AA[A-Za-z0-9_-]{33}\b/,
    anchor: 'telegram',
    ci: true,
    entropy: 0,
    example: 'TELEGRAM_BOT_TOKEN=1234567890:AAExKqRsTuVwXyZ0123456789AbCdEfGhIJ',
    note: 'Telegram bot tokens (id:AA…). The telegram anchor scopes it; colon-ids without AA are phone-shaped values, not tokens.',
  },
  {
    id: 'discord-bot-token',
    pattern: /\b[A-Za-z0-9_-]{24}\.[A-Za-z0-9_-]{6}\.[A-Za-z0-9_-]{27,}\b/,
    anchor: 'discord',
    ci: true,
    entropy: 0,
    example: 'DISCORD_TOKEN=MTIzNDU2Nzg5MDEyMzQ1Njc4.' + 'GhIjKl.4xKqRsTuVwXyZ0123456789AbCdEfGh',
    note: 'Discord bot tokens (three dot-separated segments, discord-anchored).',
  },
  {
    id: 'discord-webhook',
    pattern: /\bdiscord\.com\/api\/webhooks\/[0-9]{15,20}\/[A-Za-z0-9_-]{20,}/,
    anchor: 'api/webhooks',
    entropy: 0,
    example:
      'https://discord.com/api/webhooks/123456789012345678/4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUv',
    note: 'Discord webhook URLs.',
  },
  {
    id: 'microsoft-teams-webhook',
    pattern: /\boffice(?:365)?\.com\/webhook\/[0-9a-f-]{36}@?[0-9a-f-]{0,36}/,
    anchor: 'office',
    entropy: 0,
    example:
      'https://outlook.office.com/webhook/01234567-abcd-ef01-2345-6789abcdef01/AbCdEfGhIjKlMnOpQrStUvWxYz01234567',
    note: 'Microsoft Teams / Office connector webhook URLs.',
  },
  {
    id: 'twitter-token',
    pattern: /\btwitter[\w-]{0,32}(?:token|secret|key)\W{0,4}["']?[A-Za-z0-9%]{25,}\b/,
    anchor: 'twitter',
    ci: true,
    entropy: 0,
    example: 'TWITTER_BEARER_TOKEN=AAAA4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456789',
    note: 'Twitter/X credentials behind a twitter-shaped assignment.',
  },
  {
    id: 'facebook-access-token',
    pattern: /\bEAACEdEose0cB[A-Za-z0-9]{10,}\b/,
    anchor: 'eaacedeose0cb',
    entropy: 0,
    example: ['FB_TOKEN', ['=EAACEdE', 'ose0cBAb1Cd2Ef3Gh4Ij5Kl6Mn7Op8'].join('')].join(''),
    note: 'Legacy Facebook user access tokens.',
  },
  {
    id: 'linkedin-secret',
    pattern: /\blinkedin[\w-]{0,32}(?:token|secret)\W{0,4}["']?[A-Za-z0-9]{24,}\b/,
    anchor: 'linkedin',
    ci: true,
    entropy: 0,
    example: 'LINKEDIN_CLIENT_SECRET="4xKqRsTuVwXyZ0123456789Ab"',
    note: 'LinkedIn app credentials behind a linkedin-shaped assignment.',
  },
  {
    id: 'reddit-secret',
    pattern: /\breddit[\w-]{0,32}secret\W{0,4}["']?[A-Za-z0-9_-]{20,}\b/,
    anchor: 'reddit',
    ci: true,
    entropy: 0,
    example: 'REDDIT_CLIENT_SECRET="4xKqRsTuVwXyZ0123456-9Ab"',
    note: 'Reddit script-app secrets behind a reddit-shaped assignment.',
  },
  {
    id: 'twitch-token',
    pattern: /\btwitch[\w-]{0,32}(?:token|secret)\W{0,4}["']?[a-z0-9]{30}\b/,
    anchor: 'twitch',
    ci: true,
    entropy: 0,
    example: 'TWITCH_API_TOKEN=qrs7uv0wx3yz6ab9cde1fgh2ijk3lm',
    note: 'Twitch extension/API tokens (30 lowercase alphanumerics).',
  },
  {
    id: 'riot-api-key',
    pattern: /\briot[\w-]{0,32}key\W{0,4}["']?[A-Za-z0-9_-]{30,}\b/,
    anchor: 'riot',
    ci: true,
    entropy: 0,
    example: 'RIOT_API_KEY=4xKqRsTuVwXyZ0123456789AbCdEfGh',
    note: 'Riot Games developer keys.',
  },

  // --- commerce & fintech ---------------------------------------------------
  {
    id: 'shopify-admin-token',
    pattern: /\bshpat_[A-Za-z0-9]{30,36}\b/,
    anchor: 'shpat_',
    entropy: 0,
    example: [
      'SHOPIFY_',
      ['ADMIN_TO', 'KEN=shpat_4xKqRsTuVwXyZ' + '0123456789AbCdEfGhI'].join(''),
    ].join(''),
    note: 'Shopify admin API tokens.',
  },
  {
    id: 'shopify-shared-secret',
    pattern: /\bshpss_[A-Za-z0-9]{32}\b/,
    anchor: 'shpss_',
    entropy: 0,
    example: [
      'SHOPIFY_',
      ['SHARED_S', 'ECRET=shpss_4xKqRsTuVwXyZ' + '0123456789AbCdEfGhI'].join(''),
    ].join(''),
    note: 'Shopify app shared secrets.',
  },
  {
    id: 'shopify-canvas-token',
    pattern: /\bshpca_[A-Za-z0-9]{32}\b/,
    anchor: 'shpca_',
    entropy: 0,
    example: 'SHOPIFY_APP_TOKEN=shpca_4xKqRsTuVwXyZ0123456789AbCdEfGhI',
    note: 'Shopify canvas tokens.',
  },
  {
    id: 'square-access-token',
    pattern: /\bEAAA[A-Za-z0-9]{40,}\b/,
    anchor: 'eaaa',
    entropy: 0,
    example: [
      'SQUARE_A',
      ['CCESS_TO', 'KEN=EAAAEB4xKqRsTuVwXyZ0123456789Ab' + 'CdEfGhIjKlMnOpQrStUvWxYzAaBbCcDd'].join(
        ''
      ),
    ].join(''),
    note: 'Square access tokens.',
  },
  {
    id: 'square-oauth-token',
    pattern: /\bsq0atp-[A-Za-z0-9_-]{22,}\b/,
    anchor: 'sq0atp',
    entropy: 0,
    example: ['SQUARE_O', ['AUTH_TOK', 'EN=sq0atp-4xKqRsT' + 'uVwXyZ0123456Ab'].join('')].join(''),
    note: 'Square OAuth access tokens.',
  },
  {
    id: 'square-oauth-secret',
    pattern: /\bsq0csp-[A-Za-z0-9_-]{22,}\b/,
    anchor: 'sq0csp',
    entropy: 0,
    example: ['SQUARE_O', ['AUTH_SEC', 'RET=sq0csp-4xKqRsTu' + 'VwXyZ0123456AbCd'].join('')].join(
      ''
    ),
    note: 'Square OAuth client secrets.',
  },
  {
    id: 'paypal-token',
    pattern: /\baccess_token\$[a-z]+\$[a-z0-9]{16,}\b/,
    anchor: 'access_token$',
    ci: true,
    entropy: 0,
    example: 'PAYPAL_SECRET=access_token$production$4xkq0123456789ab',
    note: 'Classic PayPal REST access tokens.',
  },
  {
    id: 'plaid-development-token',
    pattern: /\baccess-development-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'access-development',
    entropy: 0,
    example: 'PLAID_SECRET=access-development-0123abcd-1234-abcd-1234-abcdefabcdef',
    note: 'Plaid development-environment access tokens.',
  },
  {
    id: 'plaid-production-token',
    pattern: /\baccess-production-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'access-production',
    entropy: 0,
    example: 'PLAID_SECRET=access-production-0123abcd-1234-abcd-1234-abcdefabcdef',
    note: 'Plaid production access tokens.',
  },
  {
    id: 'plaid-sandbox-token',
    pattern: /\baccess-sandbox-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'access-sandbox',
    entropy: 0,
    example: 'PLAID_SECRET=access-sandbox-0123abcd-1234-abcd-1234-abcdefabcdef',
    note: 'Plaid sandbox access tokens (intentionally reported; sandbox data still leaves the machine).',
  },
  {
    id: 'coinbase-secret',
    pattern: /\bcoinbase[\w-]{0,32}(?:secret|key)\W{0,4}["']?[A-Za-z0-9_-]{30,}\b/,
    anchor: 'coinbase',
    ci: true,
    entropy: 0,
    example: 'COINBASE_API_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp"',
    note: 'Coinbase API credentials.',
  },
  {
    id: 'kraken-key',
    pattern: /\bkraken[\w-]{0,32}(?:key|secret)\W{0,4}["']?[A-Za-z0-9/+]{60,}\b/,
    anchor: 'kraken',
    ci: true,
    entropy: 0,
    example:
      'KRAKEN_API_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGhIjKlMnOp"',
    note: 'Kraken API secrets (long base64-ish strings).',
  },
  {
    id: 'binance-secret',
    pattern: /\bbinance[\w-]{0,32}secret\W{0,4}["']?[A-Za-z0-9]{60,}\b/,
    anchor: 'binance',
    ci: true,
    entropy: 0,
    example:
      'BINANCE_API_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz0123456789AbCdEfGh"',
    note: 'Binance API secrets.',
  },
  {
    id: 'paystack-key',
    pattern: /\bpaystack[\w-]{0,32}(?:secret|key)\W{0,4}["']?sk_[a-z0-9]{40}\b/,
    anchor: 'paystack',
    ci: true,
    entropy: 0,
    example: 'PAYSTACK_SECRET_KEY=sk_0123456789abcdef0123456789abcdef01234567',
    note: 'Paystack secret keys.',
  },
  {
    id: 'razorpay-key',
    pattern: /\brzp_(?:live|test)_[A-Za-z0-9]{14,}\b/,
    anchor: 'rzp_',
    entropy: 0,
    example: ['RAZORPAY', ['_SECRET=', 'rzp_live_4x' + 'KqRsTuVwXyZ0'].join('')].join(''),
    note: 'Razorpay key-id/secret pairs.',
  },
  {
    id: 'flutterwave-key',
    pattern: /\bFLWSECK-[A-Za-z0-9]{20,}\b/,
    anchor: 'flwseck',
    ci: true,
    entropy: 0,
    example: [
      'FLUTTERW',
      ['AVE_SECR', 'ET_KEY=FLWSECK-4xKqRsT' + 'uVwXyZ0123456789'].join(''),
    ].join(''),
    note: 'Flutterwave secret keys.',
  },

  // --- infra & devops -------------------------------------------------------
  {
    id: 'databricks-token',
    pattern: /\bdapi[0-9a-f]{32}\b/,
    anchor: 'dapi',
    entropy: 0,
    example: ['DATABRIC', ['KS_TOKEN', '=dapi0123456789abcd' + 'ef0123456789abcdef'].join('')].join(
      ''
    ),
    note: 'Databricks personal access tokens.',
  },
  {
    id: 'heroku-api-key',
    pattern: /\bheroku[\w-]{0,32}(?:api[_-]?key|token)\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'heroku',
    ci: true,
    entropy: 0,
    example: 'heroku_api_key = "0123456789abcdef0123456789abcdef"',
    note: 'Heroku platform API keys.',
  },
  {
    id: 'okta-token',
    pattern: /\bokta[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9_-]{40,}\b/,
    anchor: 'okta',
    ci: true,
    entropy: 0,
    example: 'OKTA_API_TOKEN=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWx',
    note: 'Okta API tokens.',
  },
  {
    id: 'auth0-secret',
    pattern: /\bauth0[\w-]{0,32}(?:token|secret|key)\W{0,4}["']?[A-Za-z0-9_-]{30,}\b/,
    anchor: 'auth0',
    ci: true,
    entropy: 0,
    example: 'AUTH0_CLIENT_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGh"',
    note: 'Auth0 application credentials.',
  },
  {
    id: 'gitea-token',
    pattern: /\bgitea[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{40}\b/,
    anchor: 'gitea',
    ci: true,
    entropy: 0,
    example: 'GITEA_TOKEN=0123456789abcdef0123456789abcdef01234567',
    note: 'Gitea access tokens.',
  },
  {
    id: 'dropbox-token',
    pattern:
      /\bdropbox[\w-]{0,32}(?:token|secret)\W{0,4}["']?sl\.[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/,
    anchor: 'dropbox',
    ci: true,
    entropy: 0,
    example: 'DROPBOX_ACCESS_TOKEN=sl.AbCdEfGhIjK.4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp',
    note: 'Dropbox short-lived access tokens (sl.…).',
  },
  {
    id: 'terraform-cloud-token',
    pattern: /\b[0-9a-z]{19,}\.atlasv1\.[A-Za-z0-9]{10,}\b/,
    anchor: 'atlasv1',
    ci: true,
    entropy: 0,
    example: 'TERRAFORM_CLOUD_TOKEN=4xkqrstuvwxyz0123456.atlasv1.AbCdEfGhIjKlMnOp',
    note: 'Terraform Cloud/Entitlements tokens (…atlasv1.…).',
  },
  {
    id: 'digitalocean-token',
    pattern: /\bdop_v1_[0-9a-f]{64}\b/,
    anchor: 'dop_v1',
    entropy: 0,
    example: [
      'DIGITALO',
      [
        'CEAN_ACC',
        'ESS_TOKEN=dop_v1_0123456789abcdef0123456789ab' + 'cdef0123456789abcdef0123456789abcdef',
      ].join(''),
    ].join(''),
    note: 'DigitalOcean personal access tokens.',
  },
  {
    id: 'fastly-token',
    pattern: /\bfastly[\w-]{0,32}(?:key|token)\W{0,4}["']?[A-Za-z0-9_-]{30,}\b/,
    anchor: 'fastly',
    ci: true,
    entropy: 0,
    example: 'FASTLY_API_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEfGhIj"',
    note: 'Fastly API tokens.',
  },
  {
    id: 'vercel-token',
    pattern: /\bvercel[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9]{24,}\b/,
    anchor: 'vercel',
    ci: true,
    entropy: 0,
    example: 'VERCEL_TOKEN=4xKqRsTuVwXyZ0123456789AbC',
    note: 'Vercel deployment tokens.',
  },
  {
    id: 'netlify-token',
    pattern: /\bnfp_[A-Za-z0-9]{30,}\b/,
    anchor: 'nfp_',
    entropy: 0,
    example: [
      'NETLIFY_',
      ['AUTH_TOK', 'EN=nfp_4xKqRsTuVwXyZ01' + '23456789AbCdEfGhIjKl'].join(''),
    ].join(''),
    note: 'Netlify personal access tokens.',
  },
  {
    id: 'supabase-service-secret',
    pattern: /\bsb_secret_[A-Za-z0-9_-]{40,}\b/,
    anchor: 'sb_secret',
    entropy: 0,
    example: [
      'SUPABASE',
      ['_SERVICE', '_KEY=sb_secret_4xKqRsTuVwXyZ012' + '3456789AbCdEfGhIjKlMnOpQrS'].join(''),
    ].join(''),
    note: 'Supabase service-role secrets (bypasses RLS).',
  },
  {
    id: 'supabase-access-token',
    pattern: /\bsbp_[A-Za-z0-9]{40,}\b/,
    anchor: 'sbp_',
    entropy: 0,
    example: [
      'SUPABASE',
      ['_ACCESS_', 'TOKEN=sbp_4xKqRsTuVwXyZ0123456789A' + 'bCdEfGhIjKlMnOpQrStUvWxYz0123'].join(''),
    ].join(''),
    note: 'Supabase management-API access tokens.',
  },
  {
    id: 'planetscale-token',
    pattern: /\bpscale_tkn_[A-Za-z0-9]{40,}\b/,
    anchor: 'pscale_tkn',
    entropy: 0,
    example: [
      'PLANETSC',
      [
        'ALE_TOKE',
        'N=pscale_tkn_4xKqRsTuVwXyZ0123456789AbCdEfG' + 'hIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGgHhIiJjKk',
      ].join(''),
    ].join(''),
    note: 'PlanetScale service tokens.',
  },
  {
    id: 'render-key',
    pattern: /\brnd_[A-Za-z0-9]{40,}\b/,
    anchor: 'rnd_',
    entropy: 0,
    example: [
      'RENDER_A',
      ['PI_KEY=r', 'nd_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFf'].join(''),
    ].join(''),
    note: 'Render API keys.',
  },
  {
    id: 'railway-token',
    pattern: /\brailway[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9]{60,}\b/,
    anchor: 'railway',
    ci: true,
    entropy: 0,
    example: 'RAILWAY_TOKEN=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
    note: 'Railway API tokens.',
  },

  // --- observability --------------------------------------------------------
  {
    id: 'datadog-key',
    pattern: /\bdatadog[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'datadog',
    ci: true,
    entropy: 0,
    example: 'DATADOG_API_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Datadog API keys.',
  },
  {
    id: 'newrelic-license-key',
    pattern: /\bNRAK-[A-Z0-9]{27}\b/,
    anchor: 'nrak',
    entropy: 0,
    example: [
      'NEW_RELI',
      ['C_LICENS', 'E_KEY=NRAK-QRST0123456' + '789ABCDEF0123456'].join(''),
    ].join(''),
    note: 'New Relic ingest license keys.',
  },
  {
    id: 'launchdarkly-sdk-key',
    pattern: /\bsdk-[a-z0-9]{16,}\b/,
    anchor: 'sdk-',
    ci: true,
    entropy: 0,
    example: 'LD_SDK_KEY=sdk-4xKqRsTuVwXyZ012345678',
    note: 'LaunchDarkly SDK keys. Prose like "sdk-key" stays under the 16-char floor; client-side ids are sdk-… shaped so they may appear — accept the tradeoff, documented.',
  },
  {
    id: 'grafana-token',
    pattern: /\bglsa_[A-Za-z0-9_-]{30,}\b/,
    anchor: 'glsa_',
    entropy: 0,
    example: [
      'GRAFANA_',
      ['TOKEN=gl', 'sa_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYz-123456789'].join(''),
    ].join(''),
    note: 'Grafana service-account tokens.',
  },
  {
    id: 'cloudflare-token',
    pattern: /\bcloudflare[\w-]{0,32}(?:token|key)\W{0,4}["']?[A-Za-z0-9_-]{40,}\b/,
    anchor: 'cloudflare',
    ci: true,
    entropy: 0,
    example: 'CLOUDFLARE_API_TOKEN="4xKqRsTuVwXyZ0123456-789AbCdEfGhIjKlMnOp"',
    note: 'Cloudflare API tokens.',
  },
  {
    id: 'cloudflare-global-key',
    pattern: /\bcloudflare[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{37}\b/,
    anchor: 'cloudflare',
    ci: true,
    entropy: 0,
    example: 'CLOUDFLARE_GLOBAL_KEY="0123456789abcdef0123456789abcdeffffff"',
    note: 'Cloudflare Global API keys (37 hex).',
  },
  {
    id: 'segment-write-key',
    pattern: /\bsegment[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'segment',
    ci: true,
    entropy: 0,
    example: 'SEGMENT_WRITE_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Segment source write keys.',
  },
  {
    id: 'honeybadger-key',
    pattern: /\bhbp_[A-Za-z0-9]{20,}\b/,
    anchor: 'hbp_',
    entropy: 0,
    example: ['HONEYBAD', ['GER_API_', 'KEY=hbp_4xKqRsTuV' + 'wXyZ0123456789'].join('')].join(''),
    note: 'Honeybadger project API keys.',
  },
  {
    id: 'bugsnag-key',
    pattern: /\bbugsnag[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'bugsnag',
    ci: true,
    entropy: 0,
    example: 'BUGSNAG_API_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Bugsnag API keys.',
  },
  {
    id: 'rollbar-token',
    pattern: /\brollbar[\w-]{0,32}(?:token|key)\W{0,4}["']?[A-Za-z0-9]{30,}\b/,
    anchor: 'rollbar',
    ci: true,
    entropy: 0,
    example: 'ROLLBAR_ACCESS_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMn"',
    note: 'Rollbar access tokens.',
  },
  {
    id: 'sumologic-token',
    pattern: /\bsumologic[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9&=+/-]{30,}\b/,
    anchor: 'sumologic',
    ci: true,
    entropy: 0,
    example: 'SUMOLOGIC_ACCESS_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrS"',
    note: 'Sumo Logic access tokens (id+key pairs).',
  },
  {
    id: 'mixpanel-token',
    pattern: /\bmixpanel[\w-]{0,32}(?:token|secret)\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'mixpanel',
    ci: true,
    entropy: 0,
    example: 'MIXPANEL_API_SECRET="0123456789abcdef0123456789abcdef"',
    note: 'Mixpanel project tokens/secrets.',
  },
  {
    id: 'algolia-key',
    pattern: /\balgolia[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'algolia',
    ci: true,
    entropy: 0,
    example: 'ALGOLIA_ADMIN_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Algolia admin API keys.',
  },
  {
    id: 'amplitude-key',
    pattern: /\bamplitude[\w-]{0,32}key\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'amplitude',
    ci: true,
    entropy: 0,
    example: 'AMPLITUDE_API_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Amplitude API keys.',
  },
  {
    id: 'posthog-key',
    pattern: /\bphx_[A-Za-z0-9]{20,}\b/,
    anchor: 'phx_',
    entropy: 0,
    example: [
      'POSTHOG_',
      ['API_KEY=', 'phx_4xKqRsTuVwXyZ01' + '23456789AbCdEfGhIjKl'].join(''),
    ].join(''),
    note: 'PostHog personal API keys.',
  },
  {
    id: 'sentry-token',
    pattern: /\bsntrys_[A-Za-z0-9+/=]{16,}\.[A-Za-z0-9+/=]{16,}\b/,
    anchor: 'sntrys',
    entropy: 0,
    example: [
      'SENTRY_A',
      ['UTH_TOKE', 'N=sntrys_eyJpYXQiOjE3Mzc0ODAwMD' + 'B9.c2VjcmV0LXNlbnRyeS10b2tlbg'].join(''),
    ].join(''),
    note: 'Sentry auth tokens (sntrys_.… two-segment shape).',
  },
  {
    id: 'splunk-token',
    pattern: /\bsplunk[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'splunk',
    ci: true,
    entropy: 0,
    example: 'SPLUNK_API_TOKEN="0123456789abcdef0123456789abcdef"',
    note: 'Splunk HEC/API tokens.',
  },

  // --- dev tools ------------------------------------------------------------
  {
    id: 'sonarqube-token',
    pattern: /\bsqu_[A-Za-z0-9]{36,}\b/,
    anchor: 'squ_',
    entropy: 0,
    example: ['SONAR_TO', ['KEN=squ_', '4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQ'].join('')].join(
      ''
    ),
    note: 'SonarQube/SonarCloud tokens.',
  },
  {
    id: 'sonatype-token',
    pattern: /\bsonatype[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9._-]{30,}\b/,
    anchor: 'sonatype',
    ci: true,
    entropy: 0,
    example: 'SONATYPE_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUv"',
    note: 'Sonatype (Central Publisher) tokens.',
  },
  {
    id: 'snyk-token',
    pattern:
      /\bsnyk[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{32}-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'snyk',
    ci: true,
    entropy: 0,
    example: 'SNYK_TOKEN=0123456789abcdef0123456789abcdef-01234567-abcd-ef01-2345-6789abcdef01',
    note: 'Snyk API tokens.',
  },
  {
    id: 'codecov-token',
    pattern: /\bcodecov[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'codecov',
    ci: true,
    entropy: 0,
    example: 'CODECOV_TOKEN="0123456789abcdef0123456789abcdef"',
    note: 'Codecov upload tokens.',
  },
  {
    id: 'buildkite-token',
    pattern: /\bbuildkite[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'buildkite',
    ci: true,
    entropy: 0,
    example: 'BUILDKITE_AGENT_TOKEN="0123456789abcdef0123456789abcdef"',
    note: 'Buildkite agent/API tokens.',
  },
  {
    id: 'jenkins-token',
    pattern: /\bjenkins[\w-]{0,32}(?:api[_-]?)?token\W{0,4}["']?[0-9a-f]{32}\b/,
    anchor: 'jenkins',
    ci: true,
    entropy: 0,
    example: 'jenkins_api_token = "0123456789abcdef0123456789abcdef"',
    note: 'Jenkins API tokens.',
  },
  {
    id: 'travis-token',
    pattern: /\btravis[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9]{22}\b/,
    anchor: 'travis',
    ci: true,
    entropy: 0,
    example: 'TRAVIS_API_TOKEN=4xKqRsTuVwXyZ012345678',
    note: 'Travis CI API tokens.',
  },
  {
    id: 'circleci-token',
    pattern: /\bcircleci[\w-]{0,32}token\W{0,4}["']?[0-9a-f]{64}\b/,
    anchor: 'circleci',
    ci: true,
    entropy: 0,
    example: 'CIRCLECI_CLI_TOKEN=0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef',
    note: 'CircleCI personal/CLI tokens.',
  },

  // --- maps, docs, productivity ----------------------------------------------
  {
    id: 'mapbox-secret-token',
    pattern: /\bsk\.ey[A-Za-z0-9_-]{5,}\.[A-Za-z0-9_-]{20,}\b/,
    anchor: 'sk.ey',
    entropy: 0,
    example: [
      'MAPBOX_T',
      ['OKEN=sk.', 'eyJ1IjoiIn0.4xKqRsTuVwXyZ0123456789AbCdEfGhIjK'].join(''),
    ].join(''),
    note: 'Mapbox secret tokens (sk.eyJ… — JWT-shaped, sk-prefixed).',
  },
  {
    id: 'postman-key',
    pattern: /\bPMAK-[A-Za-z0-9]{20,80}\b/,
    anchor: 'pmak',
    entropy: 0,
    example: [
      'POSTMAN_',
      [
        'API_KEY=',
        'PMAK-4xKqRsTuVwXyZ0123456789AbCdEf' + 'GhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGg',
      ].join(''),
    ].join(''),
    note: 'Postman API keys.',
  },
  {
    id: 'airtable-token',
    pattern: /\bairtable[\w-]{0,32}token\W{0,4}["']?pat[A-Za-z0-9.]{60,}\b/,
    anchor: 'airtable',
    ci: true,
    entropy: 0,
    example:
      'AIRTABLE_TOKEN=pat4xKqRsTuVwXyZ.0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef0123456',
    note: 'Airtable personal access tokens.',
  },
  {
    id: 'notion-secret',
    pattern: /\bsecret_[A-Za-z0-9]{40,}\b/,
    anchor: 'secret_',
    entropy: 0,
    example: [
      'NOTION_A',
      ['PI_KEY=s', 'ecret_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrS'].join(''),
    ].join(''),
    note: 'Notion integration secrets. The `secret_` prefix (not the word secret) is the anchor, so assignment prose never fires.',
  },
  {
    id: 'notion-internal-token',
    pattern: /\bntn_[A-Za-z0-9]{20,}\b/,
    anchor: 'ntn_',
    entropy: 0,
    example: ['NOTION_N', ['EXT_TOKE', 'N=ntn_4xKqRsTuV' + 'wXyZ0123456789'].join('')].join(''),
    note: 'Notion internal integration tokens.',
  },
  {
    id: 'figma-token',
    pattern: /\bfigd_[A-Za-z0-9_-]{30,}\b/,
    anchor: 'figd_',
    entropy: 0,
    example: ['FIGMA_TO', ['KEN=figd', '_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp'].join('')].join(
      ''
    ),
    note: 'Figma personal access tokens.',
  },
  {
    id: 'atlassian-token',
    pattern: /\bATATT[A-Za-z0-9_-]{60,}\b/,
    anchor: 'atatt',
    entropy: 0,
    example: [
      'ATLASSIA',
      [
        'N_API_TO',
        'KEN=ATATT3xFfGF04xKqRsTuVwXyZ0123456789AbCdE' +
          'fGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGgHhIiJj',
      ].join(''),
    ].join(''),
    note: 'Atlassian (Jira/Confluence) API tokens.',
  },
  {
    id: 'hubspot-token-na1',
    pattern: /\bpat-na1-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'pat-na1-',
    entropy: 0,
    example: 'HUBSPOT_TOKEN=pat-na1-0123-abcd-ef01-234567890abc',
    note: 'HubSpot private-app tokens (NA data center).',
  },
  {
    id: 'hubspot-token-eu1',
    pattern: /\bpat-eu1-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/,
    anchor: 'pat-eu1-',
    entropy: 0,
    example: 'HUBSPOT_TOKEN=pat-eu1-0123-abcd-ef01-234567890abc',
    note: 'HubSpot private-app tokens (EU data center).',
  },
  {
    id: 'intercom-token',
    pattern: /\bintercom[\w-]{0,32}(?:token|key)\W{0,4}["']?[A-Za-z0-9_-]{20,}\b/,
    anchor: 'intercom',
    ci: true,
    entropy: 0,
    example: 'INTERCOM_ACCESS_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEf"',
    note: 'Intercom access tokens.',
  },
  {
    id: 'zendesk-token',
    pattern: /\bzendesk[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9]{30,}\b/,
    anchor: 'zendesk',
    ci: true,
    entropy: 0,
    example: 'ZENDESK_API_TOKEN="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQr"',
    note: 'Zendesk API tokens.',
  },
  {
    id: 'salesforce-credential',
    pattern: /\bsalesforce[\w-]{0,32}(?:token|secret|key)\W{0,4}["']?[A-Za-z0-9._-]{30,}\b/,
    anchor: 'salesforce',
    ci: true,
    entropy: 0,
    example: 'SALESFORCE_CLIENT_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOp"',
    note: 'Salesforce connected-app credentials.',
  },
  {
    id: 'asana-token',
    pattern: /\basana[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9/:]{30,}\b/,
    anchor: 'asana',
    ci: true,
    entropy: 0,
    example: 'ASANA_TOKEN=1/1200000000000000:4xKqRsTuVwXyZ0123456789AbCdEfGh',
    note: 'Asana personal access tokens.',
  },
  {
    id: 'trello-key',
    pattern: /\btrello[\w-]{0,32}(?:token|key)\W{0,4}["']?[A-Za-z0-9]{32}\b/,
    anchor: 'trello',
    ci: true,
    entropy: 0,
    example: 'TRELLO_API_KEY="0123456789abcdef0123456789abcdef"',
    note: 'Trello developer keys (token pairs ship together).',
  },
  {
    id: 'zoom-credential',
    pattern: /\bzoom[\w-]{0,32}(?:token|secret|key)\W{0,4}["']?[A-Za-z0-9_-]{30,}\b/,
    anchor: 'zoom',
    ci: true,
    entropy: 0,
    example: 'ZOOM_JWT_SECRET="4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrS"',
    note: 'Zoom Server-to-Server OAuth credentials.',
  },
  {
    id: 'webex-token',
    pattern: /\bwebex[\w-]{0,32}token\W{0,4}["']?[A-Za-z0-9_-]{60,}\b/,
    anchor: 'webex',
    ci: true,
    entropy: 0,
    example:
      'WEBEX_BOT_TOKEN=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrStUvWxYzAaBbCcDdEeFfGgHhIiJjKk',
    note: 'Webex bot tokens.',
  },
  {
    id: 'bitbucket-credential',
    pattern: /\bbitbucket[\w-]{0,32}(?:token|secret|password)\W{0,4}["']?[A-Za-z0-9_-]{16,}\b/,
    anchor: 'bitbucket',
    ci: true,
    entropy: 0,
    example: 'BITBUCKET_APP_PASSWORD="4xKqRsTuVwXyZ0123456789"',
    note: 'Bitbucket app passwords/tokens.',
  },
  {
    id: 'linear-api-key',
    pattern: /\blin_api_[A-Za-z0-9_]{30,}\b/,
    anchor: 'lin_api',
    entropy: 0,
    example: [
      'LINEAR_A',
      ['PI_KEY=l', 'in_api_4xKqRsTuVwXyZ0123456789AbCdEfGhIjKlMnOpQrS'].join(''),
    ].join(''),
    note: 'Linear API keys.',
  },

  // --- URLs carrying credentials ---------------------------------------------
  {
    id: 'jdbc-url-credentials',
    pattern: /\bjdbc:[a-z0-9]{2,20}:\/\/([^\s:@/]{0,64}):([^\s@]{4,128})@/,
    anchor: 'jdbc:',
    ci: true,
    entropy: 0,
    group: 2,
    reject: isDefaultCredentialPair,
    example: 'jdbc:postgresql://svc_user:Str0ngPassw0rd!@db.internal:5432/prod',
    note: 'JDBC URLs embed the password before `@`; the same default-pair carve-out applies.',
  },
  {
    id: 'db-url-credentials',
    pattern: /\b[a-z][a-z0-9+.-]{1,20}:\/\/([^\s:@/]{0,64}):([^\s@]{4,128})@[^\s"'<>]+/,
    anchor: '://',
    ci: true,
    entropy: 0,
    group: 2,
    reject: isDefaultCredentialPair,
    example: 'DATABASE_URL=postgres://admin:Pr0d-S3cret-Value@db.internal:5432/app',
    note: 'Any scheme://user:pass@host URL (postgres, mysql, mongodb+srv, redis, amqp, ssh, …). Well-known default pairs (guest:guest, postgres:postgres, root:…) are rejected as documented false positives; the password is the redacted part.',
  },
  {
    id: 'firebase-db-auth',
    pattern: /[A-Za-z0-9_-]+\.firebaseio\.com\/[^\s?]+\?auth=[A-Za-z0-9._-]{20,}/,
    anchor: 'firebaseio',
    entropy: 0,
    example:
      'https://vexel-prod-4f2b8.firebaseio.com/path/data.json?auth=4xKqRsTuVwXyZ0123456789AbCdEfGhIjKl',
    note: 'Firebase Realtime Database URLs with an auth token in the query string.',
  },
  {
    id: 's3-presigned-signature',
    pattern: /[?&]Signature=[A-Za-z0-9%]{20,}/,
    anchor: 'signature=',
    entropy: 0,
    example: [
      'https://',
      [
        'bucket.s',
        '3.amazonaws.com/backup.zip?AWSAccessKeyId=AKIAQZXD4P' +
          'LNK7ZJBOC2&Signature=AbCdEfGhIjKlMnOpQrStUvWxYz%3D&Expires=1700000000',
      ].join(''),
    ].join(''),
    note: 'AWS presigned-URL signatures (SigV2 shape). The SigV4 URL carries the key id separately (aws-access-key-id covers it).',
  },

  // --- generic assignment rules (entropy-gated, run last) ---------------------
  {
    id: 'generic-password',
    pattern: /(?:\b|[_-])pass(?:word|wd)?\b\s*["']?\s*[:=]\s*["']?([^\s"']{12,})/,
    anchor: 'pass',
    ci: true,
    entropy: 3.2,
    minLength: 12,
    reject: isGenericNonSecret,
    example: 'password = "Xk9!mQ2$vL8#pW4z"',
    note: 'Entropy-gated (≥ 3.2 bits/char, ≥ 12 chars): `password = "development"` stays quiet, mixed-class literals fire. `password_hash`/`PASSWORD_POLICY` never match (no assignment operator directly after the word).',
  },
  {
    id: 'generic-api-key',
    pattern: /(?:\b|[_-])api[_-]?key\b\s*["']?\s*[:=]\s*["']?([^\s"']{16,})/,
    anchor: 'api',
    ci: true,
    entropy: 3.4,
    minLength: 16,
    reject: isGenericNonSecret,
    example: 'api_key = "c2VjcmV0LXRva2VuLXZhbHVlLXdpdGgtbWVhbmluZzEyMw=="',
    note: 'Entropy-gated generic api_key assignments; catches providers without a dedicated rule. `process.env.OPENAI_API_KEY;` has no value and never fires.',
  },
  {
    id: 'generic-client-secret',
    pattern: /(?:\b|[_-])client[_-]?secret\b\s*["']?\s*[:=]\s*["']?([^\s"']{12,})/,
    anchor: 'secret',
    ci: true,
    entropy: 3.2,
    minLength: 12,
    reject: isGenericNonSecret,
    example: 'client_secret = "qRs7!Uv0&Wx3$Yz6#Ab9%Cd2"',
    note: 'OAuth client secrets. Comments like "move client_secret into the keychain" have no value and never fire.',
  },
  {
    id: 'generic-secret',
    pattern: /(?:\b|[_-])secrets?\b\s*["']?\s*[:=]\s*["']?([^\s"']{12,})/,
    anchor: 'secret',
    ci: true,
    entropy: 3.4,
    minLength: 12,
    reject: isGenericNonSecret,
    example: 'shared_secret: "Zk3$mQ9!vL2#pW7xRt5&Uy0@"',
    note: 'Entropy-gated generic secret assignments (also `_secret:`/`SECRET=` shapes). Type declarations (`secretKey: string`) do not fire: the word boundary fails inside identifiers.',
  },
  {
    id: 'generic-token',
    pattern:
      /(?:\b|[_-])(?:auth|access|session|api|oauth|refresh|user|device|id|vault)?[_-]?tokens?\b\s*["']?\s*[:=]\s*["']?([^\s"']{16,})/,
    anchor: 'token',
    ci: true,
    entropy: 3.4,
    minLength: 16,
    reject: isGenericNonSecret,
    example: 'access_token="Rt5&Uy0@Zk3$mQ9!vL2#pW7x"',
    note: 'Entropy-gated generic token assignments. `RATE_LIMIT_TOKENS = 4096` fails the length gate; already-redacted values (`<REDACTED:…>`) are rejected so rescans stay idempotent.',
  },
]
// Stryker restore all

/**
 * The M18 ruleset — 140+ rules, structural and provider rules first so the
 * dedicated id owns its span before the generic entropy-gated rules run.
 */
export const SECRET_RULES: readonly SecretRule[] = [...RULES_PART1, ...RULES_PART2]

// ---------------------------------------------------------------------------
// Compiled rules + the scanner. One regex object per rule (built once), the
// anchor pre-filter decides per line whether the regex runs at all, and
// span-level dedupe keeps overlapping rules from double-reporting.
// ---------------------------------------------------------------------------

interface CompiledRule {
  readonly rule: SecretRule
  readonly re: RegExp
}

const COMPILED_RULES: readonly CompiledRule[] = SECRET_RULES.map((rule) => ({
  rule,
  re: new RegExp(rule.pattern.source, (rule.ci ? 'i' : '') + 'g'),
}))

function escapeRegExpLiteral(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')
}

/**
 * One case-insensitive alternation regex per line finds every anchor
 * present — the scan then runs only the rules whose anchor matched.
 * Longest-first ordering makes overlapping anchors (`secret_` vs `secret`)
 * deterministic, and each match also marks its shorter anchor substrings
 * present so no rule is ever skipped that a per-rule `includes` filter
 * would have run. Presence lives in a preallocated Uint8Array (no per-line
 * allocations) — this is what keeps the scan under the 5 ms / 100 kB budget.
 */
const UNIQUE_ANCHORS: readonly string[] = [
  ...new Set(SECRET_RULES.map((rule) => rule.anchor).filter((a) => a !== '')),
].sort((a, b) => b.length - a.length)

const ANCHOR_INDEX = new Map<string, number>(UNIQUE_ANCHORS.map((a, i) => [a, i]))
const ANCHOR_BITS = new Uint8Array(UNIQUE_ANCHORS.length)
/** Indices of anchors that are strict substrings of ANCHOR_LIST[i]. */
const ANCHOR_SUBS: readonly number[][] = UNIQUE_ANCHORS.map((a, i) => {
  const subs: number[] = []
  for (let j = 0; j < UNIQUE_ANCHORS.length; j++) {
    if (j !== i && UNIQUE_ANCHORS[j].length < a.length && a.includes(UNIQUE_ANCHORS[j])) {
      subs.push(j)
    }
  }
  return subs
})

const ANCHOR_FINDER = new RegExp(UNIQUE_ANCHORS.map(escapeRegExpLiteral).join('|'), 'gi')

/** Per-rule anchor slot (-1 for unanchored rules). */
const ANCHOR_SLOT: readonly number[] = SECRET_RULES.map((rule) =>
  rule.anchor === '' ? -1 : (ANCHOR_INDEX.get(rule.anchor) ?? -1)
)

/** Mark every anchor present on the raw line (case-insensitive). */
function collectAnchorPresence(line: string): void {
  ANCHOR_BITS.fill(0)
  ANCHOR_FINDER.lastIndex = 0
  let am: RegExpExecArray | null
  while ((am = ANCHOR_FINDER.exec(line)) !== null) {
    const slot = ANCHOR_INDEX.get(am[0].toLowerCase())
    if (slot !== undefined) ANCHOR_BITS[slot] = 1
    if (am.index === ANCHOR_FINDER.lastIndex) ANCHOR_FINDER.lastIndex += 1
  }
  for (let i = 0; i < ANCHOR_BITS.length; i++) {
    if (ANCHOR_BITS[i] === 1) {
      for (const sub of ANCHOR_SUBS[i]) ANCHOR_BITS[sub] = 1
    }
  }
}

interface SecretSpan {
  start: number
  end: number
  ruleId: string
  line: number
  col: number
  /** The raw matched secret — module-internal, never exported via findings. */
  secret: string
}

/** Compiled glob cache for allowlist path scopes (bounded by usage). */
const GLOB_CACHE = new Map<string, ReturnType<typeof compileGitignore>>()

function globMatches(pathGlob: string, relPath: string): boolean {
  if (pathGlob === '*' || pathGlob === '') return true
  let matcher = GLOB_CACHE.get(pathGlob)
  if (!matcher) {
    matcher = compileGitignore([pathGlob])
    GLOB_CACHE.set(pathGlob, matcher)
  }
  return matcher.matches(relPath.replace(/^\.\//, ''))
}

/**
 * M18: "per-workspace allowlist with justification and expiry". An entry
 * allows when the path glob covers `relPath`, the rule id is exempted
 * (absent `rules` = every rule) and the entry has not expired
 * (`expiresAt: 0` = never expires).
 */
export function allowlistAllows(
  entries: readonly SecretAllowEntry[] | undefined,
  relPath: string,
  ruleId: string,
  now: number
): boolean {
  if (!entries || entries.length === 0) return false
  const path = relPath.replace(/^\.\//, '')
  for (const entry of entries) {
    if (entry.expiresAt !== 0 && entry.expiresAt <= now) continue
    if (!globMatches(entry.pathGlob, path)) continue
    if (entry.rules && !entry.rules.includes(ruleId)) continue
    return true
  }
  return false
}

/**
 * Collect every secret span in `content`. This is the streaming core:
 * lines are scanned in order, anchors gate the regex work, entropy/length
 * gates filter generic candidates, structured rejects carve out documented
 * false positives, and the allowlist removes exempted spans. Spans are
 * deduped by position — the first (most specific) rule in the table wins.
 */
function collectSpans(content: string, opts?: ScanOptions): SecretSpan[] {
  const now = opts?.now ?? Date.now()
  const allowlist = opts?.allowlist
  const relPath = opts?.relPath ?? ''
  const spans: SecretSpan[] = []
  const seen = new Set<string>()
  const lines = content.split('\n')
  let lineStart = 0
  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]
    if (line.length > 0) {
      // Anchor pass: one case-insensitive alternation regex over the raw
      // line (no toLowerCase copy), presence in a reused Uint8Array.
      collectAnchorPresence(line)
      // Iterate the table IN ORDER so the most specific rule owns its span
      // (dedupe keeps the first reporter; providers must beat generics).
      for (let r = 0; r < COMPILED_RULES.length; r++) {
        const slot = ANCHOR_SLOT[r]
        if (slot >= 0 && ANCHOR_BITS[slot] === 0) continue
        const { rule, re } = COMPILED_RULES[r]
        re.lastIndex = 0
        let m: RegExpExecArray | null
        while ((m = re.exec(line)) !== null) {
          if (m.index === re.lastIndex) re.lastIndex += 1
          const candidate = pickCandidate(rule, m)
          if (candidate === null || candidate.length === 0) continue
          if (rule.reject && rule.reject(m)) continue
          if (rule.entropy > 0 && shannonEntropy(candidate) < rule.entropy) continue
          if (rule.minLength !== undefined && candidate.length < rule.minLength) continue
          const offset = m[0].indexOf(candidate)
          const start =
            offset >= 0 && (rule.group ?? 1) > 0
              ? lineStart + m.index + offset
              : lineStart + m.index
          const end = start + candidate.length
          const key = start + ':' + end
          if (seen.has(key)) continue
          if (allowlistAllows(allowlist, relPath, rule.id, now)) continue
          seen.add(key)
          spans.push({
            start,
            end,
            ruleId: rule.id,
            line: i + 1,
            col: start - lineStart + 1,
            secret: candidate,
          })
        }
      }
    }
    lineStart += line.length + 1
  }
  return spans
}

/**
 * The secret candidate: capture group `group` (default 1) when it
 * participated, otherwise the whole match (group 0 rules and patterns
 * without groups).
 */
function pickCandidate(rule: SecretRule, m: RegExpExecArray): string | null {
  const group = rule.group ?? 1
  if (group === 0) return m[0]
  const value = m[group]
  return typeof value === 'string' && value.length > 0 ? value : m[0]
}

function toFindings(spans: readonly SecretSpan[]): SecretFinding[] {
  return spans.map((span) => ({
    ruleId: span.ruleId,
    line: span.line,
    col: span.col,
    preview: maskSecret(span.secret),
    length: span.end - span.start,
  }))
}

/**
 * Scan content for secrets (M18: "returns findings with line/col and a
 * redaction preview"). Findings are masked — the raw match never leaves
 * this module through a finding.
 */
export function scanSecrets(content: string, opts?: ScanOptions): ScanResult {
  return { findings: toFindings(collectSpans(content, opts)) }
}

/**
 * Replace every finding with `<REDACTED:rule-id>` (M18's one-click redact
 * shape). Spans are applied right-to-left so offsets stay valid; the rest
 * of the document is byte-identical. Rescanning a redacted document finds
 * nothing (idempotent).
 */
export function redactSecrets(content: string, opts?: ScanOptions): RedactResult {
  const spans = collectSpans(content, opts)
  if (spans.length === 0) return { content, count: 0 }
  let out = content
  for (let i = spans.length - 1; i >= 0; i--) {
    const span = spans[i]
    out = out.slice(0, span.start) + '<REDACTED:' + span.ruleId + '>' + out.slice(span.end)
  }
  return { content: out, count: spans.length }
}

/**
 * The single decision every outbound path calls (M18: "Modes: off / warn
 * (default) / redact / block"). In `block` mode the returned content is
 * EMPTY — the structural form of "no secret reaches the page when mode is
 * block".
 */
export function applySecretPolicy(
  content: string,
  mode: SecretMode,
  opts?: ScanOptions
): SecretPolicyOutcome {
  if (mode === 'off') return { action: 'pass', content, findings: [] }
  const spans = collectSpans(content, opts)
  const findings = toFindings(spans)
  if (spans.length === 0) return { action: 'pass', content, findings: [] }
  if (mode === 'warn') return { action: 'warn', content, findings }
  if (mode === 'block') return { action: 'blocked', content: '', findings }
  const redacted = redactSecrets(content, opts)
  return { action: 'redacted', content: redacted.content, findings, redactedCount: redacted.count }
}
