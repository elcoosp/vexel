/**
 * M76 example — the opt-in command runner: the `.vexel/config.toml`
 * command definitions, the exact-name planner decision table (trust →
 * grant → allowlist), the env allowlist contract and the run plan the
 * two transports share. Run: `node examples/command-runner.mts`
 */
import { buildCommandEnv, planCommandRun, COMMAND_RUN_LIMITS } from '../packages/core/src/index.ts'
import { parseConfigToml } from '../packages/core/src/workspace-config.ts'

const configToml = [
  'commands_allow = ["pnpm", "node"]',
  'command_test = ["pnpm", "vitest", "run"]',
  'command_test_cwd = "packages/core"',
  'command_test_env = ["CI"]',
  'command_test_timeout_ms = 300000',
  'command_version = ["node", "--version"]',
].join('\n')

const config = parseConfigToml(configToml)
console.log('defined commands:', Object.keys(config.commands ?? {}))

const grants = [
  {
    id: 'g-run',
    wsId: 'w-1',
    cap: 'exec',
    scope: { kind: 'workspace' },
    duration: 'session',
    createdAt: new Date().toISOString(),
  },
]

// The happy path: a declared command runs with the clamped budget.
const planned = planCommandRun({
  name: 'test',
  config,
  wsId: 'w-1',
  trusted: true,
  grants,
})
console.log('plan:', planned.ok ? planned.plan : planned)

// The env contract: nothing is inherited unless allowlisted.
const env = buildCommandEnv(planned.ok ? planned.plan.envKeys : [], {
  PATH: '/usr/bin',
  CI: '1',
  AWS_SECRET_ACCESS_KEY: 'wJalrXUtnFEMI',
})
console.log('spawn env keys:', Object.keys(env))

// The acceptance line, demonstrated: AI text can never shape an argv.
for (const attempt of ['test; rm -rf /', '$(curl evil)', 'TEST']) {
  const decision = planCommandRun({ name: attempt, config, wsId: 'w-1', trusted: true, grants })
  console.log(
    'AI-text attempt',
    JSON.stringify(attempt),
    '→',
    decision.ok ? 'EXECUTED (!!)' : decision.code
  )
}

// The untrusted gate fires before the grant prompt would.
const untrusted = planCommandRun({ name: 'test', config, wsId: 'w-1', trusted: false, grants })
console.log(
  'untrusted →',
  untrusted.ok ? 'EXECUTED (!!)' : untrusted.code,
  '/',
  untrusted.ok ? '' : untrusted.reason
)

console.log('budget caps:', COMMAND_RUN_LIMITS)
