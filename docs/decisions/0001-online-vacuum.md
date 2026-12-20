# ADR 0001: Keep VACUUM online

**Status:** Accepted

## Context

Stopping the service is not a reliable coordination boundary. After
`opencode service stop`, managed clients (TUIs and desktop, including the client
that triggered VACUUM) reconnect through `connect::reconnect → ensure_missing`
and may spawn a new service. The only shared lock (`packages/cli-rs/crates/local/src/lock.rs`)
is a directory lock for config/storage JSON operations, not service start;
faking a pending registration could make clients kill the registered PID or make
the real service shut down. Evidence: OpenCode v2.5.1 source
(`packages/cli-rs/crates/service/src/{follow,connect,ensure}.rs`). On an isolated
instance, online VACUUM kept a managed client connected with no reconnect.

## Decision

Use online SQLite VACUUM, manually initiated from the TUI, while OpenCode remains running.
Allow it only after idle precheck and a 10-second quiet check.

## Consequences

VACUUM holds the writer lock for seconds. A write immediately after the final
sample waits or can fail under the 5-second service busy timeout. The operation
is never automatic.

## Alternatives considered

`VACUUM INTO` plus file swap was rejected: no atomic proof exists that writes
cannot occur after the snapshot across the stop boundary, and the restart race
remains.
