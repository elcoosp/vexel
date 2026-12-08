/**
 * M55 patch corpus (milestones/M55.md, Test plan: "Patch corpus"). Every
 * entry pairs patch text with the disk state it targets and the expected
 * outcome; the acceptance gate (">= 95% of corpus patches apply or give an
 * actionable failure", "Dry-run matches real apply", "Rejected hunks
 * written to .rej-style report") runs over these entries in patch.test.ts.
 */

export interface PatchCorpusEntry {
  name: string
  patch: string
  /** Disk content per path BEFORE the patch (`null` = file missing). */
  disk: Record<string, string | null>
  /** Paths whose apply must succeed with exactly this content (`null` = deleted). */
  expect: Record<string, string | null>
}

export const UNIFIED_ONE_HUNK = `--- a/src/app.ts
+++ b/src/app.ts
@@ -1,3 +1,3 @@
 const version = 1
-export function app() {
-  return 1
-}
+export function app() {
+  return 2
+}
`

export const UNIFIED_OFFSET = `--- a/lib/math.js
+++ b/lib/math.js
@@ -6,3 +6,4 @@
 import { sub } from './sub'
 
-export const add = (a, b) => a + b
+export const add = (a, b) => a + b + 0
+export const addAll = (list) => list.reduce(add, 0)
`

export const GIT_NEW_FILE = `diff --git a/docs/notes.md b/docs/notes.md
new file mode 100644
--- /dev/null
+++ b/docs/notes.md
@@ -0,0 +1,2 @@
+# Notes
+Vexel wrote this.
`

export const GIT_DELETE_FILE = `diff --git a/tmp/scratch.txt b/tmp/scratch.txt
deleted file mode 100644
--- a/tmp/scratch.txt
+++ /dev/null
@@ -1,2 +0,0 @@
-first line
-second line
`

export const GIT_RENAME_FILE = `diff --git a/old-name.ts b/new-name.ts
similarity index 100%
rename from old-name.ts
rename to new-name.ts
`

export const GIT_TWO_FILES = `diff --git a/a.txt b/a.txt
--- a/a.txt
+++ b/a.txt
@@ -1 +1 @@
-alpha
+beta
diff --git a/dir/b.txt b/dir/b.txt
--- a/dir/b.txt
+++ b/dir/b.txt
@@ -1 +1 @@
-one
+two
`

export const BEGIN_UPDATE = `*** Begin Patch
*** Update File: src/cli.ts
@@
-export function run() {
-  return 0
-}
+export function run() {
+  return 1
+}
*** End Patch
`

export const BEGIN_ADD = `*** Begin Patch
*** Add File: scripts/gen.py
+print("generated")
*** End Patch
`

export const BEGIN_DELETE = `*** Begin Patch
*** Delete File: tmp/old.log
*** End Patch
`

