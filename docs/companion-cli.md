# vexel-companion CLI (M73)

The companion CLI answers machine-readable `--json` on stdout for every
command; human-readable findings render by default for `doctor`.

| Command | Flags | Purpose |
|---|---|---|
| `daemon` | `--socket P` `--state-dir D` | start the long-lived daemon |
| `host` | | the Native-Messaging stdio host |
| `status` | `--json` | lockfile + socket + registration probe |
| `stop` | `--json` | SIGTERM the daemon from its lockfile |
| `install` / `repair` / `uninstall` | `--json` | M67 registration lifecycle |
| `registration-status` | `--json` | per-browser registration rows |
| `doctor` | `--json` | the 12-check health engine (`doctor.ts`) |
| `logs` | `--json` `--lines N` `--filter S` `--kind K` | the crash-journal tail with M18 redaction |
| `workspaces` | `--json` | the M16 registry with M70 trust states |
| `permissions` | `--json` | per-workspace trust/readonly rows |
| `skills lint <dir>` | | M88: validate every skill-directory SKILL.md (and the `skills/<name>/` v2 layout) through the core spec tables; exit 1 on violations |
| `skills migrate <dir> [--apply]` | | M88: plan legacy layout moves into `skills/<name>/SKILL.md` + lazy `references/`; dry-run by default, `--apply` renames |
| `version` | `--json` | bridge version, protocol version, runtime |
| `completions` | `--shell bash\|zsh\|fish` | shell completion scripts |

Doctor check vocabulary (the 12 scripted breakages): `daemon.lock`,
`socket.reachable`, `registration.manifest`, `registration.binary`,
`browsers.detected`, `permissions.manifest-dir`, `permissions.binary-exec`,
`port.conflict`, `disk.space`, `git.available`, `formatter.available`,
`trust.ledger`.

Tray: optional and off by default — this cut ships the CLI (the milestone's
own mitigation: "ship CLI first; tray is a thin wrapper").
