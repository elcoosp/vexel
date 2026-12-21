# Contributor license policy — the Developer Certificate of Origin (DCO)

> M191 (milestones/M191.md): "Contributor license/DCO policy." The
> convention is pinned docs-match-code by
> `packages/testkit/src/legal/compliance.ts` (`verifyDcoPolicy`): the
> `Signed-off-by` trailer, the DCO 1.1 certificate and the no-CLA posture
> MUST be recorded here, and the governance contribution ladder MUST link
> this page — a policy nobody links is a policy nobody follows.

## The rule in one line

Every patch is signed with the Developer Certificate of Origin (DCO 1.1,
<https://developercertificate.org>): add a `Signed-off-by` trailer to
each commit certifying you have the right to submit it under the project
license (MIT — see `LICENSE`). There is **no CLA**: Vexel does not ask
contributors to transfer or jointly own copyright; the DCO certifies
provenance, the MIT license carries the grant.

## How to sign

Sign every commit (not the PR — the commits):

```sh
git commit -s -m "feat(core): your change"
```

`git commit -s` appends a trailer of the form:

```
Signed-off-by: Your Name <your.email@example.test>
```

The trailer's identity MUST match the commit author (`user.name` /
`user.email`). Contributions without the trailer are merged only after
the author adds it (a maintainer will ask; the PR is not blocked by
review-queue position but cannot merge unsigned). Commits from the
automation agents sign with the repository identity that ran them, which
the release provenance records (M22).

## Why DCO and not a CLA

- The project's trust posture is least-privilege and human-in-the-loop
  (ROADMAP §1.2): provenance certification fits; a copyright grant does
  not.
- The DCO keeps downstream relicensing freedom symmetric: the MIT license
  already grants everything downstream needs, so the project has no need
  to own contributors' copyright.
- The M192 governance model (RFC process, contribution ladder) treats
  contributors as peers; a CLA would put a legal gate in front of a
  `good-first-issue`.

## What the certification says

By signing (`Signed-off-by`), you certify, per DCO 1.1
(<https://developercertificate.org>), that the contribution is your own
work or you have the right to submit it under the project license, that
your employer (if any) has waived its claim on it, and that it is not
encumbered by incompatible third-party claims. Licenses of vendored or
copied third-party code MUST be on the dependency-policy allowlist
(`docs/dependency-policy.md`) and land in the generated
`THIRD-PARTY-NOTICES.md` (M191); copied code without a compatible license
is rejected at review time.

## Employer and school note

If you contribute from an account owned by an employer or school, use an
identity they have cleared for open-source contributions. The DCO's
"employer waiver" clause is what the trailer certifies — the project
cannot verify it for you, which is exactly why the certification rides
the commit instead of a form.
