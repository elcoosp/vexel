---
'@vexel/extension': minor
---

M48 — rich intake: drag-drop, folders, images, screenshots. The pure plan
(`intake.ts`) routes every dropped item (text/code/image attach, archives
and executables rejected by default with stable explanation slugs), packs
multi-file drops against the context token budget with the shared M42
estimator ("Dropping 100 files respects budget and shows a plan" — the
plan never exceeds the budget), plans bounded folder traversals for the
M43 planner, strips image metadata at the container level (JPEG Exif APP1
segments, PNG eXIf/tEXt/iTXt/zTXt chunks, WebP EXIF chunks — memcpy-bound,
bench-gated) and pins the screenshot attach budget at 1 s. The DOM
executor (`intake-drop.ts`) mounts the drop zone over the composer with
type routing, walks File System Access folder entries into `planContext`
(one budgeted `folder-<name>-<hash>.md` per dropped folder), normalizes
clipboard image pastes to PNG/WebP, and wires the region screenshot:
`intake.capture` over the protocol catalogue (background
`captureVisibleTab`, `activeTab` on the opening gesture only) →
Shadow-DOM crop overlay (arrow/box/blur annotations) → metadata-stripped
`screenshot-<stamp>.png` through the composer file input. The `intake`
feature joins the registry (AI-Mode only, lazy chunk), nine locales ship
the new strings, and the bench chain gains the intake gates.
