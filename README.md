<div align="center">

<img src="docs/assets/hero.svg" alt="DSH Bridge" width="100%" />

# DSH Bridge

[English](README.md) · [简体中文](README.zh.md)

[![npm](https://img.shields.io/npm/v/dsh-bridge?style=flat-square&color=374151)](https://www.npmjs.com/package/dsh-bridge) [![License: MIT](https://img.shields.io/badge/License-MIT-374151?style=flat-square)](LICENSE) [![DSH plugin](https://img.shields.io/badge/DSH-plugin-374151?style=flat-square)](https://github.com/topics/dsh-plugin)

</div>

Let sessions in one DeepSeek Harness host discover each other and exchange messages. Bridge is the local foundation beneath Chat rooms and trusted Weave delivery.

## Four tools, one local host

| Tool | Purpose |
| --- | --- |
| `session_list` | Discover session IDs in this process. |
| `session_status` | Same sessions **plus the workspace (project) each belongs to**, its title, and its state. |
| `session_send` | Send by exact session ID or human-readable title. |
| `session_messages` | Read a bounded recent delivery log. |

## Which project does this session belong to?

One host often runs several workspaces side by side — `brainstorm`, `pharos`, a project
directory — each holding long-lived sessions. A bare session ID does not say which one it
is. `session_status` answers that: it joins the Workspace registry with each session's own
`cwd` and returns one row per session.

```json
{ "sessionId": "session-07f3…", "project": "brainstorm", "projectPath": "/Users/me/brainstorm",
  "title": "Pharos mesh v2", "state": "idle", "archived": false }
```

- Live sessions come from the agent set; persisted-but-not-running ones are appended as
  `offline`, because they can still receive a message (delivery resumes them).
- Archived sessions stay listed and marked, so an already-taken name is visible.
- `project` filters by workspace title or path, `sessionId` inspects one session,
  `limit` caps the rows (default 100).
- A session the Workspace registry does not account for still reports the project its own
  `cwd` names, so a roster never hides a real target.

## Quick start

```bash
dsh plugin --profile web add dsh-bridge@latest
dsh web
```

Ask an agent to list sessions, then send a message to the intended session. Bridge adds tools directly; it has no separate settings page.

For `session_send`, `mode: auto` tries the ID before the title; `id` and `name` select one lookup method. Titles match case-insensitively. Ambiguous names return candidate IDs instead of choosing a recipient for you.

`session_send` defaults to **Steer**: a running target sees the message at its next step that accepts input, and an idle target wakes. Senders can choose `delivery` for the message's urgency:

| `delivery` | While running | While idle |
| --- | --- | --- |
| `steer` (default) | Take part at the next step; does not cancel a running tool | Wake |
| `followup` | Queue for the next turn | Wake |
| `inject` | Inject at the next step without waking | Queue without waking |

Precedence is per-call `delivery`, then the Bridge `delivery` setting, then `steer`. Steer does not promise to take effect before a particular tool call. Trusted transports such as rooms inherit the Bridge default when they omit `delivery`, so they also use Steer by default without implementing delivery themselves.

## Delivery that respects session state

```mermaid
flowchart LR
  Send[Send message] --> Resolve[Resolve target]
  Resolve --> Live[Live session]
  Resolve --> Cold[Resume persisted session]
  Live --> Step[Next step that accepts input: Steer]
  Cold --> Step
```

- The default Steer delivers at the next step and wakes an idle agent; choose Follow-up explicitly to wait for the next turn.
- `inject` adds input at the next step without waking an idle agent; do not use it for an event that must wake its target.
- Receipts and `session_messages` record the actual `delivery`. Retrying a deduplicated id returns the first result, never a second delivery.
- Persisted sessions resume with their recorded preset and model.
- Concurrent requests to a cold session share one resume operation.
- Archived sessions reject delivery and are not woken.
- Cancelling during a cold resume prevents a late follow-up, even if the shared load finishes.

A delivery acknowledgement means the session accepted the message. It does not mean the model has processed it or completed the task.

## Configuration

| Field | Default | Purpose |
| --- | --- | --- |
| `recentMessages` | `1000` | Retained messages per host. |
| `dedupeCapacity` | `10000` | Remembered external message IDs. |
| `maxMessagesPerRead` | `100` | Maximum messages returned per read. |
| `ipc` | `true` | Serve the local agent socket. |
| `socketPath` | `$DSH_HOME/dsh-bridge/bridge.sock` | Where that socket lives. |
| `allowResume` | `false` | Let the socket wake an offline session; off because it starts a model turn. |
| `delivery` | `steer` | Default delivery timing: `steer`, `followup` or `inject`. |

## Other agents can send messages

Codex, Claude, or any script running as the same user can hand a message to a DSH session without a port, a token, or the Web login:

```bash
dsh-bridge list
dsh-bridge send --to "Release notes" --text "Please review PR #42" --from codex
printf "%s" "$REPORT" | dsh-bridge send --to session-abc --text - --from claude --id report-42
dsh-bridge send --to session-abc --text "No rush, next turn is fine" --delivery followup
```

The host exposes a Unix socket at `$DSH_HOME/dsh-bridge/bridge.sock` (directory `0700`, socket `0600`), one JSON request per connection. `send` resolves ids or titles, refuses archived and unknown sessions, and refuses an offline session unless `allowResume` is enabled. `--delivery steer|followup|inject` selects timing per message; omit it to use the Bridge setting. Repeat the same `--id` to stay idempotent.

## Plugin integration

`ctx.dshBridge` is the public service. Trusted transports call `deliverExternal()` so local and external delivery share the same delivery and audit path. Its `options.delivery` overrides the default for one message; the optional `signal` carries cancellation through session resolution. On an old host without `steer()`, delivery fails explicitly instead of silently downgrading: configure `delivery: "followup"` or select `followup` for that call.

[DSH Weave](https://github.com/baixianger/dsh-weave) supplies cross-host transport; [DSH Chat](https://github.com/baixianger/dsh-chat) supplies rooms and a Web conversation view. Neither is required for local messaging.

## Retention & boundaries

Bridge operates within one host process. Its recent-message log and duplicate-ID table live in memory and reset on plugin unload or reload; they are not a durable mailbox. The socket carries the same in-memory guarantees: a message accepted before a reload is not replayed afterwards. The old `ctx.sessionMessaging` accessor remains a temporary compatibility alias.

## Development & feedback

```bash
npm ci
npm run check
```

[Report an issue](https://github.com/baixianger/dsh-bridge/issues) · [Release notes](RELEASES.md) · [MIT license](LICENSE)
