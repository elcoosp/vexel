import re, json

# package.json bench registration
s = open('package.json').read()
if 'commands.bench' not in s:
    s = s.replace('node packages/companion/bench/audit.bench.ts',
                  'node packages/companion/bench/audit.bench.ts && node packages/companion/bench/commands.bench.ts && node packages/companion/bench/sandbox.bench.ts')
    open('package.json','w').write(s)

# companion-protocol docs rows
p = 'docs/companion-protocol.md'; s = open(p).read()
if 'commands.list' not in s:
    s = s.replace('| `format.code` | `exec` | `POST /v1/format` |',
        '| `format.code` | `exec` | `POST /v1/format` |\n'
        '| `commands.list` | `exec` | `GET /v1/commands` (M76) |\n'
        '| `commands.run` | `exec` | `POST /v1/commands/run` (M76; M74 grant + M75 audit) |')
    open(p,'w').write(s)

# AGENTS.md ledger entry (M76 + M77)
p = 'AGENTS.md'; s = open(p).read()
entry = ('command-runner (M76 the opt-in command runner: the command_<name> config family '
 '(argv/cwd/env/timeout/sandbox) parsed fail-closed in core/workspace-config.ts, the exact-name planner '
 'core/command-runner.ts — trust → exec grant → commands_allow with re-validated shapes so a hand-built config '
 'cannot smuggle an argv, the env allowlist contract buildCommandEnv, the one spawn engine bridge/command-engine.ts '
 '(shell-less, POSIX process-group tree kill + taskkill /T /F on Windows, bounded output capture, Result-shaped '
 'spawn errors) shared by the bridge /v1/commands routes and the companion commands.{list,run} services, '
 'commands.run in POLICY_ENFORCED_METHODS (target command:<name>) and AUDITED_METHODS, the drawer Run button and '
 'the palette header action over the shared picker; sandbox-policy (M77 the sandbox decision table: profiles '
 'off|readonly-fs|workspace-rw|no-network, per-platform backend selection over the cached probe '
 'bridge/sandbox/detect.ts, the honest unsandboxed degradation with requiresConsent + the engine E_CONSENT gate, '
 'prlimit(1) rlimits (nproc/fsize/cpu/as), unit-pinned bwrap argv and seatbelt profiles, the < 50 ms overhead '
 'budget), audit-log (M75 the hash-chained audit log:')
if 'command-runner (M76' not in s:
    s = s.replace('audit-log (M75 the hash-chained audit log:', entry, 1)
    open(p,'w').write(s)

# Tick M76 + M77 scope/acceptance with evidence annotations
EVIDENCE = {
  'milestones/M76.md': {
    'Commands defined only': 'core/workspace-config.ts command_<name> family + companion loadConfig',
    'Run by name': 'core/command-runner.ts exact-name planner; bridge/command-engine.ts shell:false',
    'Streaming output': 'engine bounded capture + StreamedBytes / route JSON (1 MB cap, truncated flag)',
    'UI: run button': 'features/command-run-surface.ts (drawer + palette header action) + notify progress',
    'Environment scrubbing': 'buildCommandEnv — env is exactly the declared keys',
    'Audit entries': 'commands.run in AUDITED_METHODS + auditTargetForMethod; companion/test/commands.unit.test.ts chain check',
    'AI text can never': 'injection corpus: core/test/command-runner.test.ts + companion + bridge route tests',
    'Timeout/cancel kill': 'bridge/test/command-engine.unit.test.ts (real descendant-pid verification)',
    'Env secrets are not': 'engine test + buildCommandEnv unit tests',
  },
  'milestones/M77.md': {
    'Sandbox abstraction': 'core/sandbox-policy.ts profiles off|readonly-fs|workspace-rw|no-network',
    'Implement per-OS backends': 'bridge/sandbox/detect.ts probe + unit-pinned bwrap/seatbelt argv builders',
    'Resource limits': 'prlimit(1) prefix (nproc/fsize/cpu/as) in the engine argv; default limits SANDBOX_DEFAULT_LIMITS',
    'Network policy': 'no-network compiles --unshare-net (bwrap) / deny network* (seatbelt); backend-less = consent',
    'Escape test suite': 'bridge/test/command-engine.unit.test.ts: fsize disk-fill (real prlimit), wall-clock kill, consent gate; fork-bomb leg gated to non-root runners (RLIMIT_NPROC is per-UID, root ignores it)',
    'Escape suite fully blocked': 'fsize + wall-clock verified here; bwrap/seatbelt argv unit-pinned for supported platforms',
    'Unsupported platforms': 'planSandbox requiresConsent + warnings; engine E_CONSENT refusal (test pinned)',
    'Overhead': 'packages/companion/bench/sandbox.bench.ts — decision path < 50 ms p95 budget',
  },
}
for path, marks in EVIDENCE.items():
    s = open(path).read()
    for needle, ev in marks.items():
        pat = re.compile(r'- \[ \] ([^\n]*' + re.escape(needle) + r'[^\n]*)$', re.M)
        def repl(m):
            return '- [x] ' + m.group(1) + ' — ' + ev
        s = pat.sub(repl, s)
    open(path,'w').write(s)
print('finish script done')
