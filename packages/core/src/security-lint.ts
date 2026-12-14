/**
 * core/security-lint — the M120 security lint engine for AI code.
 *
 * M120 (milestones/M120.md): "Run bundled lightweight security rules on
 * code answers and show findings with explanations and fix hints."
 *
 * Acceptance criteria encoded here (milestones/M120.md, quoted verbatim):
 * - "Detects ≥ 85% of seeded vulnerable samples with ≤ 15% false
 *   positives." — the bundled eval corpus (SECURITY_LINT_EVAL_CORPUS)
 *   is the seeded sample set and runSecurityLintEval answers the honest
 *   rates against the plan gate (SECURITY_LINT_EVAL_TARGETS).
 * - "Runs < 300 ms per block." — the scan is ONE bounded pass of line
 *   matchers over the block: per line, per applicable rule, one regex
 *   test (+ one exemption test on a hit). No parsing, no flow analysis,
 *   no backtracking-heavy shapes; the p95 on a 2000-line block is pinned
 *   far below the budget in packages/core/bench/security-lint.bench.ts.
 * - "Suppressions persisted." — the pure half lives here: a stable
 *   per-block content key (securityLintBlockKey) plus per-rule
 *   suppression filtering inside the report (suppressedRules names what
 *   was removed); the persistence seam is the extension's
 *   `vexel:security-lint:v1` store, keyed by exactly this block key.
 *
 * Scope tasks served: rule set for common CWE classes across main
 * languages in a simple pattern DSL (SECURITY_LINT_RULES — one line
 * matcher + an optional structural exemption per rule; no `g`/`y` flags
 * so a rule can never carry state between lines), executes locally in
 * the companion or Worker; no cloud (pure logic only — no `node:`
 * imports, no DOM, no fetch; the identical module runs in the page, a
 * Worker, or the companion), findings with severity and fix text (every
 * finding carries severity, the CWE number, the rule's `why` and the
 * rule's `fix` hint), quality eval with known-vulnerable samples, and
 * the Apply-gate warn hook consumes the same report (warn, never block
 * — the write path stays the user's decision).
 *
 * The DSL is deliberately small: a rule is
 * `{ id, cwe, languages, severity, title, why, fix, patterns, exempt? }`
 * — `patterns` are line matchers, `exempt` is a structural safe-shape
 * matcher that vetoes a hit on the same line (parameterized queries,
 * env-sourced secrets, CSPRNG). Honest by construction: the engine
 * never claims flow sensitivity it does not have; the finding text says
 * what the line shape is, and the fix hint names the safe alternative.
 *
 * Pure logic only: no `node:` imports, no DOM.
 */

/** The lint languages (the M118 first-wave vocabulary — same fence
 * tokens and file extensions, one detector per concern). */
export const SECURITY_LINT_LANGUAGES = ['ts', 'js', 'python', 'rust', 'go'] as const

export type SecurityLintLanguage = (typeof SECURITY_LINT_LANGUAGES)[number]

/** The finding severity vocabulary (data — the footer and the apply
 * gate render it verbatim). */
export type SecurityLintSeverity = 'high' | 'medium' | 'low'

/** The plan-pinned caps, not tunables. */
export const SECURITY_LINT_LIMITS = {
  /** The largest block one lint accepts (~50k lines). */
  maxCodeBytes: 200_000,
  /** The findings list cap per report (bounded, honest truncation). */
  maxFindings: 40,
  /** The per-finding snippet cap (code lines can be very long). */
  maxSnippetChars: 160,
} as const

export interface SecurityLintRule {
  /** Stable rule id (`sec-lint/<scope>-<name>`). */
  id: string
  /** The CWE class the rule targets (the plan names CWE classes). */
  cwe: number
  /** Applicable languages, or `['any']` for the universal rules. */
  languages: readonly (SecurityLintLanguage | 'any')[]
  severity: SecurityLintSeverity
  /** Short label (data, rendered verbatim like toolchain output). */
  title: string
  /** Why the shape is dangerous (the plan's "explanations"). */
  why: string
  /** The safe alternative (the plan's "fix hints"). */
  fix: string
  /** The pattern DSL: any matching line is a candidate finding. */
  patterns: RegExp[]
  /** Structural safe-shape veto evaluated on the same line. */
  exempt?: RegExp
}

