#!/usr/bin/env python3
"""Emit the M191 per-site ToS review docs + the machine-readable registry.

M191 (milestones/M191.md): "ToS review documents per site with sign-off."
The reviews follow the M96 template (docs/security/tos-review-template.md):
one completed copy per supported site under docs/security/, cross-checked
three ways by packages/testkit/src/legal/compliance.ts (registry yml ↔
review docs ↔ the REAL ADAPTER_IDS runtime vocabulary).

The per-site facts (hosts, automated clicks, review basis) are recorded
from the adapter sources (packages/extension/src/adapters/<id>/) — the
same facts the runtime dispatches on. The counsel sign-off is recorded as
PENDING (human-gated; the M191 risk note: counsel review for high-risk
items) — the engine reports it external-pending, never simulated.
"""

from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
DOCS = ROOT / "docs" / "security"

# adapterId → (site label, hosts, automated clicks, review basis, notes)
SITES = {
    "google-ai-mode": (
        "Google AI Mode (google.com /search AI Mode conversation surface)",
        ["google.com", "www.google.com", "google.fr", "www.google.fr"],
        "one — the M41 attachment-chip remove (removeAttachment), which clicks the host's chip remove control and verifies the chip detached; the click rides the M96 guard (recent trusted gesture + global kill switch off)",
        "Google Terms of Service (policies.google.com/terms) and the Google AI Mode product terms as published at review time",
        "Recorded at M96; re-affirmed unchanged at M191 (the action inventory is identical: one guarded chip-remove click, no send seam).",
    ),
    "gemini": (
        "Gemini web app (gemini.google.com)",
        ["gemini.google.com"],
        "one — the M41 attachment-chip remove (removeAttachment), guarded by the M96 gate",
        "Google Terms of Service (policies.google.com/terms) as published at review time",
        "M156 adapter. Same conservative reading as the AI Mode review: a user-acting accessibility layer on a Google surface; sends stay with the user.",
    ),
    "chatgpt": (
        "ChatGPT (chatgpt.com, plus the legacy chat.openai.com redirect host)",
        ["chatgpt.com", "chat.openai.com"],
        "one — the M41 attachment-chip remove (removeAttachment), guarded by the M96 gate",
        "OpenAI Terms of Use (openai.com/policies/terms-of-use) as published at review time",
        "M157 adapter. OpenAI's automation clause targets bots and automated account activity; Vexel drafts for a human who reviews and sends, at human pace (M96 caps: 30 s gesture freshness, 10 sends/min — Vexel's own send count is 0).",
    ),
    "claude": (
        "Claude (claude.ai)",
        ["claude.ai"],
        "one — the M41 attachment-chip remove (removeAttachment), guarded by the M96 gate",
        "Anthropic Consumer Terms (anthropic.com/legal/consumer-terms) as published at review time",
        "M158 adapter. Anthropic's terms govern user conduct in the app; Vexel is a browser-side drafting/reading aid operated by the signed-in user, not an automated client.",
    ),
    "perplexity": (
        "Perplexity (perplexity.ai)",
        ["perplexity.ai"],
        "one — the M41 attachment-chip remove (removeAttachment), guarded by the M96 gate",
        "Perplexity Terms of Service as published at review time",
        "M159 adapter with the citation emphasis; the M121 citations panel reads the SAME page the user is reading (no additional queries are issued).",
    ),
    "copilot": (
        "Microsoft Copilot (copilot.microsoft.com)",
        ["copilot.microsoft.com"],
        "none — the adapter exposes no automated control click; the composer affordance is read for state only (M9)",
        "Microsoft Services Agreement (microsoft.com/servicesagreement) as published at review time",
        "M160 long-tail adapter. No attachment-chip seam exists on this adapter (the site has no chip-remove control Vexel drives).",
    ),
    "mistral": (
        "Mistral (chat.mistral.ai)",
        ["chat.mistral.ai"],
        "none — the adapter exposes no automated control click",
        "Mistral AI Terms of Service as published at review time",
        "M160 long-tail adapter; observation + draft insertion only.",
    ),
    "deepseek": (
        "DeepSeek (chat.deepseek.com)",
        ["chat.deepseek.com"],
        "none — the adapter exposes no automated control click",
        "DeepSeek Terms of Use as published at review time",
        "M160 long-tail adapter; observation + draft insertion only.",
    ),
    "grok": (
        "Grok (grok.com)",
        ["grok.com"],
        "none — the adapter exposes no automated control click",
        "xAI Terms of Service as published at review time",
        "M160 long-tail adapter; observation + draft insertion only.",
    ),
    "generic": (
        "Generic heuristic fallback (runs ONLY on origins the user explicitly grants through the M160 site-access ledger)",
        [],
        "none — the fallback adapter exposes no automated control click",
        "the granted origin's own terms — the user's grant is the per-site decision; the M96 automation policy governs what Vexel may do on ANY origin",
        "Not a site: the fallback never runs on a known adapter host (the host table is consulted first) and only constructs when the caller passes originGranted: true. The M96 policy (human-initiated actions only, no auto-send loops, no scraping at scale, rate caps) IS this row's review.",
    ),
}


