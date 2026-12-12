#!/usr/bin/env python3
"""Ship deliverable generator: .gitignore entries, .github/pr-body.md and
ship.toml with one [[commit]] block per dirty file, dependency-ordered."""
import subprocess

FILES_ORDER = [
    # contracts + pure core first
    ('packages/bridge/src/v2/errors.ts', 'feat(bridge): E_GRANT and E_LOCKED in the v2 error taxonomy'),
    ('packages/core/src/capability-grants.ts', 'feat(core): the capability grant model with scopes and durations'),
    ('packages/core/src/audit-log.ts', 'feat(core): hash-chained audit schema and verify-chain (M75)'),
    ('packages/core/src/index.ts', 'feat(core): export capability-grants and audit-log'),
    ('packages/protocol/src/companion.ts', 'feat(protocol): the policy capability in the companion vocabulary (M74)'),
    # companion stores + host
    ('packages/companion/src/policy.ts', 'feat(companion): the persisted capability policy store (M74)'),
    ('packages/companion/src/audit.ts', 'feat(companion): the append-only hash-chained audit store (M75)'),
    ('packages/companion/src/services/index.ts', 'feat(companion): the E_GRANT enforcement gate and capability/audit wire methods (M74/M75)'),
    ('packages/companion/src/daemon.ts', 'feat(companion): mount the policy and audit stores (M74/M75)'),
    # tests (red-first pins)
    ('packages/core/test/capability-grants.test.ts', 'test(core): pin the M74 grant model acceptance in the grant suite'),
    ('packages/core/test/audit-log.test.ts', 'test(core): pin the M75 chain, canary and retention acceptance'),
    ('packages/companion/test/policy.unit.test.ts', 'test(companion): pin the M74 enforcement, durations, revoke and lock'),
    ('packages/companion/test/audit.unit.test.ts', 'test(companion): pin the M75 chain, rotation and tail surface'),
    # benches
    ('packages/companion/bench/policy.bench.ts', 'perf(companion): the M74 policy gate bench vs the 0.05 ms budget'),
    ('packages/companion/bench/audit.bench.ts', 'perf(companion): the M75 verify + 100k tail bench vs the budgets'),
    ('package.json', 'build: register the policy and audit benches in the chain'),
    # extension surfaces
    ('packages/extension/src/policy/prompt-model.ts', 'feat(extension): the pure policy prompt transforms (M74)'),
    ('packages/extension/src/policy/policy-surface.ts', 'feat(extension): the capability prompt and revocation surface (M74)'),
    ('packages/extension/src/policy/companion-port.ts', 'feat(extension): the companion policy/audit ports over native messaging'),
    ('packages/extension/src/audit/audit-viewer-model.ts', 'feat(extension): pure timeline filter, grouping and window plan'),
    ('packages/extension/src/audit/audit-surface.ts', 'feat(extension): the audit timeline viewer surface (M75)'),
    ('packages/extension/public/options.html', 'feat(extension): the capability grants and activity log sections'),
    ('packages/extension/src/options.ts', 'feat(extension): mount the policy and audit surfaces in options'),
    ('packages/extension/test/dom/policy-surface.dom.test.ts', 'test(extension): pin the M74 prompt surface acceptance in the DOM suite'),
    ('packages/extension/test/dom/audit-surface.dom.test.ts', 'test(extension): pin the M75 timeline viewer in the DOM suite'),
    ('packages/extension/test/unit/privacy-inventory.test.ts', 'test(extension): scope the M20 storage guard past host names'),
    # i18n catalogs
]
LOCALES = ['ar', 'cs', 'de', 'en', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja',
           'ko', 'nl', 'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk',
           'vi', 'zh-CN', 'zh-TW']
for loc in LOCALES:
    FILES_ORDER.append(
        (f'packages/extension/src/locales/{loc}/messages.po',
         f'chore(i18n): fill the M74/M75 strings into the {loc} catalog'),
    )
