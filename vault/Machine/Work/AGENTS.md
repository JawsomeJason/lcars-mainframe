# Work: walled compartments

Each folder here is a compartment, `Machine/Work/<codename>/`, that holds the notes of one Claude account and nothing else. Compartments keep work for an employer or a client out of the rest of the vault, and the rest of the vault out of them.

- A session may read and write only inside the compartment its account is mapped to.
- The owner's personal account may not open any compartment. It may read and edit this file.
- A compartment session may not open anything else in the vault, this file included.
- A search rooted above a compartment (this folder, `Machine/`, the vault or any parent) is refused for every account.
- Codenames are neutral words with no order, such as `harbor` or `lantern`. Never name an employer or a client in a codename, a note title or this file.
- Notes inside a compartment use the schema in `Machine/_templates/AGENTS.md`.

The map from codename to account lives outside the vault, in the `vault-boundary.json` beside the hook. The `vault-boundary` hook in lcars-mainframe enforces these rules on every tool call. Files that sync to other machines are not covered there.

> **Owner overrides:** if an `AGENTS.local.md` sits beside this file, read it next. Where the two disagree, `AGENTS.local.md` wins.
