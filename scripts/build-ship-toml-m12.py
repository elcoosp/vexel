#!/usr/bin/env python3
"""Build ship.toml for the M12 delivery: one conventional commit per dirty
file, dependency ordered (matrix engine -> release-cut builders -> tests ->
bench -> CLIs -> changeset -> generated docs -> evidence -> config wiring ->
example -> docs -> milestone -> builder), and verify the ship.toml AI
constraints before writing (exactly-once union vs `git status`, subject
<= 72, valid prefix). Run from the repo root:
python3 scripts/build-ship-toml-m12.py
"""
import subprocess
import re

BASE_COMMIT = "db35f1df42bf1c1cc3cbba90aea904bd14847d04"
BRANCH = "feat/release-cut-v040-m12"
PR_TITLE = "feat: v0.4.0 release cut and upgrade matrix (M12)"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order: the engines land first (the
# tests/CLIs/docs consume them), then the tests, then the changeset that the
# generated notes count, then the generated docs + evidence, then wiring,
# example, docs and the release note.
COMMITS = [
    # The matrix engine first (the tests and the example import it).
    ("packages/testkit/src/extension-upgrade/upgrade-matrix.ts",
     "feat(testkit): add the M12 extension upgrade matrix"),
    # The release-cut builders (the CLIs + docs-match tests import them).
    ("packages/testkit/src/release-cut/release-notes.ts",
     "feat(testkit): add the M12 release-notes builder"),
    ("packages/testkit/src/release-cut/architecture-doc.ts",
     "feat(testkit): add the M12 architecture-doc builder"),
    # Tests.
    ("packages/testkit/test/extension-upgrade.test.ts",
     "test(testkit): pin the M12 upgrade matrix acceptance"),
    ("packages/testkit/test/release-cut.test.ts",
     "test(testkit): pin the M12 docs-match contracts"),
    ("packages/testkit/bench/extension-upgrade.bench.ts",
     "test(testkit): add the M12 upgrade bench"),
    # The CLIs over the builders.
    ("scripts/generate-release-notes.ts",
     "feat(scripts): add the M12 release-notes CLI"),
    ("scripts/generate-architecture-doc.ts",
     "feat(scripts): add the M12 architecture CLI"),
    # The changeset lands BEFORE the generated docs count it.
    (".changeset/m12-release-cut.md",
     "chore(changeset): release-note the M12 cut"),
    # Generated, deterministic artifacts.
    ("docs/releases/v0.4.0-notes.md",
     "docs(releases): generate the M12 release notes"),
    ("docs/architecture.md",
     "docs(architecture): generate the M12 overview"),
    ("docs/releases/v0.4.0-release-checks.md",
     "docs(releases): record the M12 release checks"),
    # Config wiring.
    ("tsconfig.json",
     "build(repo): reach the lingui shim for the M12 chains"),
    ("package.json",
     "build(repo): wire the M12 scripts and bench entry"),
    # Example + docs.
    ("examples/extension-upgrade.mts",
     "feat(examples): add the M12 upgrade walkthrough"),
    ("examples/README.md",
     "docs(examples): index the M12 walkthrough"),
    ("AGENTS.md",
     "docs(agents): map the M12 seams into the package map"),
    ("docs/testing.md",
     "docs(testing): pin the M12 upgrade matrix contract"),
    ("milestones/M12.md",
     "docs(milestones): tick the M12 code-side boxes"),
    ("scripts/build-ship-toml-m12.py",
     "build(scripts): the ship.toml builder for this delivery"),
]

PREFIX = re.compile(r"^(feat|fix|docs|refactor|perf|chore|build|test|ci|style|revert)(\([^)]*\))?: .+$")

# --- Constraint verification before writing ------------------------------- #
status = subprocess.run(["git", "status", "--porcelain", "-uall"],
                        capture_output=True, text=True).stdout
dirty = set()
for line in status.splitlines():
    path = line[3:].strip().rstrip("/")
    dirty.add(path)

listed = [f for f, _ in COMMITS]
assert len(listed) == len(set(listed)), "a file is listed twice"
missing = dirty - set(listed)
extra = set(listed) - dirty
assert not missing, f"dirty files not listed: {sorted(missing)}"
assert not extra, f"listed files not dirty: {sorted(extra)}"
assert re.fullmatch(r"[0-9a-f]{40}", BASE_COMMIT), "base_commit must be a 40-char sha"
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
