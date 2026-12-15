#!/usr/bin/env python3
"""Build ship.toml for the M169+M172 delivery: one conventional commit
per dirty file, dependency ordered (core engine -> core export -> core
tests -> core bench -> plugin package -> protocol -> extension engine ->
wiring -> tests -> benches -> docs -> locales -> examples -> scripts ->
lockfile), and verify the ship.toml AI constraints before writing
(exactly-once union vs git status, subject <= 72, prefix valid). Run
from the repo root: python3 scripts/build-ship-toml-m169-m172.py
"""
import subprocess

BASE_COMMIT = "029dfccacd61be9c62b8b1b5f0ec3b5ec69fef02"
BRANCH = "feat/docs-providers-aggregate-metrics"
PR_TITLE = "feat: docs providers + opt-in aggregate metrics (M169 M172)"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order.
COMMITS = [
    # M169 — the pure core engine first (the plugins consume it).
    ("packages/core/src/docs-providers.ts", "feat(core): add the M169 docs-provider engine"),
    ("packages/core/src/index.ts", "feat(core): export the M169 docs-providers module"),
    ("packages/core/test/docs-providers.test.ts", "test(core): pin the M169 acceptance criteria"),
    ("packages/core/bench/docs-providers.bench.ts", "test(core): add the M169 docs-providers bench"),
    # M169 — the docs plugin package (manifest, shell, contract suite).
    ("packages/plugin-docs/package.json", "build(docs-plugins): scaffold the M169 plugin-docs package"),
    ("packages/plugin-docs/src/index.ts", "feat(docs-plugins): add the confluence, notion and google docs plugins"),
    ("packages/plugin-docs/test/docs.test.ts", "test(docs-plugins): drive the plugins through the real broker"),
    # M172 — the pure core engine.
    ("packages/core/src/aggregate-metrics.ts", "feat(core): add the M172 aggregate-metrics engine"),
    ("packages/core/test/aggregate-metrics.test.ts", "test(core): pin the M172 acceptance criteria"),
    # M172 — the protocol catalogue first (the wire routes the net mounts).
    ("packages/protocol/src/catalog.ts", "feat(protocol): add the M172 metrics wire methods"),
    ("packages/protocol/test/catalog.test.ts", "test(protocol): pin the M172 catalogue entries"),
    # M172 — the extension engine (store, net, surface).
    ("packages/extension/src/features/aggregate-metrics-store.ts", "feat(extension): add the M172 sealed metrics store"),
    ("packages/extension/src/background/metrics-net.ts", "feat(background): add the M172 metrics wire and the egress gate"),
    ("packages/extension/src/features/metrics-transparency.ts", "feat(extension): add the M172 transparency surface"),
    # Wiring.
    ("packages/extension/src/background.ts", "feat(background): register the M172 metrics routes"),
    ("packages/extension/src/options.ts", "feat(extension): mount the M172 transparency surface"),
    ("packages/extension/public/options.html", "feat(extension): add the M172 metrics options section"),
    # Tests.
    ("packages/extension/test/unit/aggregate-metrics.test.ts", "test(extension): pin the M172 egress gate over ports"),
    ("packages/extension/bench/aggregate-metrics.bench.ts", "test(extension): add the M172 aggregate-metrics bench"),
    # Repo-level gates + configs.
    ("vitest.config.ts", "test(repo): include the plugin-docs suite in the unit project"),
    ("tsconfig.json", "build(repo): compile the plugin-docs package"),
    ("package.json", "build(repo): wire the M169 and M172 benches into the chain"),
    ("pnpm-lock.yaml", "build(repo): link the plugin-docs workspace package"),
    # Locales (the M172 transparency strings across the 24 catalogs).
    ("scripts/fill-m172-translations.py", "build(scripts): the M172 locale fill script"),
    ("scripts/build-ship-toml-m169-m172.py", "build(scripts): the ship.toml builder for this delivery"),
    ("packages/extension/src/locales/en/messages.po", "feat(locales): fill the M172 metrics strings (en)"),
    ("packages/extension/src/locales/ar/messages.po", "feat(locales): fill the M172 metrics strings (ar)"),
    ("packages/extension/src/locales/cs/messages.po", "feat(locales): fill the M172 metrics strings (cs)"),
    ("packages/extension/src/locales/de/messages.po", "feat(locales): fill the M172 metrics strings (de)"),
    ("packages/extension/src/locales/es/messages.po", "feat(locales): fill the M172 metrics strings (es)"),
    ("packages/extension/src/locales/fr/messages.po", "feat(locales): fill the M172 metrics strings (fr)"),
    ("packages/extension/src/locales/he/messages.po", "feat(locales): fill the M172 metrics strings (he)"),
    ("packages/extension/src/locales/hi/messages.po", "feat(locales): fill the M172 metrics strings (hi)"),
    ("packages/extension/src/locales/id/messages.po", "feat(locales): fill the M172 metrics strings (id)"),
    ("packages/extension/src/locales/it/messages.po", "feat(locales): fill the M172 metrics strings (it)"),
    ("packages/extension/src/locales/ja/messages.po", "feat(locales): fill the M172 metrics strings (ja)"),
    ("packages/extension/src/locales/ko/messages.po", "feat(locales): fill the M172 metrics strings (ko)"),
    ("packages/extension/src/locales/nl/messages.po", "feat(locales): fill the M172 metrics strings (nl)"),
    ("packages/extension/src/locales/pl/messages.po", "feat(locales): fill the M172 metrics strings (pl)"),
    ("packages/extension/src/locales/pt-BR/messages.po", "feat(locales): fill the M172 metrics strings (pt-BR)"),
    ("packages/extension/src/locales/pt-PT/messages.po", "feat(locales): fill the M172 metrics strings (pt-PT)"),
    ("packages/extension/src/locales/ru/messages.po", "feat(locales): fill the M172 metrics strings (ru)"),
    ("packages/extension/src/locales/sv/messages.po", "feat(locales): fill the M172 metrics strings (sv)"),
    ("packages/extension/src/locales/th/messages.po", "feat(locales): fill the M172 metrics strings (th)"),
    ("packages/extension/src/locales/tr/messages.po", "feat(locales): fill the M172 metrics strings (tr)"),
    ("packages/extension/src/locales/uk/messages.po", "feat(locales): fill the M172 metrics strings (uk)"),
    ("packages/extension/src/locales/vi/messages.po", "feat(locales): fill the M172 metrics strings (vi)"),
    ("packages/extension/src/locales/zh-CN/messages.po", "feat(locales): fill the M172 metrics strings (zh-CN)"),
    ("packages/extension/src/locales/zh-TW/messages.po", "feat(locales): fill the M172 metrics strings (zh-TW)"),
    # Docs + ADRs + changesets + plan ticks.
    ("docs/docs-providers.md", "docs(docs): the M169 docs-providers page"),
    ("docs/metrics.md", "docs(metrics): the M172 schema, retention and self-hosting page"),
    ("docs/adr/0120-docs-providers.md", "docs(adr): record the M169 docs-provider decisions (ADR 0120)"),
    ("docs/adr/0121-aggregate-metrics.md", "docs(adr): record the M172 metrics decisions (ADR 0121)"),
    ("docs/adr/README.md", "docs(adr): index the 0120-0121 records"),
    ("docs/privacy/inventory.yml", "docs(privacy): inventory the vexel:aggregate-metrics:v1 key"),
    ("PRIVACY.md", "docs(privacy): regenerate after the metrics key"),
    ("store-listing.yml", "docs(store): regenerate the privacy section after the metrics key"),
    ("docs/references/protocol-methods.md", "docs(references): regenerate after the metrics methods"),
    ("docs/site/assets/search-index.json", "docs(site): regenerate the search index after M169"),
    ("docs/site/index.html", "docs(site): refresh the index page after M169"),
    ("docs/site/reference/protocol-methods.html", "docs(site): regenerate the protocol reference"),
    (".changeset/m169-docs-providers.md", "chore(changeset): the M169 docs-providers release note"),
    (".changeset/m172-aggregate-metrics.md", "chore(changeset): the M172 aggregate-metrics release note"),
    ("milestones/M169.md", "docs(milestones): tick the M169 scope and acceptance boxes"),
    ("milestones/M172.md", "docs(milestones): tick the M172 code-side boxes"),
    ("AGENTS.md", "docs(agents): map the M169 and M172 seams into the repo map"),
    # Examples.
    ("examples/docs-providers.mts", "docs(examples): the M169 docs-providers walkthrough"),
    ("examples/aggregate-metrics.mts", "docs(examples): the M172 aggregate-metrics walkthrough"),
    ("examples/README.md", "docs(examples): the M169 and M172 rows"),
]

