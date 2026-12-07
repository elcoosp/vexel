---
'@vexel/extension': minor
---

M38 — onboarding v2, tips and the Doctor page: the tour is driven by a pure
step machine whose three steps each carry a verifiable completion check (try
a REAL built-in skill in a sandbox composer, connect a folder or pair the
bridge, open the shortcut cheat sheet), advances only past verified or
explicitly skipped steps, re-opens from the popup through the
`onboarding-open` tab-message bridge, and runs once per profile as before.
Contextual tips (max 1 per session, dismissible, never while the adapter
reports streaming) ride the M33 notification centre. The options page gains
the Doctor section: a pure check engine (bridge reachability/endpoint age,
pairing and the M15 freshness window, folder connection and permission,
storage quota, MV3 browser support, degraded features) over injected ports —
all 10 failure modes unit-tested — with one fix affordance per finding
(copy the start command, open the popup to pair, run the fs-host pick, open
the M20 forget dialog, reload).

M39 — paste pipeline v2 (never lose a paste): the composer and its upload
input resolve through the M7 adapter with composer-form membership verified
(a page-level Lens input is unreachable), attachments merge via DataTransfer,
a "successful" drop is verified by attachment-chip evidence within 1.5 s and
otherwise the text is restored at the caret, and the canonical fallback chain
(file input → synthetic drop → chunked text insert with warning → clipboard)
ends with the text alive in every scenario. Names are
`paste-<sha256 short id><ext>` (no same-second collisions) with the
extension-inference hook M40 extends; targeting is `isContentEditable`- and
`composedPath()`-aware. ADR 0022 records the contract; `paste-plan.ts` is
the pure seam M40/M41/M48 build on.
