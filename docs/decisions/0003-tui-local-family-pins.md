# ADR 0003: TUI-local family pins

**Status:** Accepted

## Context

OpenCode exposes no server-side pin API for this plugin.

## Decision

Read pins from the TUI local state file `$XDG_STATE_HOME/opencode/session.json`
(default `~/.local/state/opencode/session.json`), and apply a pin to the whole
session family.

## Consequences

The server and TUI share a local file rather than an RPC pin store. A member pin
protects the family according to the pinned policies; it is not a general
session exemption.

## Alternatives considered

A server-side pin API was rejected because none exists in the OpenCode/plugin
contract used by this version.