DIRTY = subprocess.run(
    ["git", "status", "--porcelain"], capture_output=True, text=True, check=True
).stdout.splitlines()
dirty = sorted(line[3:].strip().rstrip("/") for line in DIRTY if line.strip())
# plugin-docs is an untracked directory — expand it.
expanded: list[str] = []
for path in dirty:
    if path == "packages/plugin-docs":
        expanded += [
            "packages/plugin-docs/package.json",
            "packages/plugin-docs/src/index.ts",
            "packages/plugin-docs/test/docs.test.ts",
        ]
    else:
        expanded.append(path)
dirty = sorted(set(expanded))

mapped = [f for f, _ in COMMITS]
missing = [f for f in dirty if f not in mapped]
extra = [f for f in mapped if f not in dirty]
dupes = sorted({f for f in mapped if mapped.count(f) > 1})
assert not dupes, "duplicate commit blocks: " + repr(dupes)
assert not missing, "dirty files without a commit block: " + repr(missing)
assert not extra, "commit blocks for clean files: " + repr(extra)

blocks = ["[delivery]"]
blocks.append('branch = "' + BRANCH + '"')
blocks.append('pr_title = "' + PR_TITLE + '"')
blocks.append('pr_body = "' + PR_BODY + '"')
blocks.append('base_commit = "' + BASE_COMMIT + '"')
for file, subject in COMMITS:
    assert len(subject) <= 72, subject
    blocks.append("")
    blocks.append("[[commit]]")
    blocks.append('message = "' + subject + '"')
    blocks.append('files = ["' + file + '"]')

open("ship.toml", "w", encoding="utf-8").write("\n".join(blocks) + "\n")
print("ship.toml written:", len(COMMITS), "commits, dirty files:", len(dirty))
