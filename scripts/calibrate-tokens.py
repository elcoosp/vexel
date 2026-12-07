#!/usr/bin/env python3
"""M42 calibration harness — build the token-estimation corpus and fit constants.

The corpus (`packages/core/test/tokens-corpus.ts`) stores deterministic
samples per content family together with REFERENCE token counts produced by
a public tokenizer (OpenAI `gpt2` BPE via tiktoken). The estimator in
`packages/core/src/tokens.ts` is calibrated against those counts; the CI test
re-derives the error stats from the committed corpus (no network, no
tokenizer dependency at test time).

Regenerate (offline after the first `pip install tiktoken` run):
    python3 scripts/calibrate-tokens.py

Outputs:
  - prints the fitted per-family constant table (hand-port to tokens.ts)
  - prints per-family + overall error stats (median / p95)
  - rewrites packages/core/test/tokens-corpus.ts

Model (one constant set per family):
  letterish run (letters/_; camelCase split for code): 1 + ceil(max(0,w-W0)/W1)
  digit run d      : max(1, ceil(d/D0))
  punct run p      : max(1, ceil(p/P0))
  space run s      : 0 when folded into a following letter/digit/punct run and
                      s <= Sfree, else ceil((s-Sfree)/S1) (never negative)
  newline          : Ncost each
  code family      : x LANG_MUL[ext] language multiplier
"""

from __future__ import annotations

import json
import math
import pathlib
import re
import sys

REPO = pathlib.Path(__file__).resolve().parent.parent

# ---------------------------------------------------------------------------
# 1. Corpus — real repository text (fixed slices) + authored language fixtures.
# ---------------------------------------------------------------------------

REPO_SAMPLES: list[tuple[str, str, int, int]] = [
    # (family, source label, path, char offset)
    ("prose", "README.md intro", "README.md", 0),
    ("prose", "AGENTS.md principles", "AGENTS.md", 3000),
    ("prose", "SECURITY.md policy", "SECURITY.md", 400),
    ("prose", "PRIVACY.md data", "PRIVACY.md", 200),
    ("prose", "ROADMAP vision", "ROADMAP.md", 300),
    ("prose", "milestones/M40.md", "milestones/M40.md", 200),
    ("prose", "milestones/M43.md", "milestones/M43.md", 0),
    ("prose", "docs/settings.md", "docs/settings.md", 100),
    ("prose", "docs/testing.md", "docs/testing.md", 300),
    ("prose", "docs/keyboard-model.md", "docs/keyboard-model.md", 100),
    ("prose", "ADR 0020", "docs/adr/0020-fuzzy-search-engine.md", 400),
    ("prose", "README build section", "README.md", 4000),
    ("code:.ts", "core/pack.ts", "packages/core/src/pack.ts", 1500),
    ("code:.ts", "core/ignore.ts", "packages/core/src/ignore.ts", 0),
    ("code:.ts", "core/fuzzy.ts", "packages/core/src/fuzzy.ts", 4000),
    ("code:.ts", "bridge/routes.ts", "packages/bridge/src/v2/routes.ts", 3000),
    ("code:.ts", "extension/attachment-ledger.ts", "packages/extension/src/features/attachment-ledger.ts", 0),
    ("code:.ts", "extension/paste-plan.ts", "packages/extension/src/features/paste-plan.ts", 800),
    ("code:.ts", "extension/options.ts", "packages/extension/src/options.ts", 0),
    ("code:.css", "palette css", "packages/extension/src/features/palette-ui.ts", 3000),
    ("json", "root package.json", "package.json", 0),
    ("json", "core package.json", "packages/core/package.json", 0),
    ("json", "perf-budgets.json", "perf-budgets.json", 0),
    ("json", "tsconfig.base.json", "tsconfig.base.json", 0),
    ("json", "renovate.json", "renovate.json", 0),
    ("yaml", "pnpm-workspace.yaml", "pnpm-workspace.yaml", 0),
    ("yaml", "ci workflow", ".github/workflows/ci.yml", 0),
    ("yaml", "release workflow", ".github/workflows/release.yml", 0),
    ("yaml", "fuzz nightly workflow", ".github/workflows/fuzz-nightly.yml", 0),
    ("yaml", "perf nightly workflow", ".github/workflows/perf-nightly.yml", 0),
    ("yaml", "store listing", "store-listing.yml", 0),
    ("yaml", "dom drift workflow", ".github/workflows/dom-drift.yml", 0),
]

