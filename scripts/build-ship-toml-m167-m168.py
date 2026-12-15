#!/usr/bin/env python3
"""Build ship.toml for the M167+M168 delivery: one conventional commit
per dirty file, dependency ordered (core -> plugin package -> extension
engine -> wiring -> tests -> benches -> docs -> locales -> examples ->
scripts -> lockfile), and verify the ship.toml AI constraints before
writing (exactly-once union vs git status, subject <= 72, prefix
valid). Run from the repo root: python3 scripts/build-ship-toml-m167-m168.py
"""
import subprocess

BASE_COMMIT = "892864b50c33a999ec6b4a3a22747a81edbf64ff"
BRANCH = "feat/forge-context-tracker-plugins"
PR_TITLE = "feat: forge context providers + issue tracker plugins (M167 M168)"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order.
COMMITS = [
    # M168 — the pure core engine first (the plugins consume it).
    ("packages/core/src/issue-providers.ts", "feat(core): add the M168 issue-tracker provider engine"),
    ("packages/core/src/index.ts", "feat(core): export the M168 issue-providers module"),
    ("packages/core/test/issue-providers.test.ts", "test(core): pin the M168 planner and acceptance criteria"),
    ("packages/core/bench/issue-providers.bench.ts", "test(core): add the M168 issue-providers bench"),
    # M168 — the tracker plugin package (manifest, shell, contract suite).
    ("packages/plugin-trackers/package.json", "build(trackers): scaffold the M168 plugin-trackers package"),
    ("packages/plugin-trackers/src/index.ts", "feat(trackers): add the linear, jira and notion plugins"),
    ("packages/plugin-trackers/test/trackers.test.ts", "test(trackers): drive the plugins through the real broker"),
    ("vitest.config.ts", "test(repo): include the tracker plugins in the unit project"),
    # M167 — the pure forge engine.
    ("packages/extension/src/features/forge-context.ts", "feat(extension): add the M167 forge provider engine"),
    ("packages/extension/src/background/forge-net.ts", "feat(background): add the M167 forge handler and harvester"),
    ("packages/extension/src/features/forge-buttons.ts", "feat(extension): add the M167 forge menu"),
    ("packages/extension/src/features/forge-receiver.ts", "feat(extension): add the M167 forge insert receiver"),
    # Wiring.
    ("packages/extension/src/features/registry.ts", "feat(extension): register the forge menu and receiver"),
    ("packages/extension/src/background.ts", "feat(background): register the M167 forge handler"),
    ("packages/extension/src/settings/schema.ts", "feat(settings): add the features.forgeContext switch"),
    ("packages/extension/public/manifest.json", "feat(manifest): the forge matches and the ask-ai command"),
    # Tests.
    ("packages/extension/test/unit/forge-context.test.ts", "test(extension): pin the M167 acceptance criteria"),
    ("packages/extension/test/dom/forge-context.dom.test.ts", "test(extension): pin the M167 fixture corpus"),
    ("packages/extension/bench/forge-context.bench.ts", "test(extension): add the M167 forge bench"),
    # Repo-level gates + configs.
    ("tsconfig.json", "build(repo): compile the plugin-trackers package"),
    ("package.json", "build(repo): wire the M167 and M168 benches into the chain"),
    ("pnpm-lock.yaml", "build(repo): link the plugin-trackers workspace package"),
    # Micro-debt (pre-existing typecheck drift + fmt normalization).
    ("packages/extension/src/background/github-net.ts", "fix(background): make the tabs port calls null-safe"),
    ("packages/extension/src/features/github-context.ts", "fix(extension): widen the github planner refusal union"),
    ("packages/extension/test/unit/github-context.test.ts", "style(test): normalize the github quote formatting"),
    # Docs.
    ("docs/forge-context.md", "docs(forge): the M167 forge context page"),
    ("docs/issue-trackers.md", "docs(trackers): the M168 issue-trackers page"),
    ("docs/adr/0118-forge-context-providers.md", "docs(adr): record the M167 forge decisions (ADR 0118)"),
    ("docs/adr/0119-issue-tracker-plugins.md", "docs(adr): record the M168 tracker decisions (ADR 0119)"),
    ("docs/adr/README.md", "docs(adr): index the 0117-0119 records"),
    ("docs/settings.md", "docs(settings): regenerate after the forgeContext field"),
    ("docs/references/settings-fields.md", "docs(references): regenerate the settings-fields reference"),
    ("docs/site/index.html", "docs(site): refresh the index page after M167"),
    ("docs/site/reference/settings-fields.html", "docs(site): refresh the settings-fields reference page"),
    ("docs/site/assets/search-index.json", "docs(site): regenerate the search index after M167"),
    ("AGENTS.md", "docs(agents): map the M167 and M168 seams into the repo map"),
    # Locales (the M167 forge strings, one commit per catalog).
    ("packages/extension/src/locales/ar/messages.po", "feat(locales): the M167 forge strings in Arabic"),
    ("packages/extension/src/locales/cs/messages.po", "feat(locales): the M167 forge strings in Czech"),
    ("packages/extension/src/locales/de/messages.po", "feat(locales): the M167 forge strings in German"),
    ("packages/extension/src/locales/en/messages.po", "feat(locales): the M167 forge strings in English"),
    ("packages/extension/src/locales/es/messages.po", "feat(locales): the M167 forge strings in Spanish"),
    ("packages/extension/src/locales/fr/messages.po", "feat(locales): the M167 forge strings in French"),
    ("packages/extension/src/locales/he/messages.po", "feat(locales): the M167 forge strings in Hebrew"),
    ("packages/extension/src/locales/hi/messages.po", "feat(locales): the M167 forge strings in Hindi"),
    ("packages/extension/src/locales/id/messages.po", "feat(locales): the M167 forge strings in Indonesian"),
    ("packages/extension/src/locales/it/messages.po", "feat(locales): the M167 forge strings in Italian"),
    ("packages/extension/src/locales/ja/messages.po", "feat(locales): the M167 forge strings in Japanese"),
    ("packages/extension/src/locales/ko/messages.po", "feat(locales): the M167 forge strings in Korean"),
    ("packages/extension/src/locales/nl/messages.po", "feat(locales): the M167 forge strings in Dutch"),
    ("packages/extension/src/locales/pl/messages.po", "feat(locales): the M167 forge strings in Polish"),
    ("packages/extension/src/locales/pt-BR/messages.po", "feat(locales): the M167 forge strings in Brazilian Portuguese"),
    ("packages/extension/src/locales/pt-PT/messages.po", "feat(locales): the M167 forge strings in European Portuguese"),
    ("packages/extension/src/locales/ru/messages.po", "feat(locales): the M167 forge strings in Russian"),
    ("packages/extension/src/locales/sv/messages.po", "feat(locales): the M167 forge strings in Swedish"),
    ("packages/extension/src/locales/th/messages.po", "feat(locales): the M167 forge strings in Thai"),
    ("packages/extension/src/locales/tr/messages.po", "feat(locales): the M167 forge strings in Turkish"),
    ("packages/extension/src/locales/uk/messages.po", "feat(locales): the M167 forge strings in Ukrainian"),
    ("packages/extension/src/locales/vi/messages.po", "feat(locales): the M167 forge strings in Vietnamese"),
    ("packages/extension/src/locales/zh-CN/messages.po", "feat(locales): the M167 forge strings in Simplified Chinese"),
    ("packages/extension/src/locales/zh-TW/messages.po", "feat(locales): the M167 forge strings in Traditional Chinese"),
    # Examples + tooling + release note.
    ("examples/forge-context.mts", "docs(examples): the M167 forge-context walkthrough"),
    ("examples/issue-trackers.mts", "docs(examples): the M168 issue-trackers walkthrough"),
    ("examples/README.md", "docs(examples): the M167 and M168 rows"),
    ("scripts/fill-m167-translations.py", "build(scripts): the M167 locale fill script"),
    ("scripts/build-ship-toml-m167-m168.py", "build(scripts): the ship.toml builder for this delivery"),
    (".changeset/m167-forge-providers.md", "chore(changeset): the M167 forge-providers release note"),
    (".changeset/m168-issue-tracker-plugins.md", "chore(changeset): the M168 tracker-plugins release note"),
]

