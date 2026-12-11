# Maintainer onboarding (M192)

You were nominated per the [contribution ladder](contribution-ladder.md)
(`maintainer` rung) and confirmed by the lead. This page is your
orientation: what the role carries, what you now own, and where the
guards are.

## What changes with the grants

The `merge`, `rfc-accept` and `release` grants are process duties, not
status:

- **Merge (`merge`).** You merge PRs only when the validation pyramid
  is green (`AGENTS.md` §2: fmt, typecheck, lint, unit, dom — plus the
  milestone's own gates) and the change carries tests and docs in the
  same PR. You may merge your own PR only with another maintainer's
  review.
- **RFC (`rfc-accept`).** You shepherd proposals through the
  [RFC process](rfc-process.md): keep the timeline floors honest
  (≥ 7 review days, ≥ 5 last-call days), record every transition in the
  frontmatter, and record decisions with your handle and role — the
  validator checks the authority, so a malformed decision is a test
  failure, not a private embarrassment.
- **Release (`release`).** Releases follow the 5-step sequence in
  `AGENTS.md` §7 (audit the log and diff, release notes, banner, tag →
  CI, publish). Every release carries an SBOM + provenance per M22; a
  red supply-chain gate blocks the cut.

## What you now own

1. **An area of the triage vocabulary.** Maintainers cover the Area
   labels (`bridge`, `adapter`, `repair`, …); your area's issues route
   to you. Triage honestly — the M193 engine's `needs-triage` answer is
   the honest default, not a failure.
2. **A slice of the good-first-issue board.** Curate at least two
   validated issues per quarter and mentor the trials that claim them
   ([the mentoring guide](good-first-issues.md)).
3. **RFC shepherding in rotation.** When you are the shepherd of the
   week, proposals move on your clock — the floors are minimums, the
   momentum is your duty.
4. **Operational continuity.** LTS windows, runbook drills and
   key/secret rotation procedures are the maintenance plan
   (`docs/maintenance.md`, M196); as a maintainer you are on the drill
   rotation, and you keep the bus-factor table true for your area.

## The guards that stay on you

- **Escalations are not yours to settle alone.** Secrets/credentials,
  signing certificates, store-listing or legal text, breaking
  stored-data changes without a migration, and third-party audits stay
  human decisions (`AGENTS.md` §4.1.7, `ROADMAP.md` §11).
- **Conduct enforcement** follows the
  [code of conduct](code-of-conduct.md) ladder — proportionate, on the
  record, with the lead as escalation.
- **Governance changes are not yours** (`governance-change` is the
  lead's grant): propose them as RFCs like everyone else.

## Your first month

1. Pair-shepherd one RFC with an existing maintainer (you record the
   transitions, they sanity-check).
2. Cut one release under supervision, end to end.
3. Run one runbook drill from the maintenance plan and file its record.
4. Merge your first PR as the reviewing maintainer — with the pyramid
   green and the docs in the same commit.
