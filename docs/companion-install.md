# Companion native-messaging registration (M67)

`vexel-companion install` registers the native host (`vexel_companion`)
for every supported browser at user level — no sudo, everything under the
user profile. `status`, `repair` and `uninstall` maintain it; the doctor
page surfaces the same state via the `companion.registration` check.

| Browser | Linux | Flatpak | Snap | macOS | Windows |
|---|---|---|---|---|---|
| Chrome | `~/.config/google-chrome` | `com.google.Chrome` | — | `Google/Chrome` | HKCU\Software\Google\Chrome |
| Chromium | `~/.config/chromium` | `org.chromium.Chromium` | `~/snap/chromium/common/chromium` | `Chromium` | HKCU\Software\Chromium |
| Edge | `~/.config/microsoft-edge` | `com.microsoft.Edge` | — | `Microsoft Edge` | HKCU\Software\Microsoft\Edge |
| Brave | `~/.config/BraveSoftware/Brave-Browser` | `com.brave.Browser` | `~/snap/brave/current/.config/BraveSoftware/Brave-Browser` | `BraveSoftware/Brave-Browser` | HKCU\Software\BraveSoftware\Brave-Browser |
| Vivaldi | `~/.config/vivaldi` | `com.vivaldi.Vivaldi` | — | `Vivaldi` | HKCU\Software\Vivaldi |
| Opera | `~/.config/opera` | `com.opera.Opera` | — | `com.operasoftware.Opera` | HKCU\Software\Opera Software |
| Firefox | `~/.mozilla/native-messaging-hosts` | `org.mozilla.Firefox` | `~/snap/firefox/common/.mozilla` | `Mozilla` | HKCU\Software\Mozilla |

Every row ends in `NativeMessagingHosts/vexel_companion.json`
(`native-messaging-hosts` for gecko). The manifest carries
`allowed_origins` (chromium-family; dev extension ids opt-in — the
chromium store ids are not published in this repo) or `allowed_extensions`
(gecko; the pinned official id `vexel@elcoosp.dev`). The tables are pure
derivations, unit-tested per platform; rows for other platforms answer
`skipped-platform` with a reason (documented-gap discipline). Windows HKCU
writes run the derived `reg add`/`reg delete` commands through the
executor port on a Windows host.

## Updates (M69)

The companion updates itself through a signed release channel. Every
release publishes an Ed25519-signed manifest (canonical bytes, same
discipline as the M188 drift patches) carrying the version, the payload
sha256 and the exact byte size. The updater runs the core decision tables
(`core/update-plan.ts`): nothing is fetched when the enterprise policy
disables updates, nothing swaps until the signature, the payload digest
and the size all verify against the signed manifest, and after the atomic
rename swap (`.previous` backup kept) a health check gates the result —
"Failed update rolls back automatically": a failed check restores the
previous binary, reruns the restart handoff and quarantines the failed
version so the channel never offers it again.

- **Channels:** `stable` (default) and `beta`. A host follows exactly one
  channel; switching is a user action, not an auto-update.
- **Opt-out and pinning:** the policy's `disabled` flag stops all channel
  traffic before any fetch; `pinnedVersion` installs only that exact
  version (the repair path, downgrades included).
- **Cadence:** the daemon checks the channel on a bounded schedule
  (immediate first check, 30-minute floor, exponential backoff on
  failures, 24-hour ceiling).
- **Wire surface:** `update.status` (public read), `update.check`
  (`exec` — decide without downloading) and `update.apply` (`exec` +
  `confirm: true` — the user-triggered swap).
- **Version mismatches:** the `ready` frame advertises `minExtension`
  (the minimum client minor the host serves). The doctor's
  `companion.version` check renders the specific fix from the handshake
  facts — the concrete versions, the side to update and the command
  (`vexel-companion update`) — never a generic "version mismatch".

Run `node examples/companion-update.mts` to see the whole channel —
signing, the two-stage verify, the swap, the automatic rollback, the
quarantine memory and the mismatch messages — over in-memory transports.