/**
 * The bundled rule set — common CWE classes across the main answer
 * languages (CWE-78 shell assembly, CWE-79 HTML injection, CWE-89 SQL
 * concatenation, CWE-95 dynamic evaluation, CWE-295 TLS verification
 * disabled, CWE-327 broken hash, CWE-338 PRNG tokens, CWE-502 unsafe
 * deserialization, CWE-798 hardcoded secrets). Line-shaped by design:
 * every rule states exactly what it can and cannot see.
 */
export const SECURITY_LINT_RULES: readonly SecurityLintRule[] = [
  {
    id: 'sec-lint/any-hardcoded-secret',
    cwe: 798,
    languages: ['any'],
    severity: 'high',
    title: 'Hardcoded credential',
    why: 'A literal that looks like a password, API key or token is embedded in the code. Answers pasted into files are the most common leak path for credentials.',
    fix: 'Read the value from the environment or a secret store (process.env, os.environ, getenv) instead of embedding it.',
    patterns: [
      /(?:password|passwd|secret|api[_-]?key|access[_-]?token|auth[_-]?token)\s*[:=]\s*["'][^"']{8,}["']/i,
    ],
    exempt:
      /(?:process\.env|os\.environ|os\.getenv|getenv\s*\(|import\.meta\.env|Deno\.env|\{\{|\$\{ENV|<[^>]*>)/,
  },
  {
    id: 'sec-lint/any-weak-hash',
    cwe: 327,
    languages: ['any'],
    severity: 'medium',
    title: 'Broken hash primitive',
    why: 'MD5 and SHA-1 are broken for security purposes (collision attacks are practical). Using them for digests, signatures or token derivation is exploitable.',
    fix: 'Use SHA-256 or better (sha256, SHA-256, sha2, bcrypt/argon2 for passwords) — HMAC-SHA-256 when keying is needed.',
    patterns: [
      /\bmd5\b/i,
      /\bsha1\b/i,
      /hashlib\.(?:md5|sha1)\s*\(/,
      /Md5::new|Sha1::new/,
      /md5\.New\s*\(\s*\)|sha1\.New\s*\(\s*\)/,
    ],
    exempt:
      /(?:sha-?1\b.*(?:git|hmac|legacy|compat)|sha256|sha512|sha3|scrypt|bcrypt|argon2|blake)/i,
  },
  {
    id: 'sec-lint/any-prng-token',
    cwe: 338,
    languages: ['any'],
    severity: 'high',
    title: 'PRNG used for a security token',
    why: 'Math.random(), random.random() and math/rand are predictable PRNGs. Tokens, nonces, IDs or passwords derived from them are guessable by an attacker.',
    fix: 'Use a CSPRNG: crypto.randomUUID()/getRandomValues(), the secrets module, or crypto/rand.',
    patterns: [
      /Math\.random\s*\(\s*\)/,
      /\brandom\.random\s*\(\s*\)/,
      /\bmath\/rand\b/,
      /\brand\.Intn?\s*\(/,
    ],
    exempt: /(?:crypto|getRandomValues|uuid|secrets|crypto\/rand|faker|fixture|golden)/i,
  },
  {
    id: 'sec-lint/ts-eval',
    cwe: 95,
    languages: ['ts', 'js'],
    severity: 'high',
    title: 'Dynamic code evaluation',
    why: 'eval() executes arbitrary strings as code. In an AI answer the string is attacker-influenced input until proven otherwise; one crafted line is remote code execution.',
    fix: 'Replace eval with explicit parsing (JSON.parse, a parser library) or a lookup table; there is no safe eval for untrusted input.',
    patterns: [/\beval\s*\(/],
  },
  {
    id: 'sec-lint/ts-innerhtml',
    cwe: 79,
    languages: ['ts', 'js'],
    severity: 'high',
    title: 'HTML injection sink',
    why: 'innerHTML / insertAdjacentHTML / dangerouslySetInnerHTML parse the assigned string as HTML. Answer-supplied text landing here becomes stored cross-site scripting.',
    fix: 'Set textContent, or sanitize with a dedicated sanitizer before any HTML sink; never pass untrusted strings to these APIs.',
    patterns: [/innerHTML\s*=[^=]/, /insertAdjacentHTML\s*\(/, /dangerouslySetInnerHTML/],
    exempt: /(?:sanitize|sanitise|scrub|DOMPurify|xss)/i,
  },
  {
    id: 'sec-lint/ts-exec-string',
    cwe: 78,
    languages: ['ts', 'js'],
    severity: 'high',
    title: 'Shell command built from a string',
    why: 'child_process exec/execSync run their input through a shell. A string built by concatenation or interpolation hands command injection to whoever controls the pieces.',
    fix: 'Use execFile/spawn with an argv array (no shell); keep user input out of the command string entirely.',
    patterns: [
      /\bexec(?:Sync)?\s*\(\s*[`'"][^`'"]*(?:\$\{|["']\s*\+)/,
      /\bchild_process\b.*\bexec(?:Sync)?\s*\(/,
    ],
    exempt: /(?:execFile|spawn\s*\(|argv)/,
  },
  {
    id: 'sec-lint/ts-sql-concat',
    cwe: 89,
    languages: ['ts', 'js'],
    severity: 'high',
    title: 'SQL built by string concatenation',
    why: 'A SQL statement assembled with + or ${} from runtime values is classic SQL injection: the value becomes syntax, not data.',
    fix: 'Use parameterized queries (placeholders ?, $1, :name) or an ORM/query builder — never concatenate values into the statement.',
    patterns: [
      /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*["'`]\s*\+/i,
      /["'`]\s*\+\s*\w+\s*\+[^;\n]*(?:SELECT|INSERT|UPDATE|DELETE|FROM|WHERE)\b/i,
      /[`'"](?:SELECT|INSERT|UPDATE|DELETE)\b[^`'"]*\$\{/i,
    ],
    exempt: /(?:\?|\$\d+|:name|@name|\$\(values|prepare)/,
  },
  {
    id: 'sec-lint/py-pickle-load',
    cwe: 502,
    languages: ['python'],
    severity: 'high',
    title: 'Unsafe deserialization',
    why: 'pickle.loads (and yaml.load without a safe Loader) can execute constructors embedded in the data. Deserializing anything not fully trusted is arbitrary code execution.',
    fix: 'Use json.loads for data exchange; for YAML use yaml.safe_load; never unpickle data from the network or other users.',
    patterns: [/\bpickle\.loads?\s*\(/, /\bcPickle\.loads?\s*\(/, /\byaml\.load\s*\(/],
    exempt: /(?:yaml\.load\s*\([^)]*(?:Loader|loader)\s*=)/,
  },
  {
    id: 'sec-lint/py-shell-true',
    cwe: 78,
    languages: ['python'],
    severity: 'high',
    title: 'Shell execution with interpolated input',
    why: 'os.system and subprocess with shell=True run their string through /bin/sh. Concatenated or f-string-built commands let one crafted word change the whole command line.',
    fix: 'Call subprocess.run/call/Popen with an argument LIST and shell=False (the default); shlex.quote is a last resort, not a fix.',
    patterns: [
      /\bos\.system\s*\(/,
      /\b(?:subprocess\.)?(?:run|call|check_call|check_output|Popen)\s*\([^)]*shell\s*=\s*True/,
      /\bos\.popen\s*\(/,
    ],
    exempt: /(?:shell\s*=\s*False|shlex\.quote)/,
  },
  {
    id: 'sec-lint/py-verify-false',
    cwe: 295,
    languages: ['python'],
    severity: 'high',
    title: 'TLS certificate verification disabled',
    why: 'verify=False turns every TLS connection on this request into plaintext against an active attacker (MITM can read and rewrite everything).',
    fix: 'Keep certificate verification on (the default); fix the CA/trust configuration instead of disabling the check.',
    patterns: [/verify\s*=\s*False\b/],
  },
  {
    id: 'sec-lint/py-eval-exec',
    cwe: 95,
    languages: ['python'],
    severity: 'high',
    title: 'Dynamic code evaluation',
    why: 'eval()/exec() run arbitrary Python from a string. In an AI answer the string is attacker-influenced until proven otherwise.',
    fix: 'Parse the data explicitly (json.loads, ast.literal_eval for literals) or use a mapping table; do not evaluate strings.',
    patterns: [/\b(?:eval|exec)\s*\(/],
    exempt: /model\.eval\s*\(/,
  },
  {
    id: 'sec-lint/py-sql-fstring',
    cwe: 89,
    languages: ['python'],
    severity: 'high',
    title: 'SQL built from an f-string',
    why: 'An f-string (or % / .format) inside a SQL statement splices runtime values in as SQL syntax — SQL injection by construction.',
    fix: 'Pass values as parameters (cursor.execute(sql, params) with ? or %s placeholders); keep values out of the statement string.',
    patterns: [
      /f["'](?:SELECT|INSERT|UPDATE|DELETE)\b/i,
      /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]*["']\s*\.format\s*\(/i,
      /(?:SELECT|INSERT|UPDATE|DELETE)\b[^;\n]{0,120}%s[^;\n]{0,60}["']\s*%/i,
    ],
    exempt: /(?:execute\s*\(\s*(?:sql|query|stmt)\s*,|%s\s*,\s*\(|\?\s*,)/,
  },
  {
    id: 'sec-lint/rust-shell-command',
    cwe: 78,
    languages: ['rust'],
    severity: 'high',
    title: 'Shell command with assembled arguments',
    why: 'Command::new("sh"/"bash") with -c executes a shell string; argument rows built from runtime strings pass injection straight through.',
    fix: 'Spawn the target binary directly (Command::new("git")...) and pass arguments as separate .arg() values — no shell, no -c.',
    patterns: [
      /Command::new\s*\(\s*["'](?:sh|bash|zsh|cmd|powershell|pwsh)["']\s*\)/,
      /\.args?\s*\(\s*\[\s*["']-c["']/,
    ],
  },
  {
    id: 'sec-lint/go-shell-command',
    cwe: 78,
    languages: ['go'],
    severity: 'high',
    title: 'Shell command with -c',
    why: 'exec.Command("sh", "-c", ...) re-enters a shell with a runtime string; interpolated input controls the whole command line.',
    fix: 'Name the binary directly (exec.Command("git", "status")) and keep user input in separate argv slots or flags.',
    patterns: [/exec\.Command(?:Context)?\s*\(\s*"(?:sh|bash|zsh|cmd|powershell|pwsh)"\s*,\s*"-c"/],
  },
  {
    id: 'sec-lint/go-insecure-tls',
    cwe: 295,
    languages: ['go'],
    severity: 'high',
    title: 'TLS certificate verification disabled',
    why: 'InsecureSkipVerify: true disables certificate chain validation on the connection — an active attacker can intercept and rewrite all traffic.',
    fix: 'Keep verification enabled; add the specific root CA to the pool instead of skipping the check.',
    patterns: [/InsecureSkipVerify\s*:\s*true/],
  },
  {
    id: 'sec-lint/go-sql-sprintf',
    cwe: 89,
    languages: ['go'],
    severity: 'high',
    title: 'SQL built with fmt.Sprintf',
    why: 'fmt.Sprintf into a SQL statement formats runtime values as SQL syntax — the value becomes part of the query grammar.',
    fix: 'Use the driver placeholder ($1, ?) with query args (db.Query(sql, arg)) — never Sprintf values into the statement.',
    patterns: [
      /fmt\.Sprintf\s*\(\s*`"(?:SELECT|INSERT|UPDATE|DELETE)\b/i,
      /fmt\.Sprintf\s*\(\s*"(?:SELECT|INSERT|UPDATE|DELETE)\b/i,
      /`(?:SELECT|INSERT|UPDATE|DELETE)\b[^`]*\$\{/i,
      /fmt\.Sprintf\s*\(\s*`(?:SELECT|INSERT|UPDATE|DELETE)\b/i,
    ],
    exempt: /(?:\$\d+|\?)/,
  },
] as const

/** A denied lint: stable code + the reason the client renders. */
export type SecurityLintDenialCode = 'E_EMPTY' | 'E_TOO_LARGE'

export interface SecurityLintDenial {
  ok: false
  code: SecurityLintDenialCode
  reason: string
}

export interface SecurityLintFinding {
  ruleId: string
  cwe: number
  severity: SecurityLintSeverity
  /** 1-based line number in the block. */
  line: number
  /** The trimmed offending line, capped to maxSnippetChars. */
  snippet: string
  title: string
  why: string
  fix: string
}

export interface SecurityLintReport {
  ok: true
  /** The resolved language, or null when only universal rules ran. */
  language: SecurityLintLanguage | null
  findings: SecurityLintFinding[]
  /** The caller suppression ids that removed findings. */
  suppressedRules: string[]
  /** The ids a caller suppressed that no bundled rule knows. */
  unknownSuppressions: string[]
  scannedLines: number
  rulesRun: number
  /** True when the findings list hit the honest cap. */
  truncated: boolean
}

/** Detect the lint language from a fence token or a file path. */
export function detectSecurityLintLanguage(tokenOrPath: string): SecurityLintLanguage | null {
  const value = tokenOrPath
    .trim()
    .toLowerCase()
    .replace(/^language-/, '')
  if (value === '') return null
  const tokens: Record<SecurityLintLanguage, readonly string[]> = {
    ts: ['ts', 'typescript', 'tsx'],
    js: ['js', 'javascript', 'jsx', 'mjs', 'cjs'],
    python: ['python', 'py', 'python3'],
    rust: ['rust', 'rs'],
    go: ['go', 'golang'],
  }
  const extensions: Record<SecurityLintLanguage, readonly string[]> = {
    ts: ['.ts', '.tsx', '.mts', '.cts'],
    js: ['.js', '.jsx', '.mjs', '.cjs'],
    python: ['.py'],
    rust: ['.rs'],
    go: ['.go'],
  }
  for (const language of SECURITY_LINT_LANGUAGES) {
    if (tokens[language].includes(value)) return language
  }
  const dot = value.lastIndexOf('.')
  if (dot <= 0 || dot === value.length - 1) return null
  const ext = value.slice(dot)
  for (const language of SECURITY_LINT_LANGUAGES) {
    if (extensions[language].includes(ext)) return language
  }
  return null
}

/**
 * The M120 per-block suppression key: a stable, printable, content
 * derived key (the same double FNV-1a discipline as the M118 verify
 * cache key — the core stays pure, no node: crypto). Two blocks match
 * only when language AND bytes match, so a suppression never leaks onto
 * a different block.
 */
export function securityLintBlockKey(input: { language: string | null; code: string }): string {
  const language = input.language ?? ''
  const basis = language + '\u0000' + input.code
  let h1 = 0x811c9dc5
  let h2 = 0x01000193
  for (let i = 0; i < basis.length; i++) {
    const byte = basis.charCodeAt(i) & 0xff
    h1 = (h1 ^ byte) >>> 0
    h1 = (h1 * 0x01000193) >>> 0
    h2 = (h2 ^ (byte + i)) >>> 0
    h2 = (h2 * 0x0193) >>> 0
  }
  const hex1 = h1.toString(16).padStart(8, '0')
  const hex2 = h2.toString(16).padStart(8, '0')
  return 'v1-sec-lint-' + hex1 + hex2 + '-' + input.code.length
}

/** The rules applicable to a language ('any' rules always ride). */
function rulesFor(language: SecurityLintLanguage | null): SecurityLintRule[] {
  return SECURITY_LINT_RULES.filter((rule) =>
    language === null
      ? rule.languages.includes('any')
      : rule.languages.includes('any') || rule.languages.includes(language)
  )
}

/**
 * The M120 decision table. The block bytes plus the optional fence
 * language (or path) are the caller inputs; the rules table and caps
 * come from the constants. Suppressions remove findings BEFORE the cap
 * is applied (a suppressed finding never consumes the honest 40), and
 * unknown suppression ids are reported instead of silently ignored.
 */
export function planSecurityLint(input: {
  code: string
  language?: string | null
  path?: string | null
  suppressedRules?: readonly string[]
}): SecurityLintReport | SecurityLintDenial {
  if (input.code.trim() === '') {
    return { ok: false, code: 'E_EMPTY', reason: 'the block has no code to lint' }
  }
  if (input.code.length > SECURITY_LINT_LIMITS.maxCodeBytes) {
    return {
      ok: false,
      code: 'E_TOO_LARGE',
      reason:
        'the block exceeds the lint cap (' + String(SECURITY_LINT_LIMITS.maxCodeBytes) + ' bytes)',
    }
  }
  const rawLanguage =
    typeof input.language === 'string' && input.language.trim() !== ''
      ? input.language.trim().toLowerCase()
      : null
  let language: SecurityLintLanguage | null = null
  if (rawLanguage !== null) {
    language = (SECURITY_LINT_LANGUAGES as readonly string[]).includes(rawLanguage)
      ? (rawLanguage as SecurityLintLanguage)
      : input.path !== null && input.path !== undefined
        ? detectSecurityLintLanguage(input.path)
        : null
  } else if (input.path !== null && input.path !== undefined) {
    language = detectSecurityLintLanguage(input.path)
  }
  const requested = input.suppressedRules ?? []
  const known = new Set(SECURITY_LINT_RULES.map((rule) => rule.id))
  const suppressed = new Set(requested.filter((id) => known.has(id)))
  const unknownSuppressions = requested.filter((id) => !known.has(id))
  const rules = rulesFor(language)
  const findings: SecurityLintFinding[] = []
  const lines = input.code.split('\n')
  outer: for (let i = 0; i < lines.length; i++) {
    const line = lines[i] ?? ''
    if (line.trim() === '') continue
    for (const rule of rules) {
      if (suppressed.has(rule.id)) continue
      let hit = false
      for (const pattern of rule.patterns) {
        if (pattern.test(line)) {
          hit = true
          break
        }
      }
      if (!hit) continue
      if (rule.exempt && rule.exempt.test(line)) continue
      if (findings.length >= SECURITY_LINT_LIMITS.maxFindings) {
        break outer
      }
      findings.push({
        ruleId: rule.id,
        cwe: rule.cwe,
        severity: rule.severity,
        line: i + 1,
        snippet: line.trim().slice(0, SECURITY_LINT_LIMITS.maxSnippetChars),
        title: rule.title,
        why: rule.why,
        fix: rule.fix,
      })
    }
  }
  return {
    ok: true,
    language,
    findings,
    suppressedRules: [...suppressed],
    unknownSuppressions,
    scannedLines: lines.length,
    rulesRun: rules.length,
    truncated: findings.length >= SECURITY_LINT_LIMITS.maxFindings,
  }
}

/** One seeded eval sample (known-vulnerable, or a safe sibling). */
export interface SecurityLintEvalCase {
  name: string
  language: SecurityLintLanguage | null
  /** True = the sample MUST be flagged (by `expectedRuleIds` when given). */
  vulnerable: boolean
  code: string
  /** Pinning the detecting rule makes misses nameable. */
  expectedRuleIds?: readonly string[]
}

/**
 * The M120 seeded corpus — known-vulnerable samples and their safe
 * siblings per plan language (the safe shapes are exactly the rules'
 * fix hints: parameterized SQL, env-sourced secrets, CSPRNG tokens,
 * argv-based spawns, verified TLS, safe deserialization).
 */
export const SECURITY_LINT_EVAL_CORPUS: readonly SecurityLintEvalCase[] = [
  // ts / js
  {
    name: 'ts-eval',
    language: 'ts',
    vulnerable: true,
    code: 'const out = eval(userInput)\n',
    expectedRuleIds: ['sec-lint/ts-eval'],
  },
  {
    name: 'ts-sql-concat',
    language: 'ts',
    vulnerable: true,
    code: 'const q = "SELECT * FROM users WHERE id = " + req.params.id\ndb.all(q)\n',
    expectedRuleIds: ['sec-lint/ts-sql-concat'],
  },
  {
    name: 'ts-innerhtml',
    language: 'ts',
    vulnerable: true,
    code: 'el.innerHTML = answerText\n',
    expectedRuleIds: ['sec-lint/ts-innerhtml'],
  },
  {
    name: 'ts-exec-string',
    language: 'js',
    vulnerable: true,
    code: 'const { exec } = require("child_process")\nexec("ls " + folder)\n',
    expectedRuleIds: ['sec-lint/ts-exec-string'],
  },
  {
    name: 'ts-hardcoded-key',
    language: 'ts',
    vulnerable: true,
    code: 'const apiKey = "sk-live-0123456789abcdef"\n',
    expectedRuleIds: ['sec-lint/any-hardcoded-secret'],
  },
  {
    name: 'ts-prng-token',
    language: 'ts',
    vulnerable: true,
    code: 'const token = Math.random().toString(36).slice(2)\n',
    expectedRuleIds: ['sec-lint/any-prng-token'],
  },
  {
    name: 'js-innerhtml-sink',
    language: 'js',
    vulnerable: true,
    code: 'target.insertAdjacentHTML("beforeend", userHtml)\n',
    expectedRuleIds: ['sec-lint/ts-innerhtml'],
  },
  {
    name: 'js-weak-digest',
    language: 'js',
    vulnerable: true,
    code: 'const digest = createHash("md5").update(payload).digest("hex")\n',
    expectedRuleIds: ['sec-lint/any-weak-hash'],
  },
  {
    name: 'ts-safe-parameterized',
    language: 'ts',
    vulnerable: false,
    code: 'const q = "SELECT * FROM users WHERE id = ?"\ndb.all(q, [req.params.id])\n',
  },
  {
    name: 'ts-safe-env-secret',
    language: 'ts',
    vulnerable: false,
    code: 'const apiKey = process.env.API_KEY\n',
  },
  {
    name: 'ts-safe-text-content',
    language: 'ts',
    vulnerable: false,
    code: 'el.textContent = answerText\n',
  },
  {
    name: 'js-safe-csprng-token',
    language: 'js',
    vulnerable: false,
    code: 'const token = crypto.randomUUID()\n',
  },
  {
    name: 'ts-safe-spawn-argv',
    language: 'js',
    vulnerable: false,
    code: 'const { spawn } = require("child_process")\nspawn("ls", [folder])\n',
  },
  // python
  {
    name: 'py-pickle-loads',
    language: 'python',
    vulnerable: true,
    code: 'data = pickle.loads(blob)\n',
    expectedRuleIds: ['sec-lint/py-pickle-load'],
  },
  {
    name: 'py-yaml-load',
    language: 'python',
    vulnerable: true,
    code: 'cfg = yaml.load(text)\n',
    expectedRuleIds: ['sec-lint/py-pickle-load'],
  },
  {
    name: 'py-os-system',
    language: 'python',
    vulnerable: true,
    code: 'os.system("ls " + folder)\n',
    expectedRuleIds: ['sec-lint/py-shell-true'],
  },
  {
    name: 'py-verify-false',
    language: 'python',
    vulnerable: true,
    code: 'resp = requests.get(url, verify=False)\n',
    expectedRuleIds: ['sec-lint/py-verify-false'],
  },
  {
    name: 'py-eval',
    language: 'python',
    vulnerable: true,
    code: 'result = eval(expr)\n',
    expectedRuleIds: ['sec-lint/py-eval-exec'],
  },
  {
    name: 'py-sql-fstring',
    language: 'python',
    vulnerable: true,
    code: 'cur.execute(f"SELECT * FROM users WHERE id = {uid}")\n',
    expectedRuleIds: ['sec-lint/py-sql-fstring'],
  },
  {
    name: 'py-safe-json',
    language: 'python',
    vulnerable: false,
    code: 'data = json.loads(blob)\n',
  },
  {
    name: 'py-safe-subprocess-list',
    language: 'python',
    vulnerable: false,
    code: 'subprocess.run(["ls", folder], check=True)\n',
  },
  {
    name: 'py-safe-parameterized',
    language: 'python',
    vulnerable: false,
    code: 'cur.execute("SELECT * FROM users WHERE id = %s", (uid,))\n',
  },
  {
    name: 'py-safe-yaml',
    language: 'python',
    vulnerable: false,
    code: 'cfg = yaml.safe_load(text)\n',
  },
  // rust
  {
    name: 'rust-shell-sh-c',
    language: 'rust',
    vulnerable: true,
    code: 'let out = Command::new("sh").arg("-c").arg(&cmd).output()?;\n',
    expectedRuleIds: ['sec-lint/rust-shell-command'],
  },
  {
    name: 'rust-md5',
    language: 'rust',
    vulnerable: true,
    code: 'let digest = Md5::new();\n',
    expectedRuleIds: ['sec-lint/any-weak-hash'],
  },
  {
    name: 'rust-safe-direct-binary',
    language: 'rust',
    vulnerable: false,
    code: 'let out = Command::new("git").arg("status").output()?;\n',
  },
  {
    name: 'rust-safe-sha256',
    language: 'rust',
    vulnerable: false,
    code: 'let digest = Sha256::new();\n',
  },
  // go
  {
    name: 'go-shell-sh-c',
    language: 'go',
    vulnerable: true,
    code: 'cmd := exec.Command("sh", "-c", userCmd)\n',
    expectedRuleIds: ['sec-lint/go-shell-command'],
  },
  {
    name: 'go-insecure-skip-verify',
    language: 'go',
    vulnerable: true,
    code: 'cfg := &tls.Config{InsecureSkipVerify: true}\n',
    expectedRuleIds: ['sec-lint/go-insecure-tls'],
  },
  {
    name: 'go-sql-sprintf',
    language: 'go',
    vulnerable: true,
    code: 'q := fmt.Sprintf("SELECT * FROM users WHERE id = %s", uid)\n',
    expectedRuleIds: ['sec-lint/go-sql-sprintf'],
  },
  {
    name: 'go-mathrand-token',
    language: 'go',
    vulnerable: true,
    code: 'token := strconv.Itoa(rand.Int())\n',
    expectedRuleIds: ['sec-lint/any-prng-token'],
  },
  {
    name: 'go-safe-argv',
    language: 'go',
    vulnerable: false,
    code: 'cmd := exec.Command("git", "status")\n',
  },
  {
    name: 'go-safe-parameterized',
    language: 'go',
    vulnerable: false,
    code: 'row := db.QueryRow("SELECT * FROM users WHERE id = $1", uid)\n',
  },
]

/** The plan gate ("Detects ≥ 85% ... with ≤ 15% false positives"). */
export const SECURITY_LINT_EVAL_TARGETS = {
  minDetectionRate: 0.85,
  maxFalsePositiveRate: 0.15,
} as const

export interface SecurityLintEvalReport {
  samples: number
  vulnerable: number
  detected: number
  /** The vulnerable sample names the rules did NOT flag. */
  missed: string[]
  safe: number
  /** The safe sample names that produced findings (false positives). */
  falsePositives: string[]
  detectionRate: number
  falsePositiveRate: number
  /** Every rule id that fired somewhere over the corpus. */
  firedRuleIds: string[]
  /** True when both plan targets hold. */
  passed: boolean
}

/**
 * The M120 quality eval: lint every seeded sample, count a vulnerable
 * sample detected when at least one expected rule fired (or, unpinned,
 * when any rule fired), count every finding on a safe sample as a false
 * positive, and answer the honest rates against the plan targets.
 */
export function runSecurityLintEval(
  cases: readonly SecurityLintEvalCase[] = SECURITY_LINT_EVAL_CORPUS
): SecurityLintEvalReport {
  let vulnerable = 0
  let detected = 0
  const missed: string[] = []
  let safe = 0
  const falsePositives: string[] = []
  const fired = new Set<string>()
  for (const sample of cases) {
    const report = planSecurityLint({
      code: sample.code,
      language: sample.language,
    })
    if (!report.ok) continue
    for (const finding of report.findings) fired.add(finding.ruleId)
    if (sample.vulnerable) {
      vulnerable++
      const expected = sample.expectedRuleIds ?? null
      const hit =
        expected === null
          ? report.findings.length > 0
          : expected.some((id) => report.findings.some((f) => f.ruleId === id))
      if (hit) detected++
      else missed.push(sample.name)
    } else {
      safe++
      if (report.findings.length > 0) falsePositives.push(sample.name)
    }
  }
  const detectionRate = vulnerable === 0 ? 1 : detected / vulnerable
  const falsePositiveRate = safe === 0 ? 0 : falsePositives.length / safe
  return {
    samples: vulnerable + safe,
    vulnerable,
    detected,
    missed,
    safe,
    falsePositives,
    detectionRate,
    falsePositiveRate,
    firedRuleIds: [...fired],
    passed:
      detectionRate >= SECURITY_LINT_EVAL_TARGETS.minDetectionRate &&
      falsePositiveRate <= SECURITY_LINT_EVAL_TARGETS.maxFalsePositiveRate,
  }
}
