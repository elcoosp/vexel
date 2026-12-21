# Security Policy

> Milestone [M13](milestones/M13.md). The threat model lives at
> [docs/security/threat-model.md](docs/security/threat-model.md); the
> automated harness is `pnpm security` (CI job `security-harness`).

## Supported versions

| Version               | Supported                           |
| --------------------- | ----------------------------------- |
| latest tagged release | ✅                                  |
| `main` (development)  | ✅ (security fixes land here first) |
| anything older        | ❌ — upgrade                        |

## Reporting a vulnerability

**Do not open a public issue for a security report.**

Use GitHub's private vulnerability reporting (Security tab → Report a
vulnerability) on this repository. If you cannot use it, contact the
maintainer directly and ask for an encrypted channel first — do not attach
details to any public medium.

Include: affected version/commit, reproduction steps or PoC, impact, and
whether the issue is exploitable without a local workspace registration.

## Response process

1. **Acknowledgement** within 2 business days.
2. **Triage** against the STRIDE model and the severity table in
   `docs/security/threat-model.md` §6 (S0 patch ≤ 72 h, S1 ≤ 14 d).
3. **Fix** developed on a private branch; regression test added first
   (every fix begins as a failing harness probe).
4. **Disclosure** — coordinated, **90 days** after the fix ships (or at the
   reporter's preference), crediting the reporter unless they ask not to.

## Bug bounty

There is no bug bounty program: no rewards are offered for vulnerability
reports. Reports are still welcome through the private channel above and
are handled by the response process (coordinated disclosure, credit on
request).

## Safe harbour

We consider good-faith security research a contribution, not an attack.
Provided you avoid privacy violations, destroy data, degrade service, or
social-engineer anyone, we will not pursue or support action against you for
probing Vexel in your own environment. Scope: this repository's extension,
bridge and testkit code — not third-party sites you visit with the extension
installed.

## Scope notes

- Vexel is local-first: there is no Vexel-operated server. Issues that
  require a cloud service do not exist here; issues that exfiltrate data
  from a user's device are the most severe class we track (S0).
- Out of scope: bugs in third-party formatters the bridge invokes
  (`oxfmt`, `ruff`, `rustfmt`, …) — report upstream, then file an issue here
  if Vexel should pin or avoid a version.
