# Project: mike

## Code navigation and edits — Serena first

This project has Serena configured (see `.serena/project.yml`, language: TypeScript). Prefer Serena's symbolic tools over Read/Grep when navigating or modifying code:

- `get_symbols_overview` — outline a file before reading it whole
- `find_symbol` — jump to a class/function/method by `name_path` (e.g. `Foo/bar`)
- `find_referencing_symbols` — locate callers of a symbol
- `replace_symbol_body` — edit a symbol without re-reading the surrounding file
- `insert_before_symbol` / `insert_after_symbol` — add code at a known location

Use Read only when you need raw text (configs, docs, full files you've already narrowed down via symbols). Use Grep/Glob for cross-file string searches Serena can't answer symbolically.

Activate the project at session start (`activate_project`) and consult `.serena/memories/` before re-deriving project knowledge.
