# Team skill repositories (M148)

> [M148](../milestones/M148.md) — "Allow teams to share skills, rules and
> packs via a git repository with sync, versions and PR-based changes";
> acceptance criteria, quoted verbatim: **"Updates show diffs and never
> auto-apply unpinned changes."**, **"Precedence deterministic and
> documented."**, **"Works offline from cache."**
> (ADR [0111](adr/0111-team-skill-repos.md) records the decisions.)

## Config

`<stateDir>/team-repos.json` (0600) — parsed fail-closed by the core:

```json
{
  "repos": [
    {
      "id": "acme-team",
      "url": "https://git.example.com/acme/skills.git",
      "namespace": "team",
      "priority": 1,
      "pin": { "kind": "commit", "value": "<40-hex sha>" },
      "authRef": "keychain:team-repo-token"
    }
  ]
}
```

Namespaces: `org`, `team`, `user`. `authRef` is a keychain REFERENCE
ONLY — inline secrets refuse at parse time; the material never enters
the config, argv or any other process's env (a per-fetch 0600 temp git
config carries it and is deleted before the fetch returns).

## Precedence (deterministic and documented)

`user > team > org`; lower priority number wins inside a namespace;
lexical repoId breaks ties. The same input always answers the same
winner; losers are shadowed (reported, never installed) and the conflict
is surfaced to the UI.

## Policy

`<stateDir>/team-skill-policy.json` (0600): `{ "required": [...],
"banned": [...] }`. Banned skills never enter the staged pending list;
missing required skills are flagged in the outcome.

## Sync, pins and offline

Sync stages every added/changed skill as `pending` WITH its unified
diff — nothing auto-applies. A commit-pinned repo whose ref moved
refuses (`PINNED_REF_MISMATCH`). A failing fetch serves the cached
snapshot with the `fromCache` badge and the named degradation. The ONLY
apply path is the fingerprint-gated accept (`FINGERPRINT_MISMATCH`
otherwise), and accepted installs land QUARANTINED through the M23
staging — `skills.review` is the only path to trust, exactly like
remote installs.

## Wire surface

- `skills.repo.sync` — pull + stage (reads; no write power)
- `skills.repo.accept` — the fingerprint-gated install (M23 staging)
- `skills.repo.status` — the configured repos + last-known refs