# Authored fixtures for languages the repo itself does not carry. These are
# representative engineering snippets (fixtures, not claims about any corpus).
FIXTURES: list[tuple[str, str, str]] = [
    ("code:.py", "fixture python module", '"""Report summary for a workspace."""\n'
     "import dataclasses\nimport pathlib\n\n"
     "@dataclasses.dataclass\nclass FileReport:\n"
     "    path: pathlib.Path\n    lines: int = 0\n    tokens: int = 0\n\n"
     "    def describe(self) -> str:\n"
     "        return f\"{self.path.name}: {self.lines} lines, ~{self.tokens} tokens\"\n\n"
     "def walk(root: pathlib.Path, limit: int = 500):\n"
     "    for i, path in enumerate(root.rglob('*.py')):\n"
     "        if i >= limit:\n            break\n"
     "        yield path\n\n"
     "if __name__ == '__main__':\n"
     "    for report in build_reports(pathlib.Path('.')):\n"
     "        print(report.describe())\n"),
    ("code:.rs", "fixture rust module", "use std::collections::HashMap;\n\n"
     "#[derive(Debug, Clone)]\npub struct Entry {\n    pub path: String,\n    pub score: f32,\n}\n\n"
     "pub fn rank(entries: &mut Vec<Entry>, query: &str) -> usize {\n"
     "    let needle = query.to_lowercase();\n"
     "    entries.retain(|e| e.path.contains(&needle));\n"
     "    entries.sort_by(|a, b| b.score.partial_cmp(&a.score).unwrap());\n"
     "    entries.len()\n}\n\n"
     "fn main() {\n    let mut map: HashMap<String, u32> = HashMap::new();\n"
     "    map.insert(\"alpha\".to_string(), 1);\n"
     "    println!(\"{} entries\", map.len());\n}\n"),
    ("code:.go", "fixture go module", "package collector\n\n"
     "import (\n\t\"fmt\"\n\t\"path/filepath\"\n)\n\n"
     "type Result struct {\n\tPath  string\n\tBytes int64\n}\n\n"
     "func Collect(root string, limit int) ([]Result, error) {\n"
     "\tvar results []Result\n\tcount := 0\n"
     "\terr := filepath.Walk(root, func(path string, info os.FileInfo, err error) error {\n"
     "\t\tif err != nil || count >= limit {\n\t\t\treturn err\n\t\t}\n"
     "\t\tif !info.IsDir() {\n\t\t\tresults = append(results, Result{Path: path, Bytes: info.Size()})\n"
     "\t\t\tcount++\n\t\t}\n\t\treturn nil\n\t})\n"
     "\treturn results, err\n}\n\n"
     "func (r Result) String() string {\n\treturn fmt.Sprintf(\"%s (%d bytes)\", r.Path, r.Bytes)\n}\n"),
    ("code:.java", "fixture java class", "package com.example.collect;\n\n"
     "import java.util.ArrayList;\nimport java.util.List;\n\n"
     "public final class Collector {\n"
     "    private final List<String> paths = new ArrayList<>();\n\n"
     "    public void add(String path) {\n"
     "        if (path == null || path.isEmpty()) {\n            return;\n        }\n"
     "        this.paths.add(path);\n    }\n\n"
     "    public List<String> snapshot() {\n        return List.copyOf(paths);\n    }\n}\n"),
    ("code:.sh", "fixture shell script", "#!/usr/bin/env bash\nset -euo pipefail\n\n"
     "ROOT=\"${1:-.}\"\nLIMIT=\"${2:-100}\"\n\n"
     "count=0\nwhile IFS= read -r file; do\n  count=$((count + 1))\n"
     "  if [ \"$count\" -gt \"$LIMIT\" ]; then\n    break\n  fi\n"
     "  printf '%s %s\\n' \"$(wc -c < \"$file\")\" \"$file\"\n"
     "done < <(find \"$ROOT\" -name '*.ts' -type f | sort)\n\n"
     "echo \"scanned $count files under $ROOT\"\n"),
    ("code:.sql", "fixture sql query", "SELECT w.name, COUNT(f.id) AS file_count,\n"
     "       SUM(f.size_bytes) AS total_bytes\nFROM workspaces w\n"
     "JOIN files f ON f.workspace_id = w.id\n"
     "WHERE f.ignored = 0 AND f.size_bytes > 1024\n"
     "GROUP BY w.name\nHAVING COUNT(f.id) > 10\n"
     "ORDER BY total_bytes DESC\nLIMIT 20;\n"),
    ("code:.html", "fixture html fragment", "<!doctype html>\n<html lang=\"en\">\n<head>\n"
     "  <meta charset=\"utf-8\">\n  <title>Context pack preview</title>\n"
     "  <link rel=\"stylesheet\" href=\"/assets/pack.css\">\n</head>\n<body>\n"
     "  <main class=\"pack\" data-vexel-ui=\"true\">\n"
     "    <h1>Included files</h1>\n    <ul class=\"tree\">\n"
     "      <li><code>src/index.ts</code></li>\n      <li><code>README.md</code></li>\n"
     "    </ul>\n  </main>\n</body>\n</html>\n"),
    ("code:.css", "fixture stylesheet", ":root {\n  --vx-accent: #2563eb;\n  --vx-radius: 8px;\n}\n\n"
     ".vx-panel {\n  display: flex;\n  flex-direction: column;\n  gap: var(--vx-space-2);\n"
     "  border-radius: var(--vx-radius);\n  background: var(--vx-surface);\n}\n\n"
     ".vx-panel[data-state=\"open\"] {\n  opacity: 1;\n  transform: translateY(0);\n}\n"),
    ("minified", "fixture minified js", 'function a(b,c){return b+c}function d(e,f){var g=e||{},h=f||1;'
     'for(var i=0;i<h;i++){g.x=(g.x||0)+i}return g}var j={k:1,l:"str",m:[1,2,3],n:{o:true,p:null}};'
     'j.q=function(r){return r&&r.length?r.length:0};module.exports={a:a,d:d,j:j};'
     '(function(){var s=document.createElement("div");s.setAttribute("data-x","1");'
     'document.body.appendChild(s)})();'),
    ("minified", "fixture minified css", ':root{--a:#2563eb;--b:8px}.p{display:flex;gap:2px;'
     'border-radius:var(--b);background:#fff}.p[data-s="1"]{opacity:1;transform:none}'
     '@media(max-width:640px){.p{flex-direction:column}}'),
    ("json", "fixture json config", json.dumps({
        "name": "@vexel/core", "version": "0.3.0", "private": True, "type": "module",
        "exports": {".": "./src/index.ts"},
        "scripts": {"test": "vitest run", "bench": "tinybench"},
        "keywords": ["tokens", "estimator", "context"],
        "engines": {"node": ">=22"},
    }, indent=2)),
    ("yaml", "fixture yaml policy", "workspaces:\n  - name: demo\n    path: /home/demo/project\n"
     "    policy:\n      readonly: false\n      max_file_size: 1048576\n      deny_globs:\n"
     "        - '.git/**'\n        - '**/*.pem'\n        - '.env*'\n      capabilities:\n"
     "        fs.read: true\n        fs.write: true\n        exec: false\n"),
    ("prose", "fixture prose docs", "Vexel prepares exactly the right context for your AI chat, "
     "repairs and verifies what comes back, and applies it safely with undo. The estimator "
     "never sends your code anywhere: everything runs on-device, and the budget meter is "
     "simply a local calculation over the files you chose to attach. When a repository is "
     "large, the context engine walks the tree, honors your ignore rules, ranks entry "
     "points first, and truncates the tail of very long files with a visible marker.\n"),
]

