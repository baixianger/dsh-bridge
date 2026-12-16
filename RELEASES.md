# Releases

## 0.1.0-rc.19 · 2026-12-16

Message delivery now defaults to `steer`: a running target receives the message at its next step and an idle target wakes, so a long-running task no longer holds instant messages until its next turn. `followup` waits for the next turn and `inject` adds input at the next step without waking. New Bridge config `delivery` changes the default; `session_send.delivery`, the IPC/CLI `--delivery` option and `deliverExternal(..., { delivery })` override it for one message. Receipts and message records include the actual mode. Unknown modes are rejected before a cold resume, missing host methods fail explicitly, and deduplicated retries keep their first delivery. Hosts without `steer()` can set `followup`.

Source: [`3bb6b94c3497322ebebd63b1108cf9cc628bb42b`](https://github.com/baixianger/dsh-bridge/commit/3bb6b94c3497322ebebd63b1108cf9cc628bb42b) · [`v0.1.0-rc.19`](https://github.com/baixianger/dsh-bridge/tree/v0.1.0-rc.19). Distribution: `latest`.

## 0.1.0-rc.18 · 2026-12-14

Local agent socket and `dsh-bridge` CLI: other agents running as the same user (Codex, Claude, scripts) can list sessions and send a message into a DSH conversation over `$DSH_HOME/dsh-bridge/bridge.sock` (0700 directory, 0600 socket). Idempotent by message id, resolves titles, refuses archived and unknown sessions, and refuses to wake an offline session unless `allowResume` is set. New config: `ipc`, `socketPath`, `allowResume`. The socket failing to start never blocks the host. Relayed user messages keep their delivery coordinates (`from`, `to`, `transport`, `messageId`) in the producer-owned `source`, so a session log can be audited without parsing prompt text; `session_status` remains the way to see which project a session belongs to.

Source: [`d469424d12b0b29e27f032ad683826eaf0b5519e`](https://github.com/baixianger/dsh-bridge/commit/d469424d12b0b29e27f032ad683826eaf0b5519e) · [`v0.1.0-rc.18`](https://github.com/baixianger/dsh-bridge/tree/v0.1.0-rc.18). Distribution: `latest`.

## 0.1.0-rc.17 · 2026-09-14

Stop late follow-ups after cancelled cold resumes, preserve recorded session models, tighten package contents, and refresh bilingual delivery documentation.

Source: [`dce6282c72b6a5cdd53bcdae9d127173f21d19be`](https://github.com/baixianger/dsh-bridge/commit/dce6282c72b6a5cdd53bcdae9d127173f21d19be) · [`v0.1.0-rc.17`](https://github.com/baixianger/dsh-bridge/tree/v0.1.0-rc.17). Distribution: `latest`.

Release tags point at the exact source commit used to build the package. The bookkeeping commit that fills in a source SHA intentionally comes after that tag.

| Version | Tag | Source commit | Summary |
| --- | --- | --- | --- |
| 0.1.0-rc.16 | `v0.1.0-rc.16` | [`69f762f2062efa5067f0aaff47e2a119e113fd18`](https://github.com/baixianger/dsh-bridge/commit/69f762f2062efa5067f0aaff47e2a119e113fd18) | Compatibility with the DSH 0.1.5 session-persistence snapshot response while retaining older-host support. |
| 0.1.0-rc.15 | `v0.1.0-rc.15` | [`4b95c85554fcdcb771bbb39fc820f88e69e84641`](https://github.com/baixianger/dsh-bridge/commit/4b95c85554fcdcb771bbb39fc820f88e69e84641) | Bilingual user documentation, a clearer local-delivery boundary and quick start, and tokenless GitHub OIDC publishing to `latest`. |
| 0.1.0-rc.14 | `v0.1.0-rc.14` | [`9e4074f2b615ded6d2e2b471949435d62de871a6`](https://github.com/baixianger/dsh-bridge/commit/9e4074f2b615ded6d2e2b471949435d62de871a6) | Idempotent external delivery, concurrent resume coalescing coverage, canonical Cordis service exposure, package surface cleanup and release checks. |