LOCALES = [c for c in COMMITS if "/locales/" in c[0]]
assert len(LOCALES) == 24, len(LOCALES)


def git_dirty() -> set[str]:
    out = subprocess.run(
        ["git", "status", "--porcelain"], capture_output=True, text=True, check=True
    ).stdout
    files = set()
    for line in out.splitlines():
        status, path = line[:2], line[3:].strip()
        if path.endswith("/"):
            # Untracked directory: expand to its tracked-in-future contents.
            expanded = subprocess.run(
                ["git", "ls-files", "--others", "--exclude-standard", path],
                capture_output=True,
                text=True,
                check=True,
            ).stdout
            files.update(expanded.splitlines())
        else:
            files.add(path)
    return files


def main() -> None:
    dirty = git_dirty()
    listed = [f for f, _ in COMMITS]
    missing = sorted(dirty - set(listed))
    extra = sorted(set(listed) - dirty)
    assert not missing, "dirty files not listed: " + repr(missing)
    assert not extra, "listed files not dirty: " + repr(extra)
    assert len(listed) == len(set(listed)), "a file is listed twice"
    assert len(listed) == len(dirty), f"count mismatch: {len(listed)} vs {len(dirty)}"
    for f, subject in COMMITS:
        assert len(subject) <= 72, (subject, len(subject))
        prefix = subject.split(":")[0].split("(")[0]
        assert prefix in ("feat", "fix", "docs", "refactor", "perf", "chore", "build", "test", "ci", "style", "revert"), subject
    blocks = []
    blocks.append("[delivery]")
    blocks.append('branch = "' + BRANCH + '"')
    blocks.append('pr_title = "' + PR_TITLE + '"')
    blocks.append('pr_body = "' + PR_BODY + '"')
    blocks.append('base_commit = "' + BASE_COMMIT + '"')
    for f, subject in COMMITS:
        blocks.append("")
        blocks.append("[[commit]]")
        blocks.append('message = "' + subject + '"')
        blocks.append('files = ["' + f + '"]')
    blocks.append("")
    out = "\n".join(blocks)
    open("ship.toml", "w").write(out)
    print("wrote ship.toml with", len(COMMITS), "commit blocks,", len(dirty), "dirty files matched")


if __name__ == "__main__":
    main()
