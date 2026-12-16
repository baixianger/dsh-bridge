import assert from "node:assert/strict";
import { mkdtemp, stat } from "node:fs/promises";
import { createConnection } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import test from "node:test";
import { LocalSessionMessagingImpl } from "../lib/index.js";
import { startIpc } from "../lib/ipc.js";

const run = promisify(execFile);
const cli = join(import.meta.dirname, "../bin/dsh-bridge.mjs");

function agent(id, status = "idle") {
  const messages = [];
  const dispatches = { steer: [], followup: [], inject: [] };
  const accept = (mode) => (message) => { dispatches[mode].push(message); messages.push(message); };
  return {
    id, status, session: { id }, messages, dispatches,
    steer: accept("steer"), followup: accept("followup"), inject: accept("inject")
  };
}

function messaging({ live, persisted = [], archived = [] } = {}) {
  const agents = new Map(live ? [[live.id, live]] : []);
  const ctx = {
    agents: { get: id => agents.get(String(id)), list: () => [...agents.values()] },
    typert: { lookups: { get: () => ({ async resolve() { throw new Error("resume is not expected here"); } }) } },
    sessionPersistence: { list: async () => persisted.map(id => ({ header: { id } })) },
    workspaceRegistry: { archivedSessionIds: archived },
    get(name) { return this[name]; }
  };
  return { service: new LocalSessionMessagingImpl(ctx), agents };
}

const ask = (path, body) => new Promise((resolve, reject) => {
  const socket = createConnection(path);
  let buffer = "";
  socket.setEncoding("utf8");
  socket.on("connect", () => socket.end(`${JSON.stringify(body)}\n`));
  socket.on("data", chunk => { buffer += chunk; });
  socket.on("error", reject);
  socket.on("close", () => { try { resolve(JSON.parse(buffer)); } catch { reject(new Error(`bad reply: ${buffer}`)); } });
});

async function serve(t, options = {}) {
  const path = join(await mkdtemp(join(tmpdir(), "bridge-ipc-")), "nested", "bridge.sock");
  const harness = messaging(options);
  const handle = await startIpc(harness.service, { path, allowResume: options.allowResume === true });
  t.after(() => handle.close());
  return { path, ...harness };
}

test("a local agent socket delivers into a live session and is idempotent by id", async t => {
  const target = agent("session-a");
  const { path } = await serve(t, { live: target });
  const first = await ask(path, { op: "send", to: "session-a", text: "from codex", from: "codex", id: "m-1" });
  assert.equal(first.ok, true);
  assert.equal(first.messageId, "m-1");
  await ask(path, { op: "send", to: "session-a", text: "from codex", from: "codex", id: "m-1" });
  assert.equal(target.messages.length, 1, "the same id must not post twice");
  assert.match(target.messages[0].content[0].text, /from codex/);
});

test("the socket refuses offline, archived and unknown targets instead of waking them", async t => {
  const { path } = await serve(t, { persisted: ["session-cold"], archived: ["session-archived"] });
  assert.match((await ask(path, { op: "send", to: "session-cold", text: "hi" })).error, /offline/);
  assert.match((await ask(path, { op: "send", to: "session-archived", text: "hi" })).error, /archived/);
  assert.match((await ask(path, { op: "send", to: "session-nope", text: "hi" })).error, /does not exist|no session named/);
});

test("the socket defaults to steer and accepts a per-message delivery mode", async t => {
  const target = agent("session-a");
  const { path } = await serve(t, { live: target });
  const urgent = await ask(path, { op: "send", to: "session-a", text: "now", id: "mode-1" });
  assert.equal(urgent.ok, true);
  assert.equal(urgent.delivery, "steer");
  const later = await ask(path, { op: "send", to: "session-a", text: "later", id: "mode-2", delivery: "followup" });
  assert.equal(later.delivery, "followup");
  assert.equal(target.dispatches.steer.length, 1);
  assert.equal(target.dispatches.followup.length, 1);
  assert.match((await ask(path, { op: "send", to: "session-a", text: "bad", delivery: "eventually" })).error, /unknown delivery/);
  assert.equal(target.messages.length, 2);
});

test("the CLI lets another agent choose delivery per message", async t => {
  const target = agent("session-cli");
  const { path } = await serve(t, { live: target });
  const send = async (args) => JSON.parse((await run(process.execPath, [cli, "send", "--socket", path, "--to", "session-cli", "--text", "hello", ...args])).stdout);
  assert.equal((await send([])).delivery, "steer");
  assert.equal((await send(["--delivery", "inject"])).delivery, "inject");
  assert.equal(target.dispatches.steer.length, 1);
  assert.equal(target.dispatches.inject.length, 1);
  await assert.rejects(run(process.execPath, [cli, "send", "--socket", path, "--to", "session-cli", "--text", "hello", "--delivery", "later"]), /unknown delivery/);
  assert.equal(target.messages.length, 2);
});

test("the socket rejects empty, oversized and malformed requests without crashing", async t => {
  const target = agent("session-b");
  const { path } = await serve(t, { live: target });
  assert.match((await ask(path, { op: "send", to: "session-b", text: "  " })).error, /must not be empty/);
  assert.match((await ask(path, { op: "send", to: "session-b", text: "x".repeat(8001) })).error, /at most 8000/);
  assert.match((await ask(path, { op: "nope" })).error, /unknown op/);
  assert.equal(target.messages.length, 0);
  assert.deepEqual(await ask(path, { op: "list" }), { ok: true, sessions: ["session-b"] });
});

test("the socket file is private and removed on close", async t => {
  const path = join(await mkdtemp(join(tmpdir(), "bridge-ipc-")), "bridge.sock");
  const harness = messaging({ live: agent("session-d") });
  const handle = await startIpc(harness.service, { path });
  assert.equal((await stat(path)).mode & 0o777, 0o600);
  await handle.close();
  await assert.rejects(stat(path));
});
