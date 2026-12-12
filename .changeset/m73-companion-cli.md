---
'@vexel/companion': minor
---

M73 — Companion status CLI: the `vexel-companion doctor` engine (12 scripted-breakage checks over injected ports: lock, socket, registration manifest + binary, browser detection, manifest-dir/binary-exec permissions, port conflict, disk space, git/formatter availability, trust ledger), `logs` (JSONL tail with filter/kind + M18 redaction), `workspaces`/`permissions` (registry + trust states), `version` (bridge version + protocol + runtime), and `completions` (bash/zsh/fish from the static command table). Tray remains optional and off by default (shipped CLI-first per the milestone's own mitigation).
