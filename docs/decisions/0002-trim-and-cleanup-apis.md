# ADR 0002: Direct SQLite trim, official cleanup delete

**Status:** Accepted

## Context

OpenCode 2.5.1 has no message-deletion API, but it provides the official session
delete API.

## Decision

Trim messages with direct SQLite writes and delete sessions through OpenCode's
official API.

## Consequences

Trim is coupled to the OpenCode 2.5.1 schema. Schema changes must be verified
against [`test/fixture/schema.sql`](../../test/fixture/schema.sql) before upgrade.

## Alternatives considered

Using an unavailable message-deletion API was not possible. Using the session
API for message history would not provide the required trim granularity.
