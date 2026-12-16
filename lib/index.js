// Stop waiting promptly while still observing a late upstream rejection.
function withSignal(promise, signal) {
  if (!signal) return Promise.resolve(promise);
  return new Promise((resolve, reject) => {
    const abort = () => { signal.removeEventListener("abort", abort); reject(signal.reason ?? new DOMException("Aborted", "AbortError")); };
    signal.addEventListener("abort", abort, { once: true });
    if (signal.aborted) abort();
    Promise.resolve(promise).then(resolve, reject).finally(() => signal.removeEventListener("abort", abort));
  });
}

import { basename } from "node:path";
import { homedir } from "node:os";
import { join } from "node:path";
import { startIpc } from "./ipc.js";
import { createUserMessage } from "@deepseek-ai/dsh-llm";
import { SessionId } from "@deepseek-ai/dsh-session";
import { defineTool } from "@deepseek-ai/dsh-tools";
import Schema from "@deepseek-ai/schemastery";
//#region lib/types/index.js
const name = "dsh-bridge";
const inject = ["agents", "tools", "sessionPersistence", "workspaceRegistry", "typert"];
const DEFAULT_RECENT_MESSAGES = 1000;
const DEFAULT_DEDUPE_CAPACITY = 10_000;
const DEFAULT_MAX_MESSAGES_PER_READ = 100;
const DELIVERY_MODES = ["steer", "followup", "inject"];
const DEFAULT_DELIVERY = "steer";
const DEFAULT_SOCKET = join(process.env.DSH_HOME || join(homedir(), ".dsh"), "dsh-bridge", "bridge.sock");
function resolveDelivery(delivery, fallback = DEFAULT_DELIVERY) {
	const selected = delivery ?? fallback;
	if (!DELIVERY_MODES.includes(selected)) throw new Error(`unknown delivery "${selected}"; use steer, followup or inject`);
	return selected;
}
/** Deployment-varying bounds; every default is overridable from cordis.yml. */
export const Config = Schema.object({
	recentMessages: Schema.number().default(DEFAULT_RECENT_MESSAGES).description("Recent messages retained per host for session_messages."),
	dedupeCapacity: Schema.number().default(DEFAULT_DEDUPE_CAPACITY).description("Delivered-message ids remembered for idempotent delivery."),
	maxMessagesPerRead: Schema.number().default(DEFAULT_MAX_MESSAGES_PER_READ).description("Upper bound on one session_messages read.")
	,
	ipc: Schema.boolean().default(true).description("Serve the local agent socket for Codex, Claude and shell scripts."),
	socketPath: Schema.string().default(DEFAULT_SOCKET).description("Unix socket path for the local agent bridge."),
	allowResume: Schema.boolean().default(false).description("Let the socket wake an offline session. Off by default: it starts a model turn."),
	delivery: Schema.union(DELIVERY_MODES).default(DEFAULT_DELIVERY).description("Default message delivery: steer (next step, wakes an idle agent), followup (next turn) or inject (next step without waking).")
});
/**
 * Whether one live session belongs in `session_list`.
 *
 * An unfiltered `ctx.agents.list()` also reports the two kinds the harness's own
 * session list hides: subagent children and the blank rows the Workspace UI
 * pre-creates before a first turn. Both read to a model as duplicate
 * conversations, so neither counts as a message target. Fork lineage is
 * deliberately not a filter: `parentSession` marks a fork, whose child is an
 * ordinary visible conversation (`dsh-client-ui-workspace` hides only
 * `origin === "subagent"`), while `delegationDepth` is the structural subagent
 * marker that survives a missing `origin`. A session whose shape is unknown is
 * kept — hiding a real target is worse than listing one.
 * The blank scan below is bounded by one live session's own log, so this runs only
 * over the live agent set; a persisted-session sweep would need a cheaper signal.
 * @param session - live Session exposed by one Agent.
 * @returns whether the model should see it in the listing.
 */
