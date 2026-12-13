#!/usr/bin/env python3
"""Generate ship.toml at the repo root for the M91/M92 cycle: one
[[commit]] block per dirty file (git status modifications + untracked
additions, untracked directories expanded to their files), excluding the
gitignored ship.toml/.github/pr-body.md themselves. Messages describe
each file's specific change; blocks are ordered so dependencies land
first (core module -> tests -> bench -> wire-up -> i18n -> docs)."""
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
EXCLUDED = {'ship.toml', '.github/pr-body.md'}

status = subprocess.run(['git', 'status', '--porcelain'], cwd=REPO, capture_output=True, text=True).stdout
files: list[str] = []
for line in status.splitlines():
    if len(line) < 4:
        continue
    path = line[3:].strip().strip('"')
    if not path or path in EXCLUDED:
        continue
    if path.endswith('/'):
        for f in sorted(REPO.joinpath(path).rglob('*')):
            if f.is_file():
                files.append(f.relative_to(REPO).as_posix())
    else:
        files.append(path)

base = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=REPO, capture_output=True, text=True).stdout.strip()

M = {
  'packages/core/src/skill-suggest.ts': 'feat(core): the M91 skill suggestion engine and auto-rules',
  'packages/core/test/skill-suggest.test.ts': 'test(core): the M91 acceptance tests pin the three criteria',
  'packages/core/bench/skill-suggest.bench.ts': 'perf(core): the M91 suggestion-path budgets',
  'packages/core/src/project-instructions.ts': 'feat(core): the M92 project-instructions planner',
  'packages/core/test/project-instructions.test.ts': 'test(core): the M92 acceptance tests pin the three criteria',
  'packages/core/bench/project-instructions.bench.ts': 'perf(core): the M92 planning budgets',
  'packages/core/src/index.ts': 'feat(core): export the M91/M92 modules',
  'packages/core/test/fixtures/project-instructions/monorepo/AGENTS.md': 'test(core): the M92 fixture monorepo root instructions',
  'packages/core/test/fixtures/project-instructions/monorepo/CLAUDE.md': 'test(core): the M92 fixture monorepo CLAUDE.md',
  'packages/core/test/fixtures/project-instructions/monorepo/GEMINI.md': 'test(core): the M92 fixture monorepo GEMINI.md',
  'packages/core/test/fixtures/project-instructions/monorepo/.cursorrules': 'test(core): the M92 fixture monorepo cursor rules',
  'packages/core/test/fixtures/project-instructions/monorepo/packages/app/AGENTS.md': 'test(core): the M92 fixture nested scope instructions',
  'packages/core/test/fixtures/project-instructions/monorepo/packages/app/README.md': 'test(core): the M92 fixture non-instruction file',
  'packages/extension/src/storage/namespaces.ts': 'feat(extension): the M91 skill-suggest state store',
  'packages/extension/src/features/skill-suggest.ts': 'feat(extension): the M91 suggestion chip over the core engine',
  'packages/extension/src/features/project-instructions.ts': 'feat(extension): the M92 ingestion surface over the core planner',
  'packages/extension/src/features/registry.ts': 'feat(extension): register the M91/M92 features with kill switches',
  'packages/extension/src/settings/schema.ts': 'feat(extension): the M91/M92 settings leaves',
  'packages/extension/test/dom/skill-suggest.dom.test.ts': 'test(extension): the M91 chip DOM tests pin mute persistence',
  'packages/extension/test/dom/project-instructions.dom.test.ts': 'test(extension): the M92 panel DOM tests pin the trust gate',
  'examples/skill-suggest.mts': 'docs(examples): the M91 suggestion-chain example',
  'examples/project-instructions.mts': 'docs(examples): the M92 ingestion-chain example',
  'examples/README.md': 'docs(examples): index the M91/M92 examples',
  'packages/extension/src/locales/en/messages.po': 'feat(i18n): extract the M91/M92 catalog strings',
  'scripts/fill-m91-translations.py': 'build(scripts): the M91 translation fill script',
  'scripts/fill-m92-translations.py': 'build(scripts): the M92 translation fill script',
  'docs/adr/0083-skill-suggestions.md': 'docs(adr): the M91 rule-grammar and scoring decisions',
  'docs/adr/0084-project-instructions.md': 'docs(adr): the M92 trust and precedence decisions',
  'docs/adr/README.md': 'docs(adr): index the M91/M92 records',
  'AGENTS.md': 'docs(root): map the M91/M92 modules in AGENTS.md',
  'docs/privacy/inventory.yml': 'docs(privacy): the vexel:skill-suggest:v1 inventory entry',
  'PRIVACY.md': 'docs(privacy): regenerate from the M91 inventory entry',
  'store-listing.yml': 'docs(listing): regenerate the privacy section for M91',
  'docs/references/settings-fields.md': 'docs(settings): regenerate the settings-fields reference for M91/M92',
  'docs/references/storage-namespaces.md': 'docs(references): regenerate the storage-namespaces doc for M91',
  'docs/settings.md': 'docs(settings): regenerate the settings doc for M91/M92',
  'docs/site/assets/search-index.json': 'docs(site): regenerate the docs site for M91/M92',
  'docs/site/index.html': 'docs(site): regenerate the docs site for M91/M92',
  'docs/site/reference/settings-fields.html': 'docs(site): regenerate the settings-fields page for M91/M92',
  'docs/site/reference/storage-namespaces.html': 'docs(site): regenerate the storage-namespaces page for M91',
  '.changeset/m91-skill-suggest.md': 'chore(changeset): M91 release notes',
  '.changeset/m92-project-instructions.md': 'chore(changeset): M92 release notes',
  'package.json': 'build(root): add the M91/M92 benches to the chain',
  'scripts/gen-ship-toml-m9192.py': 'build(scripts): the ship.toml generator for the M91/M92 cycle',
  'packages/core/test/skill-registry.test.ts': 'test(core): drop the unused M90 import (lint debt)',
}
for locale in ('ar', 'cs', 'de', 'es', 'fr', 'he', 'hi', 'id', 'it', 'ja', 'ko', 'nl', 'pl', 'pt-BR', 'pt-PT', 'ru', 'sv', 'th', 'tr', 'uk', 'vi', 'zh-CN', 'zh-TW'):
    M['packages/extension/src/locales/' + locale + '/messages.po'] = 'feat(i18n): fill the M91/M92 catalog strings (' + locale + ')'

missing = [f for f in files if f not in M]
if missing:
    raise SystemExit('no commit message mapped for:\n  ' + '\n  '.join(missing))
unused = [f for f in M if f not in files]
if unused:
    raise SystemExit('mapped but not dirty:\n  ' + '\n  '.join(unused))

ordered = sorted(files, key=lambda f: list(M.keys()).index(f))

out = ['[delivery]',
       'branch = "feat/skill-suggest-project-instructions"',
       'pr_title = "feat: M91 skill suggestions and M92 project instructions"',
       'pr_body = ".github/pr-body.md"',
       'base_commit = "' + base + '"',
       '']
for f in ordered:
    out.append('[[commit]]')
    out.append('message = "' + M[f].replace('"', '\\"') + '"')
    out.append('files = ["' + f + '"]')
    out.append('')

(REPO / 'ship.toml').write_text('\n'.join(out), encoding='utf-8')
print('ship.toml written:', str(len(ordered)), 'commit blocks; base', base[:12])
