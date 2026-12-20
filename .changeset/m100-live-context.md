---
'@vexel/companion': minor
'@vexel/extension': minor
'@vexel/protocol': minor
---

M100 — live context end to end: the daemon mounts the live-context host (subscriptions tied to thread and pack, watcher batches resolved through the M16 guard, `live.nudge` nudges inside the 2 s budget, the registry snapshotted to `live-subs.json` on clean stop), the protocol gains the typed `live.*` catalogue methods, the background owns one native-messaging relay that fans nudges into the AI-Mode tabs, and the extension ships the nudge card ("N files changed since attached") with the one-click Attach diffs (explicit `### Delta:` header through the core composer) or Refresh and the per-thread mute.
