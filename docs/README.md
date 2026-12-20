# Documentation map

Read only the domain needed for the task:

- [`architecture/`](architecture/README.md): components, scheduling, safety
  invariants, and VACUUM's concurrency model. Read this before changing runtime
  behavior.
- [`reference/`](reference/README.md): exact settings, status/RPC contracts,
  paths, backup format, and TUI keys. Read this when integrating or operating
  from an API.
- [`operations/`](operations/README.md): installation verification, manual
  VACUUM, restore, logs, and symptom-based troubleshooting. Read this before
  touching a real database.
- [`development/`](development/README.md): setup, checks, file map, tests, and
  isolated-instance workflow. Read this before editing or testing.
- [`decisions/`](decisions/README.md): accepted design choices whose reasons
  cannot be reconstructed reliably from code. Read the relevant ADR when
  proposing a change to those choices.
