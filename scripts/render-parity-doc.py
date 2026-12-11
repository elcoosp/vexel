#!/usr/bin/env python3
"""Print the docs/parity.md building blocks from the M151 engine.

Authoring helper only — the docs-match-code test
(packages/core/test/browser-parity.test.ts) pins the matrix lines against
@vexel/core's renderParityMatrix, so a stale doc fails CI. Run:
    python3 -I scripts/render-parity-doc.py
"""
import pathlib
import subprocess

ROOT = pathlib.Path(__file__).resolve().parent.parent

script = r"""
import fs from 'node:fs'
import { buildParityMatrix, deriveBrowserManifest, renderParityMatrix } from './packages/core/src/browser-parity.ts'
const base = JSON.parse(fs.readFileSync('./packages/extension/public/manifest.json', 'utf8'))
const derived = deriveBrowserManifest(base, 'firefox')
if (!derived.ok) throw new Error('derivation refused: ' + derived.reason)
console.log('=== MATRIX ===')
console.log(renderParityMatrix(buildParityMatrix()))
console.log('=== GECKO ===')
console.log(JSON.stringify(derived.manifest.browser_specific_settings.gecko))
console.log('=== BACKGROUND ===')
console.log(JSON.stringify(derived.manifest.background))
console.log('=== CHANGED ===')
console.log(JSON.stringify(derived.changed))
"""

out = subprocess.run(
    ['node', '--input-type=module', '-e', script], cwd=ROOT, capture_output=True, text=True
)
if out.returncode != 0:
    raise SystemExit('renderer failed:\n' + out.stderr)
print(out.stdout)
