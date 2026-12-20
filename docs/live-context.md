# Live context: watch files and re-attach diffs (M100)

Long sessions drift: the file the conversation attached at turn 3 is not
the file on disk at turn 30. Live context closes that gap. When you attach
workspace files (or a pack) from the palette, the attach press ties a
subscription to the conversation's thread key and pack — the daemon's
registry records the attached version — and every watcher batch after that
re-checks the subscribed paths.

## What you see

- **The nudge**: within 2 seconds of a change (the `NUDGE_DEADLINE_MS`
  budget, enforced synchronously in the watcher batch tick), the card
  appears: "N files changed since attached", one row per path with a
  changed/removed badge.
- **Attach diffs**: for every changed path the card fetches the current
  view through `fs.read`, composes the line delta against the version you
  actually attached (explicit `### Delta:` header, the M18 secret policy,
  the token estimate) and joins it to the composer draft. Nothing sends
  itself — the draft waits for you (the M96 no-send guardrail).
- **Refresh**: re-attach the full current content instead.
- **Mute thread**: one click silences the thread (`live.setMuted`);
  unmuting is the same toggle. Ignored files never nudge — the watcher's
  shared deny machinery filters them before a batch exists.

## Where the state lives

The subscription registry is daemon state (`<stateDir>/live-subs.json`),
snapshotted on clean stop and restored fail-closed at boot; a daemon
restart keeps your subscriptions, a page reload asks for one attach to
re-seed the version cache. The attached hash is resolved daemon-side from
the raw file (the conversation view may be M18-masked), so the
hash-identical skip compares like with like.

## Wire surface

`live.subscribe` / `live.unsubscribe` / `live.attach` / `live.setMuted`
over the companion (the `workspace` capability, negotiated at protocol
minor ≥ 1), and the `live.nudge` event. The extension's background owns
one native-messaging relay session for the four methods and fans the
nudges into the AI-Mode tabs; `packages/core/src/live-context.ts` holds
the decision tables (registry bounds, the 2 s budget, the delta format
with explicit headers and honest budget refusals).
