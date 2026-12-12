---
'@vexel/core': minor
'@vexel/protocol': minor
'@vexel/bridge': minor
'@vexel/companion': minor
'@vexel/extension': minor
---

M74 — Capability permissions and policy enforcement: the pure grant model (scopes — workspace, directory, command pattern; durations — once, session, always — and the fail-closed policy.json ledger) in core, the companion policy store (0600) with the enforced-method gate (fs.write / format.code / skills.install|update|remove answer `E_GRANT` before any work, `E_LOCKED` under the managed-policy lock), the capability.{list,check,grant,revoke,lock} wire methods riding the new `policy` capability, policy.changed events per decision, and the options-page prompt + revocation surface over Native Messaging with the managed-lock notice.
