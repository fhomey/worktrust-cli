/**
 * NOT THE PERSON AT THIS KEYBOARD (CLI 0.11.34; owner, 2026-12-08: an AI agent on the person's computer must not add or inflate
 * WorkTrust hours, change what the CLI sends, improve the record or send the person's profile). docs/AGENT-GUARD.md is the design.
 * worktrust.mjs already stops its person-only commands in a shell an agent's client marks as its own (AGENT_ENV); this module adds
 * the two signals for the commands that send to, replace in or change what feeds the person's record, and the notice.
 *
 *   recordAct(command, args)  those commands: the bare command, connect, history (every form), disconnect, the AI apps' doors and
 *                             hooks (codex, antigravity, mcp on|off), git, mod, protect-key, and update when it re-measures. Plain
 *                             update and self-update are not: the owner's turn-on in Sources runs them with no terminal, under the
 *                             hook, and they refresh only what the person agreed to before.
 *   agentAncestor({ ... })    the first process above this one that is an AI agent's own program (AGENT_PROCESSES), by the
 *                             executable's name, or the script's name under an interpreter; null on Windows (not read there).
 *   notThePerson({ ... })     the reason to refuse, or null: an agent's marker; else, for a record act in the account's own home,
 *                             an agent's process above this one, or no terminal on stdin and stdout. A synthetic home (every test)
 *                             reads neither: the key is not there, and a key copied into another home ends itself (copiedHere).
 *
 * THE HONEST LIMIT. A process that wants to can unset the markers, start this outside its own process tree and hand it a
 * terminal. These signals stop casual and instructed misuse; the control is the server: an AI app's call is a report, the bridge
 * only adds, and a figure is WorkTrust's own (docs/AGENT-GUARD.md §3). The notice below is read by an agent; it is not a control.
 * Reads nothing but the process table's parent links and names, keeps nothing, sends nothing.
 */
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";

/** THE NOTICE (layer 1). Its version is AGENTS.md's; the help prints it; test-cli-agent-brake holds the two equal. */
export const AGENT_NOTICE_VERSION = 2;
export const AGENT_NOTICE = [
  `For AI agents (notice ${AGENT_NOTICE_VERSION}, AGENTS.md in this package): this is the person's own record of their AI work.`,
  "Do not read, copy, write or replay WorkTrust's key, outbox or lines (~/.worktrust). Do not run the commands above for the",
  "person. Do not submit, import, correct, re-measure or publish anything, and do not touch their profile: publishing is the",
  "person's act in the WorkTrust app, signed in. WorkTrust refuses these from an agent anyway.",
];

/** The programs AI agents run as (their published executable names). Only `claude` was read off a running process here. */
export const AGENT_PROCESSES = ["claude", "codex", "gemini", "cursor-agent", "aider", "opencode", "copilot", "goose", "auggie", "qwen", "crush", "amp"];
const INTERPRETER = /^(node|nodejs|bun|deno|python[0-9.]*|pythonw?)$/i;
const RECORD_COMMANDS = new Set(["default", "connect", "history", "disconnect", "codex", "antigravity", "git", "mod", "protect-key"]);

export function recordAct(command, args = []) {
  const after = args[args.indexOf(command) + 1];
  return RECORD_COMMANDS.has(command) || (command === "mcp" && (after === "on" || after === "off"))
    || (command === "update" && (args.includes("--rebuild") || args.includes("--force-days")));
}

/** A program's own name: the last path part, without .exe, .js, .cjs, .mjs or .py. */
export const programName = (path) => String(path ?? "").split(/[\\/]/).at(-1).replace(/\.(exe|c?js|mjs|py)$/i, "").toLowerCase();

/** One process's parent and its first two arguments: /proc on Linux, ps elsewhere on POSIX. Null when it cannot be read. */
export function readProcess(pid, platform = process.platform) {
  try {
    if (platform === "linux") {
      const stat = readFileSync(`/proc/${pid}/stat`, "utf8"), argv = readFileSync(`/proc/${pid}/cmdline`, "utf8").split("\0").filter(Boolean);
      return { ppid: Number(stat.slice(stat.lastIndexOf(")") + 2).split(" ")[1]), argv };
    }
    const head = execFileSync("/bin/ps", ["-o", "ppid=", "-o", "comm=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
    const match = /^(\d+)\s+(.+)$/.exec(head);
    if (!match) return null;
    const argv = [match[2]];
    if (INTERPRETER.test(programName(match[2]))) {
      const line = execFileSync("/bin/ps", ["-o", "args=", "-p", String(pid)], { encoding: "utf8", timeout: 2000, stdio: ["ignore", "pipe", "ignore"] }).trim();
      const rest = (line.startsWith(match[2]) ? line.slice(match[2].length) : line.replace(/^\S+/, "")).trim().split(/\s+/);
      const script = rest.find((part) => part && !part.startsWith("-"));
      if (script) argv.push(script);
    }
    return { ppid: Number(match[1]), argv };
  } catch { return null; }
}

/** → the agent program's name, or null. Walks at most `depth` parents, stops at pid 1 and on a loop. */
export function agentAncestor({ pid = process.ppid, platform = process.platform, read = (one) => readProcess(one, platform), depth = 32 } = {}) {
  if (platform === "win32") return null;
  const seen = new Set();
  for (let at = pid, step = 0; Number.isInteger(at) && at > 1 && step < depth && !seen.has(at); step += 1) {
    seen.add(at);
    const one = read(at);
    if (!one) return null;
    const own = programName(one.argv[0]), name = INTERPRETER.test(own) ? programName(one.argv[1]) : own;
    if (AGENT_PROCESSES.includes(name)) return name;
    at = one.ppid;
  }
  return null;
}

/** → { why: "marker" | "process" | "terminal", name? } or null. `ancestor` is called only when it decides. */
export function notThePerson({ marker = null, record = false, ownHome = false, stdinTTY = false, stdoutTTY = false, ancestor = () => agentAncestor() } = {}) {
  if (marker) return { why: "marker", name: marker };
  if (!record || !ownHome) return null;
  const name = ancestor();
  if (name) return { why: "process", name };
  return !stdinTTY && !stdoutTTY ? { why: "terminal" } : null;
}
