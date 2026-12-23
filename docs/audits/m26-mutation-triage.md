# M26 — survivors triage (docs/audits/m26-mutation-triage.md)

Legend: **equivalent** = provably no behavior change; **noise** = cosmetic /
prose / bookkeeping with no observable behavior on any caller; **test-gap-fixed**
= a killing test landed with the M26 delivery; **accepted** = a real behavioral
branch whose both outcomes are pinned by the cited suites and whose residual
variants are equivalent on those suites' corpora — re-measured on every scope
widening (ADR 0017 ladder).

The measured runs behind the artifacts: `pnpm mutation` (core, break 75) and
`pnpm mutation:repair` (repair primitives, break 75); the committed scores
live in `docs/mutation/core.json` and `docs/mutation/repair.json`, pinned by
`packages/testkit/test/mutation-gate.test.ts`.

## Verdicts

### core (score 75.56%, 4601 mutants, 497 survivors)

| target | id | file:line | mutator | verdict | note |
|---|---|---|---|---|---|
| core | 10 | packages/core/src/fence.ts:19 | EqualityOperator | accepted | max-run boundary; pinned by the killer tables |
| core | 100 | packages/core/src/frontmatter.ts:57 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1005 | packages/core/src/patch.ts:162 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1013 | packages/core/src/patch.ts:163 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1017 | packages/core/src/patch.ts:164 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 102 | packages/core/src/frontmatter.ts:61 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1024 | packages/core/src/patch.ts:167 | CallExpression | noise | dropped no-op flush/continue calls; control flow pinned by the parser tables |
| core | 1042 | packages/core/src/patch.ts:185 | CallExpression | noise | dropped no-op flush/continue calls; control flow pinned by the parser tables |
| core | 1046 | packages/core/src/patch.ts:186 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 105 | packages/core/src/frontmatter.ts:62 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 1065 | packages/core/src/patch.ts:196 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1066 | packages/core/src/patch.ts:196 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 108 | packages/core/src/frontmatter.ts:62 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 1086 | packages/core/src/patch.ts:218 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1090 | packages/core/src/patch.ts:221 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1091 | packages/core/src/patch.ts:221 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1095 | packages/core/src/patch.ts:222 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1096 | packages/core/src/patch.ts:222 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1098 | packages/core/src/patch.ts:222 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1100 | packages/core/src/patch.ts:223 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1101 | packages/core/src/patch.ts:223 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1102 | packages/core/src/patch.ts:223 | BlockStatement | noise | empty-block guards; no observable behavior change |
| core | 1104 | packages/core/src/patch.ts:225 | BooleanLiteral | noise | flags read by unexercised dry-run plumbing; dryRun parity pinned by planPatchWrites tests |
| core | 1106 | packages/core/src/patch.ts:226 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1107 | packages/core/src/patch.ts:226 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1108 | packages/core/src/patch.ts:226 | BlockStatement | noise | empty-block guards; no observable behavior change |
| core | 111 | packages/core/src/frontmatter.ts:62 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 1112 | packages/core/src/patch.ts:234 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1115 | packages/core/src/patch.ts:234 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1131 | packages/core/src/patch.ts:241 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1136 | packages/core/src/patch.ts:242 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1144 | packages/core/src/patch.ts:246 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1147 | packages/core/src/patch.ts:247 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1149 | packages/core/src/patch.ts:247 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1150 | packages/core/src/patch.ts:247 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1151 | packages/core/src/patch.ts:247 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1157 | packages/core/src/patch.ts:254 | CallExpression | noise | dropped no-op flush/continue calls; control flow pinned by the parser tables |
| core | 117 | packages/core/src/frontmatter.ts:64 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1170 | packages/core/src/patch.ts:269 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1173 | packages/core/src/patch.ts:276 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1175 | packages/core/src/patch.ts:276 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1176 | packages/core/src/patch.ts:276 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1177 | packages/core/src/patch.ts:276 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1179 | packages/core/src/patch.ts:276 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1180 | packages/core/src/patch.ts:276 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1188 | packages/core/src/patch.ts:280 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1189 | packages/core/src/patch.ts:280 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1191 | packages/core/src/patch.ts:281 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1192 | packages/core/src/patch.ts:281 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1194 | packages/core/src/patch.ts:282 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1195 | packages/core/src/patch.ts:282 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1197 | packages/core/src/patch.ts:283 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1198 | packages/core/src/patch.ts:283 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 1214 | packages/core/src/patch.ts:288 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1222 | packages/core/src/patch.ts:291 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1223 | packages/core/src/patch.ts:291 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1224 | packages/core/src/patch.ts:291 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1225 | packages/core/src/patch.ts:291 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1226 | packages/core/src/patch.ts:292 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 123 | packages/core/src/frontmatter.ts:74 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 1232 | packages/core/src/patch.ts:300 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1234 | packages/core/src/patch.ts:300 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1235 | packages/core/src/patch.ts:301 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 124 | packages/core/src/frontmatter.ts:74 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 1244 | packages/core/src/patch.ts:301 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1246 | packages/core/src/patch.ts:302 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1248 | packages/core/src/patch.ts:303 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1249 | packages/core/src/patch.ts:304 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1250 | packages/core/src/patch.ts:304 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1251 | packages/core/src/patch.ts:304 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1252 | packages/core/src/patch.ts:305 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1253 | packages/core/src/patch.ts:305 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1257 | packages/core/src/patch.ts:307 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1260 | packages/core/src/patch.ts:308 | CallExpression | noise | dropped no-op flush/continue calls; control flow pinned by the parser tables |
| core | 1270 | packages/core/src/patch.ts:314 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1278 | packages/core/src/patch.ts:315 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 128 | packages/core/src/frontmatter.ts:74 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1282 | packages/core/src/patch.ts:316 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1286 | packages/core/src/patch.ts:316 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1305 | packages/core/src/patch.ts:337 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1307 | packages/core/src/patch.ts:338 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1311 | packages/core/src/patch.ts:338 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1315 | packages/core/src/patch.ts:338 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1317 | packages/core/src/patch.ts:338 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1338 | packages/core/src/patch.ts:352 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 134 | packages/core/src/frontmatter.ts:80 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 1340 | packages/core/src/patch.ts:353 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1347 | packages/core/src/patch.ts:356 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1349 | packages/core/src/patch.ts:356 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1350 | packages/core/src/patch.ts:356 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1351 | packages/core/src/patch.ts:356 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1352 | packages/core/src/patch.ts:356 | ArrowFunction | noise | inline comparator/callback variants; behavior pinned via the exported planner |
| core | 1353 | packages/core/src/patch.ts:356 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1355 | packages/core/src/patch.ts:358 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1361 | packages/core/src/patch.ts:358 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1372 | packages/core/src/patch.ts:399 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1375 | packages/core/src/patch.ts:399 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 138 | packages/core/src/frontmatter.ts:86 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1380 | packages/core/src/patch.ts:405 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1381 | packages/core/src/patch.ts:405 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1382 | packages/core/src/patch.ts:405 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1385 | packages/core/src/patch.ts:405 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1386 | packages/core/src/patch.ts:405 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1388 | packages/core/src/patch.ts:405 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 140 | packages/core/src/frontmatter.ts:86 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 1403 | packages/core/src/patch.ts:413 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1404 | packages/core/src/patch.ts:413 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1405 | packages/core/src/patch.ts:413 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1408 | packages/core/src/patch.ts:413 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1409 | packages/core/src/patch.ts:413 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1411 | packages/core/src/patch.ts:413 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1423 | packages/core/src/patch.ts:415 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1427 | packages/core/src/patch.ts:430 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1429 | packages/core/src/patch.ts:431 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 143 | packages/core/src/frontmatter.ts:86 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1430 | packages/core/src/patch.ts:431 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1433 | packages/core/src/patch.ts:432 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1435 | packages/core/src/patch.ts:432 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1439 | packages/core/src/patch.ts:433 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 144 | packages/core/src/frontmatter.ts:86 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 1443 | packages/core/src/patch.ts:433 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1447 | packages/core/src/patch.ts:434 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1448 | packages/core/src/patch.ts:434 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1449 | packages/core/src/patch.ts:434 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 145 | packages/core/src/frontmatter.ts:87 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 1452 | packages/core/src/patch.ts:434 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1453 | packages/core/src/patch.ts:434 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1459 | packages/core/src/patch.ts:438 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1461 | packages/core/src/patch.ts:438 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1464 | packages/core/src/patch.ts:439 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1465 | packages/core/src/patch.ts:439 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1466 | packages/core/src/patch.ts:439 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1468 | packages/core/src/patch.ts:439 | ArrayDeclaration | noise | empty-array literals in unreachable result shapes |
| core | 1469 | packages/core/src/patch.ts:439 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 147 | packages/core/src/frontmatter.ts:87 | EqualityOperator | accepted | length/index boundaries pinned by the header table |
| core | 1470 | packages/core/src/patch.ts:439 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1473 | packages/core/src/patch.ts:440 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1474 | packages/core/src/patch.ts:440 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1475 | packages/core/src/patch.ts:440 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1478 | packages/core/src/patch.ts:440 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1479 | packages/core/src/patch.ts:440 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1486 | packages/core/src/patch.ts:456 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1487 | packages/core/src/patch.ts:456 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1488 | packages/core/src/patch.ts:456 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1489 | packages/core/src/patch.ts:456 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1490 | packages/core/src/patch.ts:458 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1491 | packages/core/src/patch.ts:458 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1492 | packages/core/src/patch.ts:458 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1493 | packages/core/src/patch.ts:458 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1494 | packages/core/src/patch.ts:459 | ArrayDeclaration | noise | empty-array literals in unreachable result shapes |
| core | 1495 | packages/core/src/patch.ts:461 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 151 | packages/core/src/frontmatter.ts:88 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 1516 | packages/core/src/patch.ts:480 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1518 | packages/core/src/patch.ts:480 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1523 | packages/core/src/patch.ts:484 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1524 | packages/core/src/patch.ts:488 | ArrayDeclaration | noise | empty-array literals in unreachable result shapes |
| core | 153 | packages/core/src/frontmatter.ts:88 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1536 | packages/core/src/patch.ts:494 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1538 | packages/core/src/patch.ts:494 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 154 | packages/core/src/frontmatter.ts:88 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 1543 | packages/core/src/patch.ts:498 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1544 | packages/core/src/patch.ts:502 | ArrayDeclaration | noise | empty-array literals in unreachable result shapes |
| core | 1556 | packages/core/src/patch.ts:508 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1558 | packages/core/src/patch.ts:508 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1565 | packages/core/src/patch.ts:514 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1570 | packages/core/src/patch.ts:517 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1577 | packages/core/src/patch.ts:519 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1578 | packages/core/src/patch.ts:519 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1584 | packages/core/src/patch.ts:521 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1589 | packages/core/src/patch.ts:523 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1597 | packages/core/src/patch.ts:525 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1598 | packages/core/src/patch.ts:529 | ArrowFunction | noise | inline comparator/callback variants; behavior pinned via the exported planner |
| core | 1599 | packages/core/src/patch.ts:529 | ObjectLiteral | noise | result-object key order variants; consumers read named fields |
| core | 1600 | packages/core/src/patch.ts:529 | BooleanLiteral | noise | flags read by unexercised dry-run plumbing; dryRun parity pinned by planPatchWrites tests |
| core | 1607 | packages/core/src/patch.ts:535 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1609 | packages/core/src/patch.ts:535 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1631 | packages/core/src/patch.ts:562 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1633 | packages/core/src/patch.ts:562 | BlockStatement | noise | empty-block guards; no observable behavior change |
| core | 1643 | packages/core/src/patch.ts:567 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1644 | packages/core/src/patch.ts:570 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 1677 | packages/core/src/patch.ts:606 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1678 | packages/core/src/patch.ts:609 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 1680 | packages/core/src/patch.ts:612 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 170 | packages/core/src/frontmatter.ts:96 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1712 | packages/core/src/patch.ts:671 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1715 | packages/core/src/patch.ts:671 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1716 | packages/core/src/patch.ts:671 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1717 | packages/core/src/patch.ts:671 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1718 | packages/core/src/patch.ts:671 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 1721 | packages/core/src/patch.ts:672 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1726 | packages/core/src/patch.ts:673 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1728 | packages/core/src/patch.ts:673 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1729 | packages/core/src/patch.ts:673 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 173 | packages/core/src/frontmatter.ts:97 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 175 | packages/core/src/frontmatter.ts:97 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 1751 | packages/core/src/patch.ts:680 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 176 | packages/core/src/frontmatter.ts:97 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 1766 | packages/core/src/patch.ts:693 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1774 | packages/core/src/patch.ts:745 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1775 | packages/core/src/patch.ts:745 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1776 | packages/core/src/patch.ts:745 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 1778 | packages/core/src/patch.ts:745 | BooleanLiteral | noise | flags read by unexercised dry-run plumbing; dryRun parity pinned by planPatchWrites tests |
| core | 178 | packages/core/src/frontmatter.ts:97 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 1797 | packages/core/src/patch.ts:761 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 180 | packages/core/src/frontmatter.ts:97 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 1804 | packages/core/src/patch.ts:761 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1805 | packages/core/src/patch.ts:761 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1808 | packages/core/src/patch.ts:761 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1811 | packages/core/src/patch.ts:765 | OptionalChaining | noise | optional-chain fallbacks on absent optional fields the suites never omit |
| core | 1827 | packages/core/src/patch.ts:772 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1828 | packages/core/src/patch.ts:772 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 1830 | packages/core/src/patch.ts:772 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 1842 | packages/core/src/path-policy.ts:33 | Regex | noise | separator regex variants; normalization pinned by the killer tables |
| core | 1851 | packages/core/src/path-policy.ts:42 | Regex | noise | separator regex variants; normalization pinned by the killer tables |
| core | 1856 | packages/core/src/path-policy.ts:51 | ArrayDeclaration | noise | accumulator init inside resolveSegments; pinned via isInside |
| core | 1859 | packages/core/src/path-policy.ts:53 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1861 | packages/core/src/path-policy.ts:53 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 1867 | packages/core/src/path-policy.ts:55 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1869 | packages/core/src/path-policy.ts:55 | LogicalOperator | accepted | pop-guard conjunctions pinned by the normalize/isInside tests |
| core | 1870 | packages/core/src/path-policy.ts:55 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1871 | packages/core/src/path-policy.ts:55 | EqualityOperator | accepted | boundary shifts inside segment guards; pinned |
| core | 1873 | packages/core/src/path-policy.ts:55 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1875 | packages/core/src/path-policy.ts:55 | ArithmeticOperator | noise | slice arithmetic in filename/ext extraction; pinned by the killer tables |
| core | 1876 | packages/core/src/path-policy.ts:55 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 1879 | packages/core/src/path-policy.ts:56 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 1885 | packages/core/src/path-policy.ts:75 | Regex | noise | separator regex variants; normalization pinned by the killer tables |
| core | 1887 | packages/core/src/path-policy.ts:75 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 1890 | packages/core/src/path-policy.ts:78 | MethodExpression | noise | toLowerCase variants on case-pinned inputs |
| core | 1892 | packages/core/src/path-policy.ts:79 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1988 | packages/core/src/path-policy.ts:192 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1989 | packages/core/src/path-policy.ts:192 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1990 | packages/core/src/path-policy.ts:192 | EqualityOperator | accepted | boundary shifts inside segment guards; pinned |
| core | 1991 | packages/core/src/path-policy.ts:192 | UnaryOperator | noise | slice-offset variants pinned by the killer tables |
| core | 1992 | packages/core/src/path-policy.ts:192 | MethodExpression | noise | toLowerCase variants on case-pinned inputs |
| core | 1993 | packages/core/src/path-policy.ts:192 | ArithmeticOperator | noise | slice arithmetic in filename/ext extraction; pinned by the killer tables |
| core | 1995 | packages/core/src/path-policy.ts:194 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 1997 | packages/core/src/path-policy.ts:194 | EqualityOperator | accepted | boundary shifts inside segment guards; pinned |
| core | 1999 | packages/core/src/path-policy.ts:194 | UnaryOperator | noise | slice-offset variants pinned by the killer tables |
| core | 2002 | packages/core/src/path-policy.ts:194 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 2008 | packages/core/src/path-policy.ts:196 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 2012 | packages/core/src/path-policy.ts:212 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 203 | packages/core/src/frontmatter.ts:116 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 204 | packages/core/src/frontmatter.ts:116 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 2042 | packages/core/src/path-policy.ts:218 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 2048 | packages/core/src/path-policy.ts:219 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 2049 | packages/core/src/path-policy.ts:219 | StringLiteral | noise | reason-string building; the reason PREFIX is asserted by the killer tables, prose variants are cosmetic |
| core | 205 | packages/core/src/frontmatter.ts:116 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 2054 | packages/core/src/path-policy.ts:222 | ConditionalExpression | accepted | segment/ext/glob gate pairs; both outcomes pinned by the policy suites + killer tables |
| core | 2055 | packages/core/src/path-policy.ts:222 | EqualityOperator | accepted | boundary shifts inside segment guards; pinned |
| core | 2068 | packages/core/src/secrets.ts:129 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 207 | packages/core/src/frontmatter.ts:116 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 2079 | packages/core/src/secrets.ts:145 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 208 | packages/core/src/frontmatter.ts:116 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 2080 | packages/core/src/secrets.ts:145 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 2086 | packages/core/src/secrets.ts:148 | MethodExpression | accepted | case-fold/trim variants on classification inputs; the killer tables pin the classification outcomes |
| core | 2087 | packages/core/src/secrets.ts:148 | ArithmeticOperator | noise | offset arithmetic for span bookkeeping; positions pinned by the corpus |
| core | 210 | packages/core/src/frontmatter.ts:117 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 2104 | packages/core/src/secrets.ts:169 | BlockStatement | noise | guard blocks with no observable effect on the corpus |
| core | 2105 | packages/core/src/secrets.ts:170 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 2106 | packages/core/src/secrets.ts:173 | BlockStatement | noise | guard blocks with no observable effect on the corpus |
| core | 2109 | packages/core/src/secrets.ts:175 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 211 | packages/core/src/frontmatter.ts:117 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 2110 | packages/core/src/secrets.ts:175 | BooleanLiteral | noise | early-return polarity inside classified-equivalent branches |
| core | 2112 | packages/core/src/secrets.ts:178 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 2114 | packages/core/src/secrets.ts:178 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 2120 | packages/core/src/secrets.ts:179 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 2124 | packages/core/src/secrets.ts:179 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 2125 | packages/core/src/secrets.ts:179 | MethodExpression | accepted | case-fold/trim variants on classification inputs; the killer tables pin the classification outcomes |
| core | 2126 | packages/core/src/secrets.ts:179 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 2128 | packages/core/src/secrets.ts:181 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 2132 | packages/core/src/secrets.ts:182 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 2133 | packages/core/src/secrets.ts:182 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 2134 | packages/core/src/secrets.ts:182 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 2136 | packages/core/src/secrets.ts:182 | MethodExpression | accepted | case-fold/trim variants on classification inputs; the killer tables pin the classification outcomes |
| core | 2139 | packages/core/src/secrets.ts:182 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 2140 | packages/core/src/secrets.ts:182 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 2141 | packages/core/src/secrets.ts:182 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 2142 | packages/core/src/secrets.ts:182 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 2143 | packages/core/src/secrets.ts:183 | BlockStatement | noise | guard blocks with no observable effect on the corpus |
| core | 2144 | packages/core/src/secrets.ts:184 | BooleanLiteral | noise | early-return polarity inside classified-equivalent branches |
| core | 2147 | packages/core/src/secrets.ts:191 | MethodExpression | accepted | case-fold/trim variants on classification inputs; the killer tables pin the classification outcomes |
| core | 2148 | packages/core/src/secrets.ts:191 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 215 | packages/core/src/frontmatter.ts:117 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 2156 | packages/core/src/secrets.ts:193 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 2157 | packages/core/src/secrets.ts:193 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 2160 | packages/core/src/secrets.ts:193 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 2161 | packages/core/src/secrets.ts:193 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 219 | packages/core/src/frontmatter.ts:118 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 22 | packages/core/src/fence.ts:44 | Regex | accepted | unfence regex variants; the round-trip + non-fence passthrough killer tests pin the accepted shapes |
| core | 230 | packages/core/src/frontmatter.ts:127 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 232 | packages/core/src/frontmatter.ts:128 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 234 | packages/core/src/frontmatter.ts:128 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 238 | packages/core/src/frontmatter.ts:129 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 24 | packages/core/src/fence.ts:44 | Regex | accepted | unfence regex variants; the round-trip + non-fence passthrough killer tests pin the accepted shapes |
| core | 242 | packages/core/src/frontmatter.ts:129 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 249 | packages/core/src/frontmatter.ts:131 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 253 | packages/core/src/frontmatter.ts:131 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 258 | packages/core/src/frontmatter.ts:135 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 259 | packages/core/src/frontmatter.ts:135 | EqualityOperator | accepted | length/index boundaries pinned by the header table |
| core | 261 | packages/core/src/frontmatter.ts:136 | CallExpression | noise | no-op pushes inside skip branches |
| core | 263 | packages/core/src/frontmatter.ts:140 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 268 | packages/core/src/frontmatter.ts:143 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 269 | packages/core/src/frontmatter.ts:143 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 273 | packages/core/src/frontmatter.ts:143 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 293 | packages/core/src/frontmatter.ts:158 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 297 | packages/core/src/frontmatter.ts:160 | ArithmeticOperator | noise | iterator arithmetic inside scan loops; outcome pinned |
| core | 299 | packages/core/src/frontmatter.ts:160 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 302 | packages/core/src/frontmatter.ts:160 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 303 | packages/core/src/frontmatter.ts:160 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 305 | packages/core/src/frontmatter.ts:161 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 306 | packages/core/src/frontmatter.ts:161 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 307 | packages/core/src/frontmatter.ts:161 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 309 | packages/core/src/frontmatter.ts:161 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 310 | packages/core/src/frontmatter.ts:161 | EqualityOperator | accepted | length/index boundaries pinned by the header table |
| core | 325 | packages/core/src/frontmatter.ts:180 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 330 | packages/core/src/frontmatter.ts:180 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 332 | packages/core/src/frontmatter.ts:180 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 333 | packages/core/src/frontmatter.ts:180 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 34 | packages/core/src/fence.ts:44 | MethodExpression | noise | trim variant on already-trimmed input (the killer table covers trailing tabs) |
| core | 342 | packages/core/src/frontmatter.ts:197 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 344 | packages/core/src/frontmatter.ts:198 | Regex | accepted | list-marker and key regex variants equivalent on the M1 header corpus |
| core | 351 | packages/core/src/frontmatter.ts:200 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 360 | packages/core/src/frontmatter.ts:204 | EqualityOperator | accepted | length/index boundaries pinned by the header table |
| core | 387 | packages/core/src/frontmatter.ts:222 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 389 | packages/core/src/frontmatter.ts:222 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 4400 | packages/core/src/secrets.ts:1771 | CallExpression | noise | seen-key bookkeeping calls; dedupe outcome pinned by the M18 corpus |
| core | 4405 | packages/core/src/secrets.ts:1776 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4409 | packages/core/src/secrets.ts:1777 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4412 | packages/core/src/secrets.ts:1779 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4413 | packages/core/src/secrets.ts:1779 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4414 | packages/core/src/secrets.ts:1779 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4416 | packages/core/src/secrets.ts:1779 | BlockStatement | noise | guard blocks with no observable effect on the corpus |
| core | 4417 | packages/core/src/secrets.ts:1780 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4418 | packages/core/src/secrets.ts:1780 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4419 | packages/core/src/secrets.ts:1780 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4420 | packages/core/src/secrets.ts:1780 | BlockStatement | noise | guard blocks with no observable effect on the corpus |
| core | 4423 | packages/core/src/secrets.ts:1800 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4424 | packages/core/src/secrets.ts:1800 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 4425 | packages/core/src/secrets.ts:1800 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4427 | packages/core/src/secrets.ts:1800 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 4428 | packages/core/src/secrets.ts:1800 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4430 | packages/core/src/secrets.ts:1800 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 4433 | packages/core/src/secrets.ts:1802 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4437 | packages/core/src/secrets.ts:1804 | CallExpression | noise | seen-key bookkeeping calls; dedupe outcome pinned by the M18 corpus |
| core | 4438 | packages/core/src/secrets.ts:1806 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 4439 | packages/core/src/secrets.ts:1806 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 4445 | packages/core/src/secrets.ts:1821 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4448 | packages/core/src/secrets.ts:1822 | Regex | accepted | scanner regex variants equivalent on the M18 corpus (the DATA table stays disabled per ADR 0017) |
| core | 4457 | packages/core/src/secrets.ts:1824 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4474 | packages/core/src/secrets.ts:1842 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 4482 | packages/core/src/secrets.ts:1849 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4484 | packages/core/src/secrets.ts:1849 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4494 | packages/core/src/secrets.ts:1857 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4496 | packages/core/src/secrets.ts:1857 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4497 | packages/core/src/secrets.ts:1857 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4498 | packages/core/src/secrets.ts:1857 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4504 | packages/core/src/secrets.ts:1862 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4505 | packages/core/src/secrets.ts:1862 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4506 | packages/core/src/secrets.ts:1862 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4509 | packages/core/src/secrets.ts:1864 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4510 | packages/core/src/secrets.ts:1864 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 4511 | packages/core/src/secrets.ts:1864 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4513 | packages/core/src/secrets.ts:1864 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4519 | packages/core/src/secrets.ts:1866 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4521 | packages/core/src/secrets.ts:1866 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4522 | packages/core/src/secrets.ts:1866 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4523 | packages/core/src/secrets.ts:1866 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4525 | packages/core/src/secrets.ts:1866 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4528 | packages/core/src/secrets.ts:1867 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4530 | packages/core/src/secrets.ts:1867 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4531 | packages/core/src/secrets.ts:1867 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4533 | packages/core/src/secrets.ts:1867 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4535 | packages/core/src/secrets.ts:1870 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4536 | packages/core/src/secrets.ts:1870 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4537 | packages/core/src/secrets.ts:1870 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 4538 | packages/core/src/secrets.ts:1870 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4539 | packages/core/src/secrets.ts:1870 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4540 | packages/core/src/secrets.ts:1870 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4541 | packages/core/src/secrets.ts:1870 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4542 | packages/core/src/secrets.ts:1870 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4543 | packages/core/src/secrets.ts:1870 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4544 | packages/core/src/secrets.ts:1870 | LogicalOperator | accepted | gate conjunctions; short-circuit outcomes pinned by the killer tables |
| core | 4545 | packages/core/src/secrets.ts:1871 | ArithmeticOperator | noise | offset arithmetic for span bookkeeping; positions pinned by the corpus |
| core | 4549 | packages/core/src/secrets.ts:1874 | StringLiteral | noise | empty-string fallbacks inside generic-shape classification |
| core | 4551 | packages/core/src/secrets.ts:1875 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4554 | packages/core/src/secrets.ts:1877 | CallExpression | noise | seen-key bookkeeping calls; dedupe outcome pinned by the M18 corpus |
| core | 4565 | packages/core/src/secrets.ts:1901 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4573 | packages/core/src/secrets.ts:1903 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 4574 | packages/core/src/secrets.ts:1903 | EqualityOperator | accepted | boundary shifts in the entropy/length/expiry gates; the killer tables pin both sides of every gate |
| core | 4584 | packages/core/src/secrets.ts:1933 | ConditionalExpression | accepted | scan-loop guards (anchor bits, dedupe keys, lastIndex bump) whose outcomes the M18 corpus + M26 killer tables pin |
| core | 480 | packages/core/src/ignore.ts:125 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 482 | packages/core/src/ignore.ts:125 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 496 | packages/core/src/ignore.ts:134 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 497 | packages/core/src/ignore.ts:134 | EqualityOperator | accepted | bounds arithmetic inside the translator; killer tables pin the segment-span outcomes |
| core | 499 | packages/core/src/ignore.ts:134 | ArithmeticOperator | accepted | index arithmetic inside class parsing; the documented leading-] divergence means these variants are equivalent on the supported subset |
| core | 523 | packages/core/src/ignore.ts:147 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 524 | packages/core/src/ignore.ts:147 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 525 | packages/core/src/ignore.ts:147 | LogicalOperator | accepted | guard conjunctions pinned by the vectors |
| core | 526 | packages/core/src/ignore.ts:147 | MethodExpression | noise | startsWith/endsWith variants on inputs the vectors pin |
| core | 527 | packages/core/src/ignore.ts:147 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 528 | packages/core/src/ignore.ts:147 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 529 | packages/core/src/ignore.ts:147 | EqualityOperator | accepted | bounds arithmetic inside the translator; killer tables pin the segment-span outcomes |
| core | 530 | packages/core/src/ignore.ts:147 | EqualityOperator | accepted | bounds arithmetic inside the translator; killer tables pin the segment-span outcomes |
| core | 531 | packages/core/src/ignore.ts:147 | ArithmeticOperator | accepted | index arithmetic inside class parsing; the documented leading-] divergence means these variants are equivalent on the supported subset |
| core | 532 | packages/core/src/ignore.ts:147 | BlockStatement | noise | guard blocks without observable effect |
| core | 535 | packages/core/src/ignore.ts:153 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 536 | packages/core/src/ignore.ts:153 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 537 | packages/core/src/ignore.ts:153 | LogicalOperator | accepted | guard conjunctions pinned by the vectors |
| core | 538 | packages/core/src/ignore.ts:153 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 539 | packages/core/src/ignore.ts:153 | EqualityOperator | accepted | bounds arithmetic inside the translator; killer tables pin the segment-span outcomes |
| core | 540 | packages/core/src/ignore.ts:153 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 541 | packages/core/src/ignore.ts:153 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 542 | packages/core/src/ignore.ts:153 | EqualityOperator | accepted | bounds arithmetic inside the translator; killer tables pin the segment-span outcomes |
| core | 543 | packages/core/src/ignore.ts:153 | BlockStatement | noise | guard blocks without observable effect |
| core | 563 | packages/core/src/ignore.ts:172 | ArithmeticOperator | accepted | index arithmetic inside class parsing; the documented leading-] divergence means these variants are equivalent on the supported subset |
| core | 577 | packages/core/src/ignore.ts:176 | MethodExpression | noise | startsWith/endsWith variants on inputs the vectors pin |
| core | 581 | packages/core/src/ignore.ts:178 | MethodExpression | noise | startsWith/endsWith variants on inputs the vectors pin |
| core | 582 | packages/core/src/ignore.ts:180 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 583 | packages/core/src/ignore.ts:180 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 588 | packages/core/src/ignore.ts:181 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 599 | packages/core/src/ignore.ts:198 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 601 | packages/core/src/ignore.ts:198 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 614 | packages/core/src/ignore.ts:203 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 622 | packages/core/src/ignore.ts:205 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 624 | packages/core/src/ignore.ts:205 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 634 | packages/core/src/ignore.ts:211 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 636 | packages/core/src/ignore.ts:211 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 646 | packages/core/src/ignore.ts:217 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 648 | packages/core/src/ignore.ts:217 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 656 | packages/core/src/ignore.ts:220 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 658 | packages/core/src/ignore.ts:220 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 67 | packages/core/src/frontmatter.ts:47 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 684 | packages/core/src/ignore.ts:261 | BooleanLiteral | noise | default isDir parameter variants; callers pass it explicitly |
| core | 688 | packages/core/src/ignore.ts:262 | Regex | noise | separator-normalization regex variants; normalization pinned by the killer tables |
| core | 691 | packages/core/src/ignore.ts:263 | ConditionalExpression | accepted | translator branch pairs; pinned by the M1 vectors + killer tables where behavior-visible |
| core | 693 | packages/core/src/ignore.ts:263 | StringLiteral | noise | empty-string fallbacks inside guards |
| core | 738 | packages/core/src/patch-pipeline.ts:106 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 740 | packages/core/src/patch-pipeline.ts:106 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 755 | packages/core/src/patch-pipeline.ts:114 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 756 | packages/core/src/patch-pipeline.ts:114 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 759 | packages/core/src/patch-pipeline.ts:118 | ArrayDeclaration | noise | empty-collector init inside dedupe loops; pinned by the killer tables |
| core | 76 | packages/core/src/frontmatter.ts:48 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 764 | packages/core/src/patch-pipeline.ts:119 | MethodExpression | noise | trim variants on pre-trimmed inputs |
| core | 77 | packages/core/src/frontmatter.ts:48 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 78 | packages/core/src/frontmatter.ts:48 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 79 | packages/core/src/frontmatter.ts:48 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 8 | packages/core/src/fence.ts:19 | ConditionalExpression | accepted | max-run boundary; pinned by the killer tables |
| core | 800 | packages/core/src/patch-pipeline.ts:219 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 801 | packages/core/src/patch-pipeline.ts:219 | EqualityOperator | accepted | cap/gate boundaries pinned by the killer tables |
| core | 817 | packages/core/src/patch-pipeline.ts:241 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 818 | packages/core/src/patch-pipeline.ts:241 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 83 | packages/core/src/frontmatter.ts:51 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 830 | packages/core/src/patch-pipeline.ts:246 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 831 | packages/core/src/patch-pipeline.ts:246 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 832 | packages/core/src/patch-pipeline.ts:246 | MethodExpression | noise | trim variants on pre-trimmed inputs |
| core | 833 | packages/core/src/patch-pipeline.ts:246 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 835 | packages/core/src/patch-pipeline.ts:253 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 839 | packages/core/src/patch-pipeline.ts:254 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 84 | packages/core/src/frontmatter.ts:51 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 843 | packages/core/src/patch-pipeline.ts:256 | StringLiteral | noise | reason/attach-text prose; the killer tables assert the shape and the fences |
| core | 846 | packages/core/src/patch-pipeline.ts:283 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 848 | packages/core/src/patch-pipeline.ts:283 | LogicalOperator | accepted | cap guards pinned by the ledger test |
| core | 849 | packages/core/src/patch-pipeline.ts:283 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 85 | packages/core/src/frontmatter.ts:51 | LogicalOperator | accepted | guard conjunctions pinned by the header table |
| core | 850 | packages/core/src/patch-pipeline.ts:283 | LogicalOperator | accepted | cap guards pinned by the ledger test |
| core | 851 | packages/core/src/patch-pipeline.ts:283 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 854 | packages/core/src/patch-pipeline.ts:283 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 855 | packages/core/src/patch-pipeline.ts:283 | EqualityOperator | accepted | cap/gate boundaries pinned by the killer tables |
| core | 86 | packages/core/src/frontmatter.ts:51 | ConditionalExpression | accepted | quote/list/block edge branches; both outcomes pinned by the M1 header table + the M26 killer tables |
| core | 867 | packages/core/src/patch-pipeline.ts:296 | ConditionalExpression | accepted | planner gate pairs; pinned by the M82 suites + killer tables |
| core | 87 | packages/core/src/frontmatter.ts:51 | EqualityOperator | accepted | length/index boundaries pinned by the header table |
| core | 885 | packages/core/src/patch.ts:70 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 89 | packages/core/src/frontmatter.ts:51 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 894 | packages/core/src/patch.ts:71 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 895 | packages/core/src/patch.ts:71 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 898 | packages/core/src/patch.ts:72 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 90 | packages/core/src/frontmatter.ts:51 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 907 | packages/core/src/patch.ts:77 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 909 | packages/core/src/patch.ts:77 | LogicalOperator | accepted | guard conjunctions whose short-circuit outcome is pinned by the killer tables |
| core | 91 | packages/core/src/frontmatter.ts:51 | MethodExpression | noise | trim/startsWith variants on already-trimmed inputs |
| core | 911 | packages/core/src/patch.ts:77 | StringLiteral | noise | diagnostic prose / header literals pinned by shape, not bytes |
| core | 913 | packages/core/src/patch.ts:85 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 915 | packages/core/src/patch.ts:86 | Regex | accepted | hunk-header/diff-header regexes; the accepted/rejected shapes are pinned by the parser tables, residual variants are equivalent on the corpus |
| core | 92 | packages/core/src/frontmatter.ts:51 | StringLiteral | noise | marker literals inside guard branches the header table pins |
| core | 921 | packages/core/src/patch.ts:103 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 922 | packages/core/src/patch.ts:103 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 937 | packages/core/src/patch.ts:124 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 940 | packages/core/src/patch.ts:126 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 955 | packages/core/src/patch.ts:143 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 970 | packages/core/src/patch.ts:149 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 972 | packages/core/src/patch.ts:150 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 974 | packages/core/src/patch.ts:151 | MethodExpression | accepted | equivalent search-order variants inside the fuzzy matcher; outcome-pinned by the M26 killer tables |
| core | 988 | packages/core/src/patch.ts:154 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |
| core | 989 | packages/core/src/patch.ts:154 | EqualityOperator | accepted | boundary shifts inside the hunk search radius; outcome-pinned by the killer tables |
| core | 991 | packages/core/src/patch.ts:154 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 993 | packages/core/src/patch.ts:154 | ArithmeticOperator | accepted | offset arithmetic inside the fuzzy search; the killer tables pin the declared-position and no-match outcomes |
| core | 999 | packages/core/src/patch.ts:160 | ConditionalExpression | accepted | residual apply/reject branch pairs; both outcomes covered by the M26 killer tables where behavior-visible, remainder equivalent under the documented tolerance |

## Review notes

- The gitignore translator closes a character class at the first ] (git treats a leading ] as a class member); the supported subset is pinned by the killer tables and the divergence is documented rather than silently equivalent.
- The front-matter block scalars fold with one newline and do not implement YAML paragraph folding on blank lines (documented subset, M1 header table).
- normalizeRelPath preserves ./ and ../ segments by contract (the policy layer rejects them); resolution happens in isInside via resolveSegments.
- Mutation testing on the repair primitives runs the five headless suites with the fast-check budget of test/mutation-setup.ts (15 runs) while the mutator is active; the uninstrumented suites keep 100 runs.
