#!/usr/bin/env python3
"""Generate ship.toml at the repo root: one [[commit]] block per dirty file
(git ls-files modifications + untracked additions, excluding the gitignored
ship.toml/.github/pr-body.md themselves), with per-file conventional commit
messages ordered so dependencies land first (trait → impl → test → wire →
docs)."""
import subprocess
from pathlib import Path

REPO = Path(__file__).resolve().parent.parent
EXCLUDED = {'ship.toml', '.github/pr-body.md'}

status = subprocess.run(['git', 'status', '--porcelain'], cwd=REPO, capture_output=True, text=True).stdout
files = []
for line in status.splitlines():
    if len(line) < 4:
        continue
    path = line[3:].strip().strip('"')
    if not path or path in EXCLUDED:
        continue
    files.append(path)

base = subprocess.run(['git', 'rev-parse', 'HEAD'], cwd=REPO, capture_output=True, text=True).stdout.strip()


def message_for(path: str) -> str:
    # Order + message by dependency: pure modules → tests → benches →
    # protocol/wire → background/panel wiring → storage/settings → docs →
    # tooling.
    if path == 'packages/extension/src/features/embeddings.ts':
        return 'feat(extension): add the M106 pure embedding layer + int8 store seam'
    if path == 'packages/extension/src/features/embeddings-worker.ts':
        return 'feat(extension): add the M106 engine Worker transport body'
    if path == 'packages/extension/src/features/embeddings-manager.ts':
        return 'feat(extension): add the M106 background embeddings manager over ports'
    if path == 'packages/extension/src/features/library-search.ts':
        return 'feat(extension): add the M109 pure library search + hybrid fusion seam'
    if path == 'packages/extension/src/features/thread-library-panel.ts':
        return 'fix(extension): render the library search input + M109 surface'
    if path == 'packages/extension/src/features/embeddings-manager-panel.ts':
        return 'feat(extension): add the M106 embedding model manager dialog'
    if path == 'packages/extension/src/options.ts':
        return 'feat(extension): mount the embeddings model manager in the options page'
    if path == 'packages/extension/public/options.html':
        return 'feat(extension): add the Manage embeddings row to the options AI section'
    if path == 'packages/extension/src/background.ts':
        return 'feat(extension): wire the embeddings + library.search routes'
    if path == 'packages/extension/src/storage/namespaces.ts':
        return 'feat(extension): add the sealed vexel:embeddings:v1 namespace (M106)'
    if path == 'packages/extension/src/settings/schema.ts':
        return 'feat(extension): add the embeddings.enabled settings opt-in (M106)'
    if path == 'packages/protocol/src/catalog.ts':
        return 'feat(protocol): add embeddings.* and library.search routes'
    if path == 'packages/protocol/test/catalog.test.ts':
        return 'test(protocol): pin the new embeddings and library.search catalog routes'
    if path == 'packages/extension/test/unit/embeddings.test.ts':
        return 'test(extension): pin the M106 embeddings acceptance tables (RED→GREEN)'
    if path == 'packages/extension/test/unit/library-search.test.ts':
        return 'test(extension): pin the M109 search tables + semantic eval (RED→GREEN)'
    if path == 'packages/extension/test/dom/embeddings-manager.dom.test.ts':
        return 'test(extension): pin the M106 model manager panel progress on the DOM'
    if path == 'packages/extension/test/dom/m109-library-search.dom.test.ts':
        return 'test(extension): pin the M109 snippet highlights on the DOM'
    if path == 'packages/extension/bench/embeddings.bench.ts':
        return 'perf(extension): add the M106 embeddings throughput bench'
    if path == 'packages/extension/bench/library-search.bench.ts':
        return 'perf(extension): add the M109 library-search bench over 5k threads'
    if path == 'package.json':
        return 'build(bench): add the M106/M109 benches to the chain'
    if path == '.changeset/m106-embeddings.md':
        return 'chore(changeset): add the M106 release note'
    if path == '.changeset/m109-library-search.md':
        return 'chore(changeset): add the M109 release note'
    if path == 'docs/adr/0036-local-embeddings.md':
        return 'docs(adr): record the M106 local embeddings decision'
    if path == 'docs/adr/0037-library-search.md':
        return 'docs(adr): record the M109 library search decision'
    if path == 'docs/adr/README.md':
        return 'docs(adr): index the 0036-0037 records'
    if path == 'docs/privacy/inventory.yml':
        return 'docs(privacy): inventory the vexel:embeddings:v1 key'
    if path == 'PRIVACY.md':
        return 'docs(privacy): regenerate the inventory region'
    if path == 'store-listing.yml':
        return 'chore(store): regenerate the privacy section'
    if path == 'docs/settings.md':
        return 'docs(settings): regenerate from the embeddings schema'
    if path == 'AGENTS.md':
        return 'docs(agents): map the M106/M109 modules + bench gates'
    if path == 'examples/README.md':
        return 'docs(examples): add the M106/M109 example entries'
    if path == 'examples/embeddings.mts':
        return 'docs(examples): add the M106 embeddings example'
    if path == 'examples/library-search.mts':
        return 'docs(examples): add the M109 library search example'
    if path == 'scripts/fill-m106-translations.py':
        return 'chore(scripts): add the M106 translation fill script'
    if path == 'scripts/fill-m109-translations.py':
        return 'chore(scripts): add the M109 translation fill script'
    if path.startswith('packages/extension/src/locales/'):
        locale = path.split('/')[3]
        return f'chore(i18n): fill the M106/M109 translations ({locale})'
    return 'chore(repo): update ' + path