function isListedTarget(session) {
	if (session?.header?.origin === "subagent") return false;
	if (typeof session?.header?.delegationDepth === "number" && session.header.delegationDepth > 0) return false;
	if (typeof session?.eventAt !== "function" || typeof session?.seq !== "number") return true;
	// A blank row stops being blank at its first turn/start (dsh-api-session-controller).
	for (let seq = 0; seq < session.seq; seq += 1) {
		const event = session.eventAt(seq);
		if (event === undefined) break;
		if (event.type === "turn/start") return true;
	}
	return false;
}
class LocalSessionMessagingImpl {
	ctx;
	messages = [];
	listeners = /* @__PURE__ */ new Set();
	resuming = /* @__PURE__ */ new Map();
	deliveries = /* @__PURE__ */ new Map();
	constructor(ctx, options = {}) {
		this.ctx = ctx;
		this.recentMessages = options.recentMessages ?? DEFAULT_RECENT_MESSAGES;
		this.dedupeCapacity = options.dedupeCapacity ?? DEFAULT_DEDUPE_CAPACITY;
		this.delivery = resolveDelivery(options.delivery);
	}
	list() {
		return [...this.ctx.agents.list()].map((agent) => agent.session).filter(isListedTarget).map((session) => String(session.id));
	}
	async status(sessionId, signal) {
		const id = String(sessionId);
		if (this.resuming.has(id)) return { sessionId: id, state: "waking", live: false };
		// Archive is a durable hide flag: it masks live presence so an archived
		// session never advertises as running/idle, even while its agent keeps
		// working in the background.
		if (new Set(this.ctx.workspaceRegistry?.archivedSessionIds ?? []).has(id)) return { sessionId: id, state: "archived", live: false };
		const live = this.ctx.agents.get(sessionId);
		if (live) return { sessionId: id, state: live.status, live: true };
		signal?.throwIfAborted?.();
		const snapshots = await this.ctx.sessionPersistence.list(signal === undefined ? undefined : { signal });
		return { sessionId: id, state: snapshots.some((snapshot) => String((snapshot.header ?? snapshot).id) === id) ? "offline" : "missing", live: false };
	}
	/**
	 * Resolve the Workspace (project) a session belongs to.
	 *
	 * Workspace membership is authoritative: the registry owns which session
	 * belongs to which project and carries the user-assigned project title. A
	 * session the registry does not account for (a fork, or one created outside
	 * the Web UI) still reports the project its own `cwd` names, so a roster never
	 * hides a real target just because bookkeeping lags.
	 * @param sessionId - session whose project is wanted.
	 * @param cwd - the session's own recorded working directory, when available.
	 * @returns project title and path; both undefined when neither source names one.
	 */
	project(sessionId, cwd) {
		const id = String(sessionId);
		const workspaces = this.ctx.workspaceRegistry?.list?.() ?? [];
		const workspace = workspaces.find((candidate) => Array.isArray(candidate?.sessionIds) && candidate.sessionIds.map(String).includes(id));
		if (workspace !== undefined) {
			const path = typeof workspace.path === "string" ? workspace.path : cwd;
			const titled = typeof workspace.title === "string" && workspace.title !== "" ? workspace.title : undefined;
			return { project: titled ?? (typeof path === "string" ? basename(path) : undefined), projectPath: path };
		}
		if (typeof cwd === "string" && cwd !== "") return { project: basename(cwd), projectPath: cwd };
		return { project: undefined, projectPath: undefined };
	}
	/**
	 * Build the project-aware roster the `session_status` tool reports.
	 *
	 * Live sessions come from the agent set (same target filter as
	 * `session_list`), and persisted-but-not-running sessions are appended so a
	 * caller can see a project's idle conversations before waking one. Archived
	 * sessions sort last and stay visible: seeing that a name is already taken by
	 * an archived session is what stops a caller from reusing it.
	 * @param options - optional session id, project filter, and result cap.
	 * @returns one row per matching session, live before offline.
	 */
	async roster(options = {}) {
		const only = options.sessionId === undefined ? undefined : String(options.sessionId);
		const archived = new Set(this.ctx.workspaceRegistry?.archivedSessionIds ?? []);
		const rows = /* @__PURE__ */ new Map();
		const titleOf = (session) => this.ctx.get?.("sessionTitle")?.get?.(session)?.title;
		for (const agent of this.ctx.agents.list()) {
			const session = agent.session;
			if (!isListedTarget(session)) continue;
			const id = String(session.id);
			if (only !== undefined && only !== id) continue;
			const cwd = session.header?.cwd;
			rows.set(id, {
				sessionId: id,
				title: titleOf(session),
				state: archived.has(id) ? "archived" : agent.status ?? "idle",
				archived: archived.has(id),
				live: true,
				cwd,
				...this.project(id, cwd)
			});
		}
		if (only === undefined || !rows.has(only)) {
			const snapshots = await this.ctx.sessionPersistence.list();
			const projCache = this.ctx.get?.("sessionProjectionCache");
			for (const snapshot of snapshots) {
				const header = snapshot.header ?? snapshot;
				const id = String(header.id);
				if (only !== undefined && only !== id) continue;
				if (rows.has(id)) continue;
				const cwd = header.cwd;
				const title = projCache?.cachedSnapshot?.(header, ["title"])?.values?.title;
				rows.set(id, {
					sessionId: id,
					title: typeof title === "string" ? title : undefined,
					state: archived.has(id) ? "archived" : "offline",
					archived: archived.has(id),
					live: false,
					cwd,
					...this.project(id, cwd)
				});
			}
		}
		const filter = typeof options.project === "string" && options.project.trim() !== "" ? options.project.trim().toLowerCase() : undefined;
		const stateRank = (row) => row.state === "archived" ? 2 : row.live ? 0 : 1;
		const selected = [...rows.values()]
			.filter((row) => filter === undefined || [row.project, row.projectPath].some((value) => typeof value === "string" && value.toLowerCase().includes(filter)))
			.sort((left, right) => {
				const byState = stateRank(left) - stateRank(right);
				if (byState !== 0) return byState;
				const byProject = (left.project ?? "").localeCompare(right.project ?? "");
				if (byProject !== 0) return byProject;
				return (left.title ?? left.sessionId).localeCompare(right.title ?? right.sessionId);
			});
		const limit = options.limit === undefined ? 100 : Math.max(1, Math.min(1000, Math.floor(options.limit)));
		// Omitted fields stay absent: an explicit `undefined` would fail lossless-JSON output validation.
		return selected.slice(0, limit).map(({ live, ...row }) => Object.fromEntries(Object.entries(row).filter(([, value]) => value !== undefined)));
	}
	/** Resolve a session reference — a stable id or a session title — to its id.
	 * `mode` controls interpretation: `auto` tries the id first then the title,
	 * `id` accepts an exact known id only, `name` matches titles only. Titles
	 * match case-insensitively; ambiguous titles reject with the candidates. */
	async resolveTarget(reference, mode = "auto", signal) {
		const id = String(reference);
		signal?.throwIfAborted?.();
		const snapshots = await this.ctx.sessionPersistence.list(signal === undefined ? undefined : { signal });
		const headers = snapshots.map((snapshot) => snapshot.header ?? snapshot);
		const knownIds = new Set([
			...this.ctx.agents.list().map((agent) => String(agent.session.id)),
			...headers.map((header) => String(header.id))
		]);
		if (mode !== "name" && knownIds.has(id)) return id;
		if (mode === "id") throw new Error(`no session with id "${reference}"`);
		const sessionTitle = this.ctx.get?.("sessionTitle");
		const projCache = this.ctx.get?.("sessionProjectionCache");
		const matches = [];
		for (const agent of this.ctx.agents.list()) {
			const title = sessionTitle?.get?.(agent.session)?.title;
			if (typeof title === "string" && title.localeCompare(id, undefined, { sensitivity: "accent" }) === 0) matches.push(String(agent.session.id));
		}
		for (const header of headers) {
			// `cachedSnapshot(meta, keys)` in the 0.2.x cache: the header carries the
			// lifecycle identity and `keys` names the projections to read. Passing a
			// numeric inherited cut (the older calling convention) makes the cache
			// iterate a number and throw."
			const title = projCache?.cachedSnapshot?.(header, ["title"])?.values?.title;
			if (typeof title === "string" && title.localeCompare(id, undefined, { sensitivity: "accent" }) === 0) matches.push(String(header.id));
		}
		// A session can be both live and persisted; dedupe before judging ambiguity.
		const unique = [...new Set(matches)];
		if (unique.length === 0) throw new Error(`no session named "${reference}"`);
		if (unique.length > 1) throw new Error(`session name "${reference}" is ambiguous; choose a session id: ${unique.join(", ")}`);
		return unique[0];
	}
	async target(to) {
		const id = String(to);
		// Archive is a durable hide flag: an archived session never receives
		// delivery, whether its agent is still live or only persisted on disk.
		if (new Set(this.ctx.workspaceRegistry?.archivedSessionIds ?? []).has(id)) {
			throw new Error(`session "${id}" is archived and cannot receive messages`);
		}
		const live = this.ctx.agents.get(to);
		if (live) return live;
		let pending = this.resuming.get(id);
		if (!pending) {
			pending = (async () => {
				const provider = this.ctx.typert.lookups.get("agent");
				if (!provider) throw new Error("DSH host agent resolver is unavailable");
				const resolved = await provider.resolve(to);
				if (!resolved) throw new Error(`session "${id}" could not be resumed`);
				return resolved;
			})().then((agent) => {
				return agent;
			}).catch((error) => {
				const raced = this.ctx.agents.get(to);
				if (raced) return raced;
				throw error;
			}).finally(() => this.resuming.delete(id));
			this.resuming.set(id, pending);
		}
		return pending;
	}
	async deliver({ id = crypto.randomUUID(), from, to, text, transport = "local", signal, delivery }) {
		signal?.throwIfAborted();
		const selected = resolveDelivery(delivery, this.delivery);
		const key = `${transport}:${String(from)}:${String(to)}:${id}`;
		const existing = this.deliveries.get(key);
		if (existing) return withSignal(existing, signal);
		const pending = this._deliver({ id, from, to, text, transport, signal, delivery: selected }).catch((error) => {
			this.deliveries.delete(key);
			throw error;
		});
		this.deliveries.set(key, pending);
		while (this.deliveries.size > this.dedupeCapacity) this.deliveries.delete(this.deliveries.keys().next().value);
		return pending;
	}
	async _deliver({ id, from, to, text, transport, signal, delivery }) {
		const target = await withSignal(this.target(to), signal);
		signal?.throwIfAborted();
		const send = target[delivery];
		if (typeof send !== "function") throw new Error(`target session does not support ${delivery} delivery (${delivery}() is unavailable)`);
		const message = {
			id,
			from: String(from),
			to,
			text,
			createdAt: Date.now(),
			delivered: true,
			transport,
			delivery
		};
		send.call(target, createUserMessage({
			content: [{
				type: "text",
				text: `[dsh-bridge ${transport} message ${id} from ${message.from}]\n${text}`
			}],
			source: {
				// Producer-owned kind. DSH session format v4 refuses the retired
				// `{kind:"plugin", plugin}` wrapper outright; `plugin:<name>` is the
				// exact shape its v3→v4 migration derives for this producer, so v3 and
				// v4 hosts both admit it and a migrated log reads identically.
				kind: `plugin:${name}`,
				// `relay` is the harness's ContextForm for a message carried from
				// elsewhere; the transport distinction travels in the text and record.
				form: "relay",
				// Delivery coordinates: keep the origin of a relayed message readable
				// from the session log alone, without parsing the prompt text.
				from: message.from,
				to: String(to),
				transport,
				messageId: id
			}
		}));
		this.messages.push(message);
		if (this.messages.length > this.recentMessages) {
			this.messages.splice(0, this.messages.length - this.recentMessages);
		}
		for (const listener of this.listeners) listener(message);
		return {
			messageId: id,
			from: message.from,
			to: String(to),
			delivered: true,
			delivery
		};
	}
	async send(from, to, text, options = {}) {
		return this.deliver({ from: from.session.id, to, text, delivery: options.delivery, signal: options.signal });
	}
	async deliverExternal(from, to, text, options = {}) {
		return this.deliver({
			id: options.id,
			from,
			to,
			text,
			transport: options.transport ?? "external",
			delivery: options.delivery,
			signal: options.signal
		});
	}
	subscribe(listener) {
		this.listeners.add(listener);
		return () => this.listeners.delete(listener);
	}
	receive(sessionId, limit) {
		return this.messages.filter((message) => message.to === sessionId).slice(-limit);
	}
};
function apply(ctx, config = {}) {
	const messaging = new LocalSessionMessagingImpl(ctx, {
		recentMessages: config.recentMessages ?? DEFAULT_RECENT_MESSAGES,
		dedupeCapacity: config.dedupeCapacity ?? DEFAULT_DEDUPE_CAPACITY,
		delivery: config.delivery ?? DEFAULT_DELIVERY
	});
	const maxMessagesPerRead = config.maxMessagesPerRead ?? DEFAULT_MAX_MESSAGES_PER_READ;
	// `dshBridge` is the public service name. Keep the old accessor for one
	// release so an early local installation does not break on upgrade.
	ctx.provide("dshBridge", messaging);
	ctx.accessor("sessionMessaging", { get: () => messaging });
	if (config.ipc !== false) {
		// Same-user local socket: no port, no token, no browser trust needed.
		// A failure here (path too long, another instance already listening) must
		// never stop the host: sessions keep working, only this surface is missing.
		ctx.effect(() => {
			const ready = startIpc(messaging, {
				path: config.socketPath ?? DEFAULT_SOCKET,
				allowResume: config.allowResume === true
			});
			ready.then(
				handle => ctx.logger?.info?.(`dsh-bridge: local agent socket at ${handle.path}`),
				error => ctx.logger?.warn?.(`dsh-bridge: local agent socket unavailable: ${error?.message ?? error}`)
			);
			return async () => {
				const handle = await ready.catch(() => undefined);
				await handle?.close?.();
			};
		}, "dsh-bridge.ipc");
	}
	ctx.tools.register(defineTool({
		name: "session_list",
		description: "List the live DeepSeek Harness sessions in this process that hold a conversation and can receive a message. Sessions the Web UI pre-created but never used, and subagent children, are omitted; an omitted session can still be targeted by its exact id with session_send.",
		parameters: {},
		output: {
			schema: {
				type: "array",
				items: { type: "string" }
			},
			render: (_args, value) => [{
				type: "text",
				text: value.join("\n") || "No live sessions."
			}]
		},
		async execute() {
			return messaging.list().map(String);
		}
	}));
	ctx.tools.register(defineTool({
		name: "session_status",
		description: "List sessions with the workspace (project) each one belongs to, its session title, and its current state. Use this before session_send when several projects are open and a bare session id does not say which one it is; archived and offline sessions are included and marked.",
		parameters: {
			sessionId: {
				type: "string",
				description: "Inspect one session id only."
			},
			project: {
				type: "string",
				description: "Keep only sessions whose workspace title or path contains this text, case-insensitively."
			},
			limit: {
				type: "number",
				description: "Maximum rows, default 100."
			}
		},
		output: {
			schema: {
				type: "array",
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						sessionId: {
							type: "string",
							required: true
						},
						state: {
							type: "string",
							required: true
						},
						archived: {
							type: "boolean",
							required: true
						},
						title: { type: "string" },
						project: { type: "string" },
						projectPath: { type: "string" },
						cwd: { type: "string" }
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: value.map((row) => `${row.project ?? "(no project)"} · ${row.state} · ${row.title ?? "(untitled)"} · ${row.sessionId}`).join("\n") || "No sessions."
			}]
		},
		async execute(args) {
			return await messaging.roster({
				sessionId: args.sessionId,
				project: args.project,
				limit: args.limit
			});
		}
	}));
	ctx.tools.register(defineTool({
		name: "session_send",
		description: "Send a message to another DeepSeek Harness session in this host. A persisted offline session is resumed before delivery. The target may be a session id or its human-readable title; mode controls how the target is interpreted. Choose delivery by urgency: steer (default, next step in the current task), followup (wait for the next turn) or inject (next step without waking an idle target).",
		parameters: {
			to: {
				type: "string",
				required: true,
				description: "Target session id or session title."
			},
			mode: {
				type: "string",
				enum: ["auto", "id", "name"],
				description: "How to interpret the target: auto (id first, then title), id (exact session id only), name (session title only). Defaults to auto."
			},
			text: {
				type: "string",
				required: true,
				description: "Message text."
			},
			delivery: {
				type: "string",
				enum: DELIVERY_MODES,
				description: "Delivery timing: steer (default; next step, waking if idle), followup (next turn) or inject (next step without waking). Defaults to the Bridge delivery setting."
			}
		},
		output: {
			schema: {
				type: "object",
				additionalProperties: false,
				properties: {
					messageId: {
						type: "string",
						required: true
					},
					from: {
						type: "string",
						required: true
					},
					to: {
						type: "string",
						required: true
					},
					delivered: {
						type: "boolean",
						required: true
					},
					delivery: {
						type: "string",
						required: true
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: `Delivered ${value.messageId} to ${value.to} via ${value.delivery}.`
			}]
		},
		async execute(args, exec) {
			if (!exec.agent) throw new Error("session_send requires an owning agent");
			if (args.text.trim() === "") throw new Error("text must not be empty");
			const to = await messaging.resolveTarget(args.to, args.mode, exec.signal);
			return await messaging.send(exec.agent, SessionId(to), args.text, { delivery: args.delivery, signal: exec.signal });
		}
	}));
	ctx.tools.register(defineTool({
		name: "session_messages",
		description: "Read messages delivered to the current session in this process.",
		parameters: { limit: {
			type: "number",
			description: "Maximum number of messages, default 20."
		} },
		output: {
			schema: {
				type: "array",
				items: {
					type: "object",
					additionalProperties: false,
					properties: {
						id: {
							type: "string",
							required: true
						},
						from: {
							type: "string",
							required: true
						},
						to: {
							type: "string",
							required: true
						},
						text: {
							type: "string",
							required: true
						},
						createdAt: {
							type: "number",
							required: true
						},
						delivered: {
							type: "boolean",
							required: true
						},
						transport: {
							type: "string",
							required: true
						},
						delivery: {
							type: "string",
							required: true
						}
					}
				}
			},
			render: (_args, value) => [{
				type: "text",
				text: value.map((message) => `[${message.from}] ${message.text}`).join("\n") || "No messages."
			}]
		},
		async execute(args, exec) {
			if (!exec.agent) throw new Error("session_messages requires an owning agent");
			const limit = args.limit === void 0 ? 20 : Math.max(1, Math.min(maxMessagesPerRead, Math.floor(args.limit)));
			return [...messaging.receive(exec.agent.session.id, limit)];
		}
	}));
}
//#endregion
export { LocalSessionMessagingImpl, apply, inject, name };
