# Per-site ToS review template (M96)

One completed copy of this template lives in `docs/security/` per site adapter, named `tos-review-<site>.md`, recorded BEFORE the adapter reaches a store release (the M96 scope: "Per-site ToS review template and sign-off recorded"). The reviewer is the maintainer cutting the release; re-review is required when the adapter gains a new action class.

```
# ToS review — <site name> (<site origin>)

| Field | Value |
|---|---|
| Adapter | <adapters/<dir> path> |
| Reviewed against | <site terms URL + access date> |
| Review date | <YYYY-MM-DD> |
| Reviewer | <name / handle> |
| Verdict | <CLEARED / CLEARED WITH NOTES / BLOCKED> |

## 1. What Vexel does on this site

- Observation surface: <which DOM areas the adapter reads>
- Composer interactions: <insert text / read draft — expect "insert only">
- Automated control clicks: <list each adapter method that clicks a host
  control; expect "none" or attachment-chip remove class actions only>
- Sends performed by Vexel: <expected "none — the user sends">

## 2. Accessibility posture

- Anchors: <structural anchors used; confirm no obfuscated class names or
  jsname selectors (AGENTS.md rule 5)>
- Privileged page APIs: <confirm none — no page-origin localStorage /
  IndexedDB from content scripts, no network egress beyond the loopback
  companion channel>

## 3. Terms-of-service interpretation

- Automation clause: <what the terms say about automation / bots, and the
  conservative reading Vexel takes>
- Data clause: <what the terms say about collecting or processing page
  content, and how Vexel's local-only posture fits>
- Rate clause: <what the terms say about rate limits, and how the M96
  caps (30 s gesture freshness, 10 sends/min) sit inside them>

## 4. Residual risks and mitigations

- <risk → mitigation; write "Conservative interpretation; legal review at
  M191" for anything ambiguous — ambiguity never resolves in favor of
  more automation>

## 5. Sign-off

- Recorded by: <name / handle>
- Recorded at: <YYYY-MM-DD, commit or release>
- Next review trigger: <adapter action-class change / site terms change>
```
