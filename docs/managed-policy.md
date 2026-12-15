# Managed policy — enterprise deployment (M149)

> [M149](../milestones/M149.md) — "Support enterprise deployment through
> `chrome.storage.managed` and OS policy templates to lock features,
> registries, permissions and update channels"; acceptance criteria,
> quoted verbatim: **"Managed values override user settings and are shown
> as locked."**, **"Policy changes apply live."**, **"Templates validated
> in CI."** (ADR [0112](adr/0112-managed-policy-templates.md)).

## The policy file

One document, four consumers:

```json
{
  "schema": "vexel.managed-policy/v1",
  "explanation": "Acme baseline (2027-01)",
  "values": {
    "features.export": false,
    "secrets.scanMode": "block",
    "voice.cloudAllowed": false,
    "piiRestore.exportMode": "keep-placeholders"
  }
}
```

- **Extension**: the same values land in `chrome.storage.managed` (key
  `vexel:settings`, flat dotted-path map — the M4 overlay). The store
  watches `chrome.storage.onChanged` and re-applies LIVE.
- **Companion**: `<stateDir>/vexel-managed-policy.json` — a valid file
  engages the M74 managed lock at daemon start (no new capability
  grants; every grant answers `E_LOCKED`). A malformed file answers the
  honest error and stays UNLOCKED.
- **Windows/macOS/Linux templates**: generated from the parsed policy —
  never hand-written, so they cannot drift (see below).

## The curated vocabulary

`MANAGED_POLICY_FIELDS` (core) lists exactly what is manageable — kill
switches (`features.*`), the outbound secret policy (`secrets.scanMode`),
cloud-egress toggles (`voice.cloudAllowed`, `voice.localOnly`,
`audio.localVoicesOnly`), the M116 PII export mode and retention paths.
Unknown paths refuse at parse time: the policy surface cannot grow
silently (the milestone's risk mitigation, enforced in code).

## Locked settings UI

Pinned rows render disabled with the "Pinned by policy" badge (the M4
surface) and carry the `describeManagedLocks` explanation — what the
admin controls and why.

## OS templates (generated, CI-validated)

`renderPolicyTemplates(policy)` deterministically renders the ADMX, the
ADML strings, the macOS plist and the Linux/chromium JSON for the parsed
policy; `validatePolicyTemplates` checks balanced XML, the plist
skeleton, JSON validity and cross-projection key agreement in CI — the
templates cannot drift from the file schema.

## Audit export for compliance

`exportAuditArchive(entries, { scope, exportedAt })` wraps the M75
hash-chained JSONL in `vexel.audit-archive/v1` (scope, exportedAt,
entryCount, chainHead, jsonl) and refuses a broken prev/hash chain —
a tampered log cannot be exported.
