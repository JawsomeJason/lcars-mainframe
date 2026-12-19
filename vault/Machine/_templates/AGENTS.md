# Machine note properties (frontmatter schema)

Every Markdown note in `Machine/` starts with YAML frontmatter using these properties. Properties are the database (root `AGENTS.md`, rule 3): same names, same spelling, values from the fixed lists below.

**Not covered** (leave their frontmatter alone): `AGENTS.md`, `AGENTS.local.md`, `CLAUDE.md`, `Machine/Workflows/**` (installed by `lcars`), skill files under `.claude/`, `Machine/.archive/**`, and non-Markdown files.

## Rules
- Keys are `snake_case`. Dates are `YYYY-MM-DD`, unquoted. Wikilinks are always quoted: `"[[Note name]]"`.
- Lists use YAML block style (`- item`), which is how Obsidian writes them.
- Merge, never clobber: when a note already has frontmatter, keep its extra keys (for example `source`, `video`, `linked` on YouTube notes).
- Leave a value blank (`verified:`) when it isn't known. Never guess a date.
- Bump `updated` when you change the body. Bump `verified` (reference) or `last_tested` (runbook) only when you actually checked or ran it.
- No secrets in any property.
- Provenance: a note an agent files carries `source`, `filed_by` and `seen_by_jason: false`. Never set `seen_by_jason` to `true` yourself.

## Shared properties (every note)
| Key | Type | Values |
|---|---|---|
| `type` | text | `overview` · `adr` · `runbook` · `reference` · `output` · `log` · `index` |
| `title` | text | Human title, usually the H1. |
| `status` | text | Per type, below. |
| `created` | date | When the note (or the record it captures) was made. |
| `updated` | date | Last meaningful body change. |
| `author` | text | Who wrote it: an agent, a bot, or the owner. Omit if unknown. |
| `system` | list | The systems the note is about. List the allowed values in an `AGENTS.local.md` beside this file, and add a value there before using it. |
| `related` | list | Quoted wikilinks to the closest notes. |
| `tags` | list | Obsidian reserved. First tag is always `type/<type>`; then topic tags (`nas`, `security`, `stub`, `blocked`...). |
| `aliases` | list | Obsidian reserved. ADRs carry their number, e.g. `ADR-003`. |
| `cssclasses` | list | Obsidian reserved. Only when a note needs special styling. |
| `source` | text | Optional. Where the content came from (wikilink or URL). Not the author. |
| `filed_by` | text | The bot, script or person that filed the note into the vault, for example `memory-alpha`. Set once, when the note is created. |
| `seen_by_jason` | boolean | `false` when an agent files the note. Only Jason sets it to `true`, once he has read it. |

## Status values per type
| Type | Allowed `status` | Extra keys |
|---|---|---|
| `adr` (MADR style) | `proposed` · `accepted` · `superseded` · `deprecated` | `date` (decision date), `deciders` (list), `supersedes` (list of wikilinks), `superseded_by` (list of wikilinks) |
| `runbook` | `active` · `superseded` · `deprecated` | `last_tested` (date or blank), `risk` (`low` · `medium` · `high`) |
| `reference` | `active` · `superseded` | `verified` (date or blank); superseded stubs also get `superseded_by` |
| `overview`, `index` | `active` · `superseded` | — |
| `output` (dated deliverable) | `draft` · `active` · `final` · `superseded` | superseded outputs get `superseded_by` (list of wikilinks) |
| `log` (append-only) | `active` · `archived` | — |

An ADR that is accepted but blocked keeps `status: accepted` and adds the tag `blocked`. A superseded note keeps its body; add `status: superseded` plus `superseded_by`.

## Templates
One per type in this folder: `overview.md`, `adr.md`, `runbook.md`, `reference.md`, `output.md`, `log.md`, `index.md`. Copy one, replace the `YYYY-MM-DD` and placeholder values, and delete keys you can't fill only if they're optional above. (The owner's Obsidian templates live in `00 Human/80 Templates/`; these are agent templates and don't touch that folder.)

## Finding notes
- From a script: parse the block between the first two `---` lines with `yaml.safe_load`.

> **Owner overrides:** if an `AGENTS.local.md` sits beside this file, read it next. Where the two disagree, `AGENTS.local.md` wins.
