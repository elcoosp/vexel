---
'@vexel/core': minor
'@vexel/extension': minor
---

M55 — unified diff and patch handling: `@vexel/core` `patch.ts` parses
unified, git and `*** Begin Patch` styles, applies hunks with line-offset
and whitespace tolerance plus a confidence score, supports per-hunk
accept/reject review, reverse-apply (apply(reverse(p)) restores),
byte-exact dry-run, `.rej`-style failure reports and M17 policy routing
(create/update → validated WritePlans; delete/rename policy-checked and
reported as blocked until the M82 transport seam). Hostile patch headers
(absolute paths, traversal, backslashes) are denied at parse time. The
save drawer gains the Apply-patch flow for patch-shaped blocks: per-hunk
checkboxes with confidence badges, conflict display, and writes through
the fs.write → fs.writeConfirm pipeline with journal undo.