SAMPLE_CHARS = 1400  # fixed slice length for repo samples
MIN_SAMPLE_CHARS = 800  # tiny files repeat until they carry signal


def repo_text(rel: str, start: int) -> str:
    text = (REPO / rel).read_text(encoding="utf-8")
    chunk = text[start : start + SAMPLE_CHARS]
    base = chunk
    while len(chunk) < MIN_SAMPLE_CHARS:
        chunk += base
    return chunk[:SAMPLE_CHARS]


def build_samples() -> list[dict]:
    out: list[dict] = []
    for family, label, rel, start in REPO_SAMPLES:
        out.append({"family": family, "label": label, "text": repo_text(rel, start)})
    for family, label, text in FIXTURES:
        out.append({"family": family, "label": label, "text": text})
    return out


# ---------------------------------------------------------------------------
# 2. The estimator model (mirrors packages/core/src/tokens.ts exactly).
# ---------------------------------------------------------------------------

LETTER = 0
DIGIT = 1
PUNCT = 2
SPACE = 3
NEWLINE = 4


def char_class(ch: str) -> int:
    if ch.isalpha() or ch == "_":
        return LETTER
    if ch.isdigit():
        return DIGIT
    if ch in " \t":
        return SPACE
    if ch in "\r\n":
        return NEWLINE
    return PUNCT


