#!/usr/bin/env node
// Send a message into a local DeepSeek Harness session from another agent.
// Usage: dsh-bridge send --to <id-or-title> --text "..." [--from codex] [--id <dedupe-id>] [--delivery steer|followup|inject]
//        dsh-bridge list
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";

const usage = `Usage:
  dsh-bridge send --to <session id or title> --text <message> [--from <name>] [--id <dedupe id>] [--delivery <mode>]
  dsh-bridge list

Options:
  --socket <path>   Unix socket (default $DSH_HOME/dsh-bridge/bridge.sock)
  --from <name>     Sender label shown to the target session (default: external-agent)
  --text <message>  Message text (or use --text - to read stdin)
  --delivery <mode> steer (default), followup (next turn), or inject (no wake)
`;

function parse(argv) {
  const [command, ...rest] = argv;
  const options = {};
  for (let i = 0; i < rest.length; i += 1) {
    const token = rest[i];
    if (!token.startsWith("--")) throw new Error(`unexpected argument ${token}`);
    const key = token.slice(2);
    const value = rest[i + 1];
    if (value === undefined) throw new Error(`--${key} needs a value`);
    options[key] = value; i += 1;
  }
  return { command, options };
}

async function readStdin() {
  const chunks = [];
  for await (const chunk of process.stdin) chunks.push(chunk);
  return Buffer.concat(chunks).toString("utf8");
}

function request(path, body, timeoutMs = 30_000) {
  return new Promise((resolve, reject) => {
    const socket = createConnection(path);
    let buffer = "";
    const timer = setTimeout(() => { socket.destroy(); reject(new Error("the DSH host did not answer within 30s")); }, timeoutMs);
    socket.setEncoding("utf8");
    socket.on("connect", () => socket.end(`${JSON.stringify(body)}\n`));
    socket.on("data", chunk => { buffer += chunk; });
    socket.on("error", error => { clearTimeout(timer); reject(error); });
    socket.on("close", () => {
      clearTimeout(timer);
      try { resolve(JSON.parse(buffer)); } catch { reject(new Error("malformed reply from the DSH host")); }
    });
  });
}

const { command, options } = (() => {
  try { return parse(process.argv.slice(2)); }
  catch (error) { console.error(error.message); console.error(usage); process.exit(2); }
})();

const path = options.socket ?? join(process.env.DSH_HOME || join(homedir(), ".dsh"), "dsh-bridge", "bridge.sock");

if (command === "list") {
  const answer = await request(path, { op: "list" }).catch(error => ({ ok: false, error: error.message }));
  if (!answer.ok) { console.error(answer.error); process.exit(1); }
  for (const id of answer.sessions) console.log(id);
} else if (command === "send") {
  if (!options.to) { console.error("--to is required"); console.error(usage); process.exit(2); }
  const text = options.text === "-" ? await readStdin() : options.text;
  if (typeof text !== "string") { console.error("--text is required (or --text - to read stdin)"); process.exit(2); }
  const body = { op: "send", to: options.to, text, ...(options.from && { from: options.from }), ...(options.id && { id: options.id }), ...(options.delivery && { delivery: options.delivery }) };
  const answer = await request(path, body).catch(error => ({ ok: false, error: error.message }));
  if (!answer.ok) { console.error(answer.error); process.exit(1); }
  console.log(JSON.stringify(answer));
} else {
  console.error(usage); process.exit(2);
}
