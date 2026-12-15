# 0301. Install a team from one .agentes attachment

- Status: Proposed
- Date: 2026-12-12
- Extends ADRs 0016, 0020, 0061, 0085 and 0099

## Context

An editing team can need several agents, skills with their own files, reference pages, custom task columns, initial
tasks and regular reviews. Creating these one at a time leaves dependencies unfinished and makes the result hard to repeat.

## Decision

The [version 1 format](../agent-packages.md) puts a declarative `manifest.json`, skills and wiki pages in one ZIP
with the `.agentes` extension. The server checks the archive before proposing it. It reads bounded entries in memory,
rejects unexpected fields, unsafe paths and unknown references, and keeps script files as data.

An attachment sent to Lodi in a direct message or with an explicit mention in a channel has a deterministic reply.
The server saves the person's message and the card together. This exchange starts no model turn and cannot steer an
existing run. The card carries a summary, the sender, the source message, the file version and the package digest.
Only the sender can open the full review or decide. The apps display the archive's instructions as plain text.

Installation rechecks the sender's permissions and the exact attachment. A transaction locks the card, checks the
original message and current file version, and creates each resource using its existing domain operations. The
board is a project plus columns in the workspace's board. Tasks can be assigned without starting work. A routine
uses the named time zone and reports in the creator's DM. Agents start at the always-ask level with workspace tools.
They receive no personal connections, connected computer, secret or administrative tools from the package.

An optional `mcps` list requests personal connections. Each entry names a preset or an HTTPS endpoint, the reason
and the local agent handles. No address is contacted during preview or installation. After installation Lodi
shows the sender one action per service. Sign-in uses the ordinary connection form and its existing network and
authentication checks. A key goes in that form alone. A package cannot supply a key, headers, account, access level
or a command. A server's own tools and instructions remain subject to the usual connector rules.

For a new personal MCP account, `initialAgentIds` narrows the first grants to the requested agents. The IDs
come from the installation receipt in manifest order. OAuth and Composio carry the selection in the single-use
authorization state in the database. At connection time grants intersect the selection with live agents owned by
this person in this workspace. A sign-in to an existing account preserves its grants. The card reads current
personal grants and opens the existing access editor when the account is already connected. A team connection
does not count as personal authorization. A package defines its own routines, so this flow skips suggested ones.

The transaction records the result and audit, then publishes events after commit. A conflict rolls the transaction
back. A failed attempt also removes new skill blobs written by that attempt. Deciding twice cannot install twice.

## Consequences

An administrator can review a whole team before it runs. The installer needs the same rights as for creating the
resources individually. Existing resources are never overwritten. A name conflict requires correcting the package
or workspace and sending a new attachment. Imported instructions, scripts and schedules still deserve a person's
review. The digest identifies the specific bytes reviewed and makes no statement about who authored them.