FILES_ORDER += [
    # scripts, docs, changesets, examples
    ('scripts/fill-m74-m75-translations.py', 'chore(i18n): the M74/M75 catalog fill script (24 locales)'),
    ('AGENTS.md', 'docs(agents): ledger entries for M74 and M75'),
    ('docs/companion-protocol.md', 'docs(protocol): the M74/M75 policy and audit vocabulary'),
    ('examples/README.md', 'docs(examples): index the M74/M75 walkthrough entries'),
    ('milestones/M74.md', 'docs(milestones): tick M74 scope + acceptance evidence'),
    ('milestones/M75.md', 'docs(milestones): tick M75 scope + acceptance evidence'),
    ('.changeset/m74-capability-policy.md', 'chore(changeset): M74 capability-policy release notes'),
    ('.changeset/m75-audit-log.md', 'chore(changeset): M75 audit-log release notes'),
    ('examples/capability-policy.mts', 'feat(examples): M74 capability-policy walkthrough'),
    ('examples/audit-log.mts', 'feat(examples): M75 audit-log walkthrough'),
    ('.gitignore', 'chore(git): ignore ship.toml and the PR body'),
    ('scripts/gen-ship-deliverable.py', 'chore(ship): the deliverable generator script'),
]

dirty = subprocess.check_output(['git', 'status', '--short'], text=True).splitlines()
dirty_files = set()
for line in dirty:
    path = line[3:].strip().strip('"')
    if path.endswith('/'):
        # untracked directory — enumerate its files explicitly
        out = subprocess.check_output(['git', 'ls-files', '--others', path], text=True).splitlines()
        for f in out:
            dirty_files.add(f)
    else:
        dirty_files.add(path)

order = {path: i for i, (path, _) in enumerate(FILES_ORDER)}
missing = dirty_files - set(order)
if missing:
    raise SystemExit('FILES_ORDER missing: ' + repr(sorted(missing)))

base = subprocess.check_output(['git', 'rev-parse', 'HEAD'], text=True).strip()

# .gitignore entries
gi = open('.gitignore', encoding='utf-8').read()
add = ''
if 'ship.toml' not in gi:
    add += '\n# ship delivery manifest (local only)\n/ship.toml\n'
if '.github/pr-body.md' not in gi:
    add += '/.github/pr-body.md\n'
open('.gitignore', 'a', encoding='utf-8').write(add)

