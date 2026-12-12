/**
 * core/command-runner — the M76 opt-in command runner (pure half).
 *
 * M76 (milestones/M76.md): "Let users define workspace commands (test,
 * lint, typecheck, build) and run them from Vexel with streamed output,
 * never executing arbitrary AI-provided commands." This module is the
 * fail-closed decision table both transports ride (the bridge route and
 * the companion service call the same planner — PAT-09), the same split
 * as core/workspace-trust.ts for M70 and core/capability-grants.ts for
 * M74.
 *
 * The security model in one line: the ONLY source of an executed argv is
 * the parsed `.vexel/config.toml` definitions (core/workspace-config.ts);
 * the wire carries a command NAME, so AI text can name a command but can
 * never shape one — "AI text can never produce an executed command
 * string". On top of the exact-name lookup the run needs, in order: a
 * trusted workspace (M70), a matching `exec` grant (M74, target
 * `command:<name>`), and an argv[0] covered by the M70 `commands_allow`
 * gate (none configured = deny-all). The environment inherits exactly the
 * declared keys — "Env secrets are not inherited unless allowlisted" —
 * and the wall-clock budget is clamped by COMMAND_RUN_LIMITS so a config
 * cannot outlive the companion's patience ("Timeout/cancel kill the whole
 * process tree" is the engine contract that rides the plan's timeoutMs).
 *
 * Pure logic only: no `node:` imports, no DOM — the same code runs in the
 * companion (Node), the bridge (Node) and the extension (browser).
 */
import { type CapabilityGrant, type GrantRequest, matchGrant } from './capability-grants.ts'
import { SANDBOX_PROFILES, type SandboxProfile } from './sandbox-policy.ts'
import { COMMAND_NAME_PATTERN, type CommandDef, type WorkspaceConfig } from './workspace-config.ts'

export type { CommandDef }

/** The M76 run budgets — plan-pinned caps, not tunables. */
export const COMMAND_RUN_LIMITS = {
  /** Default wall-clock budget (120 s) when the definition omits one. */
  defaultTimeoutMs: 120_000,
  /** The largest timeout a definition can ask for (10 min). */
  maxTimeoutMs: 600_000,
  /** Per-stream output capture cap; past it the engine stops reading. */
  maxOutputBytes: 1_048_576,
  /** The largest env allowlist one command may declare. */
  maxEnvKeys: 32,
} as const

/** A denied run: stable code + the reason the client renders. */
export interface CommandRunDenial {
  ok: false
  code: 'E_TRUST' | 'E_GRANT' | 'E_NO_COMMAND' | 'E_NOT_ALLOWLISTED' | 'E_INVALID_CONFIG'
  reason: string
}

/** A planned run — everything the engine needs, nothing it may invent. */
export interface CommandRunPlan {
  /** The exact command name that resolved. */
  name: string
  /** The config argv, byte-identical to the definition. */
  argv: string[]
  /** Safe relative cwd ('' = workspace root). */
  cwd: string
  /** The env keys the engine may inherit (already capped). */
  envKeys: string[]
  /** The clamped wall-clock budget. */
  timeoutMs: number
  /** Per-stream capture cap the engine enforces. */
  maxOutputBytes: number
  /** The M74 grant target the prompt/audit render (`command:<name>`). */
  target: string
  /** The M77 sandbox profile (default 'off'). */
  sandboxProfile: SandboxProfile
}

export type CommandRunDecision = { ok: true; plan: CommandRunPlan } | CommandRunDenial

/**
 * The M76 decision table. `name` is the whole caller-controlled input —
 * an exact, case-sensitive lookup against the config definitions; every
 * other input (argv, cwd, env keys, budget) comes from the config bytes
 * or the plan constants. The grant check mirrors the M74 companion gate:
 * `cap: 'exec'` with the `command:<name>` target, specificity-ordered
 * through matchGrant, workspace-scoped (a global `*` grant covers every
 * workspace, exactly like formatter exec power). Pass `grants: undefined`
 * when the caller already enforced the grant itself (the companion gate
 * consumes once-grants BEFORE the plan runs — re-checking the live ledger
 * here would answer a false denial for a spent once-grant); the bridge
 * transport passes its own wildcard grant (pairing is the bridge's gate).
 */
