#!/usr/bin/env python3
"""Build ship.toml for the M174 delivery: one conventional commit per dirty
file, dependency ordered (core engine -> export -> tests -> bench -> SR
CLI -> publisher -> committed artifacts -> real-seam fixes -> CI/wiring ->
example -> docs -> milestone -> changeset), and verify the ship.toml AI
constraints before writing (exactly-once union vs `git status`, subject
<= 72, valid prefix). Run from the repo root:
python3 scripts/build-ship-toml-m174.py
"""
import subprocess
import re

BASE_COMMIT = "95315631223dda917cfefe078a99c2da07d612b9"
BRANCH = "feat/a11y-conformance-m174"
PR_TITLE = "feat: a11y conformance program and sweep (M174)"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order: the engine lands first (its
# consumers import it), then the tests, then the evidence artifacts, then
# the real-seam fixes, then wiring, docs and the release note.
COMMITS = [
    # M174 — the pure engine first (everything else consumes it).
    ("packages/core/src/a11y-conformance.ts", "feat(core): add the M174 a11y-conformance engine"),
    ("packages/core/src/index.ts", "feat(core): export the M174 a11y-conformance module"),
    ("packages/core/test/a11y-conformance.test.ts", "test(core): pin the M174 acceptance criteria"),
    ("packages/core/bench/a11y-conformance.bench.ts", "test(core): add the M174 conformance bench"),
    ("packages/core/test/env.test.ts", "test(core): strip string literals in the M1 boundary scan"),
    # The CLIs over the engine.
    ("scripts/a11y-sr-matrix.ts", "feat(scripts): add the M174 SR matrix CLI"),
    ("scripts/a11y-report.ts", "feat(scripts): add the M174 fail-closed VPAT publisher"),
    # The committed evidence (generated, deterministic).
    ("docs/a11y/axe-results.json", "docs(a11y): commit the M174 all-surfaces sweep artifact"),
    ("docs/a11y/sr-matrix.json", "docs(a11y): commit the honest pending SR results file"),
    ("docs/a11y/remediation.json", "docs(a11y): seed the M174 remediation tracker"),
    ("docs/a11y/vpat.json", "docs(a11y): commit the M174 VPAT machine twin"),
    ("docs/a11y/vpat-wcag.md", "docs(a11y): publish the M174 VPAT/ACR"),
    # The real-seam harness + the fixes the sweep surfaced.
    ("packages/extension/test/browser/run-browser.ts", "test(extension): sweep every M174 surface in the browser suite"),
    ("packages/extension/public/fs-host.html", "fix(extension): load the built fs-host bundle in the pick window"),
    ("packages/extension/public/vault.html", "fix(extension): load the built vault bundle offscreen"),
    ("packages/extension/public/options.html", "fix(extension): the M174 hint contrast and override-list semantics"),
    ("packages/extension/src/options.ts", "fix(extension): name every settings control via for/id (M174)"),
    ("packages/extension/src/features/thread-rail.ts", "fix(extension): the M174 rail badge and empty-state contrast"),
    # Wiring.
    (".github/workflows/ci.yml", "ci(repo): wire the M174 a11y sweep and freshness gate"),
    ("package.json", "build(repo): add the M174 a11y scripts and bench entry"),
    ("docs/bundle-budgets.md", "build(repo): the M174 measured bundle rows"),
    ("README.md", "build(repo): the M174 build-output numbers"),
    # Example + docs.
    ("examples/a11y-conformance.mts", "feat(examples): add the M174 conformance walkthrough"),
    ("examples/README.md", "docs(examples): index the M174 walkthrough"),
    ("AGENTS.md", "docs(agents): map the M174 seams into the package map"),
    ("docs/testing.md", "docs(testing): pin the M174 accessibility sweep contract"),
    ("milestones/M174.md", "docs(milestones): tick the M174 code-side boxes"),
    (".changeset/m174-a11y-conformance.md", "chore(changeset): the M174 release note"),
    ("scripts/build-ship-toml-m174.py", "build(scripts): the ship.toml builder for this delivery"),
]

PREFIX = re.compile(r"^(feat|fix|docs|refactor|perf|chore|build|test|ci|style|revert)(\([^)]*\))?: .+$")

# --- Constraint verification before writing -------------------------------
status = subprocess.run(["git", "status", "--porcelain", "-uall"], capture_output=True, text=True).stdout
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
open("ship.toml", "w").write("\n".join(out).rstrip("\n") + "\n")
print(f"ship.toml written: {len(COMMITS)} commits, union check clean")
