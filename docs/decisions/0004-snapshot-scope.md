# ADR 0004: Do not clean snapshot stores

**Status:** Accepted for now

## Context

Snapshot stores are per-project Git object stores without refs and content-
deduplicated across sessions. Following session deletion into them risks races
with concurrent captures and alternates pointing into project repositories.

## Decision

Do not clean `snapshot/` as part of session maintenance.

## Consequences

Session cleanup reclaims no snapshot storage. Measured on the largest project on
2026-12-20, about 70 of 90 MB and 51 of 51 MB remained reachable from sessions
that would remain, so deletion reclaimed little relative to its risk. A possible
future option is deleting snapshot directories for projects with no remaining
sessions (about 12 MB in that measurement).

## Alternatives considered

Deleting objects or directories after each session deletion was rejected because
reachability and concurrent capture/alternate safety were not reliable enough.