def runs(text: str) -> list[tuple[int, int, str]]:
    """(class, length, first-char-ish note) maximal runs; camelCase split for letters."""
    out: list[tuple[int, int, str]] = []
    i = 0
    n = len(text)
    while i < n:
        cls = char_class(text[i])
        j = i + 1
        if cls == LETTER:
            # camelCase boundary: lower->Upper (or any letter -> Upper after letters)
            while j < n:
                c = text[j]
                if not (c.isalpha() or c == "_"):
                    break
                if c.isupper() and text[j - 1].islower():
                    break
                j += 1
        elif cls == NEWLINE:
            while j < n and char_class(text[j]) == NEWLINE:
                j += 1
        else:
            while j < n and char_class(text[j]) == cls:
                j += 1
        out.append((cls, j - i, text[i]))
        i = j
    return out


def fit_predict(text: str, family: str, consts: dict, lang_mul: dict) -> int:
    mul = 1.0
    base_family = family
    if family.startswith("code:"):
        ext = family.split(":", 1)[1]
        base_family = "code"
        mul = lang_mul.get(ext, 1.0)
    cc = consts[base_family]
    total = 0.0
    rs = runs(text)
    for idx, (cls, length, _ch) in enumerate(rs):
        if cls == LETTER:
            w = length
            total += 1 + math.ceil(max(0, w - cc["W0"]) / cc["W1"])
        elif cls == DIGIT:
            total += max(1, math.ceil(length / cc["D0"]))
        elif cls == PUNCT:
            total += max(1, math.ceil(length / cc["P0"]))
        elif cls == SPACE:
            nxt = rs[idx + 1][0] if idx + 1 < len(rs) else NEWLINE
            if length <= cc["Sfree"]:
                total += 0
            else:
                total += max(0, math.ceil((length - cc["Sfree"]) / cc["S1"]))
            _ = nxt
        elif cls == NEWLINE:
            total += cc["Ncost"]
    return max(1, round(total * mul))


# ---------------------------------------------------------------------------
# 3. Fit — coordinate descent per family against gpt2 reference counts.
# ---------------------------------------------------------------------------

GRID = {
    "W0": list(range(3, 13)),
    "W1": [2, 3, 4, 5, 6],
    "D0": [1, 2, 3, 4],
    "P0": [1, 1.25, 1.5, 2],
    "Sfree": [0, 1, 2, 3, 4, 6, 8],
    "S1": [2, 3, 4, 6, 8],
    "Ncost": [0, 0.25, 0.5, 0.75, 1.0, 1.25],
}

FAMILIES = ["prose", "code", "json", "yaml", "minified"]


def family_base(family: str) -> str:
    return "code" if family.startswith("code:") else family


