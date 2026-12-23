#!/usr/bin/env python3
"""Build ship.toml for the M26 delivery: one conventional commit per dirty
file, dependency ordered (the gate module -> the test pinning it -> the
stryker configs -> the reducers -> tests -> artifacts -> docs -> wiring ->
example -> changeset -> milestone -> builder), and verify the ship.toml AI
constraints before writing (exactly-once union vs `git status --porcelain
-uall`, subject <= 72, valid prefix, 40-char base_commit). Run from the
repo root: python3 scripts/build-ship-toml-m26.py
"""
import subprocess
import re

BASE_COMMIT = "329d9842c469807969f7c0d81759ecc0ca213d49"
BRANCH = "feat/m26-mutation-gate"
PR_TITLE = "feat: the M26 mutation-score gate over core and repair"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order: the gate engine first (the
# reducers/tests/artifacts consume it), then the stryker configs, the
# reducers, the killer tests, the generated artifacts, docs, wiring,
# example, changeset, milestone, builder.
COMMITS = [
    # The gate engine (everything else imports it).
    ("packages/testkit/src/mutation/gate.ts",
     "feat(testkit): add the M26 mutation-gate contract"),
    # The test that pins the row (RED first, then green on the artifacts).
    ("packages/testkit/test/mutation-gate.test.ts",
     "test(testkit): pin the M26 score-gate acceptance"),
    # Stryker configs.
    ("packages/core/stryker.config.json",
     "build(core): scope the M26 mutation run to the goal surfaces"),
    ("packages/extension/stryker.config.json",
     "build(extension): add the M26 repair-primitives mutation config"),
    ("packages/extension/vitest.mutation.config.ts",
     "build(extension): the M26 repair mutation vitest config"),
    ("packages/extension/test/mutation-setup.ts",
     "test(extension): the M26 instrumented fast-check budget"),
    # Reducers.
    ("scripts/mutation-summary.ts",
     "feat(scripts): add the M26 mutation-score reducer"),
    ("scripts/mutation-triage.ts",
     "feat(scripts): add the M26 survivors-triage generator"),
    # Killer suites (the score moved 65.81 -> 75.56 with these).
    ("packages/core/test/m26-killers-patch.test.ts",
     "test(core): the M26 patch-surface survivor killers"),
    ("packages/core/test/m26-killers-core.test.ts",
     "test(core): the M26 parser-policy survivor killers"),
    # The committed artifact + triage doc.
    ("docs/mutation/core.json",
     "docs(mutation): record the measured M26 core score"),
    ("docs/audits/m26-mutation-triage.md",
     "docs(audits): generate the M26 survivors triage"),
    # Docs.
    ("docs/adr/0017-property-fuzz-mutation-programme.md",
     "docs(adr): record the measured M26 mutation ladders"),
    ("AGENTS.md",
     "docs(agents): add the M26 mutation bar to the pyramid"),
    ("examples/README.md",
     "docs(examples): index the M26 mutation-gate walkthrough"),
    # Wiring.
    ("package.json",
     "build(repo): wire the M26 mutation scripts and stryker deps"),
    ("pnpm-lock.yaml",
     "build(repo): lock the M26 stryker devDependencies"),
    ("tsconfig.json",
     "build(repo): reach the M26 extension mutation config"),
    (".gitignore",
     "build(repo): ignore the M26 mutation runtime artifacts"),
    # Example.
    ("examples/mutation-gate.mts",
     "feat(examples): add the M26 mutation-gate walkthrough"),
    # Changeset before the milestone counts it.
    (".changeset/m26-mutation-gate.md",
     "chore(changeset): release-note the M26 mutation gate"),
    # Milestone ticks.
    ("milestones/M26.md",
     "docs(milestones): tick the M26 core mutation rows"),
    # The builder itself.
    ("scripts/build-ship-toml-m26.py",
     "build(scripts): the ship.toml builder for this delivery"),
]

PREFIX = re.compile(r"^(feat|fix|docs|refactor|perf|chore|build|ci|style|revert|test)(\([^)]*\))?: .+$")

status = subprocess.run(["git", "status", "--porcelain", "-uall"],
                        capture_output=True, text=True).stdout
dirty = set()
for line in status.splitlines():
    path = line[3:].strip()
    dirty.add(path)

listed = [f for f, _ in COMMITS]
assert len(listed) == len(set(listed)), "a file is listed twice"
missing = dirty - set(listed)
extra = set(listed) - dirty
assert not missing, f"dirty files not listed: {sorted(missing)}"
assert not extra, f"listed files not dirty: {sorted(extra)}"
assert re.fullmatch(r"[0-9a-f]{40}", BASE_COMMIT), "base_commit must be a 40-char sha"
assert len(PR_TITLE) <= 72 and PREFIX.match(PR_TITLE), "bad pr_title"
for f, subject in COMMITS:
    assert len(subject) <= 72, f"subject too long ({len(subject)}): {subject}"
    assert PREFIX.match(subject), f"bad conventional subject: {subject}"

out = []
out.append("[delivery]")
out.append(f'branch = "{BRANCH}"')
out.append(f'pr_title = "{PR_TITLE}"')
out.append(f'pr_body = "{PR_BODY}"')
out.append(f'base_commit = "{BASE_COMMIT}"')
out.append("")
for f, subject in COMMITS:
    out.append("[[commit]]")
    out.append(f'message = "{subject}"')
    out.append(f'files = ["{f}"]')
    out.append("")

open("ship.toml", "w").write("\n".join(out))
print(f"ship.toml written: {len(COMMITS)} commits, {len(dirty)} dirty files — union verified")
