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
