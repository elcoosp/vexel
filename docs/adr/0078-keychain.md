# ADR 0078 — OS keychain: references only, the value crosses once, the ledger never lies

* Status: accepted (M86)
* Date: recorded at implementation

## Context

M86 (milestones/M86.md) closes the credential gap M85's issue target exposed: "Several workflows need credentials; they must never sit in extension storage or config files." The pieces existed — the M65 Native-Messaging session (paired transport), the M74 grant gate (consent that is understandable and revocable), the M75 audit chain and M85's hidden issue target waiting for a keychain. What needed deciding was where the value may travel, how the extension enumerates a store the OS CLIs cannot enumerate, and what happens on a headless host.

## Decision

1. **The value crosses exactly once, in one direction, never back.** `secret.set` is the ONLY wire method that receives a value; every response of the four `secret.*` methods carries references — the schema DSL drops any echoed value (the catalogue test pins a smuggled value disappearing through validation). The extension's types have no value field to hold one; the port (`policy/keychain-port.ts`) cannot return a value because the companion never sends one.
2. **The reference grammar is small and fail-closed.** `secret://<service>/<account>`, segments `[A-Za-z0-9._-]`, bounded, no `..`, no empty/extra segments — a malformed reference refuses before any backend lookup. The reference is the ONLY identity anywhere: wire answers, audit targets, grant prompts, the refs ledger.
3. **Native stores ride their OS tools with no shell; enumeration rides a refs ledger.** macOS `security` find/add/delete-generic-password, Windows PowerShell `New-StoredCredential`/`Get-StoredCredential`, libsecret `secret-tool` (the secret via stdin, not argv) — every argument a separate argv element. The OS CLIs cannot enumerate, so each backend keeps an 0600 `refs.json` (references + last-set timestamps — never values); the OS store stays the only value holder.
4. **The encrypted file is the honest fallback, not a degraded mode.** Headless hosts (the milestone's stated risk) get scrypt(passphrase, per-entry salt) → AES-256-GCM per entry, atomic 0600 writes, and the same canary run over the persisted bytes. Without a configured passphrase the store stays an empty closed file — fail closed, the doctor page explains the env seam.
5. **Writes consent through the M74 gate; every access audits.** `secret.set`/`secret.delete` grant-gate on cap `secrets` (new in the M65 vocabulary), target `secret:<ref>`, risk `high`; `secret.list`/`secret.test` ride the capability alone (read-shaped, the M70 rule). All four append M75 entries whose target is the reference — the audit chain cannot carry a value because the entry builder never receives one.
6. **Removal is planned, not just executed.** The delete demands `confirm: true` AND named dependents (the core plan refuses an unknown-blast-radius delete); the answer carries the revoke list the UI applies — "Removing a secret revokes dependent features gracefully."

## Consequences

- M85's issue target opens by passing the companion's keychain reference into `planIssueDispatch` — the refusal branch stops firing, no schema change.
- Rotation is policy-driven (90 days, remind at 80%, unknown age reminds); the companion stamps `lastSet` on every put, so the reminders need no user bookkeeping.
- The refs ledger is companion-local state: a secret stored through the OS by hand will not appear in `secret.list` until vexel records it — documented, honest (the ledger is the enumeration source, not a cache of the store).
