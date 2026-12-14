#!/usr/bin/env python3
"""Build ship.toml for the M133+M134 handoff: one conventional commit per
dirty file, dependency ordered, AI constraints verified (exactly-once
union, subject <= 72, valid prefix). Run from the repo root."""
import subprocess
import sys

BASE_COMMIT = 'aca5fd7fe9d31cea6e3428831efed92499619a2a'
BRANCH = 'feat/notebook-data-intake'
PR_TITLE = 'feat: notebook mode and data intake (M133 M134)'
PR_BODY = '.github/pr-body.md'

dirty = subprocess.run(['git', 'status', '--porcelain'], capture_output=True, text=True).stdout
files = []
for line in dirty.splitlines():
    status, path = line[:2], line[3:].strip()
    if status == '??':
        files.append(path)
    elif status.strip():
        files.append(path)
files = sorted(set(files))
assert files, 'tree must be dirty'

# (prefix of path, subject) — first match wins; dependency order is the
# table order: core engine -> exports -> tests -> benches -> chain ->
# extension pure -> panel/wiring -> drop path -> settings -> registry ->
# docs -> locales -> examples -> scripts -> changesets.
TABLE = [
    ('packages/core/src/notebook.ts', 'feat(core): add the M133 notebook cell engine'),
    ('packages/core/src/data-intake.ts', 'feat(core): add the M134 data-intake engine'),
    ('packages/core/src/index.ts', 'feat(core): export the notebook and data-intake modules'),
    ('packages/core/test/notebook.test.ts', 'test(core): pin the M133 cell criteria and escape corpus'),
    ('packages/core/test/data-intake.test.ts', 'test(core): pin the M134 streaming and PII criteria'),
    ('packages/core/bench/notebook.bench.ts', 'test(repo): add the M133 notebook bench'),
    ('packages/core/bench/data-intake.bench.ts', 'test(repo): add the M134 data-intake bench'),
    ('package.json', 'build(repo): add the M133 and M134 benches to the chain'),
    ('packages/extension/src/features/notebook.ts', 'feat(extension): add the M133 cell controller'),
    ('packages/extension/src/features/palette/effects.ts', 'fix(palette): keep effects under the M34 line budget'),
    ('packages/extension/src/features/notebook-panel.ts', 'feat(extension): add the M133 cell panel'),
    ('packages/extension/src/features/data-intake.ts', 'feat(extension): add the M134 tabular attach table'),
    ('packages/extension/src/features/code-toolbar/toolbar-core.ts', 'feat(toolbar): add the notebook run affordance'),
    ('packages/extension/src/features/code-toolbar/toolbar.ts', 'feat(toolbar): wire the run-cell label'),
    ('packages/extension/src/features/code-repair.ts', 'feat(repair): dispatch notebook runs from the toolbar'),
    ('packages/extension/src/features/intake-drop.ts', 'feat(intake): summarize tabular drops (M134)'),
    ('packages/extension/src/features/palette/knowledge-attach.ts', 'fix(palette): pass the knowledge.attach schema fields'),
    ('packages/extension/src/features/palette/knowledge-source.ts', 'fix(palette): pass the knowledge.list schema field'),
    ('packages/extension/src/features/registry.ts', 'feat(extension): register the notebook feature'),
    ('packages/extension/src/settings/schema.ts', 'feat(settings): add the M133 notebook kill switch'),
    ('packages/extension/test/unit/notebook.test.ts', 'test(extension): pin the M133 controller and dispatch'),
    ('packages/extension/test/unit/data-intake.test.ts', 'test(extension): pin the M134 attach decision'),
    ('packages/extension/test/dom/notebook-panel.dom.test.ts', 'test(extension): pin the M133 panel and outputs'),
    ('docs/settings.md', 'docs(settings): regenerate after the M133 field'),
    ('docs/references/settings-fields.md', 'docs(references): regenerate the settings-fields reference'),
    ('docs/references/protocol-methods.md', 'docs(references): regenerate the protocol-methods reference'),
    ('docs/site/', 'docs(site): regenerate the M175 site after the M133 field'),
    ('AGENTS.md', 'docs(agents): map the M133 and M134 modules in the repository guide'),
    ('docs/adr/0100-notebook-mode.md', 'docs(adr): record the notebook decisions (M133)'),
    ('docs/adr/0101-data-intake.md', 'docs(adr): record the data-intake decisions (M134)'),
    ('docs/adr/README.md', 'docs(adr): index the M133 and M134 records'),
    ('milestones/M133.md', 'docs(plan): tick the delivered m133 scope and criteria'),
    ('milestones/M134.md', 'docs(plan): tick the delivered m134 scope and criteria'),
    ('examples/notebook-mode.mts', 'docs(examples): the M133 notebook walkthrough'),
    ('examples/data-intake.mts', 'docs(examples): the M134 data-intake walkthrough'),
    ('examples/README.md', 'docs(examples): index the M133 and M134 walkthroughs'),
    ('scripts/fill-m133-translations.py', 'chore(scripts): add the M133 translation filler'),
    ('scripts/build-ship-toml-m133-m134.py', 'chore(scripts): add the ship.toml builder'),
    ('.changeset/m133-notebook-mode.md', 'docs(changeset): add the M133 notebook entry'),
    ('.changeset/m134-data-intake.md', 'docs(changeset): add the M134 data-intake entry'),
]


def subject_for(path: str):
    if '/locales/' in path and path.endswith('messages.po'):
        loc = path.split('/locales/')[1].split('/')[0]
        return 'docs(locales): the M133 notebook strings (' + loc + ')', len(TABLE)
    for i, (prefix, subject) in enumerate(TABLE):
        if path == prefix or path.startswith(prefix):
            return subject, i
    return None, len(TABLE)


commits = []
missing = []
for path in files:
    subject, order = subject_for(path)
    if subject is None:
        missing.append(path)
        continue
    commits.append((order, path, subject))
# Dependency order: core -> tests -> wiring -> docs -> locales -> extras.
commits.sort(key=lambda t: (t[0], t[1]))
commits = [(p, s) for _, p, s in commits]

if missing:
    print('MISSING SUBJECTS:', missing)
    sys.exit(1)

lines = []
lines.append('[delivery]')
lines.append('branch = "%s"' % BRANCH)
lines.append('pr_title = "%s"' % PR_TITLE)
lines.append('pr_body = "%s"' % PR_BODY)
lines.append('base_commit = "%s"' % BASE_COMMIT)
lines.append('')
for path, subject in commits:
    if len(subject) > 72:
        print('SUBJECT TOO LONG:', subject)
        sys.exit(1)
    lines.append('[[commit]]')
    lines.append('message = "%s"' % subject)
    lines.append('files = ["%s"]' % path)
    lines.append('')

out = '\n'.join(lines).rstrip() + '\n'
open('ship.toml', 'w', encoding='utf-8').write(out)
print('ship.toml written:', len(commits), 'commits for', len(files), 'files')
