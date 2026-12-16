import { chmod, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { dirname } from "node:path";

// One newline-delimited JSON request per connection. The socket lives in the
// owner's own DSH home with 0700/0600 permissions, so any same-user local
// process — Codex, Claude, a shell script — can hand DSH a message without a
// network port, a token, or the DSH login cookie.
const MAX_REQUEST_BYTES = 64 * 1024;
const MAX_TEXT = 8000;
const DELIVERY_MODES = ["steer", "followup", "inject"];

const reply = (socket, body) => { socket.end(`${JSON.stringify(body)}\n`); };
const failure = (socket, message) => reply(socket, { ok: false, error: message });

async function handle(request, messaging, { allowResume }) {
  if (!request || typeof request !== "object" || Array.isArray(request)) throw new Error("expected a JSON object");
  if (request.op === "list") return { ok: true, sessions: messaging.list().map(String) };
  if (request.op !== "send") throw new Error('unknown op; use "send" or "list"');
  const text = request.text;
  if (typeof text !== "string" || text.trim() === "") throw new Error("text must not be empty");
  if (text.length > MAX_TEXT) throw new Error(`text must be at most ${MAX_TEXT} characters`);
  const from = request.from === undefined ? "external-agent" : String(request.from);
  if (from.length > 80) throw new Error("from must be at most 80 characters");
  if (request.delivery !== undefined && !DELIVERY_MODES.includes(request.delivery)) {
    throw new Error(`unknown delivery "${request.delivery}"; use steer, followup or inject`);
  }
  const to = await messaging.resolveTarget(String(request.to ?? ""), "auto");
  const state = await messaging.status(to);
  if (state.state === "missing") throw new Error(`session "${to}" does not exist`);
  if (state.state === "archived") throw new Error(`session "${to}" is archived`);
  if (state.state === "offline" && !allowResume) {
    throw new Error(`session "${to}" is offline; send again with allowResume only if starting a new turn is intended`);
  }
  const id = typeof request.id === "string" && request.id !== "" ? request.id : crypto.randomUUID();
  const delivered = await messaging.deliverExternal(from, to, text, { id, transport: "ipc", delivery: request.delivery });
  return { ok: true, ...delivered };
}

/**
 * Serve the local agent bridge on a Unix socket.
 * @param messaging - the live dshBridge service.
 * @param options - socket path and whether a cold session may be resumed.
 * @returns a handle whose close() removes the socket.
 */
export async function startIpc(messaging, { path, allowResume = false }) {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  await rm(path, { force: true });
  // The client half-closes after writing, so keep the server side writable
  // until the reply is flushed.
  const server = createServer({ allowHalfOpen: true }, socket => {
    let buffer = "";
    socket.setEncoding("utf8");
    socket.on("data", chunk => {
      buffer += chunk;
      if (buffer.length > MAX_REQUEST_BYTES) { failure(socket, "request too large"); socket.destroy(); }
    });
    socket.on("error", () => {});
    socket.on("end", async () => {
      if (socket.destroyed) return;
      let request;
      try { request = JSON.parse(buffer); }
      catch { return failure(socket, "expected one JSON request"); }
      try { reply(socket, await handle(request, messaging, { allowResume })); }
      catch (error) { failure(socket, error?.message ?? String(error)); }
    });
  });
  await new Promise((resolve, reject) => {
    server.once("error", reject);
    server.listen(path, () => { server.off("error", reject); resolve(); });
  });
  await chmod(path, 0o600);
  return {
    path,
    close: async () => {
      await new Promise(resolve => server.close(resolve));
      await rm(path, { force: true });
    }
  };
}