# Dependency order: pure modules, worker, manager, panels, wire, background,
# storage/settings, protocol tests, tests, benches, tooling, locales, docs.
def order_key(path: str):
    if path == 'packages/extension/src/features/embeddings.ts':
        rank = 0
    elif path == 'packages/extension/src/features/library-search.ts':
        rank = 1
    elif path == 'packages/extension/src/features/embeddings-worker.ts':
        rank = 2
    elif path == 'packages/extension/src/features/embeddings-manager.ts':
        rank = 3
    elif path.startswith('packages/extension/src/features/'):
        rank = 4
    elif path.startswith('packages/extension/src/settings/') or path.startswith('packages/extension/src/storage/'):
        rank = 5
    elif path == 'packages/protocol/src/catalog.ts':
        rank = 6
    elif path == 'packages/extension/src/background.ts':
        rank = 7
    elif path.startswith('packages/extension/public/'):
        rank = 8
    elif path.startswith('packages/extension/src/options'):
        rank = 8
    elif path.startswith('packages/protocol/test/'):
        rank = 9
    elif path.startswith('packages/extension/test/'):
        rank = 10
    elif path.startswith('packages/extension/bench/'):
        rank = 11
    elif path in ('package.json',) or path.startswith('scripts/'):
        rank = 12
    elif path.startswith('.changeset/'):
        rank = 13
    elif path.startswith('packages/extension/src/locales/'):
        rank = 14
    else:
        rank = 15
    return (rank, path)


ordered = sorted(files, key=order_key)

blocks = ['[delivery]', 'branch = "feat/embeddings-library-search"', 'pr_title = "feat: M106 local embeddings engine and M109 library search"', 'pr_body = ".github/pr-body.md"', f'base_commit = "{base}"', '']
for path in ordered:
    blocks.append('[[commit]]')
    blocks.append(f'message = "{message_for(path)}"')
    blocks.append(f'files = ["{path}"]')
    blocks.append('')

ship = REPO / 'ship.toml'
ship.write_text('\n'.join(blocks))
print('ship.toml written:', len(ordered), 'commit blocks; base', base)
for f in ordered:
    print(' ', f)
