---
'@vexel/bridge': patch
'@vexel/companion': patch
---

SEC (reported S0): a repository-local Git filter driver cannot execute during the Pack Git diff any more. `runGit` reads the effective config for converting subcommands and overrides every `filter.<driver>.clean/smudge/process` with inert commands (`--no-textconv` never covered them; `--no-ext-diff` only covers external diffs). The `FsGuard` also re-applies the write policy to the realpath-resolved target and refuses symlinked ancestors, closing the `g -> .git` alias that could overwrite `.git/config` after a harmless-looking confirmation. Regression tests modify a file matching `filter=...` attributes and assert the payload marker is never created.