def err_stats(samples: list[dict], consts: dict, lang_mul: dict) -> dict:
    errs: list[float] = []
    per: dict[str, list[float]] = {}
    for s in samples:
        ref = s["ref"]
        pred = fit_predict(s["text"], s["family"], consts, lang_mul)
        e = abs(pred - ref) / ref
        per.setdefault(family_base(s["family"]), []).append(e)
        errs.append(e)
    def med(v): 
        v = sorted(v); return v[len(v)//2]
    def p95(v):
        v = sorted(v); return v[min(len(v)-1, math.floor(len(v)*0.95))]
    return {
        "median": med(errs), "p95": p95(errs),
        "per": {k: {"median": med(v), "p95": p95(v)} for k, v in per.items()},
    }


def fit_family(samples: list[dict], family: str, consts: dict, lang_mul: dict) -> dict:
    best = dict(consts[family])
    sub = [s for s in samples if family_base(s["family"]) == family]
    def cost(cand):
        trial = {**consts, family: cand}
        st = err_stats(sub, trial, lang_mul)
        # Outliers matter: a family can sit at a perfect median with one badly
        # mispredicted sample. Blend median with p95 so the fit keeps headroom.
        return st["median"] + st["p95"] / 4
    cur = cost(best)
    for _round in range(3):
        for key, values in GRID.items():
            best_val = best[key]
            for v in values:
                if v == best_val:
                    continue
                cand = {**best, key: v}
                c = cost(cand)
                if c < cur - 1e-9:
                    cur, best_val = c, v
            best[key] = best_val
    return best


def fit_lang_mul(samples: list[dict], consts: dict) -> dict:
    muls: dict[str, list[float]] = {}
    for s in samples:
        if not s["family"].startswith("code:"):
            continue
        ext = s["family"].split(":", 1)[1]
        ref = s["ref"]
        pred = fit_predict(s["text"], s["family"], consts, {})
        if ref > 0 and pred > 0:
            muls.setdefault(ext, []).append(ref / pred)
    return {ext: round(sum(v) / len(v), 3) for ext, v in muls.items()}


def main() -> int:
    try:
        import tiktoken
    except ImportError:
        print("tiktoken required: pip install tiktoken", file=sys.stderr)
        return 1
    enc = tiktoken.get_encoding("gpt2")

    samples = build_samples()
    for s in samples:
        s["ref"] = len(enc.encode(s["text"], disallowed_special=()))

    consts: dict[str, dict] = {f: {"W0": 7, "W1": 4, "D0": 3, "P0": 1, "Sfree": 1, "S1": 4, "Ncost": 0.75} for f in FAMILIES}
    lang_mul: dict[str, float] = {}
    for _round in range(2):
        for f in FAMILIES:
            consts[f] = fit_family(samples, f, consts, lang_mul)
        lang_mul = fit_lang_mul(samples, consts)

    stats = err_stats(samples, consts, lang_mul)
    print("fitted constants:")
    for f in FAMILIES:
        print(" ", f, json.dumps(consts[f]))
    print("lang multipliers:", json.dumps(lang_mul))
    print("overall median err: {:.1%}  p95: {:.1%}".format(stats["median"], stats["p95"]))
    for f, st in stats["per"].items():
        print("  {:<9} median {:.1%}  p95 {:.1%}".format(f, st["median"], st["p95"]))

    # Emit the committed corpus file.
    lines = [
        "/**",
        " * M42 calibration corpus (milestones/M42.md) — deterministic samples per",
        " * content family with REFERENCE token counts produced by the public OpenAI",
        " * `gpt2` BPE (tiktoken). Regenerate with `python3 scripts/calibrate-tokens.py`",
        " * (network needed only on first download of the public vocab). The CI test",
        " * re-derives median/p95 error from these committed counts — no tokenizer",
        " * dependency, no network at test time.",
        " *",
        " * Prose/code/json/yaml samples are fixed slices of real repository files;",
        " * languages the repo does not carry (Python, Rust, Go, Java, shell, SQL,",
        " * HTML, CSS, minified) use representative authored fixtures.",
        " */",
        "",
        "export interface TokenCorpusEntry {",
        "  /** Content family the estimator must detect or be hinted with. */",
        "  family:",
        "    | 'prose'",
        "    | 'code'",
        "    | 'json'",
        "    | 'yaml'",
        "    | 'minified'",
        "  /** Optional file-name hint driving language calibration. */",
        "  hint?: string",
        "  /** Human-readable provenance of the sample. */",
        "  label: string",
        "  text: string",
        "  /** Reference count: OpenAI gpt2 BPE (tiktoken), generated offline. */",
        "  ref: number",
        "}",
        "",
        "export const TOKENS_CORPUS: readonly TokenCorpusEntry[] = [",
    ]
    for s in samples:
        fam = s["family"].split(":")[0]
        hint = ""
        if s["family"].startswith("code:"):
            hint = ", hint: '" + s["family"].split(":", 1)[1][1:] + "'"
        label = s["label"].replace("\\", "\\\\").replace("'", "\\'")
        text = s["text"].replace("\\", "\\\\").replace("'", "\\'").replace("\n", "\\n")
        lines.append("  {")
        lines.append("    family: '" + fam + "',")
        if hint:
            lines.append("    hint: '" + s["family"].split(":", 1)[1] + "',")
        lines.append("    label: '" + label + "',")
        lines.append("    text: '" + text + "',")
        lines.append("    ref: " + str(s["ref"]) + ",")
        lines.append("  },")
    lines.append("]")
    lines.append("")
    out = REPO / "packages/core/test/tokens-corpus.ts"
    out.write_text("\n".join(lines), encoding="utf-8")
    print("wrote", out, f"({len(samples)} samples)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
