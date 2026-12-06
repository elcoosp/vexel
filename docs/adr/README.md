# Architecture Decision Records

| ADR                               | Title                                                            | Status   |
| --------------------------------- | ---------------------------------------------------------------- | -------- |
| [0001](0001-repair-invariants.md) | Code-Repair Invariants, Conflict Resolution & Bailout Guarantees | Accepted |
| [0002](0002-core-package.md) | `@vexel/core` — one pure-TypeScript home for shared logic | Accepted |
| [0003](0003-typed-rpc-protocol.md) | Typed RPC protocol v1 and wire compatibility | Accepted |
| [0013](0013-privacy-inventory-and-encrypted-thread-cache.md) | Privacy inventory as generated docs and the encrypted answer cache | Accepted |
| [0014](0014-extension-origin-fs-host.md) | Extension-origin filesystem host (fs-host) over typed RPC | Accepted |
| [0015](0015-supply-chain-reproducibility.md) | Supply-chain reproducibility: deterministic archives, SBOM and fail-closed gates | Accepted |
| [0016](0016-skills-trust-model.md) | Skills trust model: pinned, receipted, quarantined installs | Accepted |

## How to add an ADR

1. Copy `0000-template.md` (or the latest accepted ADR) to `00NN-short-title.md`.
2. Fill in Context, Decision, Consequences.
3. Link it from this index.
4. Reference the audit table in `docs/audits/repair-audit.md` for the bug classes
   the ADR addresses.
