#!/usr/bin/env python3
"""Build ship.toml: one conventional commit per dirty file, dependency
ordered (core -> storage -> features -> wiring -> tests -> benches ->
docs -> locales -> examples -> scripts), and verify the ship.toml AI
constraints before writing (exactly-once union, subject <= 72, prefix
valid). Run from the repo root: python3 scripts/build-ship-toml.py
"""

BASE_COMMIT = "6538878ca006b877f85ae3ebc4c8e586e77b08e6"
BRANCH = "feat/security-lint-carryover"
PR_TITLE = "feat: security lint of AI code + thread carry-over (M120 M125)"
PR_BODY = ".github/pr-body.md"

# (file, commit subject) in dependency order.
COMMITS = [
    # M120 — the pure engine first.
    ("packages/core/src/security-lint.ts", "feat(core): add the M120 security lint engine"),
    ("packages/core/src/index.ts", "feat(core): export the M120 security-lint module"),
    ("packages/core/test/security-lint.test.ts", "test(core): pin the M120 lint engine and corpus gate"),
    # Shared storage seams (both milestones land on this file).
    (
        "packages/extension/src/storage/namespaces.ts",
        "feat(storage): add the security-lint and carry-over stores",
    ),
    # M120 extension surface + wiring.
    ("packages/extension/src/features/security-lint.ts", "feat(extension): add the M120 security lint surface"),
    ("packages/extension/src/features/registry.ts", "feat(extension): register the security lint and carry-over features"),
    ("packages/extension/src/settings/schema.ts", "feat(settings): add the M120 and M125 kill switches"),
    ("packages/extension/src/features/code-save.ts", "feat(code-save): warn at the apply gate on lint findings"),
    ("packages/extension/src/features/thread-library.ts", "feat(library): add the carriedFrom link field"),
    # M125 model + panel + wiring.
    ("packages/extension/src/features/thread-carryover.ts", "feat(extension): add the M125 carry-over model"),
    ("packages/extension/src/features/carryover-panel.ts", "feat(extension): add the M125 carry-over panel"),
    ("packages/extension/src/features/budget-panel.ts", "feat(budget-panel): open the M125 panel from the carry-over action"),
    ("packages/extension/src/background.ts", "feat(background): stamp carriedFrom on the fresh capture"),
    # Tests.
    ("packages/extension/test/unit/security-lint.test.ts", "test(extension): pin the M120 surface and apply gate"),
    ("packages/extension/test/dom/security-lint.dom.test.ts", "test(extension): pin the M120 findings footer"),
    ("packages/extension/test/unit/thread-carryover.test.ts", "test(extension): pin the M125 model criteria"),
    ("packages/extension/test/dom/carryover-panel.dom.test.ts", "test(extension): pin the M125 panel and insert"),
    # Benches + chain.
    ("packages/core/bench/security-lint.bench.ts", "test(repo): add the M120 lint bench to the chain"),
    ("packages/extension/bench/thread-carryover.bench.ts", "test(repo): add the M125 carry-over bench"),
    ("package.json", "build(repo): add the M120 and M125 benches to the chain"),
    # Docs.
    ("docs/settings.md", "docs(settings): regenerate after the M120 and M125 fields"),
    ("docs/references/settings-fields.md", "docs(references): regenerate the settings-fields reference"),
    ("docs/references/storage-namespaces.md", "docs(references): regenerate the storage-namespaces reference"),
    ("docs/privacy/inventory.yml", "docs(privacy): inventory the M120 and M125 storage keys"),
    ("PRIVACY.md", "docs(privacy): regenerate the policy from the inventory"),
    ("store-listing.yml", "docs(store): regenerate the privacy section"),
    ("docs/site/assets/search-index.json", "docs(site): regenerate the site build after M120 and M125"),
    ("docs/site/index.html", "docs(site): refresh the index page after M120 and M125"),
    ("docs/site/reference/settings-fields.html", "docs(site): refresh the settings-fields reference page"),
    ("docs/site/reference/storage-namespaces.html", "docs(site): refresh the storage-namespaces reference page"),
    ("docs/adr/0096-security-lint.md", "docs(adr): record the security lint decisions (M120)"),
    ("docs/adr/0097-thread-carryover.md", "docs(adr): record the carry-over decisions (M125)"),
    ("AGENTS.md", "docs(agents): map the M120 and M125 seams"),
    (".changeset/m120-security-lint.md", "docs(changeset): add the M120 security lint entry"),
    (".changeset/m125-thread-carryover.md", "docs(changeset): add the M125 carry-over entry"),
    # Locales (one commit per catalog).
    ("packages/extension/src/locales/en/messages.po", "docs(locales): the M120 and M125 surface strings (en)"),
    ("packages/extension/src/locales/ar/messages.po", "docs(locales): the M120 and M125 surface strings (ar)"),
    ("packages/extension/src/locales/cs/messages.po", "docs(locales): the M120 and M125 surface strings (cs)"),
    ("packages/extension/src/locales/de/messages.po", "docs(locales): the M120 and M125 surface strings (de)"),
    ("packages/extension/src/locales/es/messages.po", "docs(locales): the M120 and M125 surface strings (es)"),
    ("packages/extension/src/locales/fr/messages.po", "docs(locales): the M120 and M125 surface strings (fr)"),
    ("packages/extension/src/locales/he/messages.po", "docs(locales): the M120 and M125 surface strings (he)"),
    ("packages/extension/src/locales/hi/messages.po", "docs(locales): the M120 and M125 surface strings (hi)"),
    ("packages/extension/src/locales/id/messages.po", "docs(locales): the M120 and M125 surface strings (id)"),
    ("packages/extension/src/locales/it/messages.po", "docs(locales): the M120 and M125 surface strings (it)"),
    ("packages/extension/src/locales/ja/messages.po", "docs(locales): the M120 and M125 surface strings (ja)"),
    ("packages/extension/src/locales/ko/messages.po", "docs(locales): the M120 and M125 surface strings (ko)"),
    ("packages/extension/src/locales/nl/messages.po", "docs(locales): the M120 and M125 surface strings (nl)"),
    ("packages/extension/src/locales/pl/messages.po", "docs(locales): the M120 and M125 surface strings (pl)"),
    ("packages/extension/src/locales/pt-BR/messages.po", "docs(locales): the M120 and M125 surface strings (pt-BR)"),
    ("packages/extension/src/locales/pt-PT/messages.po", "docs(locales): the M120 and M125 surface strings (pt-PT)"),
    ("packages/extension/src/locales/ru/messages.po", "docs(locales): the M120 and M125 surface strings (ru)"),
    ("packages/extension/src/locales/sv/messages.po", "docs(locales): the M120 and M125 surface strings (sv)"),
    ("packages/extension/src/locales/th/messages.po", "docs(locales): the M120 and M125 surface strings (th)"),
    ("packages/extension/src/locales/tr/messages.po", "docs(locales): the M120 and M125 surface strings (tr)"),
    ("packages/extension/src/locales/uk/messages.po", "docs(locales): the M120 and M125 surface strings (uk)"),
    ("packages/extension/src/locales/vi/messages.po", "docs(locales): the M120 and M125 surface strings (vi)"),
    ("packages/extension/src/locales/zh-CN/messages.po", "docs(locales): the M120 and M125 surface strings (zh-CN)"),
    ("packages/extension/src/locales/zh-TW/messages.po", "docs(locales): the M120 and M125 surface strings (zh-TW)"),
    # Examples + the fill script + the style drift fix.
    ("examples/security-lint.mts", "docs(examples): the M120 lint walkthrough"),
    ("examples/thread-carryover.mts", "docs(examples): the M125 carry-over walkthrough"),
    ("examples/README.md", "docs(examples): index the M120 and M125 walkthroughs"),
    ("scripts/fill-m120-m125-translations.py", "chore(scripts): add the M120 and M125 translation filler"),
    ("scripts/build-ship-toml.py", "chore(scripts): add the ship manifest builder"),
    (
        "packages/companion/src/services/package-sanity.ts",
        "style(companion): collapse the fetch cleanup line",
    ),
]