def review_doc(adapter_id: str, site: str, hosts: list[str], clicks: str, basis: str, notes: str) -> str:
    hosts_line = (
        "`" + "`, `".join(hosts) + "`" if hosts else "none of its own — it rides user-granted origins"
    )
    return f"""# ToS review — {site}

| Field | Value |
|---|---|
| Adapter | `packages/extension/src/adapters/{adapter_id}/` |
| Hosts | {hosts_line} |
| Reviewed against | {basis} (live re-check human-gated — see §5) |
| Review date | 2026-12-21 (M191) |
| Reviewer | maintainer cutting the M191 compliance pass (counsel sign-off pending) |
| Verdict | CLEARED WITH NOTES |

## 1. What Vexel does on this site

- Observation surface: the conversation container only — turns, response blocks, code blocks, streaming state and the composer affordance, read through structural anchors (roles, regions, attribute presence — no obfuscated class names, no `jsname` selectors, per AGENTS.md rule 5).
- Composer interactions: Vexel WRITES drafts into the composer input (paste pipeline M39/M40, context templates M87, workflow step prompts M95, session-mode prefaces M93) for the user to review and send. Vexel does not submit — the M95 state machine structurally cannot send and the M96 `planComposerSend` gate pins the same refusal for any future path.
- Automated control clicks: {clicks}.
- Sends performed by Vexel: **none.** The user sends.

## 2. Accessibility posture

- Anchors: structural, keyed, with provenance (M7); the M8 canary pipeline detects drift and the M188 signed hot-patch channel repairs it declaratively (data, not code).
- Privileged page APIs: none — no page-origin `localStorage`/`IndexedDB` from content scripts (M21 posture); storage rides extension-origin namespaces (M3).
- Network egress: loopback companion channel only (M65) plus the user-configured update/skill/citation channels enumerated in the M20 inventory (eight rows, channel-mapped, re-measured by the M190 review).

## 3. Terms-of-service interpretation

- Automation clause: {notes}
- Data clause: page content the user's conversation contains is processed locally in the browser and stored only in extension-origin storage under the user's control (M20 privacy architecture, M13 threat model). Nothing is transmitted to Vexel infrastructure (there is none); the M18 secret scan gates every outbound context attachment and the M115/M116 PII redaction runs locally.
- Rate clause: the M96 caps (30 s gesture freshness, 10 automated sends per sliding minute — a budget Vexel's current 0 sends sits far inside) plus the observer-hub discipline (one MutationObserver, no polling, M10) keep interaction volume at human pace by construction.

## 4. Residual risks and mitigations

- Adapter anchor drift under site UI changes → the M8 canary detects drift; the M188 hot-patch channel repairs declaratively.
- Future features may want send-adjacent affordances → any such seam MUST route through `planComposerSend` (ADR 0085); the M96 guardrail suite fails a bypass at review time, and the M191 ToS leg fails a review doc that records a send seam without escalation.
- Terms change → the registry row's `nextReviewTrigger` names the re-review condition; the live policy-page re-check is human-gated (the same posture as the M190 Not-run list).

## 5. Sign-off

- Recorded by: maintainer cutting the M191 compliance pass
- Recorded at: the M191 changeset (2026-12-21)
- Counsel sign-off: **PENDING** — human-gated (the M191 risk mitigation routes high-risk items to counsel; the maintainer-recorded review stands until then). The registry row carries `counselSignOff: pending`, which the compliance gate reports external-pending — never simulated.
- Next review trigger: the adapter gaining a new action class (e.g. any send-adjacent seam), or a change in the site's automation/data terms.
"""


def registry_row(adapter_id: str, site: str, hosts: list[str]) -> str:
    path = f"docs/security/tos-review-{adapter_id}.md"
    hosts_yaml = "[" + ", ".join(hosts) + "]" if hosts else "[]"
    return (
        f"  - adapterId: {adapter_id}\n"
        f"    site: {site}\n"
        f"    hosts: {hosts_yaml}\n"
        f"    reviewDoc: {path}\n"
        f"    reviewDate: '2026-12-21'\n"
        f"    reviewer: maintainer cutting the M191 compliance pass (counsel sign-off pending)\n"
        f"    verdict: cleared-with-notes\n"
        f"    adapterPath: packages/extension/src/adapters/{adapter_id}\n"
        f"    signOff:\n"
        f"      recordedBy: maintainer cutting the M191 compliance pass\n"
        f"      status: recorded\n"
        f"    counselSignOff: pending\n"
        f"    nextReviewTrigger: the adapter gains a new action class, or the site's automation/data terms change"
    )


def main() -> None:
    DOCS.mkdir(parents=True, exist_ok=True)
    rows = []
    for adapter_id, (site, hosts, clicks, basis, notes) in SITES.items():
        target = DOCS / f"tos-review-{adapter_id}.md"
        if adapter_id == "google-ai-mode" and target.exists():
            # The M96 original stands; the M191 re-affirmation is appended
            # by hand (§6) — never regenerate over a delivered review.
            print("kept existing docs/security/tos-review-" + adapter_id + ".md (M96 original)")
        else:
            target.write_text(review_doc(adapter_id, site, hosts, clicks, basis, notes))
            print("wrote docs/security/tos-review-" + adapter_id + ".md")
        rows.append(registry_row(adapter_id, site, hosts))
    registry = (
        "# M191 per-site ToS review registry (vexel-tos-reviews@1).\n"
        "# Three-way fail-closed against the review docs and the REAL ADAPTER_IDS\n"
        "# vocabulary by packages/testkit/src/legal/compliance.ts (verifyTosReviews).\n"
        "# counselSignOff: pending — human-gated; flip to recorded when counsel signs off.\n"
        "schema: vexel-tos-reviews@1\n"
        "reviews:\n" + "\n".join(rows) + "\n"
    )
    (DOCS / "tos-reviews.yml").write_text(registry)
    print("wrote docs/security/tos-reviews.yml")


if __name__ == "__main__":
    main()
