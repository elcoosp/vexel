/**
 * M42 calibration corpus (milestones/M42.md) — deterministic samples per
 * content family with REFERENCE token counts produced by the public OpenAI
 * `gpt2` BPE (tiktoken). Regenerate with `python3 scripts/calibrate-tokens.py`
 * (network needed only on first download of the public vocab). The CI test
 * re-derives median/p95 error from these committed counts — no tokenizer
 * dependency, no network at test time.
 *
 * Prose/code/json/yaml samples are fixed slices of real repository files;
 * languages the repo does not carry (Python, Rust, Go, Java, shell, SQL,
 * HTML, CSS, minified) use representative authored fixtures.
 */

export interface TokenCorpusEntry {
  /** Content family the estimator must detect or be hinted with. */
  family: 'prose' | 'code' | 'json' | 'yaml' | 'minified'
  /** Optional file-name hint driving language calibration. */
  hint?: string
  /** Human-readable provenance of the sample. */
  label: string
  text: string
  /** Reference count: OpenAI gpt2 BPE (tiktoken), generated offline. */
  ref: number
}

export const TOKENS_CORPUS: readonly TokenCorpusEntry[] = [
  {
    family: 'prose',
    label: 'README.md intro',
    text: '<div align="center">\n  <img src="https://cdn.jsdelivr.net/gh/elcoosp/vexel@main/docs/logo.png" alt="Vexel Logo" width="300"/>\n  <p>\n    <strong>A Chrome extension for developers that fixes Google AI Mode\'s paste truncation and UI lag.</strong><br/>\n    Vexel intercepts clipboard pastes over 8,000 characters and converts them into file attachments before Google AI Mode can truncate them. It also virtualizes off-screen conversation turns so long sessions stay responsive, and a local bridge exposes your <code>~/.agents/skills/</code> playbooks through a palette. Built for multi-turn coding sessions on <code>google.com</code> and <code>google.fr</code>.\n  </p>\n  <p>\n    <a href="https://github.com/elcoosp/vexel/blob/main/LICENSE"><img src="https://img.shields.io/github/license/elcoosp/vexel?style=flat-square" alt="MIT License"/></a>\n    <a href="https://developer.chrome.com/docs/extensions/develop/migrate"><img src="https://img.shields.io/badge/Chrome-Manifest%20V3-blue?style=flat-square" alt="Chrome Manifest V3"/></a>\n    <a href="https://nodejs.org"><img src="https://img.shields.io/badge/node-%3E%3D20-brightgreen?style=flat-square" alt="Node.js 20+"/></a>\n    <a href="https://www.typescriptlang.org"><img src="https://img.shields.io/badge/TypeScript-blue?style=flat-square" alt="TypeScript"/></a>\n  </p>\n  <p>\n    <a href="#quickstart">Quickstart</a> •\n    <a href="#why-vexel-exists',
    ref: 496,
  },
  {
    family: 'prose',
    label: 'AGENTS.md principles',
    text: 'oller (defaults, patch/import validation, managed overlay; M18 secrets.scanMode)\n│   │   │   ├── privacy/            # M20 privacy inventory enforcement, AES-GCM vault core + background client, Forget-everything engine (docs/privacy/inventory.yml is the source of truth)\n│   │   │   ├── fs-host/            # M21 extension-origin filesystem host: core (policy-gated ops over ports), page/offscreen document, background client, one-time page-origin purge migration\n│   │   │   ├── vault/              # M20 offscreen vault document (vault.html): non-extractable AES-GCM cache key in extension-origin IndexedDB\n│   │   │   ├── adapters/           # M7 SiteAdapter layer: types.ts contract + google-ai-mode (selectors.ts provenance table, detect/composer/turns/health) — the ONLY site-DOM-aware code; M41 adds the optional attachment seam (`attachments()`, verified `removeAttachment()`)\n│   │   │   ├── logging/            # M5 structured logging (redacting ring buffer), feature guard, diagnostics bundle, health mirror\n│   │   │   ├── doctor/             # M38 doctor: pure check engine (10 failure modes with fix actions, unit-tested over ports) + options-page surface binding the real ports (health probe, pairing, fs.status, storage estimate, MV3, health mirror)\n│   │   │   ├── locales/            # Compiled & source .po message catalogs\n│   │   │   └── features/\n│   │   │       ├── host.ts    ',
    ref: 491,
  },
  {
    family: 'prose',
    label: 'SECURITY.md policy',
    text: "                                  |\n| `main` (development)  | ✅ (security fixes land here first) |\n| anything older        | ❌ — upgrade                        |\n\n## Reporting a vulnerability\n\n**Do not open a public issue for a security report.**\n\nUse GitHub's private vulnerability reporting (Security tab → Report a\nvulnerability) on this repository. If you cannot use it, contact the\nmaintainer directly and ask for an encrypted channel first — do not attach\ndetails to any public medium.\n\nInclude: affected version/commit, reproduction steps or PoC, impact, and\nwhether the issue is exploitable without a local workspace registration.\n\n## Response process\n\n1. **Acknowledgement** within 2 business days.\n2. **Triage** against the STRIDE model and the severity table in\n   `docs/security/threat-model.md` §6 (S0 patch ≤ 72 h, S1 ≤ 14 d).\n3. **Fix** developed on a private branch; regression test added first\n   (every fix begins as a failing harness probe).\n4. **Disclosure** — coordinated, **90 days** after the fix ships (or at the\n   reporter's preference), crediting the reporter unless they ask not to.\n\n## Safe harbour\n\nWe consider good-faith security research a contribution, not an attack.\nProvided you avoid privacy violations, destroy data, degrade service, or\nsocial-engineer anyone, we will not pursue or support action against you for\nprobing Vexel in your own environment. Scope: thi",
    ref: 401,
  },
  {
    family: 'prose',
    label: 'PRIVACY.md data',
    text: ' local-first privacy: **we do not collect, transmit, sell, or store any user data on external servers.** Vexel contains **zero** third-party analytics SDKs, **zero** tracking pixels, **zero** advertisements, and sends **no** data to any Vexel-operated server. Prompts and attached context are transmitted exclusively to Google AI Mode (`https://google.com`) under Google\'s Privacy Policy.\n\nThis policy is GENERATED from the machine-readable data inventory (`docs/privacy/inventory.yml`) and enforced by tests (`packages/extension/test/unit/privacy-inventory.test.ts`, `forget.test.ts`, `no-network-egress.test.ts`, `no-egress-chunks.test.ts`): a new storage key or IndexedDB database without an inventory entry fails CI, the docs are regenerated from the inventory (hand edits to the generated region fail), and "Clear all Vexel data" is proven to leave zero keys.\n\n<!-- BEGIN GENERATED: privacy-inventory -->\n## Storage inventory (what Vexel stores on your device)\n\nEvery key the code can write, where it lives, how long it survives, and how to erase it.\n\n### chrome.storage.local (extension origin)\n\n| Key | What it holds | Retention | How to erase |\n|---|---|---|---|\n| `vexel:locale` | Language override you pick in the popup (i18n.ts) | Until changed or removed | Popup language selector → "Auto"; options page reset |\n| `vexel:runtime-health` | Feature health for the popup indicator (M5): whic',
    ref: 385,
  },
  {
    family: 'prose',
    label: 'ROADMAP vision',
    text: 'nce criteria, tests, budgets, risks, and the shared agent protocol.\n> **Basis:** repository `elcoosp/vexel` at commit `14ceff1` (v0.3.0), 10.3k LOC TypeScript, audited statically and dynamically (see M0).\n\n---\n\n## 1. Vision\n\n**Vexel makes AI chat a first-class local developer tool — private by construction, fast by budget, and polished down to the last interaction.**\n\nToday Vexel is a Chrome extension that fixes Google AI Mode for coding (large pastes, truncated code blocks, long-thread lag, `/` skills, `@` files, save-to-file). The end state is a complete, trustworthy **local developer cockpit around any AI chat**: it prepares exactly the right context, repairs and verifies what comes back, applies it safely with undo, closes the loop with tests and review, remembers what matters, and does all of this on-device with no telemetry.\n\n### North-star outcomes (measured, not aspirational)\n\n| # | Outcome | Measure (target by v4.0) |\n|---|---|---|\n| 1 | Never lose or leak user data | 0 data-loss paths; 0 secrets sent without a visible warning; all writes undoable |\n| 2 | Invisible performance | Main-thread cost at load ≤ 20 ms; INP p95 < 100 ms while streaming; CLS = 0 from Vexel; 500-turn thread < 40 MB |\n| 3 | Resilient to host changes | Drift detected < 6 h, hotfix < 24 h; repair accuracy ≥ 99% on the public corpus |\n| 4 | Accessible to everyone | WCAG 2.2 AA audited; 24+ locales i',
    ref: 391,
  },
  {
    family: 'prose',
    label: 'milestones/M40.md',
    text: ' 2027 Q4 |\n| Size | M (~4 agent-days) |\n| Depends on | [M39](M39.md), [M18](M18.md) |\n| Unlocks | — |\n| Audit findings addressed | — |\n\n## Goal\n\nDetect what was pasted (log, stack trace, code by language, JSON, diff, table, URL list), name and type the attachment accordingly, show a chip with preview and an Undo/Paste-inline choice.\n\n## Why this, why now\n\nPasted attachments are all `prompt-<timestamp>.txt`; the model benefits from correct file types and users from control. Secrets scanning (M18) should run here too.\n\n## Scope — tasks\n\n- [x] Detector pipeline with confidence (language by tokens/heuristics, stack-trace patterns for JS/Python/Java/Rust/Go, JSON validity, unified diff headers).\n- [x] Filename strategy `paste-<kind>-<shortid>.<ext>`; preserve extension for code so downstream tools render it.\n- [x] Threshold per setting; offer "paste inline anyway" within the undo window.\n- [x] Run secret scan and show findings before commit when mode requires.\n- [x] Preview chip with first lines, size, tokens, rename and remove.\n- [x] Large-binary and image paste routed to M48.\n\n## Acceptance criteria\n\n- [x] Detector ≥ 95% accuracy on the labeled paste corpus.\n- [x] Undo restores exact original text.\n- [x] Secret findings shown before attach.\n\n## Test plan\n\n- Corpus accuracy test.\n- DOM: undo flow.\n- Property: detection never mutates content.\n\n## Risks and mitigations\n\nRisk: wrong t',
    ref: 406,
  },
  {
    family: 'prose',
    label: 'milestones/M43.md',
    text: '# M43 — Context engine v1: selection, ignore rules, budgets, ordering\n\n| Field | Value |\n|---|---|\n| Phase | P2 — Core Product Excellence |\n| Track | CTX |\n| Target release | v0.8.0 |\n| Target window | 2027 Q4 |\n| Size | L (~7 agent-days) |\n| Depends on | [M1](M1.md), [M16](M16.md), [M42](M42.md) |\n| Unlocks | [M44](M44.md), [M45](M45.md), [M46](M46.md), [M47](M47.md), [M48](M48.md), [M54](M54.md), [M92](M92.md), [M112](M112.md) (+1 more) |\n| Audit findings addressed | BUG-34, BUG-12 |\n\n## Goal\n\nBuild the single context engine used by bridge and extension: include/exclude by globs and `.gitignore`/`.vexelignore`, binary and size rules, relevance ordering and token-budgeted packing.\n\n## Why this, why now\n\nBUG-34: packing reads whole files before size checks, takes the first 60 alphabetical files, and ignores common junk types.\n\n## Scope — tasks\n\n- [ ] `ContextPlan` (inputs: selections, globs, budget) → `ContextBundle` with included, truncated and skipped lists and reasons.\n- [ ] Ordering: entry points and manifests first, recently changed (git), user-selected highest, tests last.\n- [ ] Truncation strategies: head/tail, signature-only (M44), summary markers.\n- [ ] Stat-before-read, streaming reads with hard caps, symlink refusal.\n- [ ] Explainability: UI shows why each file was included/skipped.\n- [ ] Respect denies from workspace policy and secret scan.\n\n## Acceptance criteria\n\n',
    ref: 452,
  },
  {
    family: 'prose',
    label: 'docs/settings.md',
    text: ' by hand.\nEvery user-tunable constant has a setting, a default and a doc line (M4.md).\n\n| Path | Type | Default | Description | Since | Stability |\n|---|---|---|---|---|---|\n## general\n\n| `general.language` | enum: auto \\| en \\| fr \\| es \\| de \\| pt-BR \\| ja \\| zh-CN \\| zh-TW \\| ko | `"auto"` | UI language: Auto follows the browser, or pin one of the Vexel locales. | 0.4.0 | stable |\n| `general.theme` | enum: system \\| light \\| dark \\| high-contrast | `"system"` | UI theme: system follows the host page and OS, or force light, dark or high-contrast (M29). | 0.4.0 | stable |\n\n## input\n\n| `input.pasteThreshold` | number 500–200000 | `8000` | Pastes longer than this become .txt attachments instead of text (replaces MAX_SAFE_LENGTH). | 0.4.0 | stable |\n| `input.smartPasteConfidence` | number 0–100 | `65` | Smart paste (M40): name attachments paste-<kind>-<id>.<ext> only when detection confidence reaches this percent; 0 keeps every attachment .txt. | 0.4.0 | stable |\n| `input.triggerCharacters` | string | `"/@"` | Characters that open the palette: first = command trigger, optional second = file trigger. | 0.4.0 | stable |\n| `input.triggerMode` | enum: newline-slash \\| anywhere \\| off | `"newline-slash"` | When triggers fire: newline-slash (BUG-19), anywhere (pre-0.3.1 rule), or off to disable. | 0.4.0 | stable |\n\n## shortcuts\n\n| `shortcuts.scrollLastPrompt` | shortcut | `"Alt+ArrowDo',
    ref: 467,
  },
  {
    family: 'prose',
    label: 'docs/testing.md',
    text: 'workflows/ci.yml`.\n\n## The pyramid\n\n| Layer | Script | Engine | Owns (bug class) | Budget |\n|---|---|---|---|---|\n| Unit | `pnpm test:unit` | Node | Pure logic: parsers, policy, redaction, index invalidation, protocol schemas | < 90 s |\n| DOM | `pnpm test:dom` | linkedom | Feature wiring against the captured AI-Mode HTML fixtures, minus layout | < 60 s |\n| Contracts | `pnpm test:contracts` | Node | The wire shapes the extension and bridge share (protocol catalogue) | < 15 s |\n| Browser | `pnpm test:browser` | Real Chromium + Firefox (Playwright) | Layout, IntersectionObserver, virtualization, extension boot (popup/background/content), engine parity | < 4 min CI (Linux) |\n| E2E | `pnpm test:e2e` | Real Chromium + real bridge | Full-stack flows: pairing, paste, save, repair against the daemon on :49152 | suite-local |\n| Perf | `pnpm bench` | Node | p95 budgets for every hot seam (router, pack, secrets, index...) | gate |\n| Size | `pnpm size` | Node | Bundle budgets (loader ≤ 3 kB gz, boot ≤ 60 kB gz, chunks ≤ 25 kB gz) | gate |\n| Property | `packages/*/test/*.test.ts` (fast-check) | Node | Invariants of pure seams (fence round-trip, gitignore subset, frontmatter, path policy, diff/patch, secret redaction) — M26 | in-suite |\n| Fuzz | `pnpm fuzz` / `pnpm fuzz:nightly` | Node (custom, seeded, coverage-guided) | Crash classes in adversarial parsers: protocol validators, tarball extra',
    ref: 430,
  },
  {
    family: 'prose',
    label: 'docs/keyboard-model.md',
    text: 'face\n> fully operable by keyboard only." Every row is pinned by a test — the\n> test path is named per row. Primitives\' pattern behavior lives in\n> `packages/ui/test/components/` (collections + overlays); surface wiring is\n> pinned in `packages/extension/test/dom/`.\n\n## Shared primitives (packages/ui)\n\n| Control | Keys | Behavior | Test |\n|---|---|---|---|\n| `vx-menu` / `vx-menu-item` | `↓` `↑` `Home` `End` | Roving tabindex among enabled items; wraps | `collections.test.ts › menu` |\n| `vx-menu` | `Enter` `Space` | Activates the focused item → `vx-select` | `collections.test.ts › menu` |\n| `vx-menu` | `Esc` | Emits `vx-close` | `collections.test.ts › menu` |\n| `vx-listbox` / `vx-option` | `↓` `↑` `Home` `End` | Roving tabindex over options | `collections.test.ts › listbox` |\n| `vx-listbox` | `Enter` `Space` | Selects active option → `vx-change` (`multiple` toggles) | `collections.test.ts › listbox` |\n| `vx-tabs` / `vx-tab` | `←` `→` `Home` `End` | Roving tabindex, automatic activation | `collections.test.ts › tabs` |\n| `vx-dialog` (modal) | `Tab` `Shift+Tab` | Focus trapped inside the dialog, cycles | `overlays.test.ts › dialog` |\n| `vx-dialog` | `Esc` | `vx-cancel` (cancelable) → `vx-close` | `overlays.test.ts › dialog` |\n| `vx-dialog` | open / close | Initial focus = first focusable; focus restored to trigger | `overlays.test.ts › dialog` |\n| `vx-switch` | `Space` `Enter` | To',
    ref: 523,
  },
  {
    family: 'prose',
    label: 'ADR 0020',
    text: 'repositories (M36: "poor for large repos"). M36 requires a fast\nfuzzy matcher (fzf-v2 style scoring, path-aware boundaries) over large file\nlists, combined with frecency, running in a Worker with cancellable queries,\nhighlight ranges for rendering, and the budgets "100k paths: index build\n< 150 ms, query p95 < 16 ms".\n\n## Decision\n\n1. **The engine is `@vexel/core` (`fuzzy.ts`), pure and zero-dependency** —\n   the same module runs in the extension Worker, the bridge and examples.\n   The scorer takes the better of two deterministic O(n) alignments\n   (earliest-greedy and boundary-preferring); no DP table, because the\n   100k-path query budget forbids per-path quadratic work. Scores encode\n   the M36 scope pins: consecutive bonus, boundary/camelCase bonus,\n   path-segment (basename) weighting and gap penalties.\n2. **Typed-array index + character-class mask prefilter.** Paths live in a\n   flat `Uint16Array` with an `Int32Array` offset table, a per-path 32-bit\n   character mask, and cached basename offsets — every query rejects paths\n   that cannot match in O(1) without touching path text. The hot matcher\n   allocates nothing (inline case folding, scratch position buffers,\n   native `indexOf` scans); highlight ranges materialize only for the\n   ranked hits that leave `search`. Stage-1 keeps a bounded shortlist\n   (5×limit); stage 2 re-scores it with both alignments. Measured on the\n',
    ref: 403,
  },
  {
    family: 'prose',
    label: 'README build section',
    text: 'onsive.\n- **Cross-domain**: works on both `google.com` and `google.fr`.\n- **Zero-config skills**: drop a playbook into `~/.agents/skills/` and it appears in the palette.\n\n## How it works\n\nVexel is a pnpm monorepo with two packages:\n\n- `packages/extension`: a Chrome Manifest V3 extension. `background.js` manages extension lifecycle, and `content.js` runs in the Google AI Mode page, intercepting pastes and virtualizing turns.\n- `packages/bridge`: a local Node.js server (native ESM) that reads `~/.agents/skills/` and serves playbooks to the extension.\n\n```mermaid\nflowchart LR\n  A[Google AI Mode page] --> B[content.js]\n  B --> C[Paste intercept: >8,000 chars → .txt]\n  B --> D[Slash skill palette]\n  B --> E[Turn virtualization]\n  D --> F[packages/bridge]\n  F --> G[~/.agents/skills]\n```\n\n## Usage\n\n### Paste a long file\n\nOpen Google AI Mode on `https://google.com` or `https://google.fr`, paste a log or source file over 8,000 characters, and Vexel attaches it as a `.txt` file instead of truncating the input.\n\n### Inject a skill\n\nPress `Cmd+K` (`Ctrl+K` on Linux/Windows), search your `~/.agents/skills/` playbooks, and select one to inject it into the conversation.\n\n### Keep long sessions responsive\n\nScroll through a multi-turn session as normal. Vexel virtualizes off-screen turns, so the DOM stays small and the UI stays responsive.\n\n## Internationalization (i18n)\n\nVexel uses **Lingui v6',
    ref: 434,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'core/pack.ts',
    text: "e (bytes) the planner will read when `io.stat` is\n   * available; larger files stay in the tree but are never inlined\n   * (default 1 MiB). BUG-34 (M0): `/pack-folder` must not read a 2 GB file.\n   */\n  maxReadBytes?: number\n  /** The one dotted file name the packer keeps (default `.env.example`). */\n  allowDotfileName?: string\n}\n\nexport interface PackResult {\n  folderName: string\n  fileCount: number\n  tokensEst: number\n  /** The full document (header + body) sent to the model. */\n  content: string\n  /** The body only (everything below the header), used for the token estimate. */\n  body: string\n  /** Tree lines after filtering (the `#### Included Files` list). */\n  tree: string[]\n  /** Candidate paths after the segment/extension filters. */\n  candidates: string[]\n}\n\nconst DEFAULT_MAX_FILES = 60\nconst DEFAULT_MAX_TOTAL_BYTES = 180 * 1024\nconst DEFAULT_MAX_FILE_CHARS = 96 * 1024\nconst DEFAULT_MAX_READ_BYTES = 1024 * 1024\n\n/**\n * Generated artifact extensions the packer skips entirely (BUG-34, M0):\n * sourcemaps, vector assets, wasm blobs and sqlite databases are never\n * useful inline context. `*.min.js` is caught by suffix in the filter loop.\n */\nexport const GENERATED_PACK_EXTS: ReadonlySet<string> = new Set([\n  '.map',\n  '.svg',\n  '.wasm',\n  '.sqlite',\n  '.sqlite3',\n])\n\n/**\n * Relevance classes for BUG-34 (M0): the packer historically took the first\n * `maxFiles` candidates al",
    ref: 436,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'core/ignore.ts',
    text: '/**\n * core/ignore — the single documented default set of ignored directory names,\n * binary extensions, packable code extensions and lockfiles, plus a\n * .gitignore-style matcher.\n *\n * M1 (milestones/M1.md): "Move IGNORED_DIRS, BINARY_EXT, ALLOWED_CODE_EXT,\n * lockfile list into core/ignore with one documented default set and\n * .gitignore-style matcher (glob → regex, negation, anchoring, directory-only\n * rules)." The sets below merge the three variants that previously drifted\n * between `packages/bridge/src/server.ts` (browse + pack), the\n * `packages/extension` pack-folder locals and `features/local-fs.ts` (PAT-03).\n */\n\n/**\n * Directory names every consumer must skip when walking a tree.\n *\n * Documented union of the historical variants, revised by M0 BUG-12\n * (milestones/M0.md §M0.4): "IGNORED_DIRS also hides legitimate project dirs\n * at any depth: `tests`, `build`, `target`, `Public`, `Library`. … default\n * list fixed". The set now only hides generated/third-party output that is\n * conventionally never hand-written source. Source-like directories\n * (`tests`, `evals`), workspace-legitimate names (`Public`, `Library`, the\n * macOS user-home dirs) and the misspelled `pycache` entry no longer match;\n * per-directory noise above the default set belongs in `.gitignore`, which\n * the git-discovered pack path and consumers honor.\n */\nexport const DEFAULT_IGNORED_DIRS: Reado',
    ref: 396,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'core/fuzzy.ts',
    text: "/\nfunction maskBit(code: number): number {\n  if (code >= 97 && code <= 122) return 1 << (code - 97)\n  if (code >= 48 && code <= 57) return 1 << 26\n  if (code === 46) return 1 << 27 // '.'\n  if (code === 45) return 1 << 28 // '-'\n  if (code === 95) return 1 << 29 // '_'\n  if (code === 47) return 1 << 30 // '/'\n  if (code === 32) return 1 << 31 // ' '\n  return 0\n}\n\nfunction pathMask(path: string): number {\n  let mask = 0\n  for (let i = 0; i < path.length; i++) mask |= maskBit(fold(path.charCodeAt(i)))\n  return mask\n}\n\nfunction queryMask(query: string): number {\n  let mask = 0\n  for (let i = 0; i < query.length; i++) mask |= maskBit(fold(query.charCodeAt(i)))\n  return mask\n}\n\n/** Next occurrence of `ch` (either case unless strict) at or after `from`. */\nfunction nextOccurrence(path: string, lower: string, upper: string | null, from: number): number {\n  if (upper === null) return path.indexOf(lower, from)\n  const a = path.indexOf(lower, from)\n  const b = path.indexOf(upper, from)\n  if (a === -1) return b\n  if (b === -1) return a\n  return a < b ? a : b\n}\n\n/**\n * Fused scan+score of one alignment into `out`: every query char takes its\n * first (folded, per `strict`) match when `boundaryPreferring` is false,\n * or the consecutive/boundary-preferred match when true. Bonus/gap scoring\n * happens inline; the scans ride native `indexOf`. One pass per alignment,\n * zero allocations.\n * Ret",
    ref: 465,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'bridge/routes.ts',
    text: "  /** True when nothing may be written (client already gone). */\n  abandoned?: boolean\n}\n\nexport type RouteHandler = (ctx: RouteContext) => Promise<RouteResult | null>\n\nexport interface RouteDeps {\n  rootReal: string\n  sanitizeRoots: readonly string[]\n  /** M15: pairing state (keys, sessions, rotation). */\n  pairing: PairingManager\n  /** M16: workspace confinement guard + registered workspace list. */\n  guard: FsGuard\n  workspaces: readonly WorkspaceRecord[]\n  /** M17: the safe write pipeline (plan → confirm → undo). */\n  pipeline: WritePipeline\n  /** M18: the outbound secret-scan policy (mode + runtime allowlist). */\n  secrets: SecretsPolicy\n}\n\n/**\n * M16: the workspace selector — `?ws=` on GET routes, a `ws` body field on\n * POST routes. Empty selects the first registered workspace, so the\n * single-root servers keep answering exactly like before.\n */\nfunction wsFromQuery(url: URL): string {\n  return url.searchParams.get('ws') ?? ''\n}\n\nfunction wsFromBody(body: Record<string, unknown>): string {\n  return typeof body.ws === 'string' ? body.ws : ''\n}\n\n/** A guard denial (unknown workspace, symlink escape, platform or policy) → 403 E_DENIED. */\nfunction deniedGuard(res: GuardResult): BridgeError {\n  if (res.ok) throw new Error('deniedGuard called on an ok resolution')\n  return new BridgeError('E_DENIED', 403, res.detail)\n}\n\n/**\n * M18: the outbound document scan — every workspac",
    ref: 402,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'extension/attachment-ledger.ts',
    text: "/**\n * M41 (milestones/M41.md) — Attachment manager panel: the pure ledger.\n *\n * M41.md scope lines pinned here (quoted verbatim):\n *   \"Panel anchored to the composer with list, per-item size/tokens/secret\n *    status.\"\n *   \"Total budget meter with warnings.\"\n *   \"Rename and reorder where the host allows, else re-attach.\"\n *\n * M41.md acceptance criterion pinned here (quoted verbatim):\n *   - \"Totals accurate within ±5%.\" — the token column is the shared\n *     len/4 stub (`estimateTokens` for content-known items, the same\n *     ratio over bytes for host chips), so the panel total IS the\n *     composer-visible math, not a second opinion.\n *\n * PURE module: no DOM calls (the chip `root` rides through untouched for\n * the panel), no chrome.*, no i18n. Sources are merged with de-dup by\n * name — a file-input attachment (content known, renameable) wins over a\n * same-named host chip. Secret status reuses the M18 engine\n * (`decideOutboundScan`) so panel and pipeline agree on what a finding is.\n */\nimport { estimateTokens, type SecretFinding, type SecretMode } from '@vexel/core'\nimport { decideOutboundScan } from './secrets-scan.ts'\n\n/** Where an attachment came from (drives what the host allows on it). */\nexport type AttachmentSource = 'file-input' | 'host-chip'\n\nexport type AttachmentSecretStatus = 'clean' | 'findings' | 'unknown'\n\nexport interface LedgerInputFile {\n  name:",
    ref: 419,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'extension/paste-plan.ts',
    text: " are pinned in test/unit/paste-plan.test.ts).\n *\n * Naming replaces the M0.3 timestamp scheme: `sha256(content)` gives a\n * deterministic short id, so same-second pastes can never collide\n * (BUG-05e class) and re-pasting the same body is idempotent. The\n * extension-inference hook is the M40 seam (\"Smart paste: content-type\n * detection, naming, preview, undo\" extends this map).\n */\nimport { sha256Hex } from '@vexel/core'\nimport type { PasteDetection } from './paste-detect.ts'\n\n/** M39: \"observe an attachment chip/count change within 1.5 s\". */\nexport const MAX_VERIFY_WAIT_MS = 1500\n\n/** The chunked-insert stage inserts at most this many chars per step. */\nexport const CHUNK_INSERT_SIZE = 40_000\n\n/** The canonical fallback chain, in plan order. */\nexport type PasteRoute = 'file-input' | 'drop' | 'insert' | 'clipboard'\n\nexport const PASTE_ROUTE_ORDER: readonly PasteRoute[] = [\n  'file-input',\n  'drop',\n  'insert',\n  'clipboard',\n]\n\nexport interface PasteChainCaps {\n  /** A composer-scoped, enabled file input was found. */\n  fileInputAvailable: boolean\n  /** The target accepts text insertion (editable / textarea / input). */\n  insertPossible: boolean\n}\n\n/**\n * The ordered attempt list for a paste: the canonical M39 chain with the\n * impossible stages pruned. The executor tries the routes in order; the\n * clipboard route is ALWAYS available (last resort — the text is copied\n * ou",
    ref: 422,
  },
  {
    family: 'code',
    hint: '.ts',
    label: 'extension/options.ts',
    text: "import { t } from '@lingui/core/macro'\nimport { comboFromEvent } from '@vexel/core'\nimport { initLocaleSync } from './i18n'\nimport {\n  DEFAULT_SETTINGS,\n  SETTINGS_FIELDS,\n  importSettings,\n  type SettingsField,\n} from './settings/schema'\nimport { getSettingsController, getSettingsSnapshot } from './settings/store'\nimport { forgetEverything, KNOWN_IDB_DATABASES } from './privacy/forget'\nimport { closeVaultDocument } from './privacy/vault-client'\nimport { loadBridgeAuth, signedBridgeHeaders } from './bridge/auth'\nimport { mountDoctor } from './doctor/surface'\n\n/**\n * M4 (milestones/M4.md) — the extension options page.\n *\n *   \"Create `options.html` + `options.ts` (framework-free … semantic HTML\n *   now) with sections, search-in-settings, reset-to-default per field\" /\n *   \"Settings import/export JSON with schema validation and diff preview\n *   before apply.\"\n *\n * The page is rendered from `SETTINGS_FIELDS` — the schema is the single\n * source of truth (same table that generates docs/settings.md), so a new\n * setting shows up here automatically. Writes go through the settings\n * controller: the whole merged document is validated before anything is\n * stored, and the live subscription applies changes to open AI Mode tabs\n * without a reload.\n */\n\nconst sectionLabels: Record<string, () => string> = {\n  general: () => t`General`,\n  input: () => t`Input`,\n  shortcuts: () => t`Shor",
    ref: 421,
  },
  {
    family: 'code',
    hint: '.css',
    label: 'palette css',
    text: "on.dock-btn.active .dock-keys kbd { border-color: ${UI_COLORS.primaryBorder}; color: ${UI_COLORS.primary}; }`,\n  `.dock-keys kbd.lit { background: ${UI_COLORS.primary}; color: #ffffff !important; border-color: ${UI_COLORS.primary} !important; }`,\n].join('\\n')\n\nexport const POPOVER_CSS = [\n  ':host { all: initial; color-scheme: light; }',\n  `.popover { position: fixed; width: 580px; max-width: calc(100vw - 24px); background: ${UI_COLORS.surface}; backdrop-filter: blur(18px); border: 1px solid ${UI_COLORS.border}; border-radius: ${UI_RADII.panel}; box-shadow: ${UI_SHADOWS.popover}; z-index: 2147483646; display: none; flex-direction: column; overflow: hidden; transform-origin: bottom center; will-change: transform, opacity; font-family: ${UI_FONT_SANS}; color: ${UI_COLORS.text}; }`,\n  '.popover.open { display: flex; }',\n  `.header { display: flex; align-items: center; justify-content: space-between; padding: 9px 12px 8px 12px; border-bottom: 1px solid ${UI_COLORS.surfaceHover}; background: ${UI_COLORS.surfaceHeader}; gap: 8px; flex-wrap: nowrap; }`,\n  `.tabs { display: inline-flex; align-items: center; flex-shrink: 0; }`,\n  '.header-actions { display: inline-flex; align-items: center; gap: 5px; min-width: 0; flex-shrink: 0; }',\n  // M30: header actions are vx-button/vx-icon-button primitives (size sm);\n  // the surface keeps only the \"done\" success state.\n  `vx-button.action-pill.",
    ref: 487,
  },
  {
    family: 'json',
    label: 'root package.json',
    text: '{\n  "name": "vexel",\n  "version": "0.3.0",\n  "private": true,\n  "type": "module",\n  "scripts": {\n    "build": "pnpm -r build",\n    "dev:bridge": "pnpm --filter @vexel/bridge dev",\n    "dev:ext": "pnpm --filter @vexel/extension dev",\n    "lint": "oxlint --deny-warnings -D typescript/no-explicit-any",\n    "lint:fix": "oxlint --fix",\n    "fmt": "oxfmt",\n    "fmt:check": "oxfmt --check",\n    "test": "pnpm test:unit && pnpm test:dom && pnpm test:ui-dom && pnpm test:contracts && pnpm test:e2e",\n    "test:unit": "cross-env LINGUI_CONFIG=packages/extension/lingui.config.ts vitest run --project unit",\n    "test:dom": "cross-env LINGUI_CONFIG=packages/extension/lingui.config.ts vitest run --project dom",\n    "test:e2e": "pnpm build && node packages/extension/test/e2e/run-e2e.ts",\n    "version:sync": "node scripts/sync-version.ts",\n    "version:sync:adopt": "node scripts/sync-version.ts --adopt",\n    "changeset:version": "changeset version && pnpm run version:sync:adopt",\n    "check:links": "node scripts/check-links.ts",\n    "zip:store": "pnpm build && node scripts/build-store-zips.ts",\n    "sbom": "node scripts/generate-sbom.ts",\n    "supply:check": "node scripts/check-supply-chain.ts",\n    "release:verify": "node scripts/verify-reproducible.ts",\n    "marketing:assets": "node scripts/capture-live-assets.ts",\n    "capture:dom": "node packages/testkit/src/capture-live.ts",\n    "canary:chec',
    ref: 581,
  },
  {
    family: 'json',
    label: 'core package.json',
    text: '{\n  "name": "@vexel/core",\n  "version": "0.3.0",\n  "private": true,\n  "type": "module",\n  "sideEffects": false,\n  "exports": {\n    ".": "./src/index.ts"\n  },\n  "devDependencies": {\n    "@stryker-mutator/core": "^10.1.1",\n    "@stryker-mutator/vitest-runner": "^10.1.1"\n  }\n}\n{\n  "name": "@vexel/core",\n  "version": "0.3.0",\n  "private": true,\n  "type": "module",\n  "sideEffects": false,\n  "exports": {\n    ".": "./src/index.ts"\n  },\n  "devDependencies": {\n    "@stryker-mutator/core": "^10.1.1",\n    "@stryker-mutator/vitest-runner": "^10.1.1"\n  }\n}\n{\n  "name": "@vexel/core",\n  "version": "0.3.0",\n  "private": true,\n  "type": "module",\n  "sideEffects": false,\n  "exports": {\n    ".": "./src/index.ts"\n  },\n  "devDependencies": {\n    "@stryker-mutator/core": "^10.1.1",\n    "@stryker-mutator/vitest-runner": "^10.1.1"\n  }\n}\n',
    ref: 408,
  },
  {
    family: 'json',
    label: 'perf-budgets.json',
    text: '{\n  "version": 1,\n  "bumpPolicy": "Budgets are enforced by scripts/perf-lab.mjs gate and CI (pnpm perf:gate). Every entry carries its origin: either a plan-pinned number (milestones/M2.md, M11.md, M14.md, M23.md budgets echoed in AGENTS.md) or a measured value from a recorded lab run with ~3x headroom on this runner class. A bump MUST reference the measured run that justifies it (AGENTS.md rule 6: record measured numbers) and land in the same PR as the regression it accepts. Baselines live in docs/perf-lab/baselines.json and are re-recorded only with --record.",\n  "scenarios": {\n    "protocol-validate-request": {\n      "medianMs": 0.3,\n      "origin": "plan-pinned: M2 acceptance \'rpc validation path <= 0.3 ms p95\' (AGENTS.md bench gate)"\n    },\n    "bridge-router-gate-steps": {\n      "medianMs": 0.3,\n      "origin": "plan-pinned: M14 router gate steps sum <= 0.3 ms p95 (AGENTS.md bench gate)"\n    },\n    "loader-url-gate": {\n      "medianMs": 0.05,\n      "origin": "plan-pinned: M11 loader gate <= 0.05 ms p95 (AGENTS.md bench gate)"\n    },\n    "skill-trust-warning-scan": {\n      "medianMs": 0.25,\n      "origin": "plan-pinned: M23 warning scan <= 0.25 ms p95 (AGENTS.md bench gate)"\n    },\n    "core-secrets-scan-4kb": {\n      "medianMs": 0.25,\n      "origin": "measured 0.075 ms median (M27 lab run, this runner class) with headroom; consistent with the M18 bench scale of 5 ms per 10',
    ref: 524,
  },
  {
    family: 'json',
    label: 'tsconfig.base.json',
    text: '{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "ESNext",\n    "moduleResolution": "bundler",\n    "allowImportingTsExtensions": true,\n    "resolveJsonModule": true,\n    "isolatedModules": true,\n    "noEmit": true,\n    "strict": true,\n    "noUnusedLocals": true,\n    "noUnusedParameters": true,\n    "noFallthroughCasesInSwitch": true,\n    "skipLibCheck": true\n  }\n}\n{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "ESNext",\n    "moduleResolution": "bundler",\n    "allowImportingTsExtensions": true,\n    "resolveJsonModule": true,\n    "isolatedModules": true,\n    "noEmit": true,\n    "strict": true,\n    "noUnusedLocals": true,\n    "noUnusedParameters": true,\n    "noFallthroughCasesInSwitch": true,\n    "skipLibCheck": true\n  }\n}\n{\n  "compilerOptions": {\n    "target": "ES2022",\n    "module": "ESNext",\n    "moduleResolution": "bundler",\n    "allowImportingTsExtensions": true,\n    "resolveJsonModule": true,\n    "isolatedModules": true,\n    "noEmit": true,\n    "strict": true,\n    "noUnusedLocals": true,\n    "noUnusedParameters": true,\n    "noFallthroughCasesInSwitch": true,\n    "skipLibCheck": true\n  }\n}\n',
    ref: 486,
  },
  {
    family: 'json',
    label: 'renovate.json',
    text: '{\n  "$schema": "https://docs.renovatebot.com/renovate-schema.json",\n  "extends": ["config:recommended"],\n  "description": "M22 (milestones/M22.md): grouped updates with a 3-day soak. Renovate runs alongside Dependabot; this config pins the strategy — updates group into one PR, nothing merges before a 3-day minimum release age, and security alerts are labeled for triage.",\n  "rangeStrategy": "pin",\n  "minimumReleaseAge": "3 days",\n  "vulnerabilityAlerts": {\n    "labels": ["security"]\n  },\n  "packageRules": [\n    {\n      "description": "Group dev-dependency minor+patch updates into one soak PR",\n      "matchDepTypes": ["devDependencies"],\n      "matchUpdateTypes": ["minor", "patch"],\n      "groupName": "dev-dependency updates"\n    },\n    {\n      "description": "GitHub Actions move together, pinned SHAs only",\n      "matchManagers": ["github-actions"],\n      "groupName": "ci actions"\n    }\n  ]\n}\n',
    ref: 313,
  },
  {
    family: 'yaml',
    label: 'pnpm-workspace.yaml',
    text: "packages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\npackages:\n  - 'packages/*'\n",
    ref: 300,
  },
  {
    family: 'yaml',
    label: 'ci workflow',
    text: "name: Vexel CI\n\n# M22 (milestones/M22.md): every third-party action is pinned to a full\n# 40-hex commit SHA (the `# vX.Y` comments carry the ref the SHA resolves\n# to). `pnpm supply:check` enforces this file-by-file and fails the build on\n# any mutable ref. Toolchains are version-pinned; the one checksum-installed\n# binary (alejandra) verifies its SHA-256 before use.\n\non:\n  push:\n    branches: [main]\n  pull_request:\n\njobs:\n  test:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: 22\n          cache: 'pnpm'\n      - uses: actions/setup-go@40f1582b2485089dde7abd97c1529aa768e1baff # v5\n        with:\n          go-version: '1.27.4'\n      - uses: hashicorp/setup-terraform@b9cd54a3c349d3f38e8881555d616ced269862dd # v3\n        with:\n          terraform_version: '1.17.3'\n          terraform_wrapper: false\n      - uses: mlugg/setup-zig@d1434d08867e3ee9daa34448df10607b98908d29 # v2\n        with:\n          version: 0.17.1\n      - name: Install prebuilt native formatters (taplo, shfmt, stylua, sleek)\n        uses: taiki-e/install-action@b4a0145386adfac90a0e85917a881f5755a52721 # v2\n        with:\n          tool: taplo@0.14.0,shfmt@3.9.0,",
    ref: 681,
  },
  {
    family: 'yaml',
    label: 'release workflow',
    text: "name: Release Vexel\n\non:\n  push:\n    tags:\n      - 'v*'\n\n# M22: the release job needs id-token + attestations to publish SLSA\n# provenance (actions/attest-build-provenance) for every artifact.\npermissions:\n  contents: write\n  id-token: write\n  attestations: write\n\njobs:\n  build-release:\n    runs-on: ubuntu-latest\n    steps:\n      - uses: actions/checkout@d23441a48e516b6c34aea4fa41551a30e30af803 # v6\n\n      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5\n      - uses: actions/setup-node@249970729cb0ef3589644e2896645e5dc5ba9c38 # v6\n        with:\n          node-version: '24'\n          cache: 'pnpm'\n\n      - name: Install dependencies & verify checks\n        run: |\n          pnpm install --frozen-lockfile\n          pnpm fmt --check\n          pnpm typecheck\n          pnpm lint\n          pnpm check:links\n          pnpm i18n:check\n          pnpm test:unit\n          pnpm test:dom\n\n      # M28 (milestones/M28.md): \"Release workflow requires all checks\" —\n      # the tag build re-runs the full pyramid (perf gate, security harness,\n      # E2E) before anything is published; a failing gate aborts the release.\n      - name: Performance lab gate (M27 budgets + baselines)\n        run: pnpm perf:gate\n\n      - name: Security harness (M0.1 probe replay + threat registry check)\n        run: pnpm security\n\n      - run: npx playwright install chromium\n      - name: Full-pyr",
    ref: 621,
  },
  {
    family: 'yaml',
    label: 'fuzz nightly workflow',
    text: "name: Fuzz nightly\n\n# M26 (milestones/M26.md): \"Nightly fuzz job with 30 min budget and crash\n# artifact upload.\" + acceptance \"Nightly fuzz runs and files issues on\n# crash.\" The 30-minute budget is split across the target registry by\n# `pnpm fuzz:nightly` (15 minutes per target); the CLI exits 1 on any crash\n# class or hang, and this workflow then uploads the artifacts and files an\n# issue with the crash report. All third-party actions are pinned to full\n# 40-hex commit SHAs (M22 supply gate; `pnpm supply:check` enforces it).\n\non:\n  schedule:\n    - cron: '23 3 * * *'\n  workflow_dispatch:\n\npermissions:\n  contents: read\n  issues: write\n\njobs:\n  fuzz:\n    runs-on: ubuntu-latest\n    timeout-minutes: 55\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: 22\n          cache: 'pnpm'\n      - run: pnpm install --frozen-lockfile\n      - name: Fuzz (30-minute budget, coverage-guided)\n        id: fuzz\n        run: pnpm fuzz:nightly\n        continue-on-error: true\n      - name: Upload crash artifacts\n        if: steps.fuzz.outcome == 'failure'\n        uses: actions/upload-artifact@ea165f8d65b6e75b540449e92b4886f43607fa02 # v4\n        with:\n          name: fuzz-c",
    ref: 574,
  },
  {
    family: 'yaml',
    label: 'perf nightly workflow',
    text: 'name: Perf lab nightly\n\n# M27 (milestones/M27.md): "Scenario runner: 100-turn load, streaming 5k\n# tokens with code, scroll 60 s, palette open/filter, export 200 turns;\n# collect long tasks, INP, CLS, JS heap, DOM node counts." + "Trace\n# artifacts uploaded; flamegraph summary comment on PRs" + "Dashboard\n# (static page) of trends from main runs."\n#\n# The nightly run records the page-scenario metrics (with CPU-throttled and\n# low-memory device profiles), uploads the Chromium traces and the readable\n# report as artifacts, writes the flamegraph summary to the run summary, and\n# appends to the trend history that docs/perf-lab/index.html renders. The\n# gating micro lab (`pnpm perf:gate`) already runs per-PR in ci.yml; this\n# job records baselines and trends. All third-party actions are pinned to\n# full 40-hex commit SHAs (M22 supply gate).\n\non:\n  schedule:\n    - cron: \'37 4 * * *\'\n  workflow_dispatch:\n\npermissions:\n  contents: write\n\njobs:\n  perf-lab:\n    runs-on: ubuntu-latest\n    timeout-minutes: 45\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: 22\n          cache: \'pnpm\'\n      - run: pnpm install --frozen-lockfile\n      - name: Build extension + b',
    ref: 515,
  },
  {
    family: 'yaml',
    label: 'store listing',
    text: "schemaVersion: 1.0.0\ntargetConsoleUrl: https://chrome.google.com/webstore/devconsole\nmanifestSync:\n  manifestPath: packages/extension/public/manifest.json\n  name: Vexel\n  shortDescription: 'Local coding workspace for Google AI Mode: / slash skills, @\n    repo context, 1-click Save to file & fast virtualization.'\n  version: 0.3.0\nstoreListing:\n  category: Developer Tools\n  defaultLocale: en\n  supportUrl: https://github.com/elcoosp/vexel/issues\n  homepageUrl: https://github.com/elcoosp/vexel\n  locales:\n    en:\n      title: Vexel\n      summary: 'Local coding workspace for Google AI Mode: / slash skills, @ repo\n        context, 1-click Save to file & fast virtualization.'\n      detailedDescription: >\n        Vexel upgrades Google AI Mode into a fast, keyboard-first engineering\n        workspace connected directly to your codebase — with zero cloud relays\n        and zero telemetry.\n\n\n        KEY FEATURES\n\n        ────────────────────────────────────────\n\n\n        1. SLASH COMMANDS & ENGINEERING SKILLS (/)\n\n        • Type \"/\" in the Google AI Mode prompt box to trigger reusable\n        engineering prompts and custom SKILL.md workflows (code review,\n        architecture audit, test generation, refactoring).\n\n        • Supports instant keyboard navigation and one-click installation from\n        skills.sh.\n\n\n        2. REPOSITORY CONTEXT (@) — ZERO-SERVER OR LOCAL BRIDGE\n\n        • Typ",
    ref: 479,
  },
  {
    family: 'yaml',
    label: 'dom drift workflow',
    text: "name: DOM drift canary (M8)\n\n# M8 (milestones/M8.md): \"Scheduled GitHub Action (every 6 h) runs the\n# adapter against live google.com with a Playwright persistent profile that\n# needs no login; when health() drops or any fixture contract fails it\n# files/updates a single issue with the anchor diff and screenshots.\"\n# Canary failures are warnings for releases, never blockers (M8 risks).\n\non:\n  schedule:\n    - cron: '17 */6 * * *'\n  workflow_dispatch:\n\npermissions:\n  issues: write\n  contents: read\n\njobs:\n  canary:\n    runs-on: ubuntu-latest\n    timeout-minutes: 25\n    steps:\n      - uses: actions/checkout@11d5960a326750d5838078e36cf38b85af677262 # v4\n      - uses: pnpm/action-setup@fc06bc1257f339d1d5d8b3a19a8cae5388b55320 # v5\n      - uses: actions/setup-node@49933ea5288caeca8642d1e84afbd3f7d6820020 # v4\n        with:\n          node-version: 22\n          cache: 'pnpm'\n      - run: pnpm install --frozen-lockfile\n      - name: Fixture contract sweep (committed corpus)\n        run: pnpm canary:check\n      - name: Live capture + contract check (staged drill surface)\n        env:\n          VEXEL_CAPTURE_LIVE: '1'\n        run: |\n          npx playwright install chromium\n          pnpm capture:dom -- --slug capture-scheduled\n          pnpm canary:check\n        continue-on-error: true\n      - name: Upload canary report\n        if: always()\n        uses: actions/upload-artifact@ea165f8d65",
    ref: 588,
  },
  {
    family: 'code',
    hint: '.py',
    label: 'fixture python module',
    text: '"""Report summary for a workspace."""\nimport dataclasses\nimport pathlib\n\n@dataclasses.dataclass\nclass FileReport:\n    path: pathlib.Path\n    lines: int = 0\n    tokens: int = 0\n\n    def describe(self) -> str:\n        return f"{self.path.name}: {self.lines} lines, ~{self.tokens} tokens"\n\ndef walk(root: pathlib.Path, limit: int = 500):\n    for i, path in enumerate(root.rglob(\'*.py\')):\n        if i >= limit:\n            break\n        yield path\n\nif __name__ == \'__main__\':\n    for report in build_reports(pathlib.Path(\'.\')):\n        print(report.describe())\n',
    ref: 230,
  },
  {
    family: 'code',
    hint: '.rs',
    label: 'fixture rust module',
    text: 'use std::collections::HashMap;\n\n#[derive(Debug, Clone)]\npub struct Entry {\n    pub path: String,\n    pub score: f32,\n}\n\npub fn rank(entries: &mut Vec<Entry>, query: &str) -> usize {\n    let needle = query.to_lowercase();\n    entries.retain(|e| e.path.contains(&needle));\n    entries.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());\n    entries.len()\n}\n\nfn main() {\n    let mut map: HashMap<String, u32> = HashMap::new();\n    map.insert("alpha".to_string(), 1);\n    println!("{} entries", map.len());\n}\n',
    ref: 208,
  },
  {
    family: 'code',
    hint: '.go',
    label: 'fixture go module',
    text: 'package collector\n\nimport (\n	"fmt"\n	"path/filepath"\n)\n\ntype Result struct {\n	Path  string\n	Bytes int64\n}\n\nfunc Collect(root string, limit int) ([]Result, error) {\n	var results []Result\n	count := 0\n	err := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {\n		if err != nil || count >= limit {\n			return err\n		}\n		if !info.IsDir() {\n			results = append(results, Result{Path: path, Bytes: info.Size()})\n			count++\n		}\n		return nil\n	})\n	return results, err\n}\n\nfunc (r Result) String() string {\n	return fmt.Sprintf("%s (%d bytes)", r.Path, r.Bytes)\n}\n',
    ref: 215,
  },
  {
    family: 'code',
    hint: '.java',
    label: 'fixture java class',
    text: 'package com.example.collect;\n\nimport java.util.ArrayList;\nimport java.util.List;\n\npublic final class Collector {\n    private final List<String> paths = new ArrayList<>();\n\n    public void add(String path) {\n        if (path == null || path.isEmpty()) {\n            return;\n        }\n        this.paths.add(path);\n    }\n\n    public List<String> snapshot() {\n        return List.copyOf(paths);\n    }\n}\n',
    ref: 164,
  },
  {
    family: 'code',
    hint: '.sh',
    label: 'fixture shell script',
    text: '#!/usr/bin/env bash\nset -euo pipefail\n\nROOT="${1:-.}"\nLIMIT="${2:-100}"\n\ncount=0\nwhile IFS= read -r file; do\n  count=$((count + 1))\n  if [ "$count" -gt "$LIMIT" ]; then\n    break\n  fi\n  printf \'%s %s\\n\' "$(wc -c < "$file")" "$file"\ndone < <(find "$ROOT" -name \'*.ts\' -type f | sort)\n\necho "scanned $count files under $ROOT"\n',
    ref: 146,
  },
  {
    family: 'code',
    hint: '.sql',
    label: 'fixture sql query',
    text: 'SELECT w.name, COUNT(f.id) AS file_count,\n       SUM(f.size_bytes) AS total_bytes\nFROM workspaces w\nJOIN files f ON f.workspace_id = w.id\nWHERE f.ignored = 0 AND f.size_bytes > 1024\nGROUP BY w.name\nHAVING COUNT(f.id) > 10\nORDER BY total_bytes DESC\nLIMIT 20;\n',
    ref: 109,
  },
  {
    family: 'code',
    hint: '.html',
    label: 'fixture html fragment',
    text: '<!doctype html>\n<html lang="en">\n<head>\n  <meta charset="utf-8">\n  <title>Context pack preview</title>\n  <link rel="stylesheet" href="/assets/pack.css">\n</head>\n<body>\n  <main class="pack" data-vexel-ui="true">\n    <h1>Included files</h1>\n    <ul class="tree">\n      <li><code>src/index.ts</code></li>\n      <li><code>README.md</code></li>\n    </ul>\n  </main>\n</body>\n</html>\n',
    ref: 170,
  },
  {
    family: 'code',
    hint: '.css',
    label: 'fixture stylesheet',
    text: ':root {\n  --vx-accent: #2563eb;\n  --vx-radius: 8px;\n}\n\n.vx-panel {\n  display: flex;\n  flex-direction: column;\n  gap: var(--vx-space-2);\n  border-radius: var(--vx-radius);\n  background: var(--vx-surface);\n}\n\n.vx-panel[data-state="open"] {\n  opacity: 1;\n  transform: translateY(0);\n}\n',
    ref: 127,
  },
  {
    family: 'minified',
    label: 'fixture minified js',
    text: 'function a(b,c){return b+c}function d(e,f){var g=e||{},h=f||1;for(var i=0;i<h;i++){g.x=(g.x||0)+i}return g}var j={k:1,l:"str",m:[1,2,3],n:{o:true,p:null}};j.q=function(r){return r&&r.length?r.length:0};module.exports={a:a,d:d,j:j};(function(){var s=document.createElement("div");s.setAttribute("data-x","1");document.body.appendChild(s)})();',
    ref: 164,
  },
  {
    family: 'minified',
    label: 'fixture minified css',
    text: ':root{--a:#2563eb;--b:8px}.p{display:flex;gap:2px;border-radius:var(--b);background:#fff}.p[data-s="1"]{opacity:1;transform:none}@media(max-width:640px){.p{flex-direction:column}}',
    ref: 77,
  },
  {
    family: 'json',
    label: 'fixture json config',
    text: '{\n  "name": "@vexel/core",\n  "version": "0.3.0",\n  "private": true,\n  "type": "module",\n  "exports": {\n    ".": "./src/index.ts"\n  },\n  "scripts": {\n    "test": "vitest run",\n    "bench": "tinybench"\n  },\n  "keywords": [\n    "tokens",\n    "estimator",\n    "context"\n  ],\n  "engines": {\n    "node": ">=22"\n  }\n}',
    ref: 157,
  },
  {
    family: 'yaml',
    label: 'fixture yaml policy',
    text: "workspaces:\n  - name: demo\n    path: /home/demo/project\n    policy:\n      readonly: false\n      max_file_size: 1048576\n      deny_globs:\n        - '.git/**'\n        - '**/*.pem'\n        - '.env*'\n      capabilities:\n        fs.read: true\n        fs.write: true\n        exec: false\n",
    ref: 152,
  },
  {
    family: 'prose',
    label: 'fixture prose docs',
    text: 'Vexel prepares exactly the right context for your AI chat, repairs and verifies what comes back, and applies it safely with undo. The estimator never sends your code anywhere: everything runs on-device, and the budget meter is simply a local calculation over the files you chose to attach. When a repository is large, the context engine walks the tree, honors your ignore rules, ranks entry points first, and truncates the tail of very long files with a visible marker.\n',
    ref: 98,
  },
]