PREFIXES = {"feat", "fix", "docs", "refactor", "perf", "chore", "build", "test", "ci", "style", "revert"}


def main() -> None:
    import subprocess
    import sys

    dirty = set(
        line[3:].strip() if line[2:3] == " " else line[2:].strip()
        for line in subprocess.check_output(["git", "status", "--porcelain"], text=True).splitlines()
        if line.strip() != ""
    )
    listed = [f for f, _ in COMMITS]
    problems = []
    # Union check: every dirty file exactly once, nothing extra.
    seen = set()
    for f in listed:
        if f in seen:
            problems.append("duplicate: " + f)
        seen.add(f)
    missing = dirty - seen
    extra = seen - dirty
    for f in sorted(missing):
        problems.append("dirty but unlisted: " + f)
    for f in sorted(extra):
        problems.append("listed but not dirty: " + f)
    # Message constraints.
    for f, msg in COMMITS:
        prefix = msg.split(":")[0].split("(")[0]
        if prefix not in PREFIXES:
            problems.append("bad prefix in: " + msg)
        if len(msg) > 72:
            problems.append("subject > 72 (%d): %s" % (len(msg), msg))
    if len(BASE_COMMIT) != 40:
        problems.append("base_commit not a 40-char sha")
    slug = BRANCH.split("/", 1)[1]
    if not (1 <= len(slug) <= 40) or slug != slug.lower():
        problems.append("slug invalid: " + slug)
    if len(PR_TITLE) > 72:
        problems.append("pr_title > 72")
    if problems:
        print("\n".join(problems))
        sys.exit(1)

    lines = [
        "# ship.toml — the delivery manifest (gitignored; validated by `ship validate`).",
        "# M120 (security lint) + M125 (thread carry-over): one conventional commit",
        "# per dirty file, dependency ordered (core -> wiring -> tests -> docs).",
        "",
        "[delivery]",
        'branch = "%s"' % BRANCH,
        'pr_title = "%s"' % PR_TITLE,
        'pr_body = "%s"' % PR_BODY,
        'base_commit = "%s"' % BASE_COMMIT,
        "",
    ]
    for f, msg in COMMITS:
        lines.append("[[commit]]")
        lines.append('message = "%s"' % msg)
        lines.append('files = ["%s"]' % f)
        lines.append("")
    open("ship.toml", "w", encoding="utf-8").write("\n".join(lines))
    print("ship.toml written:", len(COMMITS), "commits;", len(dirty), "dirty files")


if __name__ == "__main__":
    main()