export const PATCH_CORPUS: readonly PatchCorpusEntry[] = [
  {
    name: 'unified single hunk edit',
    patch: UNIFIED_ONE_HUNK,
    disk: { 'src/app.ts': 'const version = 1\nexport function app() {\n  return 1\n}\n' },
    expect: { 'src/app.ts': 'const version = 1\nexport function app() {\n  return 2\n}\n' },
  },
  {
    name: 'unified hunk at a shifted offset (fuzzy line search)',
    patch: UNIFIED_OFFSET,
    disk: {
      'lib/math.js':
        "// vendor header\n// license line\n// more noise\n// even more\n// and more\nimport { sub } from './sub'\n\nexport const add = (a, b) => a + b\n",
    },
    expect: {
      'lib/math.js':
        "// vendor header\n// license line\n// more noise\n// even more\n// and more\nimport { sub } from './sub'\n\nexport const add = (a, b) => a + b + 0\nexport const addAll = (list) => list.reduce(add, 0)\n",
    },
  },
  {
    name: 'git new file (create from /dev/null)',
    patch: GIT_NEW_FILE,
    disk: { 'docs/notes.md': null },
    expect: { 'docs/notes.md': '# Notes\nVexel wrote this.\n' },
  },
  {
    name: 'git delete file (all-del hunks)',
    patch: GIT_DELETE_FILE,
    disk: { 'tmp/scratch.txt': 'first line\nsecond line\n' },
    expect: { 'tmp/scratch.txt': null },
  },
  {
    name: 'git rename without hunks moves the content',
    patch: GIT_RENAME_FILE,
    disk: { 'old-name.ts': 'export const value = 7\n', 'new-name.ts': null },
    expect: { 'old-name.ts': null, 'new-name.ts': 'export const value = 7\n' },
  },
  {
    name: 'git patch touching two files',
    patch: GIT_TWO_FILES,
    disk: { 'a.txt': 'alpha\n', 'dir/b.txt': 'one\n' },
    expect: { 'a.txt': 'beta\n', 'dir/b.txt': 'two\n' },
  },
  {
    name: 'Begin Patch Update File',
    patch: BEGIN_UPDATE,
    disk: { 'src/cli.ts': 'export function run() {\n  return 0\n}\n' },
    expect: { 'src/cli.ts': 'export function run() {\n  return 1\n}\n' },
  },
  {
    name: 'Begin Patch Add File',
    patch: BEGIN_ADD,
    disk: { 'scripts/gen.py': null },
    expect: { 'scripts/gen.py': 'print("generated")\n' },
  },
  {
    name: 'Begin Patch Delete File',
    patch: BEGIN_DELETE,
    disk: { 'tmp/old.log': 'log line\n' },
    expect: { 'tmp/old.log': null },
  },
  {
    name: 'whitespace-tolerant fuzzy match (trailing space drift)',
    patch: `--- a/src/loose.ts
+++ b/src/loose.ts
@@ -1,3 +1,3 @@
 export const a = 1
-export const b = 2
+export const b = 22
 export const c = 3
`,
    disk: { 'src/loose.ts': 'export const a = 1  \nexport const b = 2\nexport const c = 3\n' },
    expect: { 'src/loose.ts': 'export const a = 1  \nexport const b = 22\nexport const c = 3\n' },
  },
  {
    name: 'second hunk fails -> actionable failure + .rej report',
    patch: `--- a/src/partial.ts
+++ b/src/partial.ts
@@ -1 +1 @@
-first
+FIRST
@@ -4 +4 @@
-this line is not on disk
+replaced
`,
    disk: { 'src/partial.ts': 'first\nsecond\nthird\nfourth\n' },
    expect: { 'src/partial.ts': 'FIRST\nsecond\nthird\nfourth\n' },
  },
]

/** Hostile headers the parser must refuse outright (security test plan). */
export const HOSTILE_PATCHES: ReadonlyArray<{ name: string; patch: string }> = [
  {
    name: 'traversal in unified header',
    patch: `--- a/../../etc/passwd
+++ b/../../etc/passwd
@@ -1 +1 @@
-x
+y
`,
  },
  {
    name: 'absolute path in unified header',
    patch: `--- /etc/passwd
+++ /etc/passwd
@@ -1 +1 @@
-x
+y
`,
  },
  {
    name: 'traversal in Begin Patch header',
    patch: `*** Begin Patch
*** Update File: ../../secret.env
@@
-a
+b
*** End Patch
`,
  },
  {
    name: 'backslash escape in git header',
    patch: `diff --git a/src\\evil.ts b/src\\evil.ts
--- a/src\\evil.ts
+++ b/src\\evil.ts
@@ -1 +1 @@
-x
+y
`,
  },
  {
    name: 'write-deny matrix path (.git hooks)',
    patch: `diff --git a/.git/hooks/pre-commit b/.git/hooks/pre-commit
new file mode 100755
--- /dev/null
+++ b/.git/hooks/pre-commit
@@ -0,0 +1 @@
+#!/bin/sh
`,
  },
]
