---
'@vexel/companion': minor
'@vexel/extension': minor
---

M67 — Native Messaging installer and registration. `@vexel/companion/src/install/`:
the per-browser × per-OS registration tables (chrome/chromium/edge/brave/
vivaldi/opera/firefox; Linux `~/.config` + documented Flatpak `~/.var/app`
and Snap `~/snap` paths; macOS Application Support; Windows HKCU keys with
the exact reg.exe command derivation), the fail-closed manifest writer
(pinned official gecko id `vexel@elcoosp.dev`, chromium-family dev ids
opt-in, trailing-slash allowed_origins), and the port-driven installer —
install/status/repair/uninstall with `skipped-platform` visibility for
other-OS rows and an uninstall that verifies nothing is left. The CLI
gains `install|repair|uninstall|registration-status` (live fs port, reg.exe
executor on Windows). The extension manifest adds the `nativeMessaging`
permission the doctor probe requires; the doctor engine (M38) grows the
optional `companionRegistration` port and the `companion.registration`
finding with the `install-companion` fix affordance. `@vexel/extension`
depends on `@vexel/companion` for the pure probe mapping.
