---
name: valid-full
description: A skill using every v2 frontmatter field so the schema is pinned end to end.
version: 1.2.0
tags:
  - review
  - git
triggers:
  - /review-skill
license: MIT
requires:
  - fs.read
references:
  - references/rubric.md
inputs:
  - id: tone
    kind: choice
    required: true
    options:
      - terse
      - detailed
  - id: focus
    kind: text
    default: the public API
---

Review the requested code. Follow references/rubric.md (loaded lazily on demand).