export function planCommandRun(input: {
  name: string
  config: WorkspaceConfig
  wsId: string
  trusted: boolean
  grants?: readonly CapabilityGrant[]
}): CommandRunDecision {
  // M70 gate first — "Untrusted workspaces cannot run commands or write
  // until trusted." The trust verdict precedes the grant prompt exactly
  // like the companion's fs.write ordering.
  if (!input.trusted) {
    return {
      ok: false,
      code: 'E_TRUST',
      reason:
        "Workspace '" +
        input.wsId +
        "' is not trusted — approve it with workspace.trust before commands",
    }
  }
  // M74 gate — exec power needs a matching grant before anything runs.
  if (input.grants !== undefined) {
    const request: GrantRequest = {
      cap: 'exec',
      wsId: input.wsId,
      command: 'command:' + input.name,
    }
    const grant = matchGrant(input.grants, request)
    if (!grant) {
      return {
        ok: false,
        code: 'E_GRANT',
        reason:
          'No matching exec grant for "command:' +
          input.name +
          '" — grant it with capability.grant',
      }
    }
  }
  // The exact-name rule: anything that is not a defined command name —
  // every AI-text injection attempt included — stops here.
  const name = input.name
  if (!COMMAND_NAME_PATTERN.test(name)) {
    return { ok: false, code: 'E_NO_COMMAND', reason: 'Not a configured command name' }
  }
  const def = input.config.commands?.[name]
  if (!def) {
    return {
      ok: false,
      code: 'E_NO_COMMAND',
      reason: 'No command named "' + name + '" in .vexel/config.toml',
    }
  }
  // Config-shape re-validation at plan time: the parsed file is trusted
  // input, but the planner re-checks the shapes it relies on so a
  // hand-assembled WorkspaceConfig cannot smuggle an argv through.
  if (!Array.isArray(def.argv) || def.argv.length === 0 || def.argv.length > 32) {
    return {
      ok: false,
      code: 'E_INVALID_CONFIG',
      reason: 'Command "' + name + '" has an empty argv',
    }
  }
  for (const part of def.argv) {
    if (typeof part !== 'string' || part === '' || part.length > 4096) {
      return {
        ok: false,
        code: 'E_INVALID_CONFIG',
        reason: 'Command "' + name + '" has an invalid argv entry',
      }
    }
  }
  const cwd = def.cwd ?? ''
  if (cwd !== '') {
    if (
      cwd.startsWith('/') ||
      cwd.includes('\\') ||
      cwd.split('/').some((p) => p === '' || p === '.' || p === '..')
    ) {
      return {
        ok: false,
        code: 'E_INVALID_CONFIG',
        reason: 'Command "' + name + '" has an unsafe cwd',
      }
    }
  }
  // The M70 `commands_allow` gate — the executable allowlist. None
  // configured = deny-all (the M70 schema documents the same default).
  const allow = input.config.commandsAllow ?? []
  if (!allow.includes(def.argv[0])) {
    return {
      ok: false,
      code: 'E_NOT_ALLOWLISTED',
      reason:
        'Executable "' +
        def.argv[0] +
        '" is not in commands_allow — add it to .vexel/config.toml first',
    }
  }
  // The env allowlist is capped at the plan level (the parser caps it
  // too; this re-check keeps the plan honest over hand-built configs).
  const envKeys = (def.env ?? [])
    .filter((k) => typeof k === 'string' && k !== '')
    .slice(0, COMMAND_RUN_LIMITS.maxEnvKeys)
  const timeoutMs = Math.max(
    1_000,
    Math.min(
      COMMAND_RUN_LIMITS.maxTimeoutMs,
      typeof def.timeoutMs === 'number' && Number.isFinite(def.timeoutMs) && def.timeoutMs > 0
        ? Math.floor(def.timeoutMs)
        : COMMAND_RUN_LIMITS.defaultTimeoutMs
    )
  )
  return {
    ok: true,
    plan: {
      name,
      argv: [...def.argv],
      cwd,
      envKeys,
      timeoutMs,
      maxOutputBytes: COMMAND_RUN_LIMITS.maxOutputBytes,
      target: 'command:' + name,
      sandboxProfile: (def.sandbox !== undefined &&
      (SANDBOX_PROFILES as readonly string[]).includes(def.sandbox)
        ? def.sandbox
        : 'off') as SandboxProfile,
    },
  }
}

/**
 * The M76 environment contract: inherit exactly the declared keys from
 * the companion process, nothing else — "Env secrets are not inherited
 * unless allowlisted" (milestones/M76.md, acceptance criterion 3). The
 * result is a fresh object so the caller's spawn cannot pick up ambient
 * state; PATH must be allowlisted explicitly like any other key.
 */
export function buildCommandEnv(
  declaredKeys: readonly string[] | undefined,
  processEnv: Record<string, string>
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const key of (declaredKeys ?? []).slice(0, COMMAND_RUN_LIMITS.maxEnvKeys)) {
    const value = processEnv[key]
    if (typeof value === 'string') out[key] = value
  }
  return out
}