# pr-body.md
pr_body = '''# feat: capability grants, policy enforcement and audit log (M74/M75)

## Roadmap mapping

Both milestones are taken verbatim from `ROADMAP.md` §14 (P3 — Companion &
Workflow Engine, SEC track, release v1.2.0); the repo's ledger shows M73 as
the last landed milestone, so M74 is the earliest eligible item and M75 is
its direct successor ("Depends on: M74").

- **M74 — Capability permissions UX and policy enforcement**
  (`milestones/M74.md`). Scope: "Permission model with scopes (workspace,
  directory, command pattern) and durations (once, session, always)";
  "Prompt UI states what will happen, with the exact path/command and risk
  label"; "Policy storage and revocation UI; companion enforces regardless
  of extension claims"; "Enterprise lock (managed policy) placeholder";
  "Audit events emitted for each decision". Acceptance pinned: "No
  capability executes without a matching grant", "Revocation is effective
  immediately", "Prompts reviewed by a UX pass for clarity".
- **M75 — Audit log and activity timeline** (`milestones/M75.md`). Scope:
  "Append-only log with per-entry hash chain and rotation; stored by the
  companion with 0600 permissions"; "Entry schema with actor, capability,
  target, outcome, duration; secrets never logged"; "Timeline viewer in
  options with filters and per-thread grouping"; "Export JSONL and
  verify-chain command"; "Retention settings". Acceptance pinned:
  "Tampering is detected by `verify-chain`", "Viewer filters 100k entries
  smoothly", "No sensitive content in the log (canary test)".

The first failing test of each milestone quotes the acceptance line it
pins (see the suite headers in `packages/core/test/capability-grants.test.ts`,
`packages/companion/test/policy.unit.test.ts`, `packages/core/test/audit-log.test.ts`,
`packages/companion/test/audit.unit.test.ts` and the DOM suites).

## M1 — M74: capability grants and enforcement

**Capability.** The companion grant-gates the power flows (fs.write,
format.code, skills.install/update/remove — the enforced table is pinned in
core) behind a persisted policy store: decisions carry a scope (workspace,
directory — path-safe, command pattern — trailing-`*` only) and a duration
(once — consumed by the attempt, session — daemon process lifetime, always
— `policy.json` 0600). Denials answer the specific `E_GRANT` (403) with the
core-generated prompt copy (exact target + risk label), `E_LOCKED` (423)
under the managed-policy lock. The gate runs inside each enforced handler
after the M70 trust gate and before any pipeline work, so it holds
regardless of what the client session negotiated; checks never consume
once-grants; continuation calls (fs.writeConfirm / fs.undo) ride the
original decision; reads stay ungated (the M70 rule).

**Why now.** M76 (command runner) and M97 (MCP client) unlock from M74 and
need exactly this consent + enforcement seam.

**Design decisions / tradeoffs.**
- The same E_TRUST pattern as M70: a specific error code renders the prompt
  as the fix; the structured prompt rides `capability.check` (never
  consumes) instead of overloading the error body.
- `format.code` and `skills.*` targets are global grants (`wsId: "*"`) —
  the formatter has no workspace context; skill installs fetch remote
  content, so they land under `fs.write` power with high risk.
- The managed lock is the placeholder M74 names: `capability.lock`
  flips it, revokes everything live and refuses new decisions; the ADMX /
  plist managed-policy surface stays M149.
- Decisions emit `policy.changed` on the daemon broker (grant / consume /
  revoke) — the M74 "audit events" bullet — and one hash-chained audit
  entry per decision when the M75 store is mounted.

## M2 — M75: audit log and activity timeline

**Capability.** Every audited wire method (the core `AUDITED_METHODS`
table: reads of attachments, writes, commands, installs, trust changes and
the M74 policy decisions) appends one hash-chained entry — SHA-256 over
canonical JSON (the M15 `sha256Hex` primitive), genesis-anchored, seqs
never reused — to `audit.jsonl` (0600) with cumulating size-based rotation,
restart resume across the rotated generation and a fail-closed corrupt
flag. `detail`/`thread` free text is redacted through the M18 engine
BEFORE the entry exists (the canary). The store keeps a bounded 100k
in-memory index; `audit.{tail,export,verify,retention}` ride the `policy`
capability. The options page grows the timeline viewer: capability /
outcome / text filters, per-thread grouping, outcome chips, verify-chain
status, JSONL export, retention display — rendering only the planned
200-row window.

**Why now.** M74 emits per-decision events; M75 turns every sensitive
action (its own list matches the M74 enforcement set plus reads) into a
verifiable record — the trust/debugging seam M76+ and M85 lean on.

**Design decisions / tradeoffs.**
- Retention compaction re-anchors the chain at the oldest kept entry
  (`rebaseAuditChain`): the kept window stays tamper-evident; the dropped
  window is gone by design and seqs never reuse.
- verify-chain reports `brokenAt` as the 1-based position in the verified
  set; a sliced chain fails at the head anchor, a rebased one verifies.
- The viewer ships the filter to the store (`audit.tail` filters
  server-side and copies only the window) — the 100k bar holds per
  interaction, measured in the bench (18.6 ms p95 vs the 50 ms budget).

## Modules, traits and APIs touched

- `packages/core/src/capability-grants.ts` (new) + `packages/core/src/audit-log.ts`
  (new), exported from `packages/core/src/index.ts` — the pure halves.
- `packages/bridge/src/v2/errors.ts` — `E_GRANT` / `E_LOCKED` join the v2
  taxonomy (the M70 `E_TRUST` precedent).
- `packages/protocol/src/companion.ts` — the `policy` capability joins
  `COMPANION_CAPABILITIES` (no minor bump — the M72 precedent).
- `packages/companion/src/policy.ts` (new) + `packages/companion/src/audit.ts`
  (new) — the persisted stores; `packages/companion/src/services/index.ts`
  — the `requireGrant` gate, the `capability.{list,check,grant,revoke,lock}`
  and `audit.{tail,export,verify,retention}` methods, the per-call audit
  wrapper; `packages/companion/src/daemon.ts` — `opts.policy` /
  `opts.audit` mounting with broker wiring.
- `packages/extension/src/policy/` (new: prompt-model, policy-surface,
  companion-port) + `packages/extension/src/audit/` (new:
  audit-viewer-model, audit-surface) — the options surfaces over the real
  `chrome.runtime.connectNative('vexel_companion')` session; mounted in
  `options.ts` with two new `options.html` sections.
- **New seams:** `PolicyStore` / `AuditStore` (companion, injected via
  `ServiceHostDeps`), `PolicyPort` / `AuditPort` (extension, transport-
  free), `planGrantPrompt` / `verifyAuditChain` (core, single-source copy
  and verdicts).

## Test + bench evidence

- `pnpm test:unit` — 2880 passed, 2 skipped, exit 0 (the M74 suites: 17
  core grant tests + 14 companion policy tests; the M75 suites: 12 core
  audit tests + 12 companion audit tests).
- `pnpm test:dom` — 501 tests across 70 files, exit 0 (the new
  policy-surface and audit-surface DOM suites: 5 + 7 tests).
- `pnpm test:contracts` — 77 passed. `pnpm typecheck` — exit 0.
  `pnpm fmt:check` + `pnpm lint` — clean, zero warnings.
- `pnpm bench` chain gains `packages/companion/bench/policy.bench.ts`
  (decision p95 0.0004 ms vs the 0.05 ms budget; check shape 0.0005 ms vs
  0.2 ms) and `packages/companion/bench/audit.bench.ts` (verify-chain 190.5
  ms p95 over a real 5k persisted chain vs the 500 ms budget; viewer tail
  18.64 ms p95 over a 100k memory store vs the 50 ms budget).
- `pnpm i18n:check` — PASS (690 new catalog strings filled across all 24
  locales by `scripts/fill-m74-m75-translations.py`).

## Docs drift fixed + micro-debt cleaned

- `packages/extension/test/unit/privacy-inventory.test.ts` — the M20
  storage-key scan treated the Native-Messaging host name literal as a
  chrome.storage key; the guard now subtracts `connectNative('<name>')`
  literals (storage keys still fail the scan).
- Three palette-search section labels ("Matches", "Symbols", "No search
  matches to attach") were extracted but never cataloged since M72 — they
  ride the M74/M75 fill script.

## New examples and how to run

- `node examples/capability-policy.mts` — the M74 surface end to end:
  E_GRANT denial, check preview, once consumed, session grant, persisted
  always grant, immediate revoke, managed lock.
- `node examples/audit-log.mts` — the M75 log end to end: audited actions,
  newest-first tail filters, verify-chain, the tamper demo (brokenAt 2),
  JSONL export, retention trim.

## Remaining gaps / risks

- The bridge HTTP surface does not enforce grants (M74 scopes the
  companion as the enforcement point); a bridge-side policy engine would
  need its own milestone decision.
- `fs.writeConfirm` / `fs.undo` ride the original grant's decision —
  documented in the module header; a stricter per-call policy needs plan
  metadata plumbing through the M17 pipeline.
- The managed lock is the placeholder M74 names; the real managed-policy
  formats are M149.
- Perf smoke tests (secrets/tokens 100 kB scans) are timing-sensitive on
  loaded machines; they pass in isolation here and pin their real budgets
  in the benches.

Per-file history lives on `feat/m74-m75-policy-audit`.
'''
import os
os.makedirs('.github', exist_ok=True)
open('.github/pr-body.md', 'w', encoding='utf-8').write(pr_body)

# ship.toml
blocks = []
for path, message in FILES_ORDER:
    msg = message
    if msg.startswith('feat(companion): the E_GRANT enforcement'):
        msg = 'feat(companion): the E_GRANT gate and capability/audit wire methods'
    if len(msg) > 72:
        raise SystemExit('subject too long: ' + msg)
    blocks.append('[[commit]]\nmessage = "' + msg + '"\nfiles = ["' + path + '"]\n')

toml = '''[delivery]
branch = "feat/m74-m75-policy-audit"
pr_title = "feat: capability grants, policy enforcement and audit log (M74/M75)"
pr_body = ".github/pr-body.md"
base_commit = "''' + base + '''"

''' + '\n'.join(blocks)
open('ship.toml', 'w', encoding='utf-8').write(toml)
print('ship.toml blocks:', len(blocks))
print('dirty files:', len(dirty_files))
print('base:', base)
