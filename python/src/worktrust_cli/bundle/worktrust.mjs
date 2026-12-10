#!/usr/bin/env node
/**
 * WorkTrust on a computer, in one command — like `gh auth login` (2026-10-03).
 *   npx worktrust                       in a person's own terminal (0.11.7; 0.11.8: Update first; 0.11.9: not connected yet, a short
 *                                       menu: Connect, Preserve, Help): the menu (cli-menu.mjs), one item of which is
 *                                       what the bare command did until then; without a terminal, exactly that:
 *                                       show the plan, ask, approve this computer in the app, couple (0.10.7: a person's
 *                                       command always runs the newest version, whatever npx had cached);
 *                                       on a computer already coupled: what is coupled here
 *   npx worktrust --dry-run             show the plan only; nothing is written, nothing is sent
 *   npx worktrust --yes                 no question (for scripts); the computer is still approved in the app
 *   npx worktrust --device              a computer without a browser (SSH): type a code on another device
 *   npx worktrust connect                      couple again, also on a computer already coupled
 *   npx worktrust update                       this computer onto the newest CLI, same key, no new pairing (0.10.30: what
 *                                              was agreed before is refreshed unasked; --rebuild agrees to the re-measure;
 *                                              0.11.9: already on this version with nothing waiting, it says so and
 *                                              changes nothing; --force sets everything up again all the same)
 *   npx worktrust history                      send this computer's earlier sessions as history (asks first)
 *   npx worktrust history --rebuild            the same as history (0.10.5: history always re-measures); WorkTrust replaces this computer's
 *                                              earlier lines day by day, never counting a day twice (shows the plan, asks first)
 *   npx worktrust history --from-archive [dir]   send what your local archive holds of sessions your AI apps have
 *                                              already deleted, marked as from your archive (shows the plan, asks first):
 *                                              a day this computer's device key signed as measured, every other day
 *                                              (unsigned, the local archive key's, another computer's) as reconstructed
 *   npx worktrust history --from-folder <dir>  your own copy of an AI app's session folder (a backed-up ~/.claude/projects,
 *                                              ~/.codex/sessions): the days this computer's own sessions lack, reconstructed,
 *                                              never verified hours (shows the plan, asks first; 0.10.10)
 *   npx worktrust history --export <path>      a ChatGPT or Claude data export (the zip, its folder, conversations.json, a conversations part or the manifest)
 *                                              as history: hours RECONSTRUCTED from its clocks, shown with their origin,
 *                                              never verified hours (shows the plan, asks first; 0.10.10). The bare
 *                                              command on a coupled computer offers an export lying in ~/Downloads once.
 *   npx worktrust disconnect                   show what comes out, ask, take it out again
 *   npx worktrust status                       what is coupled here
 *   npx worktrust remote app|web|pair|status|pause|resume|disable|phones|projects|roots|modes|run   steer this computer's agents
 *                                       from your phone (remote-cli.mjs; opt-in, its own key, never the measurement key)
 *   npx worktrust@latest preserve              how long each AI app here keeps its sessions (--apply keeps them,
 *                                       --archive [dir] a local metadata-only record, --verify [dir] checks it,
 *                                       --summary [dir] counts hours, tokens and parallel sessions from it);
 *                                       local only: no account, no key, no network (preserve.mjs)
 * WHAT RUNS. From the npm package, everything that runs is in the package: this file,
 * `setup-mcp.mjs` (gives every AI app here the WorkTrust door), `log-session.mjs` (the session hook)
 * and `count-behaviour.mjs` (the local counter, pinned: never replaced from the network), with
 * `transcript-readers.mjs` (how Codex and Antigravity logs are read, imported by the last two). Individual support scripts are never downloaded or executed outside the complete release.
 * HOW THE ACCOUNT IS DECIDED. By default this terminal listens on 127.0.0.1 for one answer and holds
 * a PKCE secret. Your browser opens WorkTrust, you approve this computer there (signed in, second
 * factor), and the browser is sent back to 127.0.0.1 with a one-time code that only this terminal,
 * with its secret, can exchange for the key. Nothing is typed, and a link forwarded to someone else
 * approves nothing they can collect. Without a browser (`--device`, or over SSH) the terminal shows
 * a code that you type yourself at app.worktrust.io/connect/computer.
 * WHERE THE KEY LIVES. A private local file until the person runs protect-key; then an encrypted
 * envelope in that file, with its wrapping key in the OS vault. AI apps run the bridge and never
 * receive these credentials in their settings. Protected mode refuses --direct.
 * SIGNATURES PROVE POSSESSION. connect makes an Ed25519 pair and registers the public half.
 * Requests carry fresh signatures and single-use nonces. Software authorized as the same OS user
 * may still use the private key; neither file encryption nor signatures prove truthful activity.
 *
 * THE KEY RENEWS ITSELF EVERY WEEK. The bridge or the hook makes a new secret on this computer, sends
 * only its hash, signed with the current key, and stores the new one; a copy of last week's key stops
 * working. If the answer is lost on the way, the next run finds out which of the two still works.
 *
 * WHAT IS SENT. To pair: this computer's system (macOS, Windows, Linux) and host name. After: what
 * the scripts send, which is metadata only — no prompt, no answer, no code, no file path. The key
 * reaches the scripts in their environment, never on a command line, and is written only into the
 * AI apps' own settings, where an MCP key always lives.
 *
 * No dependencies: Node 18 or later.
 */
import { execFileSync, spawn, spawnSync } from "node:child_process";
import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes, sign } from "node:crypto";
import { createServer } from "node:http";
import { chmodSync, closeSync, copyFileSync, existsSync, lstatSync, mkdirSync, openSync, readFileSync, readdirSync, renameSync, rmSync, statSync, writeFileSync, writeSync } from "node:fs";
import { homedir, hostname, platform, userInfo } from "node:os";
import { dirname, join, basename } from "node:path";
import { createInterface } from "node:readline/promises";
import { createInterface as lines } from "node:readline";
import { fileURLToPath, pathToFileURL } from "node:url";

const { moduleArgs, moduleExecutable, readPrivateFile, writePrivateFile } = await import("./package-integrity.mjs").catch(() => ({}));
/** Who is at this keyboard, and the notice for AI agents (0.11.34, agent-guard.mjs; docs/AGENT-GUARD.md). Reads nothing when loaded. */
const agentGuard = await import("./agent-guard.mjs").catch(() => null);
/** A computer reconnects itself (0.11.35, cli-reconnect.mjs): the old key's proof, a lost answer asked again, the devices at the limit. */
const reconnect = await import("./cli-reconnect.mjs").catch(() => null);

const args = process.argv.slice(2);
const VALUED = ["--name", "--origin", "--url", "--export", "--from-folder", "--gateway"];
const command = args.includes("--help") ? "help" : args.includes("--version") ? "version" : args.find((arg, at) => !arg.startsWith("--") && !(at > 0 && VALUED.includes(args[at - 1]))) ?? "default";
const flag = (name) => { const at = args.indexOf(`--${name}`); return at >= 0 ? args[at + 1] : undefined; };
const has = (name) => args.includes(`--${name}`);
/** This CLI's version, said to the door so the app can tell which computer runs an old one (check-cli-package holds it equal to package.json). */
const CLI_VERSION = "0.11.35";
/**
 * HOW THIS CLI MEASURES, AS A NUMBER OF ITS OWN (0.10.31; owner, 2026-10-28: 0.10.30 offered a re-measure it had no reason
 * to offer). Raised ONLY when what is measured changes: the timeline, the seconds, the tokens, the steering, the session
 * kinds, the readers. A release that changes consent, coupling or words keeps it. `update` offers the re-measure only when
 * the earlier install measured by other rules, and names what changed from MEASURE_CHANGES; installed-release.json and
 * history.json record it. 1 is the rules of 0.10.29, which 0.10.30 and 0.10.31 kept; 2 (0.10.32) adds the subagent runs, each
 * agent call's outcome and who wrote each turn of a run no person started.
 * 0.10.33 KEEPS 2 (release 9, 2026-10-29): one line per autonomous process per day changes how finished headless and
 * scheduled runs are PACKED into lines, not what is measured: the timeline, the seconds (the minute compaction keeps every
 * counted second), the tokens, the steering, the session kinds and the readers are the same. On production (read-only) the
 * existing data a re-measure would repack is 4 headless lines of one person on 2 days, none scheduled, none with a person's
 * second and none under the 60 s floor, so a re-measure would move no figure the passport shows; raising would offer every
 * person a re-measure for nothing. New runs arrive folded from 0.10.33 on.
 * 0.10.35 RAISES IT TO 3 (owner, 2026-10-30): a new READER, Gemini CLI's own session files, so a computer with Gemini CLI has
 * days no earlier rules measured; and every line now names its AI app at the door (source_app, 20261031100000), which lines
 * measured before carry only when re-measured. Raising is what earlier readers would have done had the number existed (it
 * came with 0.10.31): `update` offers the re-measure once, its day digests change with the rules, so the re-measure sends
 * every day again; WorkTrust replaces only the lines of the two buckets (other apps, app not recorded) that name no app
 * (20261031100200) and carries every other line as it is: no figure moves, the Other apps hours move to their app's row.
 * 4 RAISES IT AGAIN (owner, 2026-11-09): two new READERS, the Ollama app's and Open WebUI's chats (session-local-models.mjs),
 * so a computer with either has days no earlier rules measured; `update` offers the re-measure once and it sends them. Its
 * first CLI version is the release's (core MEASURE_RULES_SINCE and 20261110110200 name 0.11.4; the release keeps the three equal).
 */
const MEASURE_RULES = 4;
/** What each measure-rules version changed, in the words the re-measure offer says (one entry per raise, never rewritten). */
const MEASURE_CHANGES = {
  1: ["each answer's tokens counted once", "nothing lost at midnight", "when each stretch began", "how you steered the agent", "what the seconds were", "more AI apps", "how each session was started"],
  2: ["which subagents were active at once, and how their failed steps were recovered", "whether each agent call completed", "who wrote each turn of a run no person started"],
  3: ["Gemini CLI's sessions", "which AI app each earlier line came from (Copilot in VS Code, Gemini CLI and the other apps get their own rows)"],
  4: ["the Ollama app's and Open WebUI's chats"],
};
const ORIGIN = (flag("origin") ?? process.env.WORKTRUST_ORIGIN ?? "https://app.worktrust.io").replace(/\/$/, "");
const MCP = flag("url") ?? process.env.WORKTRUST_MCP_URL ?? `${ORIGIN}/api/mcp`;
const HOME_DIR = join(homedir(), ".worktrust");
const HERE = dirname(fileURLToPath(import.meta.url));
const SCRIPTS = ["credential-store.mjs", "remote-protocol.mjs", "remote-store.mjs", "remote-policy.mjs", "remote-journal.mjs", "remote-steered.mjs", "remote-inventory.mjs", "remote-claude-events.mjs", "remote-claude-progress.mjs", "remote-attachments.mjs", "remote-preview.mjs", "remote-coalesce.mjs", "remote-steering.mjs", "remote-codex-events.mjs", "remote-adapter-codex.mjs", "remote-opencode-events.mjs", "remote-adapter-opencode.mjs", "remote-opencode-session.mjs", "remote-adapter-terminal.mjs", "remote-terminal-sessions.mjs", "remote-terminal-cli.mjs", "remote-screen-states.mjs", "remote-screen-approvals.mjs", "remote-screen-push.mjs", "remote-cdp.mjs", "remote-live-preview.mjs", "remote-projects.mjs", "remote-pipeline-config.mjs", "remote-pipeline-parsers.mjs", "remote-pipeline.mjs", "remote-releases.mjs", "remote-release-plans.mjs", "remote-adapter-claude-code.mjs", "remote-approval-bridge.mjs", "remote-approvals.mjs", "remote-sessions.mjs", "remote-session-list.mjs", "remote-desk-sessions.mjs", "remote-desk-activity.mjs", "remote-notices.mjs", "remote-pace.mjs", "remote-history.mjs", "remote-history-file.mjs", "remote-history-claude.mjs", "remote-history-journal.mjs", "remote-catch-up.mjs", "remote-turns.mjs", "remote-changes.mjs", "remote-endorse.mjs", "remote-daemon.mjs", "remote-transport.mjs", "remote-run.mjs", "remote-service.mjs", "remote-service-home.mjs", "remote-service-restart.mjs", "remote-awake.mjs", "remote-wake.mjs", "remote-wake-doors.mjs", "remote-launchers.mjs", "remote-pairing.mjs", "remote-qr.mjs", "remote-cli.mjs", "remote-agent-switch.mjs", "remote-settings.mjs", "folder-picker.mjs", "cli-menu.mjs", "cli-menu-remote.mjs", "cli-colour.mjs", "cli-stop.mjs", "cli-look.mjs", "node-guide.mjs", "remote-countdown.mjs", "remote-connections.mjs", "remote-device-history.mjs", "remote-admin.mjs", "remote-health.mjs", "remote-read-along.mjs", "remote-history-follow.mjs", "remote-history-mask.mjs", "remote-peers.mjs", "remote-steer-mod.mjs", "remote-desk-steer.mjs", "remote-voice.mjs", "remote-voice-speech.mjs", "remote-keyboard.mjs", "remote-default-root.mjs", "remote-projects-cli.mjs", "cli-menu-switches.mjs", "cli-menu-search.mjs", "remote-mail-files.mjs", "remote-mail-text.mjs", "remote-mail-index.mjs", "remote-mail-draft.mjs", "remote-mail-outbox.mjs", "remote-mail-vault.mjs", "remote-mail-graph.mjs", "remote-mail-sync.mjs", "remote-mail-templates.mjs", "remote-mail-compose.mjs", "remote-mail.mjs", "remote-mail-cli.mjs", "remote-mail-mime.mjs", "remote-mail-imap.mjs", "remote-mail-smtp.mjs", "remote-mail-imapbox.mjs", "remote-mail-attach.mjs", "remote-mail-signatures.mjs", "remote-mail-compose-door.mjs", "remote-mail-phone.mjs", "remote-setup.mjs", "remote-mail-stream.mjs", "remote-mail-instructions.mjs", "remote-instructions-door.mjs", "remote-mail-clean.mjs", "remote-mail-move.mjs", "remote-web.mjs", "remote-headless.mjs", "remote-phone-app.mjs", "remote-status.mjs", "remote-always.mjs", "remote-link.mjs", "credential-vault.mjs", "credential-vault-scripts.mjs", "credential-decoy.mjs", "agent-guard.mjs", "cli-reconnect.mjs", "history-outbox.mjs", "setup-mcp.mjs", "log-session.mjs", "count-behaviour.mjs", "transcript-readers.mjs", "session-readers.mjs", "session-databases.mjs", "session-local-models.mjs", "config-edits.mjs", "stretch-evidence.mjs", "chat-exports.mjs", "export-facts.mjs", "stack-rules.mjs", "runtime-install.mjs", "orchestration-contract.mjs", "orchestration-evidence.mjs", "orchestration-report.mjs", "claude-mod.mjs", "package-integrity.mjs", "worktrust-launch.mjs", "project-modes.mjs", "commit-rules.mjs", "git-commits.mjs", "self-update.mjs", "history-progress.mjs"];
/** The modules the scripts import by name from beside them; a download keeps that name. */
const IMPORTED = new Set(["project-modes.mjs", "transcript-readers.mjs", "session-readers.mjs", "session-databases.mjs", "session-local-models.mjs", "config-edits.mjs", "stretch-evidence.mjs", "chat-exports.mjs", "export-facts.mjs", "stack-rules.mjs", "runtime-install.mjs", "orchestration-contract.mjs", "orchestration-evidence.mjs", "orchestration-report.mjs", "commit-rules.mjs", "git-commits.mjs"]);
const downloaded = (name) => (IMPORTED.has(name) ? name : `${name}.download.mjs`);
const BUNDLED = SCRIPTS.every((name) => existsSync(join(HERE, name)));
const PLACEHOLDER = `wt_${"0".repeat(43)}`;
// COLOUR WITH MEANING (0.11.8, cli-colour.mjs): a status line is painted by the symbol or word it already carries (✓ green,
// ! yellow, an error red), on a person's terminal only. A hook, the MCP bridge and self-update are read by programs: never
// painted, whatever the environment says. Colours off (a pipe, NO_COLOR, --no-color, CI), every byte is as before 0.11.8.
const MACHINE = command === "hook" || command === "self-update" || (command === "mcp" && !["on", "off", "status"].includes(args[args.indexOf("mcp") + 1]));
const { coloursFor, busyWith = (words, work) => work(), standingText = (standing) => String(standing ?? "not connected") } = await import("./cli-colour.mjs").catch(() => ({}));
// STOP WITH ESC (0.11.12, cli-stop.mjs): a command the menu started reads Esc while it is busy, and a stop never lands inside
// a write step (critical). Direct use is untouched: every one of these is a plain pass-through there.
const { critical = (work) => work(), watched = (work) => work(), track = (child) => child, superviseChild = null, menuKeys = () => () => {}, readsOnly = () => false, menuChildPlace = (args, place) => place, STOPPED = -130 } = await import("./cli-stop.mjs").catch(() => ({}));
/** A spinner whose phase reads Esc in a menu child (raw mode: a typed key is not echoed into the spinner's line). */
const busy = (words, work) => watched(() => busyWith(words, work));
const PAINT = coloursFor?.(process.stdout, { machine: MACHINE }) ?? { status: (line) => line }, PAINT_ERR = coloursFor?.(process.stderr, { machine: MACHINE }) ?? { status: (line) => line };
const say = (line = "") => process.stdout.write(`${PAINT.status(line)}\n`);
// A reader that closed the pipe (`worktrust status | head`) wants no more: stop quietly, never an EPIPE stack (0.6.16, audit L4).
process.stdout.on("error", (error) => { if (error?.code === "EPIPE") process.exit(0); throw error; });
class CliFailure extends Error {}
const fail = (line) => { process.stderr.write(`${PAINT_ERR.status(`worktrust: ${line}`)}\n`); throw new CliFailure(); };
const NODE_FLAGS = process.versions.node === "26.5.0" ? ["--no-concurrent-sparkplug"] : [];
const OS = { darwin: "macos", win32: "windows", linux: "linux" }[platform()] ?? "other";
/** The shells AI agents run commands in (AGENTS.md): a person-only command stops there (main). 0.11.34 (docs/AGENT-GUARD.md §2): AI_AGENT
 * (Claude Code sets it beside CLAUDECODE; GitHub Copilot CLI too), CODEX_THREAD_ID (Codex outside its sandbox), OPENCODE_CLIENT and AUGMENT_AGENT. */
const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "AI_AGENT", "CODEX_SANDBOX", "CODEX_CI", "CODEX_THREAD_ID", "GEMINI_CLI", "CURSOR_AGENT", "OPENCODE", "OPENCODE_CLIENT", "AUGMENT_AGENT", "CLINE_ACTIVE", "AIDER_CHAT", "ANTIGRAVITY_AGENT", "WINDSURF_AGENT"];
const OS_NAME = { macos: "macOS", windows: "Windows", linux: "Linux", other: "this system" }[OS];

/**
 * WHICH COMPUTER, WHICH PROFILE (0.6.10, owner 2026-10-05: one computer coupled twice sent its history twice). The
 * machine's own id (macOS hardware UUID, Windows MachineGuid, Linux machine-id) and, for the profile, that id with this
 * user's home folder: two people or two environments on one computer stay two. Only one-way hashes leave the computer,
 * and WorkTrust keeps them only mixed with the account, so the same machine under two accounts matches nothing.
 * A machine whose id cannot be read sends nothing, and is a computer as before.
 */
function machineId() {
  try {
    if (OS === "macos") return execFileSync("ioreg", ["-rd1", "-c", "IOPlatformExpertDevice"], { encoding: "utf8", timeout: 3000 }).match(/"IOPlatformUUID" = "([0-9A-Fa-f-]{36})"/)?.[1] ?? null;
    if (OS === "windows") return execFileSync("reg", ["query", "HKLM\\SOFTWARE\\Microsoft\\Cryptography", "/v", "MachineGuid"], { encoding: "utf8", timeout: 3000 }).match(/MachineGuid\s+REG_SZ\s+([0-9A-Fa-f-]{36})/)?.[1] ?? null;
    if (OS === "linux") for (const file of ["/etc/machine-id", "/var/lib/dbus/machine-id"]) if (existsSync(file)) { const id = readFileSync(file, "utf8").trim(); if (/^[0-9a-f]{32}$/.test(id)) return id; }
  } catch { /* unreadable: no identity */ }
  return null;
}
function computerIds() {
  const machine = machineId();
  if (!machine) return {};
  const hash = (text) => createHash("sha256").update(text).digest("base64url");
  return { device_id: hash(`worktrust-machine|${machine.toLowerCase()}`), profile_id: hash(`worktrust-profile|${machine.toLowerCase()}|${homedir()}`) };
}

async function post(path, body, signer = null) {
  const text = JSON.stringify(body);
  const response = await fetch(`${ORIGIN}${path}`, { method: "POST", headers: { "content-type": "application/json", ...(signer ? proof(signer.device, `${ORIGIN}${path}`, text, signer.devicePq) : {}) }, body: text });
  return { status: response.status, json: await response.json().catch(() => ({})) };
}
/**
 * STEP THREE (0.11.35, cli-reconnect.mjs): the exchange names the key this computer holds and is signed with its device key,
 * so WorkTrust replaces it instead of needing a free slot; a lost answer is asked again for the same key; at the limit the
 * account's devices are listed and, in a person's terminal, one may be disconnected after a typed y.
 */
const LIMIT_WORDS = "The devices your plan allows are already connected. In WorkTrust Sources, disconnect a device (or upgrade to Premium for more), then connect again. To replace one from here, connect again and allow it when you approve. Every connected device keeps working and earlier measurements are kept.";
async function collect(payload, previous, attempts = 3) {
  const signer = previous?.device ? previous : null;
  const send = (body) => post("/api/cli/token", body, signer);
  if (!reconnect) return send(payload).catch(() => null);
  const interactive = Boolean(process.stdin.isTTY && process.stdout.isTTY) && !has("yes");
  const question = async (text) => { const prompt = createInterface({ input: process.stdin, output: process.stdout }); try { return await prompt.question(text); } finally { prompt.close(); } };
  return reconnect.collectKey({ send, payload: { ...payload, ...reconnect.replacesOf(signer) }, interactive, say, question, attempts });
}

/** Every helper belongs to this complete release. No loose-file download fallback. */
async function scripts() {
  if (BUNDLED) return Object.fromEntries(SCRIPTS.map((name) => [name, join(HERE, name)]));
  fail("Use the complete official npm/Python package or preservation kit. Individual scripts are not downloaded or executed without release verification.");
}

/** Stable across bearer renewal, distinct across account/device replacement. Never sent to the server. */
function historyQueueScope(token) {
  const key = keyStore.load();
  if (!key || key.token !== token || !key.accountRef || !key.device) return "";
  try { return createHash("sha256").update(`${key.accountRef}\0${createPublicKey(key.device).export({ format: "jwk" }).x}`).digest("hex"); }
  catch { return ""; }
}

/** Run a script; its output is shown, or collected for the plan. The key travels in the environment only. `watch` (2026-11-05):
 * `line` hears each line of the collected stdout as it comes (a line it answers true for is its own, a progress event, and is
 * not kept); a Ctrl+C or SIGTERM is passed to the script, which stops safely (the script runs in a process group of its own, so
 * a terminal's Ctrl+C reaches it once, through here), and the answer says `stopped`; a second one calls `now` at once. */
function run(path, scriptArgs, token, collect = false, extraEnv = {}, watch = null) {
  return new Promise((resolve) => {
    const child = spawn(moduleExecutable(HERE), [...moduleArgs(HERE, basename(path), scriptArgs)], { stdio: collect ? ["ignore", "pipe", "pipe"] : "inherit", detached: Boolean(watch) && OS !== "windows", env: { ...process.env, WORKTRUST_MCP_URL: MCP, WORKTRUST_MCP_TOKEN: token, WORKTRUST_NODE: NODE, WORKTRUST_NODE_ARGS: JSON.stringify(NODE_ARGS), WORKTRUST_CLI_VERSION: CLI_VERSION, WORKTRUST_MEASURE_RULES: String(MEASURE_RULES), WORKTRUST_HISTORY_SCOPE: historyQueueScope(token), ...extraEnv } });
    track(child);
    let out = "", pending = "", stops = 0, said = ""; // watched, stderr is kept apart and put first: the last line stays the script's own answer on stdout
    const heard = (text) => { if (!watch.line(text)) out += `${text}\n`; };
    const stop = (signal) => { stops += 1; try { child.kill(signal); } catch { /* already gone */ } if (stops > 1) watch.now?.(); };
    if (watch) { process.on("SIGINT", stop); process.on("SIGTERM", stop); }
    child.stdout?.on("data", (chunk) => {
      if (!watch) { out += chunk; return; }
      pending += chunk; const rows = pending.split("\n"); pending = rows.pop(); for (const row of rows) heard(row);
    });
    child.stderr?.on("data", (chunk) => { if (watch) said += chunk; else out += chunk; });
    // Watched, the answer waits for the streams to close, so the last event is heard before the command speaks.
    child.on(watch ? "close" : "exit", (code) => { if (watch) { process.off("SIGINT", stop); process.off("SIGTERM", stop); if (stops > 0) { const late = () => process.exit(130); /* stopped: a later Ctrl+C exits 130, never by the signal (2026-11-06) */ process.on("SIGINT", late); process.on("SIGTERM", late); } if (pending) heard(pending); pending = ""; } resolve({ code: code ?? 1, out: said + out, stopped: stops > 0 }); });
  });
}
/**
 * THE LONG STEPS, AS THEY GO (owner, incident 2026-11-05: an export of 5,003 conversations read and sent for minutes with nothing
 * on the screen). The hook, asked by WORKTRUST_HISTORY_PROGRESS, prints each step's counts as an event (the read of an export's
 * parts or of the sessions here, each batch); history-progress.mjs draws them (one line rewritten in place on a terminal, plain
 * lines when piped) and closes with the totals. Counts only: never a title, a text or a file's name. AND A SAFE STOP: Ctrl+C
 * (or SIGTERM) asks the hook to stop after abandoning the call in flight; the line is restored, where it stopped is said with how
 * to go on, and the command exits 130. A second Ctrl+C exits at once. An older module without the display runs as before.
 */
async function sendShown(paths, scriptArgs, token, extraEnv, words = {}) {
  let shown = null;
  try { shown = (await import(pathToFileURL(paths["history-progress.mjs"]).href)).historyProgress?.({ stream: process.stdout }) ?? null; } catch { shown = null; }
  const leave = () => { shown?.stop(words); process.stdout.write("", () => process.exit(130)); };
  const sent = await watched(() => run(paths["log-session.mjs"], scriptArgs, token, true, { ...extraEnv, ...(shown ? { WORKTRUST_HISTORY_PROGRESS: "1" } : {}) }, { line: (line) => shown?.line(line) ?? false, now: leave }));
  if (sent.stopped) { leave(); return new Promise(() => {}); } // the command ends here, 130
  shown?.end();
  return sent;
}

/** `yes` is the answer Enter gives, and the one `--yes` gives: a question whose default is No stays No under --yes. */
async function ask(question, yes = true) {
  if (has("yes")) return yes;
  if (!process.stdin.isTTY) fail("not a terminal: nothing was changed. Run it in a terminal, or add --yes to agree in advance.");
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question(`  ${question} ${yes ? "[Y/n]" : "[y/N]"} `)).trim().toLowerCase();
  prompt.close();
  return answer === "" ? yes : answer === "y" || answer === "yes";
}

function openBrowser(url) {
  const [cmd, cmdArgs] = OS === "macos" ? ["open", [url]] : OS === "windows" ? ["cmd", ["/c", "start", "", url]] : ["xdg-open", [url]];
  try { spawn(cmd, cmdArgs, { stdio: "ignore", detached: true }).on("error", () => {}).unref(); } catch { /* the code can be typed */ }
}

/** The apps setup-mcp found and the file each would change, from its own dry run. */
const planLines = (out, replacing = false) => out.split("\n").filter((line) => /^\s+[+✓!−-] /.test(line)).map((line) => {
  const text = line.trim()
    // connect takes the old entry out and writes the new key, so "already there" means "replaced".
    .replace(/^✓ (.+?): already names the door \((.+)\)$/, replacing ? "↻ $1: the WorkTrust entry is replaced ($2)" : "✓ $1: already names the door ($2)")
    .replace(/^✓ Claude Code: already coupled$/, replacing ? "↻ Claude Code: the WorkTrust entry is replaced (`claude mcp`)" : "✓ Claude Code: already coupled")
    .replace(/^! Claude Code: run `(claude mcp remove[^`]*)`$/, "− Claude Code: `$1`");
  return `    ${text}`;
});

/** No browser to send back: a session over SSH, a Linux box without a display, or asked for. */
const useDevice = () => has("device") || has("no-browser") || Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY) || (OS === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);

const DONE_PAGE = "<!doctype html><meta charset=utf-8><title>WorkTrust</title><body style=\"font:16px system-ui;margin:4rem auto;max-width:32rem;padding:0 1rem\"><h1 style=\"font-size:1.25rem\">This computer is connected</h1><p>Return to your terminal: it finishes setting up by itself. You can close this tab.</p>";

/**
 * THE DEFAULT: approve in the browser, come back to this computer. The terminal listens on 127.0.0.1
 * (a random free port, this machine only) for exactly one answer that carries the state it chose,
 * and exchanges the one-time code with its PKCE verifier. Ten minutes, then it gives up.
 */
async function pairByBrowser(host, extra, previous = null) {
  const extraBound = Boolean(extra.device_key);
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier).digest("base64url");
  const state = randomBytes(24).toString("base64url");
  let deliver;
  const answer = new Promise((resolve) => { deliver = resolve; });
  // Where the browser goes once this terminal has its code (0.6.11, owner 2026-10-06): WorkTrust's own "connected" page in
  // the house style, not a bare page on 127.0.0.1. Known once the pairing has its code; until then the plain page.
  let doneUrl = null;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "/", "http://127.0.0.1");
    if (url.pathname !== "/callback" || url.searchParams.get("state") !== state || !url.searchParams.get("code")) { response.writeHead(404).end(); return; }
    if (doneUrl) response.writeHead(303, { location: doneUrl, "cache-control": "no-store" }).end();
    else response.writeHead(200, { "content-type": "text/html; charset=utf-8", "cache-control": "no-store" }).end(DONE_PAGE);
    deliver(url.searchParams.get("code"));
  });
  await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
  const port = server.address().port;
  const pairing = await post("/api/cli/pair", { host, os: OS, flow: "loopback", code_challenge: challenge, port, state, ...extra }).catch(() => null);
  if (!pairing) { server.close(); fail(`cannot reach ${ORIGIN}.`); }
  if (pairing.status !== 200) { server.close(); fail(pairing.json.error === "rate_limited" ? "too many attempts from this network; wait a minute." : `pairing refused (${pairing.json.error ?? pairing.status}).`); }
  const { device_code: secret, authorize_url: url, user_code: shown, expires_in: lifetime = 600, features = [] } = pairing.json;
  doneUrl = `${ORIGIN}/connect/computer/done?code=${encodeURIComponent(shown)}`;
  if (!features.includes("loopback")) { server.close(); fail(`${ORIGIN} is older than this command. Use the command WorkTrust shows under Sources → Add a computer.`); }
  say();
  say(`  Your code:  ${shown}  (the WorkTrust page shows the same; approve only if it matches)`);
  say("  Approve this computer in your browser (opening it now).");
  say(`  If it does not open, open this link on THIS computer: ${url}`);
  openBrowser(url);
  const timer = setTimeout(() => deliver(null), lifetime * 1000);
  const code = await answer;
  clearTimeout(timer);
  server.close();
  if (!code) fail("no approval arrived in time. Run `worktrust connect` again.");
  const exchange = await collect({ device_code: secret, code, code_verifier: verifier }, previous);
  if (exchange?.json?.error === "device_limit") fail(LIMIT_WORDS);
  if (!exchange || exchange.status !== 200 || !exchange.json.token) fail(`the approval could not be exchanged (${exchange?.json?.error ?? "no answer"}). Run \`worktrust connect\` again.`);
  say(`  ✓ Approved as "${exchange.json.label}"${exchange.json.account ? ` for the WorkTrust account ${exchange.json.account}` : ""}`);
  if (exchange.json.account) say("    Not your account? Run `npx worktrust disconnect` now and revoke it in WorkTrust.");
  if (extraBound && exchange.json.bound === false) say("  ! WorkTrust did not bind the key to this computer; it works like a key made by hand.");
  return paired(exchange.json);
}

/**
 * What a pairing hands back: the key, its prefix (which names it to /api/cli/release), the account
 * masked (to show), and `account_ref`, an opaque name for the account that is the same on every
 * pairing of it, so a computer coupled again can tell "the same account" from "another one".
 */
const paired = (json) => ({ token: json.token, prefix: typeof json.prefix === "string" ? json.prefix : null, account: json.account ?? null, accountRef: json.account_ref ?? null, boundPq: json.bound_pq === true, previousEnded: json.previous_ended === true });

/** WITHOUT A BROWSER: a code you type yourself on another device. Never a link with the code in it. */
async function pairByCode(host, extra, previous = null) {
  const pairing = await post("/api/cli/pair", { host, os: OS, flow: "device", ...extra }).catch(() => fail(`cannot reach ${ORIGIN}.`));
  if (pairing.status !== 200) fail(pairing.json.error === "rate_limited" ? "too many attempts from this network; wait a minute." : `pairing refused (${pairing.json.error ?? pairing.status}).`);
  const { user_code: code, device_code: secret, verification_uri: page, interval = 3, expires_in: lifetime = 600 } = pairing.json;
  say();
  say(`  On any device, open ${page}`);
  say(`  and type this code:  ${code}`);
  say("  Only you should type it: never approve a code someone else sent you.");
  const until = Date.now() + lifetime * 1000;
  let wait = interval * 1000;
  while (Date.now() < until) {
    await new Promise((resolve) => setTimeout(resolve, wait));
    const answer = await collect({ device_code: secret }, previous, 1);
    if (!answer) continue;
    if (answer.status === 200 && answer.json.token) {
      say(`  ✓ Approved as "${answer.json.label}"${answer.json.account ? ` for the WorkTrust account ${answer.json.account}` : ""}`);
      if (answer.json.account) say("    Not your account? Run `npx worktrust disconnect` now and revoke it in WorkTrust.");
      return paired(answer.json);
    }
    if (answer.json.error === "device_limit") fail(LIMIT_WORDS);
    if (answer.json.error === "slow_down") wait += 2000;
    else if (answer.json.error === "expired_token") fail("the code expired. Run `worktrust connect` again.");
    else if (answer.json.error === "invalid_grant") fail("this pairing was already used. Run `worktrust connect` again.");
  }
  fail("the code expired. Run `worktrust connect` again.");
}

/**
 * The node the AI apps will start the bridge with: the one on PATH (a link such as /opt/homebrew/bin/node
 * that survives an upgrade), not this process's resolved path, which names one version and breaks
 * with the next `brew upgrade node`.
 */
let NODE = process.env.WORKTRUST_BUNDLED_RUNTIME_DIR ? process.execPath : (process.env.PATH ?? "").split(OS === "windows" ? ";" : ":").map((dir) => join(dir, OS === "windows" ? "node.exe" : "node")).find((path) => existsSync(path)) ?? process.execPath;
const KEY_FILE = join(HOME_DIR, "key.json");
const STABLE_FILE = join(HOME_DIR, "worktrust.mjs");
let STABLE = join(HERE, "worktrust-launch.mjs"), runtimePrepared = false, NODE_ARGS = [];
const RENEW_EVERY_MS = 7 * 24 * 3600_000;
const KEY_PLACE = "~/.worktrust/key.json (storage protection is shown by worktrust status)";
const ensureHome = () => { mkdirSync(HOME_DIR, { recursive: true, mode: 0o700 }); try { chmodSync(HOME_DIR, 0o700); } catch { /* Windows */ } };

/** A tool-runner cache is disposable. Install the whole verified runtime/engine before changing wiring. */
async function prepareBundledRuntime() {
  if (runtimePrepared) return;
  const installedLauncher = join(dirname(HERE), "worktrust-launch.py");
  if (moduleExecutable(HERE) !== process.execPath) {
    NODE = process.env.WORKTRUST_BUNDLED_PYTHON; NODE_ARGS = ["-I"]; STABLE = installedLauncher; runtimePrepared = true; return;
  }
  if (!process.env.WORKTRUST_BUNDLED_RUNTIME_DIR) {
    if (existsSync(join(HERE, "package-release.json"))) {
      if (existsSync(HOME_DIR) && (!lstatSync(HOME_DIR).isDirectory() || lstatSync(HOME_DIR).isSymbolicLink())) fail("the WorkTrust directory must be a directory, not a symlink.");
      ensureHome(); const { installSignedPackage } = await import("./package-integrity.mjs"); STABLE = installSignedPackage(HERE, HOME_DIR); runtimePrepared = true;
    }
    return;
  }
  const { installRuntime } = await import("./runtime-install.mjs");
  if (existsSync(HOME_DIR) && (!lstatSync(HOME_DIR).isDirectory() || lstatSync(HOME_DIR).isSymbolicLink())) fail("the WorkTrust directory must be a directory, not a symlink.");
  ensureHome();
  const installed = installRuntime(process.env.WORKTRUST_BUNDLED_RUNTIME_DIR, HERE, HOME_DIR, ["worktrust.mjs", ...SCRIPTS, "preserve.mjs", "preserve-lines.mjs", "preserve-summary.mjs"]);
  NODE = installed.executable; NODE_ARGS = installed.args; STABLE = installed.bridge; runtimePrepared = true;
}
function saveStableEntry() {
  const target = join(HOME_DIR, "installed-release.json"), temporary = `${target}.${randomBytes(8).toString("hex")}.tmp`;
  try { writeFileSync(temporary, JSON.stringify({ version: CLI_VERSION, measureRules: MEASURE_RULES }), { flag: "wx", mode: 0o600 }); renameSync(temporary, target); }
  finally { try { rmSync(temporary); } catch { /* already renamed */ } }
}

/** Existing file credentials remain readable until the person explicitly protects them.
 * The OS wrapping key is never written into an AI app or the encrypted credential file.
 */
const { createCredentialStore, protectByDefault = () => "kept" } = await import("./credential-store.mjs").catch(() => ({}));
// A PROJECT'S MODE (2026-11-09, docs/CONFIDENTIAL-WORK.md): `worktrust project` writes it, the bridge honours it for an AI app's own calls.
const { sealToolCall, projectCommand } = await import("./project-modes.mjs").catch(() => ({}));
const keyStore = createCredentialStore?.(KEY_FILE);
// DECOY CREDENTIALS (B18, owner 2026-11-15; credential-decoy.mjs, SECURITY.md §Decoy credentials): planted on connect, once on update.
const { plantDecoys } = await import("./credential-decoy.mjs").catch(() => ({}));
/**
 * THE KEY INTO THE OS VAULT BY ITSELF (0.11.12, owner 2026-11-15): after a new coupling, and once at an update, the same
 * protect() as `protect-key` (credential-store.mjs protectByDefault, which says why no prompt can follow). Never fails the
 * command: where the vault is not there, refuses, or may be locked when the hook runs (SSH, Linux without a desktop), the
 * private file stays and one line says so, with the command to try again.
 */
const VAULT_NAME = { macos: "macOS Keychain", windows: "Windows Credential Manager", linux: "Secret Service" }[OS] ?? "OS vault";
function keyIntoVault() {
  const remote = Boolean(process.env.SSH_CONNECTION || process.env.SSH_TTY) || (OS === "linux" && !process.env.DISPLAY && !process.env.WAYLAND_DISPLAY);
  const done = protectByDefault(keyStore, { remote, elsewhere: homedir() !== userInfo().homedir }); // another HOME: the vault is still the account's
  if (done === "protected") say(`  ✓ Key protected by the ${VAULT_NAME}; the file holds it encrypted`);
  else if (done === "already") say(`  ✓ Key protected by the ${VAULT_NAME}, as before`);
  else if (done === "elsewhere") say("  ! The key stays in its private file: this HOME is not this account's own, and the OS vault is the account's. Retry from your own home: npx -y worktrust protect-key");
  else if (done === "remote") say("  ! The key stays in its private file: over SSH the OS vault can be locked when your AI apps start. In this computer's own session: npx -y worktrust protect-key");
  else say(`  ! The key stays in its private file (~/.worktrust/key.json): the ${VAULT_NAME} was not available. Retry: npx -y worktrust protect-key`);
  return done;
}
async function protectKey() {
  say("  Protect the WorkTrust token and signing key with this OS account's credential vault.");
  say("  Quit AI apps first; restart them after this finishes. Older bridges cannot read protected credentials.");
  say("  This protects stored secrets. It does not prove that local activity is genuine.");
  if (has("dry-run")) { say("  Dry run: no vault or credential was changed."); return; }
  if (keyStore.load() && stableVersion() !== CLI_VERSION) fail("Run worktrust update from this release first, then quit your AI apps and run worktrust protect-key.");
  if (!(await ask("Protect the local credentials?"))) return;
  try { keyStore.protect(); }
  catch { fail("OS credential storage was unavailable or the credential file could not be safely replaced. Existing credentials were preserved. Unlock your OS vault, check worktrust status, and retry. No keychain reset is needed."); }
  say("  Credentials are protected by the OS vault. Restart your AI apps. No account data or Passport was changed.");
}

/**
 * WHICH ACCOUNT THIS COMPUTER LAST FED, after `disconnect` (owner, 2026-10-04). The key file goes; this
 * small note stays (the masked address and the opaque account name, nothing secret), so that a later
 * `connect` by ANOTHER account is recognised as a change of hands and offers none of the first
 * person's earlier work. A successful `connect` deletes it.
 */
const PREVIOUS_FILE = join(HOME_DIR, "previous.json");
const previousNote = {
  save(entry) { if (!entry?.accountRef && !entry?.account) return; ensureHome(); writeFileSync(PREVIOUS_FILE, JSON.stringify({ account: entry.account ?? null, accountRef: entry.accountRef ?? null, until: new Date().toISOString() }), { mode: 0o600 }); },
  load() { try { return JSON.parse(readFileSync(PREVIOUS_FILE, "utf8")); } catch { return null; } },
  erase() { try { rmSync(PREVIOUS_FILE); } catch { /* gone */ } },
};

/**
 * WHAT THE PERSON ALREADY AGREED TO (0.10.30, owner 2026-10-28: "an update should need fewer y + Enter"). One small file,
 * ~/.worktrust/consent.json (0600): per coupling the person said yes to, its name only (`door:<app>`, `session-hook`,
 * `codex-notify`, `antigravity-stop`), the day, the CLI version and how (`typed`, `flag`: --yes / --codex / --antigravity
 * said in advance, `found`: a WorkTrust entry already here when this file was first made, which only a yes ever wrote).
 * Never a key, a path or a config's content. `update` refreshes an agreed entry whose only change is the launcher's path
 * without asking; a NEW app or hook still asks, and under --yes is skipped. A No drops the entry; disconnect deletes the
 * file; a coupling to another account starts it empty. An unreadable file counts as no agreement at all.
 */
const CONSENT_FILE = join(HOME_DIR, "consent.json");
const CONSENT_NAME = /^(?:door:[^\n,]{1,80}|session-hook|codex-notify|antigravity-stop|git-commits)$/;
const CONSENT_HOW = new Set(["typed", "flag", "found"]);
let consentLoaded = null;
async function consent() {
  if (consentLoaded) return consentLoaded;
  let file = null;
  try { const text = readPrivateFile(CONSENT_FILE); file = text === null ? null : JSON.parse(text); } catch { file = {}; }
  const entries = {};
  for (const [name, entry] of Object.entries(file?.entries ?? {})) if (CONSENT_NAME.test(name) && /^\d{4}-\d{2}-\d{2}$/.test(entry?.at ?? "") && CONSENT_HOW.has(entry?.how)) entries[name] = { at: entry.at, cli: String(entry.cli ?? "").slice(0, 16), how: entry.how };
  let dirty = false;
  const today = () => new Date().toISOString().slice(0, 10);
  // THE FIRST RUN THAT KEEPS THIS FILE: what WorkTrust already wrote here on an earlier yes counts as that yes, once.
  if (file === null) { for (const name of await consentFound()) entries[name] = { at: today(), cli: CLI_VERSION, how: "found" }; dirty = Object.keys(entries).length > 0; }
  const save = () => { if (!dirty || has("dry-run")) return; try { ensureHome(); writePrivateFile(CONSENT_FILE, `${JSON.stringify({ version: 1, entries })}\n`); dirty = false; } catch { /* not kept: the next run asks again */ } };
  consentLoaded = {
    has: (name) => Boolean(entries[name]),
    said: (name) => (entries[name]?.how === "found" ? "you agreed with an earlier version" : `you agreed on ${entries[name]?.at}`),
    agree(name, how) { if (!entries[name]) { entries[name] = { at: today(), cli: CLI_VERSION, how }; dirty = true; } save(); },
    drop(name) { if (entries[name]) { delete entries[name]; dirty = true; } save(); },
    reset() { for (const name of Object.keys(entries)) delete entries[name]; dirty = true; save(); },
    save,
  };
  return consentLoaded;
}
function eraseConsent() { try { rmSync(CONSENT_FILE); } catch { /* none */ } consentLoaded = null; }
/** The WorkTrust entries already standing here: each app's door (setup-mcp's own removal plan), the session hook, Codex's and Antigravity's wake hooks. */
async function consentFound() {
  const found = [];
  try {
    const plan = await run((await scripts())["setup-mcp.mjs"], ["--remove"], PLACEHOLDER, true);
    for (const line of plan.out.split("\n")) { const match = /^\s+− ([^:]+): would (?:remove from|run)/.exec(line); if (match && match[1] !== "Claude Code") found.push(`door:${match[1]}`); }
  } catch { /* no plan: nothing found */ }
  if (claudeDoorHere()) found.push("door:Claude Code");
  if (sessionHookHere()) found.push("session-hook");
  if (existsSync(join(homedir(), ".codex")) && isOurNotify(codexNotify().text ?? "")) found.push("codex-notify");
  if (antigravityHere() && agyHooks()?.worktrust) found.push("antigravity-stop");
  return found.filter((name) => CONSENT_NAME.test(name));
}
/** Claude Code's own entry for the door, as status reads it; the session hook in its settings. */
function claudeDoorHere() {
  const servers = {};
  try { const config = JSON.parse(readFileSync(join(homedir(), ".claude.json"), "utf8")); Object.assign(servers, config.mcpServers ?? {}); for (const project of Object.values(config.projects ?? {})) Object.assign(servers, project.mcpServers ?? {}); } catch { /* no Claude Code here */ }
  return Object.entries(servers).find(([name, server]) => /worktrust/i.test(`${name} ${server?.url ?? ""} ${(server?.args ?? []).join(" ")}`)) ?? null;
}
function sessionHookHere() { try { return /log-session|worktrust(?:-launch)?\.(?:mjs|py)\\?" hook/.test(readFileSync(join(homedir(), ".claude", "settings.json"), "utf8")); } catch { return false; } }
/** The app a plan line names: "    ✓ Cursor: …" → Cursor. */
const labelOf = (line) => /^\s*[↻+✓!−-] ([^:]+):/.exec(line)?.[1] ?? null;

/**
 * THE OLD KEY ENDS WHEN THE COMPUTER IS COUPLED AGAIN (owner, 2026-10-04). Signed with the old key's own
 * device key, which only this computer holds, and naming the new key by its prefix: WorkTrust ends the
 * old one at once (an AI app still open on it is refused, reads the key file again and continues on the
 * new key) and, when the two keys belong to different accounts, tells the old account its computer
 * moved, without saying to whom.
 */
async function releasePrevious(previous, nextPrefix) {
  if (!previous?.token || !nextPrefix) return;
  if (!previous.device) { say("  ! The previous key was not bound to this computer: end it in WorkTrust → Sources → Devices."); return; }
  try {
    const url = `${new URL(previous.url).origin}/api/cli/release`;
    const body = JSON.stringify({ next_prefix: nextPrefix });
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${previous.token}`, ...proof(previous.device, url, body, previous.devicePq) }, body });
    if (response.ok) say("  ✓ The previous key ended; WorkTrust no longer accepts it.");
    else say(`  ! The previous key could not be ended (${response.status}): end it in WorkTrust → Sources → Devices.`);
  } catch { say("  ! WorkTrust could not be reached to end the previous key: end it in WorkTrust → Sources → Devices."); }
}

/**
 * `WorkTrust-Proof` for one request: seconds, a one-time nonce, and the Ed25519 signature over method, path, both and the body's
 * hash. With the computer's ML-DSA-65 key (0.11.34, docs/POST-QUANTUM.md "The CLI") also `WorkTrust-Proof-PQ`, its signature
 * over `worktrust-proof-pq:1\n` and the same message: sent whenever the key is here, read by WorkTrust once it is bound (and
 * then required), so a renewal that bound it while its answer was lost still opens the next call.
 */
function proof(device, url, body, devicePq = null) {
  if (!device) return {};
  const seconds = String(Math.floor(Date.now() / 1000));
  const nonce = randomBytes(18).toString("base64url");
  const message = `POST\n${new URL(url).pathname}\n${seconds}\n${nonce}\n${createHash("sha256").update(body).digest("hex")}`;
  const headers = { "worktrust-proof": `${seconds}.${nonce}.${sign(null, Buffer.from(message), device).toString("base64url")}` };
  if (devicePq) { try { headers["worktrust-proof-pq"] = sign(null, Buffer.from(`worktrust-proof-pq:1\n${message}`), devicePq).toString("base64url"); } catch { /* this Node has no ML-DSA: a bound key is then refused, never half-signed in silence */ } }
  return headers;
}

/**
 * THE POST-QUANTUM DEVICE KEY (0.11.34, owner 2026-12-08). An ML-DSA-65 pair (FIPS 204) made where this Node has it (24.6+
 * on OpenSSL 3.5), beside the Ed25519 key; null on an older Node, where the computer stays on Ed25519 alone, as before.
 * The public half is the raw 1952 bytes in base64url (2603 characters), read off the SPKI after its fixed 22-byte prefix.
 */
const ML_DSA_65_SPKI = "308207b2300b0609608648016503040312038207a100";
function pqPublicOf(privatePem) {
  try {
    const spki = createPublicKey(privatePem).export({ format: "der", type: "spki" });
    return spki.length === 1974 && spki.subarray(0, 22).toString("hex") === ML_DSA_65_SPKI ? spki.subarray(22).toString("base64url") : null;
  } catch { return null; }
}
function pqDeviceKey() {
  try {
    const privatePem = generateKeyPairSync("ml-dsa-65").privateKey.export({ format: "pem", type: "pkcs8" });
    const publicKey = pqPublicOf(privatePem);
    return publicKey ? { privatePem, publicKey } : null;
  } catch { return null; }
}
/** The device keys of the key this computer holds, to bind again (0.11.35): the Ed25519 pair, and its ML-DSA-65 half when it has one. */
function keptDeviceKey(key) {
  if (!key?.device || !key?.token) return null;
  try {
    const privateKey = createPrivateKey(key.device);
    if (privateKey.asymmetricKeyType !== "ed25519") return null;
    const pqPublic = key.devicePq ? pqPublicOf(key.devicePq) : null;
    return { device: { privateKey, publicKey: createPublicKey(privateKey) }, devicePq: pqPublic ? { privatePem: key.devicePq, publicKey: pqPublic } : null };
  } catch { return null; }
}
/** The device keys handed to the hook and the counter: in the environment, never on a command line. */
const deviceEnv = (key) => ({ ...(key?.device ? { WORKTRUST_DEVICE_KEY: key.device } : {}), ...(key?.device && key?.devicePq ? { WORKTRUST_DEVICE_KEY_PQ: key.devicePq } : {}) });

/** Whether the door accepts a key: one call that reads nothing back. */
async function accepted(url, token, device, agentTail = "", devicePq = null) {
  try {
    const body = JSON.stringify({ jsonrpc: "2.0", id: 0, method: "tools/list" });
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json", authorization: `Bearer ${token}`, "user-agent": `worktrust-bridge worktrust-cli/${CLI_VERSION}${agentTail}`, ...proof(device, url, body, devicePq) }, body, redirect: "error", signal: AbortSignal.timeout(5000) });
    if (response.status === 401 || response.status === 403) return false;
    if (response.status !== 200) return null;
    const answer = await response.json();
    return answer?.jsonrpc === "2.0" && answer.id === 0 && !answer.error && Array.isArray(answer.result?.tools) ? true : null;
  } catch { return null; }
}

/**
 * RENEW WHEN DUE. The new secret is made here and stored as `pending` BEFORE it is announced, so a
 * lost answer is recoverable: next time, whichever of the two keys the door accepts is kept.
 */
/**
 * ONE RENEWAL AT A TIME (security audit 2026-10-03, MEDIUM-2). Claude Code starts the hook and every
 * AI app starts a bridge at the same moment, and two renewals racing used to leave the file holding a
 * dead key. Now a renewal holds ~/.worktrust/renew.lock (created exclusively; a lock older than a minute
 * is a crashed run's and is taken over), re-reads the file inside it, and writes back only what it
 * just read. Whoever does not get the lock reads the file again afterwards and uses what is there.
 */
const LOCK_FILE = join(HOME_DIR, "renew.lock");
function withLock(work) {
  ensureHome();
  try { if (Date.now() - statSync(LOCK_FILE).mtimeMs > 60_000) rmSync(LOCK_FILE); } catch { /* no lock */ }
  let handle;
  try { handle = openSync(LOCK_FILE, "wx", 0o600); } catch { return null; }
  return work().finally(() => { closeSync(handle); try { rmSync(LOCK_FILE); } catch { /* gone */ } });
}

/**
 * A KEY FILE ON OTHER HARDWARE (0.6.10, owner 2026-10-05: "a backup restored onto a new device must not upload to the
 * passport unseen"). The key file remembers the profile it was made on; on any other computer it sends nothing, and
 * WorkTrust is told once (`/api/cli/moved`), so the key is ended and the owner sees it. `npx worktrust@latest connect` couples this one.
 */
async function copiedHere(key) {
  const here = computerIds().profile_id;
  if (!key.profile || !here || key.profile === here) return false;
  try {
    // Its own door, which only ends and marks the key: nothing is renewed, so no new secret is ever announced here.
    const url = `${new URL(key.url).origin}/api/cli/moved`, body = JSON.stringify(computerIds());
    await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.token}`, ...proof(key.device, url, body, key.devicePq) }, body });
  } catch { /* offline: it is told next time */ }
  process.stderr.write("WorkTrust: this key was made on another computer (copied from a backup?). Nothing is sent from here; run `npx worktrust connect` on this computer.\n");
  return true;
}
/** The same question asked locally only (no network, nothing ended): a key file made on another computer's profile. */
const copiedKey = (key) => { const here = computerIds().profile_id; return Boolean(key?.profile && here && key.profile !== here); };

/**
 * THE KEY'S STANDING, KNOWN HERE (0.11.34; owner 2026-12-08: the MacBook's menu said "connected since 2026-11-30" for a week
 * after WorkTrust had revoked its key, and every hook renewed it again, writing the key store each time). One small file,
 * ~/.worktrust/key-check.json (0600), keyed to the token (a hash prefix, never the token), so a new coupling starts unknown:
 * `state` accepted | refused, `at` when WorkTrust last said so, `noticed` when the hook last told the person.
 *   keyStanding  accepted | refused | moved (made on another computer, read locally) | unchecked (no answer: offline is
 *                never "connected"); the door is asked at most once in `maxAge` (ten minutes for the menu and status)
 *   refused      the renewal is not tried again for six hours (freshKey) and the hook sends nothing, says it once a day
 */
const KEY_CHECK_FILE = join(HOME_DIR, "key-check.json");
const KEY_CHECK_MS = 10 * 60_000, REFUSED_RETRY_MS = 6 * 3600_000, REFUSED_NOTICE_MS = 24 * 3600_000;
const tokenRef = (token) => createHash("sha256").update(String(token ?? "")).digest("hex").slice(0, 16);
function keyCheck(key) { try { const kept = JSON.parse(readPrivateFile(KEY_CHECK_FILE) ?? "null"); return kept && key?.token && kept.key === tokenRef(key.token) ? kept : null; } catch { return null; } }
function saveKeyCheck(key, next) { if (!key?.token || has("dry-run")) return; try { ensureHome(); writePrivateFile(KEY_CHECK_FILE, `${JSON.stringify({ ...(keyCheck(key) ?? {}), ...next, key: tokenRef(key.token) })}\n`); } catch { /* not kept: asked again next time */ } }
const refusedLately = (key) => { const kept = keyCheck(key); return kept?.state === "refused" && Date.now() - Date.parse(kept.at ?? 0) < REFUSED_RETRY_MS; };
async function keyStanding(key, { maxAge = KEY_CHECK_MS, keep = true } = {}) {
  if (!key) return null;
  if (copiedKey(key)) return "moved";
  const kept = keyCheck(key);
  if (kept && ["accepted", "refused"].includes(kept.state) && Date.now() - Date.parse(kept.at ?? 0) < maxAge) return kept.state;
  let answer = await accepted(key.url, key.token, key.device, "", key.devicePq);
  // A renewal whose answer was lost: the pending key may be the one WorkTrust now holds (freshKey settles it).
  if (answer === false && key.pending && (await accepted(key.url, key.pending, key.device, "", key.devicePq)) === true) answer = true;
  if (answer === null) return kept?.state === "refused" ? "refused" : "unchecked";
  if (keep) saveKeyCheck(key, { state: answer ? "accepted" : "refused", at: new Date().toISOString() });
  return answer ? "accepted" : "refused";
}
/** A key WorkTrust refused, as last heard; asked again (one call) once that is older than six hours. */
async function stillRefused(key) {
  const kept = keyCheck(key);
  if (kept?.state !== "refused") return false;
  return refusedLately(key) || (await keyStanding(key, { maxAge: 0 })) === "refused";
}
const REFUSED_WORDS = "WorkTrust no longer accepts this computer's key";

// THE POST-QUANTUM UPGRADE (0.11.34, docs/POST-QUANTUM.md "The CLI"): a key bound before this computer had an ML-DSA-65
// key renews at once, offering one in the renewal (signed by both keys), and asks again a week later when WorkTrust did not
// bind it (an older server says nothing). A key without a device key, or a Node without ML-DSA, renews as before.
const pqDue = (value) => Boolean(value.device) && value.pqBound !== true && !(Date.now() - Date.parse(value.pqAskedAt ?? 0) < RENEW_EVERY_MS) && Boolean(value.devicePq ? pqPublicOf(value.devicePq) : pqDeviceKey());
async function freshKey() {
  const first = keyStore.load();
  if (!first) return null;
  if (await copiedHere(first)) return null;
  // A key made before 0.6.10 renews now, once: the renewal carries the computer's identity. `identified` means it was
  // tried, so a machine whose id cannot be read does not renew on every use.
  if (!first.pending && first.identified && Date.now() - Date.parse(first.renewedAt ?? 0) < RENEW_EVERY_MS && !pqDue(first)) return first;
  // A REFUSED KEY IS NOT RENEWED ON EVERY RUN (0.11.34): WorkTrust said no; the next try is six hours later (keyStanding).
  if (!first.pending && refusedLately(first)) return first;
  // A KEY STORE THAT CANNOT BE WRITTEN NEVER STOPS THE COMMAND (0.11.34; the owner's MacBook, 2026-12-08: `update` stopped on
  // KEY_STORE_BUSY here, and the launcher called it a verification failure). A save fails before its secret is announced,
  // so the key as it stands is still the one WorkTrust knows; the renewal is tried again on the next run.
  const asStored = () => { try { return keyStore.load() ?? first; } catch { return first; } };
  let settled;
  try { settled = await renewOnce(); } catch { return asStored(); }
  if (settled) return settled;
  // Someone else holds the lock: wait for them (ten seconds at most), then their result is in the file.
  for (let waited = 0; waited < 10_000 && existsSync(LOCK_FILE); waited += 200) await new Promise((resolve) => setTimeout(resolve, 200));
  return asStored();
}
function renewOnce() {
  return withLock(async () => {
    const value = keyStore.load();
    if (!value) return null;
    if (value.pending) {
      const next = await accepted(value.url, value.pending, value.device, "", value.devicePq);
      if (next === true) { const promoted = { ...value, token: value.pending, renewedAt: new Date().toISOString() }; delete promoted.pending; keyStore.save(promoted); return promoted; }
      if (next === false) { delete value.pending; keyStore.save(value); }
      // Unknown means the pending token may already be the server's only accepted key. Never replace it on an outage.
      if (next === null) return value;
    }
    if (value.identified && Date.now() - Date.parse(value.renewedAt ?? 0) < RENEW_EVERY_MS && !pqDue(value)) return value;
    const pending = `wt_${randomBytes(32).toString("base64url")}`;
    // The ML-DSA key is kept BEFORE it is offered (like the pending secret): a renewal that bound it while its answer was lost
    // still has the key that every later call must sign with.
    const devicePq = pqDue(value) ? (value.devicePq ?? pqDeviceKey()?.privatePem ?? null) : (value.devicePq ?? null);
    const offer = devicePq && pqDue(value) ? pqPublicOf(devicePq) : null;
    const asked = offer ? { ...value, devicePq, pqAskedAt: new Date().toISOString() } : value;
    keyStore.save({ ...asked, pending });
    try {
      const renewUrl = `${new URL(value.url).origin}/api/cli/renew`;
      const ids = computerIds();
      const body = JSON.stringify({ token_hash: createHash("sha256").update(pending).digest("hex"), token_prefix: pending.slice(0, 11), ...ids, ...(offer ? { device_key_pq: offer } : {}) });
      const response = await fetch(renewUrl, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${value.token}`, ...proof(value.device, renewUrl, body, devicePq) }, body, redirect: "error", signal: AbortSignal.timeout(5000) });
      if (response.status === 200) {
        const answer = await response.json();
        if (typeof answer?.renewed_at === "string" && Number.isFinite(Date.parse(answer.renewed_at))) {
          const renewed = { ...asked, token: pending, renewedAt: new Date().toISOString(), identified: true, profile: value.profile ?? ids.profile_id, ...(answer.pq_bound === true && devicePq ? { pqBound: true } : {}) }; keyStore.save(renewed); return renewed;
        }
      }
      // Refused: drop the pending key only if the file still holds the value this renewal read.
      if (response.status === 401 || response.status === 403) saveKeyCheck(value, { state: "refused", at: new Date().toISOString() }); // 0.11.34: no renewal on every run
      if (response.status === 400 || response.status === 401) { const now = keyStore.load(); if (now?.token === value.token && now?.pending === pending) keyStore.save(asked); }
    } catch { /* offline: the pending key is settled next time */ }
    return keyStore.load();
  });
}

/**
 * THE BRIDGE an AI app runs (`worktrust.mjs mcp`): JSON-RPC lines on stdin, forwarded to the door with
 * the key from the key file, answers on stdout. It names the app that started it (from `initialize`),
 * so WorkTrust still sees Claude Code or Cursor, not the bridge.
 */
/**
 * A SWEEP WHEN AN AI APP OPENS THE DOOR (0.6.11, owner 2026-10-06). Cursor and VS Code run no hook WorkTrust can give
 * them, so the session hook never woke for a person who works there all day; both do start this bridge whenever they
 * open. So the bridge starts the sweep once, detached and silent (stdout stays the MCP channel), at most once an hour.
 */
function sweepAtMostHourly() {
  const stamp = join(HOME_DIR, "bridge-swept-at");
  try { if (Date.now() - Number(readFileSync(stamp, "utf8")) < 3_600_000) return; } catch { /* never swept here */ }
  try { mkdirSync(HOME_DIR, { recursive: true }); writeFileSync(stamp, String(Date.now())); } catch { return; }
  try { spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", ["hook"])], { detached: true, stdio: "ignore" }).unref(); } catch { /* the next start sweeps */ }
}

async function bridge() {
  let key = await freshKey();
  if (key) sweepAtMostHourly();
  const answer = (id, message) => process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", id, error: { code: -32603, message } })}\n`);
  let session = null;
  let agent = "worktrust-bridge";
  for await (let line of lines({ input: process.stdin })) {
    if (!line.trim()) continue;
    let message;
    try { message = JSON.parse(line); } catch { continue; }
    if (message.method === "initialize" && message.params?.clientInfo?.name) agent = `${message.params.clientInfo.name}/${message.params.clientInfo.version ?? "0"} (worktrust-bridge) worktrust-cli/${CLI_VERSION}`;
    // A long-lived bridge must not keep using a cached key after local disconnect or vault lock.
    try { key = await freshKey(); }
    catch { key = null; if (message.id !== undefined) answer(message.id, "WorkTrust credential storage is unavailable. Unlock your OS vault and retry; no request was sent."); continue; }
    if (!key) { if (message.id !== undefined) answer(message.id, "WorkTrust is not connected on this computer: run `npx worktrust connect`."); continue; }
    if (measurePaused()) { if (message.id !== undefined) answer(message.id, "WorkTrust is paused on this computer by its owner (Sources): nothing is sent until it is turned on again."); continue; }
    // EXCLUDED AND CONFIDENTIAL PROJECTS (2026-11-09): an AI app's log_work or import_history is decided here, before it leaves.
    if (!sealToolCall) { if (message.id !== undefined) answer(message.id, "This WorkTrust package is incomplete (project-modes.mjs): nothing was sent. Run `npx worktrust update`."); continue; }
    const sealed = sealToolCall(message, process.cwd());
    if (sealed.answer) { process.stdout.write(`${JSON.stringify(sealed.answer)}\n`); continue; }
    if (sealed.forward !== message) line = JSON.stringify(sealed.forward);
    try {
      const response = await fetch(key.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key.token}`, "user-agent": agent, ...(session ? { "mcp-session-id": session } : {}), ...proof(key.device, key.url, line, key.devicePq) }, body: line });
      session = response.headers.get("mcp-session-id") ?? session;
      if (message.id === undefined) continue;
      if (response.status === 401) {
        // Another process may just have renewed the key: read the file again and try once more.
        const reread = keyStore.load();
        if (reread?.token && reread.token !== key.token) {
          key = reread;
          const again = await fetch(key.url, { method: "POST", headers: { "content-type": "application/json", accept: "application/json, text/event-stream", authorization: `Bearer ${key.token}`, "user-agent": agent, ...(session ? { "mcp-session-id": session } : {}), ...proof(key.device, key.url, line, key.devicePq) }, body: line });
          if (again.status !== 401) { const text = await again.text(); const parts = (again.headers.get("content-type") ?? "").includes("event-stream") ? text.split("\n").filter((part) => part.startsWith("data:")).map((part) => part.slice(5).trim()) : [text.trim()]; for (const part of parts.filter(Boolean)) process.stdout.write(`${part}\n`); continue; }
        }
        answer(message.id, "WorkTrust did not accept this computer's key: run `npx worktrust connect` again.");
        continue;
      }
      const text = await response.text();
      const parts = (response.headers.get("content-type") ?? "").includes("event-stream") ? text.split("\n").filter((part) => part.startsWith("data:")).map((part) => part.slice(5).trim()) : [text.trim()];
      for (const part of parts.filter(Boolean)) process.stdout.write(`${part}\n`);
    } catch { if (message.id !== undefined) answer(message.id, "WorkTrust is unreachable from this computer right now."); }
  }
}

/**
 * THE HOOK Claude Code runs (`worktrust.mjs hook`): the key from the key file, handed to the session hook.
 * IT DOES ONE JOB (0.11.34; owner, 2026-12-08; docs/AGENT-GUARD.md §2): log the session its AI app handed it. It is not a
 * person-only command, because the app runs it inside the agent's own process by design, so until now every flag reached the
 * session hook: `hook --history --rebuild`, `--export`, `--from-folder`, `--withdraw-unknown`, `--transcript-root`, `--uninstall`
 * and `--url` (which sent the lines, with this computer's key, to another address). Only its own flags pass now; anything else is
 * refused before the key is read. Codex's trailing argument (it carries text) was never read, and is no longer passed on.
 */
const HOOK_FLAGS = new Set(["--codex-notify", "--antigravity", "--dry-run", "--summary"]);
async function hook() {
  if (has("antigravity-stop")) return antigravityStop();
  if (has("hermes") || has("goose")) return sessionEnd();
  const other = args.find((arg) => arg.startsWith("--") && !HOOK_FLAGS.has(arg));
  if (other) { process.stderr.write(`worktrust: the hook only logs the session its AI app handed it; ${other} is not the hook's (history, imports and settings are the person's own commands, in their own terminal). Nothing was read, sent or changed.\n`); return (process.exitCode = 3); }
  const key = await freshKey();
  if (!key) return;
  // A KEY WORKTRUST REFUSED (0.11.34): nothing is sent with it (the transcripts stay here; a new coupling catches up), and
  // Claude Code's own hook (`hook`, nothing else) says so once a day, as a hook's systemMessage, never into the session.
  if (await stillRefused(key)) {
    const kept = keyCheck(key);
    if (args.length === 1 && !(Date.now() - Date.parse(kept?.noticed ?? 0) < REFUSED_NOTICE_MS)) {
      saveKeyCheck(key, { noticed: new Date().toISOString() });
      process.stdout.write(`${JSON.stringify({ systemMessage: `${REFUSED_WORDS}: nothing measured here reaches WorkTrust. Couple it again: npx -y worktrust connect` })}\n`);
    }
    return;
  }
  await followDoorWish(key);
  // CLI ACTIVE OFF (owner, 2026-11-05): the owner paused this computer in Sources. Nothing is measured and nothing is sent until
  // it is turned on again; nothing is deleted here or there, and the hook still asks for the wish so turning on is heard.
  if (measurePaused()) return;
  const child = spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "log-session.mjs", args.filter((arg) => HOOK_FLAGS.has(arg)))], { stdio: "inherit", env: { ...process.env, WORKTRUST_MCP_URL: key.url, WORKTRUST_MCP_TOKEN: key.token, WORKTRUST_CLI_VERSION: CLI_VERSION, ...doorModeEnv(), WORKTRUST_MEASURE_RULES: String(MEASURE_RULES), WORKTRUST_HISTORY_SCOPE: historyQueueScope(key.token), ...deviceEnv(key) } }); // 0.10.20: the hook names the version that started it, beside each line
  process.exitCode = await new Promise((resolve, reject) => { child.on("error", reject); child.on("close", (code) => resolve(code ?? 1)); });
}

/**
 * ANTIGRAVITY'S STOP HOOK (`worktrust.mjs hook --antigravity-stop`, 2026-10-04). Antigravity runs it
 * synchronously when its agent loop ends and reads its stdout as JSON whose `decision` is required: "continue"
 * would send the agent back to work, any other value lets it stop (antigravity.google/docs/hooks/). So this
 * prints `{"decision":"stop"}` FIRST, synchronously, changing nothing, and exits 0 at once: the sweep runs detached, as
 * `hook --antigravity`, with the payload (ids, paths and the model name; no text) in its environment.
 * Offline, or with no key, the sweep ends quietly; Antigravity never waits for it.
 */
const STOP_ANSWER = { decision: "stop" };
async function antigravityStop() {
  writeSync(1, `${JSON.stringify(STOP_ANSWER)}\n`);
  const input = await new Promise((resolve) => {
    let text = "";
    if (process.stdin.isTTY) { resolve(text); return; }
    const timer = setTimeout(() => resolve(text), 2000);
    process.stdin.on("data", (chunk) => { text += chunk; });
    process.stdin.on("end", () => { clearTimeout(timer); resolve(text); });
    process.stdin.on("error", () => { clearTimeout(timer); resolve(text); });
  });
  try { spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", ["hook", "--antigravity"])], { detached: true, stdio: "ignore", env: { ...process.env, WORKTRUST_HOOK_INPUT: input.slice(0, 65536) } }).unref(); } catch { /* the next run sweeps it */ }
  process.stdin.pause(); return;
}

/**
 * A SESSION-END HOOK THAT READS JSON AND ANSWERS JSON: Hermes Agent's (`hook --hermes`) and Goose's SessionEnd
 * (`hook --goose`, an Open Plugins hook: JSON on stdin, run with sh -c), 2026-10-05. Hermes pipes a JSON payload (ids, the
 * model, the platform; no message body) to a shell hook on every `on_session_end` and reads stdout as JSON
 * (hermes-agent.nousresearch.com/docs/user-guide/features/hooks). This answers `{}` (nothing to change), reads and drops
 * the payload, and runs the sweep detached: the session hook reads Hermes's own database (transcript-readers.mjs).
 */
async function sessionEnd() {
  writeSync(1, "{}\n");
  if (!process.stdin.isTTY) await new Promise((resolve) => { const timer = setTimeout(resolve, 2000); process.stdin.on("data", () => {}); process.stdin.on("end", () => { clearTimeout(timer); resolve(); }); process.stdin.on("error", () => { clearTimeout(timer); resolve(); }); });
  try { spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", ["hook"])], { detached: true, stdio: "ignore" }).unref(); } catch { /* the next run sweeps it */ }
  process.stdin.pause(); return;
}

/**
 * `npx worktrust@latest update` (owner, 2026-10-04): THIS COMPUTER ONTO THE NEWEST CLI, WITHOUT PAIRING IT
 * AGAIN. `connect` mints a new key and so a new device row to merge; an update keeps the key and the
 * row. It writes what `connect` writes after its pairing: the bridge copy in ~/.worktrust, every
 * WorkTrust entry in the AI apps taken out (a hand-made one with a key in it too) and the bridge put
 * in, and the session hook. A computer coupled by hand, without the key file, is sent to `connect`.
 */
async function update() {
  const key = await freshKey();
  if (!key) fail("this computer has no WorkTrust key file yet. Run npx worktrust connect.");
  const title = () => { say(); say(`  WorkTrust · update ${hostname().replace(/\.local$/i, "")} to ${CLI_VERSION}`); say(); };
  // ALREADY ON THIS VERSION (0.11.9, owner 2026-11-14: "when the latest version is already there it is useless to run the
  // update again"): the second run took every door out and put it back, and said "7 added". Now it says so and changes
  // nothing, but only when NOTHING waits: this version's stable copy, the door chosen, every AI app's door standing by the
  // writer's own reading, nothing new to agree to, no Codex or Antigravity question open. `--force` is the repair road.
  const same = !has("force") && !has("codex") && !has("antigravity") && stableVersion() === CLI_VERSION && existsSync(STABLE) && Boolean(doorState());
  if (!same) title();
  // The plan below asks the writer whether each door names THIS release's bridge, so the bridge's place must be the installed
  // one first; the same release already in ~/.worktrust is only verified here, never written again.
  // The old install is read BEFORE anything is prepared (check-core-logic history-rebuild: the rebuild offer compares it).
  const previous = stableInstall();
  if (same) await prepareBundledRuntime();
  const paths = await scripts();
  if (!doorState() && !has("dry-run")) saveDoorState({ mode: await chooseDoor(), asked: new Date().toISOString() }); // once, for a computer coupled before 0.10.37
  const doorIsOff = doorOff();
  const plan = await busy("Reading the AI apps on this computer", () => run(paths["setup-mcp.mjs"], ["--bridge", STABLE], PLACEHOLDER, true));
  // AGREED BEFORE, REFRESHED WITHOUT A QUESTION (0.10.30): an app or hook the person said yes to is brought onto this
  // version's launcher; only what is NEW here is shown in full and asked about, and --yes leaves the new ones as they are.
  const agreed = await consent();
  const found = doorIsOff ? [] : planLines(plan.out, true).filter((line) => !line.includes("not on this machine"));
  const apps = [...new Set(found.map(labelOf).filter(Boolean))], fresh = apps.filter((app) => !agreed.has(`door:${app}`));
  if (same) {
    const standing = doorIsOff || planLines(plan.out).filter((line) => !line.includes("not on this machine")).every((line) => /^\s+✓ /.test(line));
    const asked = (existsSync(join(homedir(), ".codex")) && !codexNotify().text) || (antigravityHere() && agyHooks() !== null && !agyHooks()?.worktrust);
    if (plan.code === 0 && standing && fresh.length === 0 && agreed.has("session-hook") && !asked) {
      const moved = await remoteFollows(); // a service left on an older release moves even when nothing else changes (0.11.15)
      say();
      say(`  Already up to date (${CLI_VERSION}).${moved ? "" : " Nothing changed."}`);
      if (moved) say(`  ${moved}`);
      if (doorIsOff) say(`    the door stays off here (hours only, ${DOOR_SWITCH})`); // a choice the update keeps is still said
      say("  To set this computer up again all the same: npx worktrust update --force");
      await remoteSwitches();
      await remoteDefaultRoot();
      return;
    }
    title();
  }
  say("  Every AI app found here gets the WorkTrust door, the local command that reads the key:");
  if (doorIsOff) say(`    the door stays off here (hours only, ${DOOR_SWITCH})`);
  for (const app of apps) if (!fresh.includes(app)) say(`    ✓ ${app}: refreshed (${agreed.said(`door:${app}`)})`);
  for (const line of found) if (fresh.includes(labelOf(line))) say(`${line} · new`);
  if (found.length === 0 && !doorIsOff) say("    (no AI app found here)");
  const hookFresh = !agreed.has("session-hook");
  say(`  The session hook and ${STABLE} are brought to ${CLI_VERSION}.`);
  say(hookFresh ? `    + Session hook: ${join(homedir(), ".claude", "settings.json")} → SessionStart, SessionEnd, PreCompact and (at most once an hour) Stop run it · new` : `    ✓ Session hook: refreshed (${agreed.said("session-hook")}; since 0.10.32 it also runs after an answer, at most once an hour, so a long session's finished days arrive the same day)`);
  say("  The key stays as it is: no new pairing, the same computer in WorkTrust.");
  // ONCE, AND SAID FIRST (0.11.12): a key still in its plain private file moves into the OS vault; --keep-key-file keeps it.
  const moveKey = !keyStore.protected();
  if (moveKey) say(has("keep-key-file") ? "  The key stays in its private file (--keep-key-file); npx -y worktrust protect-key moves it later." : `  The key moves from its private file into the ${VAULT_NAME}, once (--keep-key-file keeps the file).`);
  say();
  if (has("dry-run")) { say("  Dry run: nothing was written and nothing was sent."); return; }
  const newOnes = [...fresh, ...(hookFresh ? ["Session hook"] : [])];
  let takeNew = false;
  if (newOnes.length > 0 && has("yes")) say(`  skipped: new, run without --yes to decide: ${newOnes.join(", ")}`);
  else if (newOnes.length > 0) takeNew = await ask(`Couple the new ${newOnes.length === 1 ? "one" : "ones"} marked "new" (${newOnes.join(", ")})?`, false);
  if (newOnes.length > 0 && !takeNew && !has("yes")) say("  The new ones stay as they are. npx worktrust update asks again.");
  const skip = takeNew ? [] : fresh, hookOn = !hookFresh || takeNew;
  // ONE WRITE STEP (0.11.12): the copy, every door out and in, the hook and the consent record; a stop waits for its end.
  await critical(async () => {
  await prepareBundledRuntime();
  ensureHome();
  saveStableEntry();
  refreshCommand(); // 0.11.34: the worktrust command follows the release
  say(`  ✓ ${STABLE} is now ${CLI_VERSION}`);
  // Out first, then in: an app that held a key of its own (a hand-made entry) moves onto the bridge. An app not agreed to is not touched.
  const skipArgs = skip.length > 0 ? ["--skip", skip.join(",")] : [];
  // WHAT WAS THERE, KEPT IN MEMORY (security review L3): an add that does not finish puts every door it took out back.
  const before = (await run(paths["setup-mcp.mjs"], ["--snapshot"], key.token, true)).out.trim().split("\n").pop() ?? "";
  await run(paths["setup-mcp.mjs"], ["--remove", "--write", ...skipArgs], key.token, true); // hours only: nothing is skipped (no app was offered), so every door comes out
  if (!doorIsOff && (await run(paths["setup-mcp.mjs"], ["--write", "--bridge", STABLE, ...skipArgs], key.token)).code !== 0) { putBack(paths, key.token, before); fail("coupling the AI apps failed; the doors taken out were put back as they were. The output above says where."); }
  const hookArgs = ["--install", "--via", STABLE];
  if (hookOn && (await run(paths["log-session.mjs"], hookArgs, key.token, false)).code !== 0) fail("installing the session hook failed; the output above says where.");
  for (const name of [...apps.filter((app) => !skip.includes(app)).map((app) => `door:${app}`), ...(hookOn ? ["session-hook"] : [])]) agreed.agree(name, "typed");
  agreed.save();
  if (moveKey && !has("keep-key-file")) keyIntoVault(); // after this release's copy is in place, so the hook that reads it is this one
  await plantDecoys?.({ dir: HOME_DIR, key, protectedMode: keyStore.protected(), proof, agent: `worktrust-cli/${CLI_VERSION}`, once: true });
  });
  const moved = await remoteFollows();
  if (moved) say(`  ${moved}`);
  await remoteSwitches();
  await remoteDefaultRoot();
  // Codex installed since, or a No said at connect: the one question, asked again (or "already set").
  await offerCodex();
  await offerAntigravity();
  const reported = await busy("Telling WorkTrust the version", () => accepted(key.url, key.token, key.device, doorModeAgent(), key.devicePq));
  // A KEY WORKTRUST REFUSES IS SAID AS SUCH (0.11.34; the owner's MacBook, 2026-12-08: ended in WorkTrust a week before, the
  // computer still read "connected" and nothing it measured arrived). The local install stands; only a new coupling sends again.
  if (reported === false) { say("  ! Installed locally, but WorkTrust no longer accepts this computer's key: nothing measured here reaches WorkTrust."); say("    Couple this computer again (your browser approves it): npx -y worktrust connect"); process.exitCode = 1; }
  else say(reported === true ? `  ✓ WorkTrust received CLI version ${CLI_VERSION}.` : "  ! Installed locally. WorkTrust could not confirm the version yet; it will be reported on the next connection.");
  if (reported !== false) await offerRebuild(previous, paths, key);
  doubleDoorNotice();
  say();
  say("  Done. Quit your AI apps completely and open them again to use the updated CLI.");
}

/**
 * THE REMOTE AGENT SERVICE FOLLOWS THE UPDATE (CLI 0.11.15; the owner's iMac, 2026-11-16: three updates while the service
 * kept running 0.11.9 from `remote app`, and the newer phone's inventory ask was dropped as an invalid payload). When the
 * service is installed it is moved onto THIS release's verified launcher (remote-service.mjs serviceOnRelease): a daemon
 * of 0.11.15 or later moves itself when no task runs, an older one is re-installed now. Paused stays paused: the service
 * reads the same settings; identity, keys, phones, channels and grants are not touched. → the line to say, or null.
 */
// CLI 0.11.26 (the owner's iMac, twice: the service left NOT loaded after an update): the update itself brings it back on this
// release, waits (bounded) until the daemon says it runs and is connected, and says one honest line; asks nothing, pairs
// nothing, never starts a service that is switched off or not installed (remote-service-restart.mjs). Exit 1 when it does not run.
async function remoteFollows() {
  if (OS === "windows") return null; // no service on Windows: `remote run` in a terminal
  try {
    const { serviceOnRelease } = await import("./remote-service-restart.mjs");
    const moved = await serviceOnRelease({ program: [NODE, ...NODE_FLAGS, ...NODE_ARGS, STABLE, "remote", "run"], version: CLI_VERSION, say });
    if (moved && !moved.ok) process.exitCode = 1;
    return moved?.line ?? null;
  } catch { process.exitCode = 1; return "! Remote Agent was not moved to this release. Fix: npx worktrust remote app --no-pair"; }
}

/**
 * WHAT LINKING A PHONE NOW TURNS ON (CLI 0.11.26, owner 2026-11-25; remote-read-along.mjs): on a computer linked for Remote Agent
 * before this release, read along, steering from the phone and voice prompts with Siri are turned on at the end of an update a
 * person runs here, except a switch they turned off at this keyboard. --yes, no terminal (the self-update) or an agent's shell
 * change nothing. Never fails the update.
 */
async function remoteSwitches() {
  try { (await import("./remote-read-along.mjs")).switchesAfterUpdate({ say, has, agentShell: false }); } catch { /* never fails the update */ }
}

/**
 * THE DEFAULT FOLDER FOR NEW PROJECTS (CLI 0.11.21, owner 2026-11-22; remote-default-root.mjs): a computer paired for Remote
 * Agent is asked once, at the end of an update a person runs here, whether ~/Desktop/WorkTrust may be the root a phone's
 * "New session" makes its project in. Enter is yes; --yes, no terminal or an agent's shell ask nothing and make nothing.
 */
async function remoteDefaultRoot() {
  try { await (await import("./remote-default-root.mjs")).offerAfterUpdate({ say, has, agentShell: false, prepare: async () => { await prepareBundledRuntime(); return { node: NODE, nodeArgs: [...NODE_FLAGS, ...NODE_ARGS], entry: STABLE }; } }); } catch { /* a question that cannot be asked never fails the update */ }
}

/** `setup-mcp --restore` with the snapshot on stdin: never on a command line, never in a file. */
function putBack(paths, token, snapshot) {
  if (!snapshot.startsWith("{")) return;
  const done = spawnSync(moduleExecutable(HERE), [...moduleArgs(HERE, basename(paths["setup-mcp.mjs"]), ["--restore"])], { input: snapshot, encoding: "utf8", env: { ...process.env, WORKTRUST_MCP_URL: MCP, WORKTRUST_MCP_TOKEN: token, WORKTRUST_NODE: NODE, WORKTRUST_NODE_ARGS: JSON.stringify(NODE_ARGS) }, timeout: 120_000 });
  process.stdout.write(done.stdout ?? "");
}

/**
 * CONNECT TAKES THE NEWEST CLI (0.11.34; owner 2026-12-08: "connect always takes the newest"). When npm's registry names a
 * newer release than this one, it is fetched, verified exactly as the turn-on update verifies it (self-update.mjs
 * stageRelease: npm's latest, not deprecated, no install scripts, npm's signature and provenance bound to WorkTrust's publish
 * workflow, WorkTrust's own release signature under the pinned key), retained in ~/.worktrust/verified, and connect goes
 * on IN IT with the same arguments; the hook and the counter it installs are then that release's. Only the verified npm
 * copy hands over (not Python, not a source tree); once per run (WORKTRUST_HANDED_OVER); a check that does not hold says
 * so in one line and this release couples the computer. → true when the newer release ran (its exit code is ours).
 */
async function handOverToNewest() {
  if (process.env.WORKTRUST_HANDED_OVER === "1" || has("dry-run") || installMethod() !== "npm") return false;
  let latest = null;
  try {
    const response = await fetch(process.env.WORKTRUST_REGISTRY_URL || "https://registry.npmjs.org/worktrust/latest", { signal: AbortSignal.timeout(3000), headers: { accept: "application/json" } });
    const version = response.ok ? (await response.json())?.version : null;
    latest = typeof version === "string" && /^\d{1,4}\.\d{1,4}\.\d{1,4}$/.test(version) ? version : null;
  } catch { latest = null; }
  const { stageRelease, newerThan } = await selfUpdateModule();
  if (!latest || !newerThan(latest, CLI_VERSION)) return false;
  say();
  say(`  WorkTrust ${latest} is published (this is ${CLI_VERSION}): it is verified first, then connect goes on in it.`);
  const { verifyPackage, installSignedPackage } = await import("./package-integrity.mjs");
  ensureHome();
  const result = await stageRelease({ home: HOME_DIR, method: "npm", current: CLI_VERSION, verifyPackage, installSignedPackage, agentEnv: AGENT_ENV, env: process.env }, latest, () => {}, (launcher) => new Promise((resolve) => {
    const child = spawn(process.execPath, [...NODE_FLAGS, launcher, ...args], { stdio: "inherit", env: { ...process.env, WORKTRUST_HANDED_OVER: "1", WORKTRUST_RELAYED: "1" } });
    child.on("error", () => resolve({ code: 1 }));
    child.on("close", (code) => resolve({ code: code ?? 1 }));
  })).catch(() => "failed");
  if (result && typeof result === "object") { process.exitCode = result.code; return true; }
  say(`  ! ${latest} could not be verified here (${result}); ${CLI_VERSION} couples this computer, and npx -y worktrust@latest update tries again later.`);
  return false;
}

async function connect() {
  if (await handOverToNewest()) return;
  if (has("direct") && keyStore.protected()) fail("Protected credentials use the local bridge; --direct would expose them in app settings.");
  const host = (flag("name") ?? hostname()).replace(/\.local$/i, "").slice(0, 64);
  say();
  say(`  WorkTrust · connect ${host} (${OS_NAME})`);
  say();
  // ALREADY COUPLED: SAY TO WHOM, AND ASK (owner, 2026-10-04). Coupling again moves this computer to
  // whichever account approves it next and ends the current key; Enter, --yes and a closed terminal
  // mean No, `--replace` says yes in advance.
  const previous = keyStore.load();
  const before = previous ?? previousNote.load();
  // A KEY THAT NO LONGER COUPLES THIS COMPUTER IS REPLACED WITHOUT A QUESTION (0.11.34; owner 2026-12-08): refused by
  // WorkTrust, made on another computer, or half there (no address to send to). Never "already coupled" for one of those.
  const standing = previous ? (previous.url ? await keyStanding(previous, { maxAge: 0 }) : "stale") : null;
  const stale = ["refused", "moved", "stale"].includes(standing);
  // A RUN THAT STOPPED AFTER ITS KEY WAS KEPT (0.11.34) is finished with that same key: no second pairing, no question.
  if (previous && standing === "accepted" && !sessionHookHere() && !has("replace") && !has("dry-run")) {
    say("  This computer's key is in place, but its setup did not finish; it is finished now, with the same key.");
    await update(); return;
  }
  if (previous && stale) {
    say(standing === "refused" ? `  ${REFUSED_WORDS}; it is replaced by the new one.` : standing === "moved" ? "  The key here was made on another computer; this computer gets its own, and that one is left alone." : "  The key here is incomplete; it is replaced by the new one.");
    say();
  } else if (previous) {
    say(previous.account ? `  This computer is coupled to the WorkTrust account ${previous.account}.` : "  This computer is already coupled (by an older version, which did not record the account).");
    say("  Coupling it again sends its work to the account you approve next, and its current key ends.");
    if (!has("replace") && !(await ask("Couple it again?", false))) { say("  Stopped. Nothing was changed: this computer stays coupled as it is."); return; }
    say();
  }
  const paths = await scripts();
  const direct = has("direct");
  const plan = await run(paths["setup-mcp.mjs"], direct ? [] : ["--bridge", STABLE], PLACEHOLDER, true);
  say(useDevice() ? "  1. You type a code at WorkTrust on another device, signed in. That decides the account." : "  1. You approve this computer in WorkTrust, in your browser, signed in. That decides the account.");
  say(`     WorkTrust receives this computer's system and name: ${OS_NAME}, "${host}".`);
  say(direct ? "  2. Every AI app found here gets the WorkTrust door, with the key in its settings:" : "  2. Every AI app found here gets the WorkTrust door, a local command that reads the key for it:");
  const foundApps = planLines(plan.out, true).filter((line) => !line.includes("not on this machine"));
  for (const line of foundApps) say(line);
  if (foundApps.length === 0) say("    (no AI app found here yet; run connect again after installing one)");
  if (!direct) say(`  3. The key is kept in ${KEY_PLACE}, protected by the ${VAULT_NAME} where it can be, works only on this computer (every call is signed) and is renewed every week.`);
  say(`  ${direct ? 3 : 4}. The session hook is installed:`);
  say("    + The hook and counter from the checked release, retained outside the package-manager cache");
  say(`    + ${join(homedir(), ".claude", "settings.json")} → SessionStart, SessionEnd, PreCompact and (at most once an hour) Stop run it`);
  say();
  say("  Sent to WorkTrust afterwards: durations, token counts, model names, a layer keyword, counts,");
  say("  and, to match the work to GitHub, the repository's owner/name and the commit hashes.");
  say("  Never sent: prompts, answers, code, file paths, commit messages.");
  say();
  if (has("dry-run")) { say("  Dry run: nothing was written and nothing was sent."); return; }
  if (!(await ask("Continue?"))) { say("  Stopped. Nothing was written and nothing was sent."); return; }
  const doorChoice = await chooseDoor();
  await prepareBundledRuntime();
  const agreed = await consent(); // read before anything is written, so what this run writes is not taken for an earlier yes

  // THE KEY HELD HERE SPEAKS FOR THIS COMPUTER (0.11.35): accepted or refused, its device key signs the exchange, and this
  // pairing binds that SAME device key again, so WorkTrust replaces the key it proves (the proof counts only for the key the
  // new one binds). A key made on another computer is that computer's: it proves nothing here and is left alone.
  const ownKey = standing === "moved" ? null : previous;
  const kept = direct ? null : keptDeviceKey(ownKey);
  // The device key: kept from the key it replaces, else made here; its private half kept with the key, its public half bound.
  const device = direct ? null : kept?.device ?? generateKeyPairSync("ed25519");
  // Its post-quantum half (0.11.34): bound in the same pairing where this Node has ML-DSA-65 and WorkTrust can verify it.
  const devicePq = device ? kept?.devicePq ?? pqDeviceKey() : null;
  // Claude Code is coupled through its own command, so its plan line reads "! … couple with": it is coupled all the same (0.10.4).
  const apps = foundApps.map((line) => /^\s*(?:[↻+✓] ([^:]+):|! ([^:]+): couple with)/.exec(line)).map((match) => match?.[1] ?? match?.[2]).filter(Boolean).slice(0, 12);
  const extra = { apps, ...computerIds(), ...(device ? { device_key: device.publicKey.export({ format: "jwk" }).x } : {}), ...(devicePq ? { device_key_pq: devicePq.publicKey } : {}) };
  const pairing = await watched(() => (useDevice() ? pairByCode(host, extra, ownKey) : pairByBrowser(host, extra, ownKey))); // a wait: Esc in the menu ends it, nothing is written yet
  const { token } = pairing;
  // ANOTHER ACCOUNT THAN BEFORE: told by the opaque account names. Unknown counts as another, the safe side.
  const switched = Boolean(before) && !(before.accountRef && pairing.accountRef && before.accountRef === pairing.accountRef);

  say();
  // ONE WRITE STEP (0.11.12): from the old doors out to the consent record; a stop waits for its end (cli-stop.mjs).
  await critical(async () => {
  // THE KEY IS KEPT FIRST, OR NOTHING HAPPENS (0.11.34; the owner's MacBook, 2026-12-08: 0.11.33 approved "MBP-FH", then died
  // at this save on KEY_STORE_BUSY: a hook renewing the refused old key held the store; the new key never reached the
  // computer and stood in Sources as "Not connected"). Kept before any door changes; when it cannot be, the new key ends
  // itself in WorkTrust (this run holds it and its device key) and nothing here has changed: connect again.
  if (!direct) {
    const devicePem = device.privateKey.export({ format: "pem", type: "pkcs8" });
    // The ML-DSA-65 half beside it (0.11.34, post-quantum): once WorkTrust bound it, every later call signs with both.
    try { keyStore.save({ url: MCP, token, renewedAt: new Date().toISOString(), coupledAt: new Date().toISOString(), identified: true, profile: computerIds().profile_id, account: pairing.account, accountRef: pairing.accountRef, device: devicePem, ...(devicePq ? { devicePq: devicePq.privatePem, pqBound: pairing.boundPq === true } : {}) }); }
    catch (error) {
      const code = /^[A-Z][A-Z0-9_]{2,40}$/.test(error?.message) ? error.message : "KEY_STORE_ERROR";
      const ended = await endOwnKey({ url: MCP, token, device: devicePem, devicePq: devicePq?.privatePem ?? null });
      fail(`the new key could not be kept on this computer (${code}). ${ended === "ended" ? "WorkTrust ended it again, so no half-coupled computer is left" : "End it in WorkTrust → Sources → this computer → End coupling"}; nothing else here changed. Run npx -y worktrust connect again.`);
    }
    // THE FIRST SIGNED CALL AT ONCE (0.11.34; owner 2026-12-08: Sources showed "MBP-FH" as "Not connected · Not reported"):
    // WorkTrust hears this computer the moment it is coupled, and the CLI's "connected" is WorkTrust's own answer.
    if ((await accepted(MCP, token, devicePem, "", devicePq?.privatePem ?? null)) === true) saveKeyCheck({ token }, { state: "accepted", at: new Date().toISOString() });
  }
  // Out first, then in: an app that already held a WorkTrust key moves to the new one.
  await run(paths["setup-mcp.mjs"], ["--remove", "--write"], token, true);
  if (!direct) {
    previousNote.erase();
    ensureHome();
    saveStableEntry();
    say(`  ✓ Key kept in ${KEY_PLACE}`);
    keyIntoVault(); // 0.11.12: into the OS vault by default; where it cannot be, the file stays and one line says so
    await plantDecoys?.({ dir: HOME_DIR, key: keyStore.load(), protectedMode: keyStore.protected(), proof, agent: `worktrust-cli/${CLI_VERSION}` });
  }
  saveDoorState({ mode: doorChoice, asked: new Date().toISOString() });
  if (doorChoice === "hours_only") say(`  ✓ Hours only: no AI app gets the WorkTrust door (${DOOR_SWITCH})`);
  else if ((await run(paths["setup-mcp.mjs"], direct ? ["--write"] : ["--write", "--bridge", STABLE], token)).code !== 0) fail("coupling the AI apps failed; the output above says where.");
  say();
  // The old key ends now that the new one is in place (never before: a failed pairing must not leave the computer uncoupled).
  // A refused key is ended already; another computer's key is that computer's, never ended from here (0.11.34).
  if (pairing.previousEnded) say("  ✓ The previous key ended with this one; its measurements stay in WorkTrust.");
  else if (previous?.token && !stale) await releasePrevious(previous, pairing.prefix);
  // A NEW COUPLING SENDS NOTHING FROM BEFORE IT (log-session THE FLOORS): `--from-now` for a first coupling and a change
  // of account; the same account coupled again keeps its watermarks. A change of account also closes the history offer.
  // A key from another computer counts as a first coupling: what lies here was measured there (a copied ~/.claude).
  const floors = !previous || switched || standing === "moved" ? ["--from-now", ...(switched ? ["--history-floor", "now"] : [])] : [];
  const hookArgs = ["--install", ...floors, "--via", STABLE, ...(direct ? ["--direct"] : [])];
  if ((await run(paths["log-session.mjs"], hookArgs, token, false, { WORKTRUST_CODEX_OFFER: "1" })).code !== 0) fail("installing the session hook failed; the output above says where.");
  // WHAT WAS AGREED HERE (0.10.30): the apps and the hook this "Continue?" covered; another account starts with none from before.
  if (switched) agreed.reset();
  for (const name of (doorChoice === "hours_only" ? [] : [...new Set(foundApps.map(labelOf).filter(Boolean))].map((app) => `door:${app}`)).concat("session-hook")) agreed.agree(name, has("yes") ? "flag" : "typed");
  });
  await offerCodex();
  await offerAntigravity();
  if (switched) { say(); say("  Earlier work on this computer is not offered: it was coupled to another account before. Only work from now on goes to this account."); }
  else if (standing === "moved") { say(); say("  Earlier sessions found here are not offered: the key came from another computer, which measured them. Work from now on goes from this one."); }
  else await offerHistory(paths, token, device ? { device: device.privateKey.export({ format: "pem", type: "pkcs8" }), devicePq: devicePq?.privatePem ?? null } : null, MCP, true);
  say();
  // ONE LINE, NO CHANGE (2026-10-06): Claude Code deletes what the hook measures from; `preserve --apply` keeps it, on a yes.
  const keeps = claudeKeepsDays();
  if (keeps !== null && keeps < 90) say(`  Claude Code deletes sessions after ${keeps} days. Keep them: npx worktrust@latest preserve --apply`);
  doubleDoorNotice();
  await offerCommand();
  say("  Done. Quit your AI apps completely and open them again. This computer appears in WorkTrust");
  say("  under Sources → CLI once one of them has spoken.");
}

/**
 * EARLIER WORK IS SENT ONLY ON A YES (owner, 2026-10-03). After coupling, or as `npx worktrust@latest history`:
 * what this computer holds is counted here and shown, and nothing leaves before the person types y.
 * Enter, --yes and a closed terminal all mean No; `--history` says yes in advance. What goes is hours
 * and tokens per day, filed as history (never verified hours, never text).
 */
async function offerHistory(paths, token, keys, url = MCP, rebuild = false, agreedInAdvance = false) {
  const env = { WORKTRUST_MCP_URL: url, ...deviceEnv(keys) };
  const counted = await sendShown(paths, ["--history", "--dry-run", "--summary"], token, env);
  let found = null;
  try { found = JSON.parse(counted.out.trim().split("\n").pop()); } catch { /* no line: nothing to offer */ }
  say();
  // THE LOCAL MODELS' STORES (2026-11-09): each one found is named, read with its chats or not read with why; an absent one is not.
  const WHY = { several_accounts: "it holds more than one account, so whose chats they are cannot be told", unreadable: "it could not be opened (locked by its app, or damaged)", unknown_schema: "its layout is not one WorkTrust knows", no_sqlite: "this Node has no SQLite (Node 22.5 or newer reads it)" };
  for (const store of found?.stores ?? []) say(`  ${{ ollama: "Ollama (app)", "open-webui": "Open WebUI" }[store.client] ?? store.client}: ${store.state === "read" ? `${store.chats} chats read` : `found, not read: ${WHY[store.state] ?? store.state}`}`);
  if (!found?.sessions) { historyDone(true); say(rebuild ? "  Your AI apps hold no earlier sessions on this computer to re-measure." : "  Your AI apps hold no earlier sessions on this computer to send."); return; }
  say(`  This computer holds ${found.sessions} earlier sessions of your AI apps · ${found.days} days · ${found.first} … ${found.last}. WorkTrust measures the hours when they arrive.`);
  // REBUILD (owner, 2026-10-07): the plan per AI app, in days and hours, and what it replaces, before the one question. Enter is No.
  if (rebuild) {
    for (const row of found.clients ?? []) say(`    ${row.client.padEnd(12)} ${String(row.days).padStart(4)} days   ${row.first} … ${row.last}`);
    say("  Re-measured with the current rules (what the seconds were, your own turns, tokens with the cache, every AI app above).");
    say("  Changed measured history is held for review; earlier measurements remain in your record.");
    say("  For older unmeasured history only:");
    say("  WorkTrust REPLACES this computer's earlier lines for those days and apps: each earlier line is withdrawn and kept,");
    say("  never deleted, so a day is counted once. Other computers, web sources and days not listed are not touched.");
  }
  if (has("dry-run")) { say("  Dry run: nothing was sent."); return; }
  if (!has("history") && !agreedInAdvance && !(rebuild ? await ask("Send them (re-measured; this computer's earlier lines for these days are replaced, a day is counted once)?", false) : await ask("Send these as history (hours and tokens per day; never text)?", false))) { historyDone(false); say("  Not sent. Send them later with: npx worktrust"); return; }
  // Marked unfinished before the first batch leaves (0.10.9): a send stopped halfway (Ctrl+C, a closed lid) is finished by the next run.
  historyDone(false);
  const sent = await sendShown(paths, ["--history", ...(rebuild ? ["--rebuild"] : []), ...(rebuild && has("force-days") ? ["--force-days"] : []), ...(has("retry-review") ? ["--retry-review"] : [])], token, env);
  historyDone(sent.code === 0);
  // WHAT ACTUALLY HAPPENED, FROM THE DOOR'S RECEIPTS (owner, 2026-10-10): a re-measure in which nothing changed must not say
  // "replaced". The hook sums the receipts of every batch and prints one line; without it (an older hook) the sentence stays neutral.
  const did = (() => { try { return JSON.parse(sent.out.trim().split("\n").reverse().find((line) => line.startsWith('{"history_sent"')) ?? "null"); } catch { return null; } })();
  const n = (value) => Number(value) || 0;
  // AN HONEST RECEIPT (owner, 2026-10-22; 0.10.28): a re-measure that landed as new lines over lines WorkTrust had withdrawn or
  // cut off is said as new lines, never as "Nothing changed"; `restored` counts the ones WorkTrust landed over a support-withdrawn
  // original with its own clock (the withdrawn line stays withdrawn). `untimed` names entries refused for carrying no timeline.
  const landed = n(did.new) + n(did.restored);
  const outcome = !did ? "The record shows what changed."
    : n(did.replaced) > 0 ? `${n(did.replaced)} of this computer's earlier lines were replaced (withdrawn and kept, never deleted)${landed > 0 ? `, ${landed} new` : ""}${n(did.filled) > 0 ? `, ${n(did.filled)} lines gained what was missing` : ""}.`
    : landed === 0 ? `Nothing changed: the same measurement${n(did.filled) > 0 ? `; ${n(did.filled)} lines gained what was missing (the stack, the tools seen, a layer)` : ""}; ${n(did.alreadyHeld)} lines already held.`
    : `${landed} new lines${n(did.restored) > 0 ? ` (${n(did.restored)} timed by WorkTrust in place of lines it had withdrawn)` : ""}${n(did.filled) > 0 ? `, ${n(did.filled)} lines gained what was missing` : ""}; ${n(did.alreadyHeld)} already held.`;
  // ONLY THE DAYS THAT CHANGED (0.10.32): the hook asked WorkTrust which of this computer's days it holds as this CLI measures
  // them and sent the others; every day it compared unchanged is nothing sent, said once. Not asked (an older WorkTrust) says nothing.
  const compared = Number.isInteger(did?.days?.compared) ? did.days.compared : null, changed = Number.isInteger(did?.days?.changed) ? did.days.changed : null;
  if (rebuild && sent.code === 0 && compared !== null && compared > 0 && changed === 0 && n(did.of) === 0) { say(`  Nothing changed: WorkTrust holds all ${compared} days as this computer measures them. Nothing was sent.`); return; }
  if (rebuild && compared !== null && changed !== null && compared > changed) say(`  ${compared - changed} of ${compared} days unchanged on WorkTrust; sending the ${changed} that changed.`);
  if (n(did?.unreadable) > 0) say(`  ${n(did.unreadable)} transcript${n(did.unreadable) === 1 ? "" : "s"} could not be read; ${n(did.unreadable) === 1 ? "its" : "their"} days were not measured. WorkTrust was told the count, nothing else.`);
  if (n(did?.untimed) > 0) say(`  ${n(did.untimed)} lines were refused: they carried no timeline, so WorkTrust could not time them itself. This CLI sends every session's timeline; a line without one came from an older copy or an archive.`);
  if (Number(did?.delivery?.review) > 0) say(`  ${did.delivery.review} lines are waiting for review. Earlier measurements remain unchanged. Reconnecting or repeating the import does not approve them.`);
  // KEPT ON THE SERVER (0.10.27; owner, 2026-10-21): what did not arrive stays here and goes again by itself; nothing to resume by hand.
  if (Number(did?.delivery?.waiting) > 0) say("  Some batches did not reach WorkTrust yet. They stay on this computer and are sent again by themselves the next time npx worktrust or your AI app's hook runs.");
  { const answered = doorAnswer(sent.out); if (answered) say(answered); } // 0.10.37: and why, in WorkTrust's words
  // A REFUSAL IN WORKTRUST'S OWN WORDS (0.10.35 for older measure rules; every final refusal since 2026-10-31): the hook passes
  // the door's sentence on, cleaned. Without one (a batch let go on an earlier send, or one too large for any call) the count
  // alone, never a guessed reason: 0.10.35 said "it missed a batch for seven days" of a batch refused for its lines.
  if (Number(did?.delivery?.refused) > 0) say(typeof did.delivery.said === "string" ? `  WorkTrust refused ${did.delivery.refused} lines for good: ${did.delivery.said.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").replace(/^history run refused:\s*/, "").slice(0, 400)}` : `  WorkTrust refused ${did.delivery.refused} lines for good; nothing of them was stored and they are not sent again.`);
  // THE RUN, AS WORKTRUST HOLDS IT (2026-10-31): the hook counts each run's batches against the receipts. A run missing a batch
  // is never "re-measured" (on 2026-10-30 three receipts of a run of four printed "holds all 3 batches"): WorkTrust rebuilds
  // a run's days only once every batch has arrived. A batch still on its way is said above, and goes again by itself.
  const staging = rebuild && did?.run && Number.isInteger(did.run.batches) && Number.isInteger(did.run.arrived) ? did.run : null;
  const notWhole = staging?.whole === false;
  if (notWhole && (!Number(did?.delivery?.waiting) || n(staging.refused) > 0)) say(`  ✗ Not re-measured: WorkTrust holds ${staging.arrived} of ${staging.batches} batches of this run and rebuilds nothing until all of them have arrived. Nothing was replaced; your earlier lines keep counting.`);
  // A STAGED RUN (0.10.27): WorkTrust holds every batch and rebuilds the days itself once the run is whole; the receipts say what it kept.
  if (rebuild && staging?.whole === true && n(did?.staged) > 0 && sent.code === 0 && !Number(did?.delivery?.review) && !Number(did?.delivery?.waiting)) {
    say(`  ✓ Re-measured. WorkTrust holds all ${staging.batches} batches (${n(did.kept)} lines) and rebuilds these days itself, every AI app together, a day counted once. Sources › Logs shows it while it works.`);
    // WHERE IT WAITS (0.10.32): the receipt of the run's last batch names its place in WorkTrust's queue and a time; absent, nothing is guessed.
    const queued = did?.queued;
    if (queued && Number.isInteger(queued.position) && queued.position >= 1 && Number.isFinite(Number(queued.eta_minutes))) say(`  queued, position ${queued.position}, about ${Math.max(1, Math.ceil(Number(queued.eta_minutes)))} min`);
  }
  else if (rebuild && !notWhole && !Number(did?.delivery?.review) && !Number(did?.delivery?.waiting)) say(sent.code === 0 ? `  ✓ Re-measured. ${outcome}` : "  Not all of it arrived. Run npx worktrust again: it finishes what did not arrive, a day already rebuilt is counted once.");
  else if (!rebuild) say(sent.code === 0 ? "  ✓ Sent as history. Activity is recorded with its origin; independent verification and passport publication are separate. A day WorkTrust already holds is kept once." : "  Not all of it arrived. Run npx worktrust history again: a line already received is kept once.");
  // 0.10.37 (owner 2026-11-05): an export send's seconds are RECONSTRUCTED, never measured; the door says which (reconstructedSeconds).
  if (did && Number(did.reconstructedSeconds) > 0) say(`  Reconstructed by WorkTrust from the export: ${(Number(did.reconstructedSeconds) / 3600).toFixed(1)} h for what this send stored (beside your measured hours, never in them).`);
  if (did && Number(did.measuredSeconds) > 0) say(`  Measured by WorkTrust: ${(Number(did.measuredSeconds) / 3600).toFixed(1)} h for what this send stored${n(did.corrected) > 0 ? ` (${n(did.corrected)} lines corrected: a figure sent beside the timeline differed)` : ""}.`);
}

/** The version stamped in the stable copy in ~/.worktrust, the CLI this computer ran before an update; null without one. */
const stableVersion = () => { try { const installed = JSON.parse(readFileSync(join(HOME_DIR, "installed-release.json"), "utf8")); if (/^\d+\.\d+\.\d+$/.test(installed.version)) return installed.version; } catch { /* older registration */ } try { return /const CLI_VERSION = "([^"]+)";/.exec(readFileSync(STABLE_FILE, "utf8"))?.[1] ?? null; } catch { return null; } };

/**
 * THE RULES AN EARLIER CLI MEASURED BY (0.10.31). Recorded since 0.10.31 (installed-release.json, history.json, or the
 * stable copy's own MEASURE_RULES); before that, read from its version: 0.10.29 and 0.10.30 measured by rules 1, anything
 * older by earlier rules (0). Null when the version is unknown too.
 */
const rulesOf = (record) => (Number.isInteger(record?.measureRules) && record.measureRules >= 0 ? record.measureRules
  : typeof record?.version === "string" && /^\d+\.\d+\.\d+$/.test(record.version) ? (record.version.split(".").map(Number).reduce((order, part, at) => order || Math.sign(part - [0, 10, 29][at]), 0) < 0 ? 0 : 1) : null);
/** The stable copy's version and measure rules, what this computer ran before an update; both null without one. */
function stableInstall() {
  const version = stableVersion();
  if (!version) return { version: null, rules: null };
  try { const installed = JSON.parse(readFileSync(join(HOME_DIR, "installed-release.json"), "utf8")); if (installed.version === version && rulesOf(installed) !== null) return { version, rules: rulesOf(installed) }; } catch { /* older registration */ }
  try { const own = /const MEASURE_RULES = (\d+);/.exec(readFileSync(STABLE_FILE, "utf8"))?.[1]; if (own) return { version, rules: Number(own) }; } catch { /* no stable copy */ }
  return { version, rules: rulesOf({ version }) };
}
/** What changed between two measure-rules versions, in MEASURE_CHANGES' words, oldest first. */
const measureChanges = (from, to) => Object.keys(MEASURE_CHANGES).map(Number).filter((rules) => rules > Math.min(from, to) && rules <= Math.max(from, to)).sort((x, y) => x - y).flatMap((rules) => MEASURE_CHANGES[rules]);

/**
 * OFFERED ONCE, BY `update`, IN PLAIN WORDS (owner, 2026-10-07): when the computer's earlier lines were measured by OTHER
 * RULES than this CLI's (0.10.31: the measure-rules version, not the CLI version; 0.10.30 offered on every version and
 * invited a re-send of history measured exactly as before). The CLI cannot read the record, so it is an offer, not a
 * finding: the plan is shown and the question asked by the same path as `history --rebuild`; Enter is No. The offer
 * names what changed. The same rules updated again offer nothing.
 */
async function offerRebuild(previous, paths, key) {
  if (!previous?.version || previous.rules === null || previous.rules === MEASURE_RULES) return;
  const changes = measureChanges(previous.rules, MEASURE_RULES);
  say();
  say(`  This computer's earlier lines in WorkTrust were measured by worktrust ${previous.version}. Version ${CLI_VERSION} measures`);
  say(changes.length > 0 ? "  differently:" : "  differently.");
  for (const change of changes) say(`    · ${change}`);
  say("  You can re-measure the sessions still on this computer and have WorkTrust replace this computer's earlier lines,");
  say("  day by day, never counting a day twice. Later: npx worktrust");
  // ONE QUESTION, AFTER THE PLAN (0.10.30): counting the plan reads this computer only and sends nothing, so it is shown
  // first and the send is asked once, Enter is No; `--rebuild` agrees in advance, --yes alone never does.
  await offerHistory(paths, key.token, key, key.url, true, has("rebuild"));
}

/**
 * WHETHER THE HISTORY ARRIVED (0.10.5, owner: "someone with little experience never knows to rebuild"). Written after each
 * send: complete when every batch arrived or there was nothing to send. Only the outcome and the version, never a session.
 */
const HISTORY_STATE = join(HOME_DIR, "history.json");
function historyDone(complete) {
  try { ensureHome(); writeFileSync(HISTORY_STATE, JSON.stringify({ version: CLI_VERSION, measureRules: MEASURE_RULES, at: new Date().toISOString(), complete }), { mode: 0o600 }); } catch { /* the next run asks again */ }
}
/** Complete AND measured by this CLI's rules (0.10.9; the rules, not the version, since 0.10.31): a run stopped after the
 *  update, before the history, leaves the history measured by older rules, and the next run must offer it again rather
 *  than read "complete" as done. A version that measures as the one before finds its history done. */
const historyComplete = () => { try { const state = JSON.parse(readFileSync(HISTORY_STATE, "utf8")); return state.complete === true && rulesOf(state) === MEASURE_RULES; } catch { return false; } };

/**
 * THE SAME COMMAND AGAIN DOES WHAT IS LEFT (0.10.5). On a computer already coupled, `npx worktrust@latest` brings it onto
 * this CLI when an earlier one is installed (the update, which also offers the re-measure), else finishes the history
 * when it never arrived whole (a failed send, a question answered No, a computer coupled before this marker existed);
 * then says what is coupled. Each step still shows its plan and asks; Enter is No.
 */
async function again() {
  // A KEY THAT NO LONGER COUPLES THIS COMPUTER IS SAID FIRST (0.11.34): refused by WorkTrust, or made on another computer
  // (a copied home folder, a restored backup). Nothing is sent with it; connect couples this computer, asking nothing more.
  { let key = null; try { key = keyStore.load(); } catch { key = null; }
    const standing = await keyStanding(key);
    if (standing === "refused" || standing === "moved") {
      say();
      say(standing === "refused" ? `  ! ${REFUSED_WORDS}: nothing measured here reaches WorkTrust.` : "  ! This key was made on another computer (a copied home folder or ~/.worktrust, or a restored backup): nothing is sent with it here.");
      say("    Couple this computer: npx -y worktrust connect (it replaces the old key; no disconnect first)");
      process.exitCode = 1; return;
    } }
  const before = stableVersion();
  if (before && before !== CLI_VERSION) { await update(); return; }
  { const key = await freshKey(); if (key) await resendHistory(key); }
  if (!historyComplete()) {
    const key = await freshKey();
    if (key) { say(); say(`  Your earlier sessions are not yet measured by worktrust ${CLI_VERSION} in WorkTrust, or did not all arrive. This finishes them.`); await offerHistory(await scripts(), key.token, key, key.url, true); }
  }
  // A WEB CHAT'S EXPORT LYING IN DOWNLOADS (0.10.10): offered once, Enter is No.
  { const key = await freshKey(); if (key) await offerDownloads(await scripts(), key); }
  say();
  await status();
  say();
  say("  This computer is coupled. `npx worktrust connect` couples it again; `npx worktrust disconnect` takes it out.");
}

/**
 * PENDING HISTORY GOES BY ITSELF (0.10.27; owner, 2026-10-21): batches an earlier history run planned and the server never
 * received (no network, a closed lid, the upload limit) are sent again here, without a question: the person said yes when the
 * run was planned. Held-for-review batches stay held. Quiet when nothing was pending.
 */
async function resendHistory(key) {
  const paths = await scripts(), sent = await busy("Checking for earlier history still waiting", () => critical(() => run(paths["log-session.mjs"], ["--history", "--resume"], key.token, true, { WORKTRUST_MCP_URL: key.url, ...deviceEnv(key) }))); // sends batches: a stop waits for the end
  let did = null;
  try { did = JSON.parse(sent.out.trim().split("\n").reverse().find((line) => line.startsWith('{"resumed"')) ?? "null"); } catch { /* nothing pending, or an older hook */ }
  if (Number(did?.resumed) > 0) { say(); say(`  ✓ ${did.resumed} lines of earlier history that had not reached WorkTrust were sent; WorkTrust keeps them and rebuilds the days itself.`); }
  if (Number(did?.waiting) > 0) say("  Some earlier history is still on this computer; it is sent again by itself the next time npx worktrust or your AI app's hook runs.");
}

async function history() {
  const key = await freshKey();
  if (!key) fail("this computer is not coupled through the key file. Run npx worktrust first.");
  if (has("resume")) {
    if (!has("dry-run") && !has("history") && !(await ask("Resume previously approved metadata uploads? Lines held for review stay held.", false))) return;
    const paths = await scripts(), sent = await run(paths["log-session.mjs"], ["--history", "--resume", ...(has("dry-run") ? ["--dry-run"] : []), ...(has("retry-review") ? ["--retry-review"] : [])], key.token, true, { WORKTRUST_MCP_URL: key.url, ...deviceEnv(key) });
    say(sent.out.trim()); process.exitCode = sent.code; return;
  }
  if (has("from-archive")) return offerArchive(await scripts(), key);
  if (has("export")) { if (!flag("export") || flag("export").startsWith("--")) fail("--export needs the export's path: the zip, its folder, conversations.json, a conversations-000.zip part, or the manifest"); await offerExport(await scripts(), key, flag("export")); return; }
  if (has("from-folder")) { if (!flag("from-folder") || flag("from-folder").startsWith("--")) fail("--from-folder needs the copied folder's path"); await offerFolder(await scripts(), key, flag("from-folder")); return; }
  // ONE PATH (0.10.5): sending is re-measuring. On a computer WorkTrust has never heard from nothing is replaced, so it is a
  // plain send; after a failure, a merge or an older CLI, the same command replaces day by day. `--rebuild` still reads.
  await offerHistory(await scripts(), key.token, key, key.url, true);
}

/**
 * THE ARCHIVE AS HISTORY (0.8.0): the plan first (how many signed stretches, how many of them gone from the AI apps
 * here), then one question, Enter is No; the hook refuses by name whatever does not hold (no device key, an archive
 * that does not verify, a door that does not know the mark).
 */
async function offerArchive(paths, key) {
  const at = process.argv.indexOf("--from-archive"), named = process.argv[at + 1], dir = named && !named.startsWith("--") ? [named] : [];
  const env = { WORKTRUST_MCP_URL: key.url, ...deviceEnv(key) };
  const plan = await sendShown(paths, ["--history", "--from-archive", ...dir, "--dry-run"], key.token, env);
  say();
  for (const line of plan.out.trim().split("\n").filter((text) => !text.startsWith(" ") && !text.startsWith("{") && !text.startsWith("}") && text.trim())) say(`  ${line}`);
  if (plan.code !== 0 || /Nothing to send/.test(plan.out) || has("dry-run")) return;
  if (!(await ask("Send them as history, marked as from your archive?", false))) { say("  Not sent."); return; }
  const sent = await sendShown(paths, ["--history", "--from-archive", ...dir], key.token, env);
  say(sent.code === 0 ? "  ✓ Sent as history from your archive. It shows in WorkTrust as earlier work, marked as such, never as verified hours." : `  Not sent: ${sent.out.trim().split("\n").pop()}`);
}

/**
 * A WEB CHAT'S DATA EXPORT AS HISTORY (0.10.10, owner 2026-10-10). ChatGPT's and Claude's exports (the zip, its folder, or
 * conversations.json) go through the history door as RECONSTRUCTED hours: shown with their origin, never verified
 * hours, because the file can be edited before it is read and no device key witnessed it. Nothing of a conversation
 * leaves: not its title, not a message; the hook reads the clocks, the person's own turns and the model's name. The
 * plan first (the product, conversations, days, hours, first and last month), then one question; Enter is No;
 * `--dry-run` stops before it; `--history` says yes in advance. Answers whether the export arrived whole.
 */
const EXPORT_PRODUCT = { chatgpt: "ChatGPT", "claude-web": "Claude on the web" };
/** The connector of the export's vendor (0.10.19): the only lines an export may withdraw are the ones this connector reported. */
const EXPORT_CONNECTOR = { chatgpt: "ChatGPT", "claude-web": "Claude" };
async function offerExport(paths, key, path) {
  const env = { WORKTRUST_MCP_URL: key.url, ...deviceEnv(key) };
  const counted = await sendShown(paths, ["--history", "--export", path, "--dry-run", "--summary"], key.token, env);
  let found = null;
  try { found = JSON.parse(counted.out.trim().split("\n").pop()); } catch { /* no line: the export could not be read */ }
  const report = found?.exports?.[0];
  say();
  if (counted.code !== 0 || !report) { say(`  ${counted.out.trim().split("\n").filter(Boolean).pop() ?? "export: it could not be read"}. Nothing was sent.`); return false; }
  const product = EXPORT_PRODUCT[report.vendor] ?? report.vendor, connector = EXPORT_CONNECTOR[report.vendor] ?? report.vendor;
  if (!report.days) { say(`  ${product} export · ${report.conversations} conversations, none with a clock to place: nothing to send.`); return true; }
  const cuts = Array.isArray(report.cut) ? report.cut : [];
  // THE READ IN ONE LINE (2026-11-05): conversations, days, months, and what the send will be: the parts read, batches and lines.
  const plural = (n, one, many) => `${Number(n).toLocaleString("en-US")} ${n === 1 ? one : many}`;
  const batches = Number.isInteger(found?.batches?.count) ? found.batches.count : null, lines = Array.isArray(found?.batches?.each) ? found.batches.each.reduce((n, one) => n + (Number(one?.lines) || 0), 0) : null;
  say(`  ${product} export${cuts.length > 0 ? ", cut off" : ""} · ${Number(report.conversations).toLocaleString("en-US")} conversations · ${Number(report.days).toLocaleString("en-US")} days · ${String(report.first).slice(0, 7)} … ${String(report.last).slice(0, 7)}${Number.isInteger(report.parts) ? ` · ${plural(report.parts, "part", "parts")}` : ""}${batches !== null ? ` · ${plural(batches, "batch", "batches")}` : ""}${lines !== null ? ` · ${plural(lines, "line", "lines")}` : ""}`);
  // A DOWNLOAD CUT OFF (2026-10-31): what the archive held whole before the cut is read, and the person is told it is not the whole export.
  for (const cut of cuts) say(`  The archive was cut off after ${cut.last} (part ${cut.parts}); ${report.conversations} conversations read. Nothing past the cut is read: this is not the whole export. Download it again for the rest; a line already received is kept once.`);
  say("  WorkTrust reconstructs the hours from the export's own clocks when they arrive: shown with their origin, never verified hours. Never a title or a message.");
  // LEFT OUT AND COUNTED (0.10.18): a conversation whose kept fields outgrew the reader's budget is passed over, never the export.
  if (report.oversized > 0) say(`  ${report.oversized} conversation${report.oversized === 1 ? "" : "s"} too large to read ${report.oversized === 1 ? "is" : "are"} left out; the rest is read.`);
  if (has("dry-run")) { say("  Dry run: nothing was sent."); return false; }
  if (!has("history") && !(await ask(cuts.length > 0 ? "Send what was read before the cut as history (reconstructed hours per day; never text)?" : "Send it as history (reconstructed hours per day; never text)?", false))) { say(`  Not sent. Send it later with: npx worktrust history --export ${path}`); return false; }
  const sent = await sendShown(paths, ["--history", "--export", path], key.token, env);
  say(sent.code === 0 ? `  ✓ Sent as history. It shows in WorkTrust as ${product}, reconstructed, never as verified hours; a line already received is kept once.` : `  Not all of it arrived. Run npx worktrust history --export ${path} again: a line already received is kept once.`);
  if (sent.code !== 0) { const answered = doorAnswer(sent.out); if (answered) say(answered); return false; }
  // THE EXPORT REPLACES (owner, 2026-10-10): the door withdrew the product's earlier connector lines on the export's days by itself and
  // says so; the lines an AI app reported under no product on those days may describe the same conversations, and go only on a yes.
  const counts = lastCounts(sent.out);
  // WHAT AN EXPORT MAY WITHDRAW (0.10.19, after the incident of 2026-10-18): lines your connector of the same vendor reported, and nothing a computer of yours wrote;
  // the door holds the rule, the counts here are the door's own, and the question names exactly what the second send will touch.
  if (counts.superseded > 0) say(`  ${counts.superseded} earlier line${counts.superseded === 1 ? "" : "s"} of ${product} your ${connector} connector reported for those days ${counts.superseded === 1 ? "is" : "are"} withdrawn and kept (each with a correction row): the export's lines count, a day counts once.`);
  // ONE STRETCH PER RUN (0.10.17): a conversation-day sent before as one envelope is now its runs; the door withdrew the envelope.
  if (counts.recut > 0) say(`  ${counts.recut} earlier line${counts.recut === 1 ? "" : "s"} of this export, one per conversation and day, ${counts.recut === 1 ? "is" : "are"} replaced by one line per run of activity (withdrawn and kept, the same total).`);
  if (counts.unknownOnDays > 0) {
    const n = counts.unknownOnDays;
    say(`  ${n} earlier line${n === 1 ? "" : "s"} your ${connector} connector reported for these days under no product may describe the same conversations. Your own computers' lines are never touched.`);
    if (has("withdraw-unknown") || (await ask(`Also withdraw ${n} earlier line${n === 1 ? "" : "s"} your ${connector} connector reported for these days?`, false))) {
      const again = await sendShown(paths, ["--history", "--export", path, "--withdraw-unknown"], key.token, env);
      const done = lastCounts(again.out);
      say(again.code === 0 ? `  ✓ Withdrawn and kept: ${done.unknownWithdrawn} earlier line${done.unknownWithdrawn === 1 ? "" : "s"}, each with a correction row; never deleted.` : `  Not withdrawn: ${again.out.trim().split("\n").pop()}`);
    } else say(`  Kept. Later: npx worktrust history --export ${path} --withdraw-unknown`);
  }
  return true;
}
/**
 * WHY A BATCH DID NOT ARRIVE, IN WORKTRUST'S OWN WORDS (0.10.37, incident 2026-11-05: 0.10.36 said only "Not all of it arrived",
 * and the reason, "could not import (57014)", took a database to find). The hook's last line carries the door's sentence for a
 * batch that waits (`delivery.reason`); said as one line, control characters taken out, at most 400 characters. Null without one.
 */
function doorAnswer(out) {
  try {
    const line = out.trim().split("\n").reverse().find((text) => /^\{"(history|export)_sent"/.test(text));
    const said = JSON.parse(line ?? "null")?.delivery?.reason;
    return typeof said === "string" && said.trim() ? `  WorkTrust answered: ${said.replace(/[\u0000-\u001f\u007f-\u009f]/g, " ").trim().slice(0, 400)}` : null;
  } catch { return null; }
}
/** The hook's last line of counts after an export send (superseded, unknownOnDays, unknownWithdrawn); zeros when there is none. */
function lastCounts(out) {
  try { const line = out.trim().split("\n").filter((text) => text.startsWith("{")).pop(); const json = JSON.parse(line ?? "{}"); return { superseded: Number(json.superseded) || 0, unknownOnDays: Number(json.unknownOnDays) || 0, unknownWithdrawn: Number(json.unknownWithdrawn) || 0 }; } catch { return { superseded: 0, unknownOnDays: 0, unknownWithdrawn: 0 }; }
}

/**
 * THE EXPORT LYING IN DOWNLOADS (0.10.10): on a coupled computer the bare command looks in ~/Downloads, its top level
 * only, for a ChatGPT or Claude export it has neither sent nor asked about, and offers each once by the same path as
 * `history --export`; a No is remembered by the file's digest (never a conversation), and the command to send it later is
 * said. A dry run remembers nothing.
 */
async function offerDownloads(paths, key) {
  const found = await run(paths["log-session.mjs"], ["--find-exports"], "", true, { WORKTRUST_MCP_URL: "" });
  let exports = [];
  try { exports = JSON.parse(found.out.trim().split("\n").pop()); } catch { return; }
  for (const one of Array.isArray(exports) ? exports : []) {
    if (one.sent || one.offered) continue;
    say();
    say(`  A ${EXPORT_PRODUCT[one.vendor] ?? one.vendor} export lies in your Downloads folder: ${one.path}`);
    const sent = await offerExport(paths, key, one.path);
    if (!sent && !has("dry-run")) await run(paths["log-session.mjs"], ["--export-offered", one.digest], "", true, { WORKTRUST_MCP_URL: "" });
  }
}

/**
 * A COPIED SESSION FOLDER AS HISTORY (owner, 2026-10-10, one rule): a person's own backup of ~/.claude/projects, ~/.codex/sessions
 * or an Antigravity brain folder, read by the hook with the same readers and clock as the live folders (never those), its days
 * RECONSTRUCTED and titled as from a copied folder; a stretch the live folders already hold is skipped (they win). The plan
 * first, then one question; Enter is No; `--dry-run` stops before it; `--history` says yes in advance.
 */
async function offerFolder(paths, key, dir) {
  const env = { WORKTRUST_MCP_URL: key.url, ...deviceEnv(key) };
  const counted = await sendShown(paths, ["--history", "--from-folder", dir, "--dry-run", "--summary"], key.token, env);
  let found = null;
  try { found = JSON.parse(counted.out.trim().split("\n").pop()); } catch { /* no line: the folder could not be read */ }
  const report = found?.folder;
  say();
  if (counted.code !== 0 || !report) { say(`  ${counted.out.trim().split("\n").filter(Boolean).pop() ?? "folder: it could not be read"}. Nothing was sent.`); return; }
  say(`  Copied session folder · ${report.stretches} stretch${report.stretches === 1 ? "" : "es"} (${report.skipped} already among this computer's own sessions, skipped) · ${report.days} day${report.days === 1 ? "" : "s"} · measured by WorkTrust on arrival${report.first ? ` · ${report.first} … ${report.last}` : ""}`);
  if (!report.days) { say("  Nothing to send: every day of the copy is already among this computer's own sessions."); return; }
  say("  Hours reconstructed from the copy's own clocks: shown with their origin, never verified hours. Never text.");
  if (has("dry-run")) { say("  Dry run: nothing was sent."); return; }
  if (!has("history") && !(await ask("Send it as history (reconstructed hours per day; never text)?", false))) { say(`  Not sent. Send it later with: npx worktrust history --from-folder ${dir}`); return; }
  const sent = await sendShown(paths, ["--history", "--from-folder", dir], key.token, env);
  say(sent.code === 0 ? "  ✓ Sent as history. It shows in WorkTrust as reconstructed, from a copied session folder, never as verified hours; a line already received is kept once." : `  Not all of it arrived. Run npx worktrust history --from-folder ${dir} again: a line already received is kept once.`);
  if (sent.code !== 0) { const answered = doorAnswer(sent.out); if (answered) say(answered); }
}

/**
 * CODEX WAKES THE HOOK ON A YES (owner, 2026-10-04). Codex has no hook settings: it runs ONE `notify`
 * program at the end of every turn, named on a top-level line of ~/.codex/config.toml. Without it
 * Codex sessions are still swept whenever the Claude Code hook runs; with it they arrive when Codex
 * works alone. Asked by `connect` and by `update`; Enter, --yes and a closed terminal mean No; `--codex` says yes in advance. Only a
 * WorkTrust line is ever replaced or removed: another program's notify belongs to the person, and
 * Codex takes one. The file is kept beside itself before it is changed.
 */
const CODEX_CONFIG = join(homedir(), ".codex", "config.toml");
const isOurNotify = (text) => /--codex-notify/.test(text) && /worktrust|log-session\.mjs/i.test(text);

/** The top-level `notify = [...]` of a Codex config (it may span lines), or where one would go: before the first table. */
function codexNotify() {
  let toml = "";
  try { toml = readFileSync(CODEX_CONFIG, "utf8"); } catch { /* none yet */ }
  const rows = toml === "" ? [] : toml.split("\n");
  for (let at = 0; at < rows.length; at += 1) {
    if (/^\s*\[/.test(rows[at])) return { rows, at: -1, end: -1, insert: at };
    if (/^\s*notify\s*=/.test(rows[at])) {
      let end = at;
      while (!rows[end].includes("]") && end < rows.length - 1) end += 1;
      return { rows, at, end, text: rows.slice(at, end + 1).join("\n") };
    }
  }
  return { rows, at: -1, end: -1, insert: rows.at(-1) === "" ? rows.length - 1 : rows.length };
}

function writeCodex(rows) {
  if (existsSync(CODEX_CONFIG)) copyFileSync(CODEX_CONFIG, `${CODEX_CONFIG}.worktrust-backup`);
  writeFileSync(CODEX_CONFIG, rows.join("\n"));
}

async function offerCodex() {
  if (!existsSync(join(homedir(), ".codex"))) { if (command === "codex") say("  Codex is not on this computer (no ~/.codex)."); return; }
  const viaBridge = existsSync(STABLE);
  const hookFile = STABLE;
  if (!existsSync(hookFile)) { say("  Couple this computer first: npx worktrust"); return; }
  const desired = () => `notify = [${(viaBridge ? [NODE, ...NODE_ARGS, STABLE, "hook", "--codex-notify"] : [NODE, ...NODE_ARGS, hookFile, "--codex-notify"]).map((part) => JSON.stringify(part)).join(", ")}]`;
  let want = desired();
  const found = codexNotify();
  say();
  if (found.text === want) { say("  ✓ Codex already wakes the session hook at the end of every turn."); return; }
  if (found.text && !isOurNotify(found.text)) {
    say("  Codex already runs another program at the end of each turn (notify in ~/.codex/config.toml).");
    say("  Codex takes one, so it stays as it is; Codex sessions are still sent whenever the Claude Code hook runs.");
    return;
  }
  // AGREED BEFORE (0.10.30): WorkTrust's own line, already said yes to, whose launcher path moved: refreshed without a question.
  const agreed = await consent(), known = Boolean(found.text) && agreed.has("codex-notify");
  if (known) say(`  ✓ Codex wakes the session hook: refreshed (${agreed.said("codex-notify")}).`);
  else {
    say("  Codex can wake the session hook at the end of every turn, so Codex work arrives without Claude Code running:");
    say(`    ${found.text ? "↻" : "+"} ${CODEX_CONFIG} → ${want}`);
  }
  if (has("dry-run")) { say("  Dry run: nothing was written."); return; }
  if (!known && !has("codex") && has("yes")) { say("  Not set (skipped: new, run without --yes to decide)."); return; }
  if (!known && !has("codex") && !(await ask("Let Codex wake the session hook?", false))) { agreed.drop("codex-notify"); say("  Not set. npx worktrust update asks again."); return; }
  await prepareBundledRuntime(); want = desired();
  const rows = [...found.rows];
  if (found.text) rows.splice(found.at, found.end - found.at + 1, want);
  else rows.splice(found.insert, 0, ...(found.insert < rows.length && rows[found.insert] !== "" ? [want, ""] : [want]));
  if (rows.at(-1) !== "") rows.push("");
  writeCodex(rows);
  agreed.agree("codex-notify", has("codex") ? "flag" : "typed");
  say(known ? "    Restart Codex to pick it up; the earlier file is kept as config.toml.worktrust-backup." : "  ✓ Codex wakes the session hook. Restart Codex to pick it up; the earlier file is kept as config.toml.worktrust-backup.");
}

/**
 * ANTIGRAVITY WAKES THE HOOK ON A YES (owner, 2026-10-04), the way Codex does. Antigravity (the 2.0 app,
 * the `agy` CLI, the IDE) reads named hooks from ~/.gemini/config/hooks.json, each with its events
 * (antigravity.google/docs/hooks/). This adds one hook named `worktrust` with a single Stop command, merged
 * into whatever else the file holds, the file kept beside itself first. Enter, --yes and a closed
 * terminal mean No; `--antigravity` says yes in advance. Without it, Antigravity conversations are still
 * swept whenever another client's hook runs.
 */
const AGY_HOOKS = join(homedir(), ".gemini", "config", "hooks.json");
const antigravityHere = () => ["config", ...readdirSafe(join(homedir(), ".gemini")).filter((name) => /^antigravity/.test(name))].some((name) => existsSync(join(homedir(), ".gemini", name)));
function readdirSafe(dir) { try { return readdirSync(dir); } catch { return []; } }
/** The hooks file as an object; null when it exists and is not JSON, which is never overwritten. */
function agyHooks() {
  if (!existsSync(AGY_HOOKS)) return {};
  try { const parsed = JSON.parse(readFileSync(AGY_HOOKS, "utf8") || "{}"); return parsed && typeof parsed === "object" && !Array.isArray(parsed) ? parsed : null; } catch { return null; }
}
function writeAgyHooks(hooks) {
  mkdirSync(dirname(AGY_HOOKS), { recursive: true });
  if (existsSync(AGY_HOOKS)) copyFileSync(AGY_HOOKS, `${AGY_HOOKS}.worktrust-backup`);
  writeFileSync(AGY_HOOKS, `${JSON.stringify(hooks, null, 2)}\n`);
}
async function offerAntigravity() {
  if (!antigravityHere()) { if (command === "antigravity") say("  Antigravity is not on this computer (no ~/.gemini/config or ~/.gemini/antigravity*)."); return; }
  if (!existsSync(STABLE)) { say("  Couple this computer first: npx worktrust"); return; }
  const desired = () => ({ enabled: true, Stop: [{ type: "command", command: `"${NODE}" ${NODE_ARGS.map(arg => JSON.stringify(arg)).join(" ")}${NODE_ARGS.length ? " " : ""}"${STABLE}" hook --antigravity-stop`, timeout: 10 }] });
  let want = desired();
  const hooks = agyHooks();
  say();
  if (hooks === null) { say(`  ${AGY_HOOKS} is not readable JSON, so it is left as it is; Antigravity sessions are still sent whenever another hook runs.`); return; }
  if (JSON.stringify(hooks.worktrust) === JSON.stringify(want)) { say("  ✓ Antigravity already wakes the session hook when its agent stops."); return; }
  // AGREED BEFORE (0.10.30): WorkTrust's own hook, already said yes to, whose launcher path moved: refreshed without a question.
  const agreed = await consent(), known = Boolean(hooks.worktrust) && agreed.has("antigravity-stop");
  if (known) say(`  ✓ Antigravity wakes the session hook: refreshed (${agreed.said("antigravity-stop")}).`);
  else {
    say("  Antigravity can wake the session hook when its agent stops, so Antigravity work arrives without Claude Code running:");
    say(`    ${hooks.worktrust ? "↻" : "+"} ${AGY_HOOKS} → worktrust: Stop runs ${want.Stop[0].command}`);
  }
  if (has("dry-run")) { say("  Dry run: nothing was written."); return; }
  if (!known && !has("antigravity") && has("yes")) { say("  Not set (skipped: new, run without --yes to decide)."); return; }
  if (!known && !has("antigravity") && !(await ask("Let Antigravity wake the session hook?", false))) { agreed.drop("antigravity-stop"); say("  Not set. npx worktrust update asks again."); return; }
  await prepareBundledRuntime(); want = desired();
  writeAgyHooks({ ...hooks, worktrust: want });
  agreed.agree("antigravity-stop", has("antigravity") ? "flag" : "typed");
  say(`  ${known ? "  Restart" : "✓ Antigravity wakes the session hook. Restart"} Antigravity to pick it up${existsSync(`${AGY_HOOKS}.worktrust-backup`) ? "; the earlier file is kept as hooks.json.worktrust-backup" : ""}.`);
}
/** Disconnect takes the hook named worktrust out of Antigravity's hooks, and nothing else. */
function removeAntigravityHook() {
  const hooks = agyHooks();
  if (!hooks?.worktrust) return false;
  delete hooks.worktrust;
  writeAgyHooks(hooks);
  return true;
}

/** Disconnect takes WorkTrust's notify line out, never another program's: the hook it named is about to be deleted. */
function removeCodexNotify() {
  const found = codexNotify();
  if (!found.text || !isOurNotify(found.text)) return false;
  const rows = [...found.rows];
  rows.splice(found.at, found.end - found.at + 1);
  writeCodex(rows);
  return true;
}

async function disconnect() {
  say();
  say(`  WorkTrust · disconnect ${hostname().replace(/\.local$/i, "")}`);
  say();
  const paths = await scripts();
  const plan = await run(paths["setup-mcp.mjs"], ["--remove"], PLACEHOLDER, true);
  say("  1. The WorkTrust door comes out of every AI app here:");
  for (const line of planLines(plan.out)) say(line);
  say("  2. The session hook comes out of ~/.claude/settings.json (and Codex's notify line and Antigravity's worktrust hook, when WorkTrust set them), credentials are removed (an encrypted empty slot keeps the OS-vault preference), and so is the record of what you agreed to (consent.json)");
  say("     but for one note of which account this computer fed (masked), so a later coupling by another account starts clean.");
  say(`  3. ${DISCONNECT_ENDS}: first, while this computer still holds the key, so it works nowhere any more.`);
  say(`  ${DISCONNECT_KEEPS}`);
  say();
  if (has("dry-run")) { say("  Dry run: nothing was changed."); return; }
  if (!(await ask("Continue?"))) { say("  Stopped. Nothing was changed."); return; }
  // THE KEY ENDS FIRST (0.11.34; owner 2026-12-08): through its own door (api/cli/end), signed by this computer's device key.
  let key = null; try { key = keyStore.load(); } catch { key = null; }
  const ended = await endOwnKey(key);
  await critical(async () => { // ONE WRITE STEP (0.11.12): doors, hook, credentials, consent and the copies; a stop waits for its end
  await run(paths["setup-mcp.mjs"], ["--remove", "--write"], PLACEHOLDER);
  await run(paths["log-session.mjs"], ["--uninstall", "--purge"], PLACEHOLDER);
  // 0.10.15: the WorkTrust mod goes with the coupling, and what it counted with it.
  try { const mod = await import(pathToFileURL(paths["claude-mod.mjs"]).href); if (mod.modInstalled()) { mod.uninstallMod(); say("  ✓ The WorkTrust mod is out of Claude Code, and what it counted is deleted."); } } catch { /* never installed */ }
  if (removeCodexNotify()) say("  ✓ Codex no longer wakes the session hook.");
  if (removeAntigravityHook()) say("  ✓ Antigravity no longer wakes the session hook.");
  if (removeCommand()) say("  ✓ The worktrust command is removed (~/.local/bin/worktrust).");
  // NOTHING HERE STOPS A DISCONNECT HALF WAY (0.11.34; the owner's MacBook, 2026-12-08: 0.11.33 died at keyStore.erase()
  // after the purge, KEY_STORE_BUSY under a lock nobody held, and the launcher called it a verification failure). The note,
  // then the credential: erased when the store allows it, else the file itself goes; the key already ended above.
  try { previousNote.save(key); } catch { /* the note is a courtesy for a later coupling */ }
  eraseKeyFile();
  try { rmSync(KEY_CHECK_FILE, { force: true }); } catch { /* gone */ }
  eraseConsent(); // 0.10.30: what was agreed goes with the coupling; a later connect asks again

  // Everything of ours on this computer goes; the folder too, when nothing else is left in it.
  for (const name of [STABLE_FILE, ...SCRIPTS.map((script) => join(HOME_DIR, downloaded(script))), join(HOME_DIR, "pinned")]) { try { rmSync(name); } catch { /* gone */ } }
  try { rmSync(HOME_DIR, { recursive: false }); } catch { /* not empty, or gone */ }
  });
  say();
  say(ended === "ended" ? "  ✓ The key ended in WorkTrust; it works nowhere any more."
    : ended === "already" ? "  ✓ WorkTrust had already ended this key."
    : ended === "none" ? "  ✓ This computer held no WorkTrust key."
    : `  ! ${ended === "unbound" ? "This older key is not bound to this computer, so it cannot end itself" : ended === "unavailable" ? "This WorkTrust does not end a key from the CLI yet" : "WorkTrust could not be reached"}, so the key was not ended there: end it in WorkTrust → Sources → this computer → End coupling.`);
  say("  ✓ Disconnected. This computer is out of WorkTrust; your account, your passport and your hours are as they were.");
}
/** THE DISCONNECT'S WORDS, ONCE (0.11.34): the screen and the menu's row say the same (cli-menu.mjs DISCONNECT_INFO). */
const DISCONNECT_ENDS = "The key ends in WorkTrust";
const DISCONNECT_KEEPS = "Disconnect does not sign you out of WorkTrust and does not touch your passport or your hours: it only takes this computer out.";
/** End this computer's own key in WorkTrust → ended | already | none | unbound | unavailable (no door yet) | unreachable. Never throws. */
async function endOwnKey(key) {
  if (!key?.token) return "none";
  if (!key.device) return "unbound";
  try {
    const url = `${new URL(key.url).origin}/api/cli/end`, body = "{}";
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.token}`, "user-agent": `worktrust-cli/${CLI_VERSION}`, ...proof(key.device, url, body, key.devicePq) }, body, redirect: "error", signal: AbortSignal.timeout(8000) });
    if (response.status === 404) return "unavailable"; // a WorkTrust before release 79 has no such door yet
    const answer = response.ok ? await response.json().catch(() => null) : null;
    return answer?.ended === true ? (answer.already ? "already" : "ended") : "unreachable";
  } catch { return "unreachable"; }
}
/**
 * THE `worktrust` COMMAND (0.11.34; owner 2026-12-08: "stop typing npx worktrust"). On a yes at the end of connect (Enter is
 * yes), a four-line shell script in ~/.local/bin/worktrust that runs the RETAINED, VERIFIED release this CLI installed in
 * ~/.worktrust/verified: its launcher checks every file against the pinned release key on each start. `update` points it at
 * the release it installs; disconnect removes it. A file of that name that is not ours is never touched. Not on Windows.
 */
const COMMAND_MARK = "# worktrust-command: runs the retained, verified WorkTrust release (npx worktrust disconnect removes it)";
const commandFile = () => join(homedir(), ".local", "bin", "worktrust");
const ourCommand = () => { try { return readFileSync(commandFile(), "utf8").includes(COMMAND_MARK); } catch { return false; } };
const shellQuote = (text) => `'${String(text).replace(/'/g, "'\\''")}'`;
function writeCommand() {
  const file = commandFile(), temporary = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(temporary, `#!/bin/sh\n${COMMAND_MARK}\nexec ${[NODE, ...NODE_FLAGS, ...NODE_ARGS, STABLE].map(shellQuote).join(" ")} "$@"\n`, { mode: 0o755 });
  renameSync(temporary, file);
}
/** After connect: offer it (or bring ours onto this release). → nothing; never fails the coupling. */
async function offerCommand() {
  if (OS === "windows" || has("dry-run") || !existsSync(STABLE)) return;
  try {
    if (existsSync(commandFile()) && !ourCommand()) { say("  ~/.local/bin/worktrust is another program's: left as it is."); return; }
    if (!ourCommand() && !(await ask("Install the `worktrust` command for you (~/.local/bin), so `worktrust` replaces `npx worktrust`?", true))) return;
    writeCommand();
    say("  ✓ worktrust is a command now: it runs this computer's verified release, and update keeps it on the newest.");
    const dir = dirname(commandFile());
    if (!String(process.env.PATH ?? "").split(":").includes(dir)) say(`    ${dir} is not on your PATH yet: add  export PATH="$HOME/.local/bin:$PATH"  to your shell's profile, then open a new terminal.`);
  } catch { say("  ! The worktrust command could not be written; npx worktrust works as before."); }
}
/** `update` keeps ours on the release it just installed; one it did not write is never touched. */
function refreshCommand() { try { if (OS !== "windows" && ourCommand() && existsSync(STABLE)) writeCommand(); } catch { /* npx worktrust still works */ } }
/** disconnect: ours goes; another program's stays. → whether it went. */
function removeCommand() { try { if (ourCommand()) { rmSync(commandFile()); return true; } } catch { /* left */ } return false; }
/** The credential goes: the store's erase (it keeps an encrypted empty slot), tried three times, else the file itself. */
function eraseKeyFile() {
  for (let tries = 0; tries < 3; tries += 1) { try { keyStore.erase(); return; } catch { /* a live writer: the store waited; once more */ } }
  try { rmSync(KEY_FILE, { force: true }); } catch { /* nothing more can be done here */ }
}

/**
 * THE WORKTRUST MOD FOR CLAUDE CODE (0.10.15, owner 2026-10-16; claude-mod.mjs, docs/CLAUDE-CODE-MOD.md). The person turns
 * it on and off here; nothing else installs it. On: Claude Code (2.1.287 or later) loads it in every session, and it
 * counts, per session and day, what a transcript cannot show. Its counts stay in ~/.worktrust/claude-mod-counts until
 * the session hook reports that session's stretch, beside the rest; they reach the person's own mirror, never a score.
 */
async function mod() {
  const paths = await scripts();
  const kit = await import(pathToFileURL(paths["claude-mod.mjs"]).href);
  const sub = args[1] ?? "status";
  const on = kit.modInstalled();
  say();
  say(`  WorkTrust mod for Claude Code · ${on ? "on" : "off"}`);
  say();
  if (sub === "install") {
    say("  It runs inside Claude Code and counts, per session and day, what a transcript cannot show:");
    say("    · permission questions put to you, and how often you said yes or no");
    say("    · model requests per effort level, the models that answered, requests sent to another model");
    say("    · the peak context fill and plan-limit use, compactions you asked for or that ran by themselves");
    say("    · subagents and teammates started, and how many mods, MCP servers and own agent types are active");
    say("  Counts only: never a prompt, an answer, a command, a file or a name. It sends nothing itself: your session hook");
    say("  reports the counts with the session, and they show in your own mirror, not on your passport.");
    say(`  It names ~/.worktrust/claude-mod in ~/.claude/settings.json (CLAUDE_CODE_PLUGIN_DIRS), backed up first. Claude Code ${kit.MIN_CLAUDE_CODE} or later.`);
    say();
    if (on && !has("yes")) { kit.installMod(); say("  Already on. Its file is refreshed; nothing else changed."); return; }
    if (!(await ask("Turn it on?"))) { say("  Stopped. Nothing was changed."); return; }
    const done = kit.installMod();
    say(`  ✓ On: ${done.dir}${done.settingsChanged ? " (named in ~/.claude/settings.json)" : ""}. Start a new Claude Code session, or run /reload-plugins in an open one.`);
    say("    In Claude Code, /plugin then shows: 1 mod active · worktrust-measure.");
    return;
  }
  if (sub === "remove" || sub === "uninstall") {
    if (!on) { say("  It is not on. Nothing to remove."); return; }
    if (!(await ask("Turn it off and delete what it counted?"))) { say("  Stopped. Nothing was changed."); return; }
    kit.uninstallMod();
    say("  ✓ Off. It is out of ~/.claude/settings.json and its counts are deleted. Counts already reported stay in your mirror.");
    return;
  }
  say(on ? "  On: Claude Code loads it in every new session. `worktrust mod remove` turns it off." : "  Off. `worktrust mod install` shows what it counts and asks first.");
}

async function status() {
  const door = claudeDoorHere();
  say(door ? `  Claude Code: coupled (${door[1].url ?? "through the local bridge"})` : "  Claude Code: not coupled. Run `npx worktrust connect`.");
  const key = keyStore.load();
  say(`  Credential storage: ${keyStore.protected() ? "OS vault + encrypted local file" : "private local file; use worktrust protect-key after updating"}`);
  say(key ? `  Key: in ${KEY_PLACE}, ${key.device ? (key.pqBound ? "bound to this computer (Ed25519 and post-quantum ML-DSA-65), " : "bound to this computer, ") : ""}last renewed ${String(key.renewedAt ?? "").slice(0, 10) || "never"}` : "  Key: not on this computer (or written into the apps' settings with --direct)");
  if (key) say(key.account ? `  Account: ${key.account}${key.coupledAt ? `, coupled ${String(key.coupledAt).slice(0, 10)}` : ""}` : "  Account: not recorded yet (coupled before 0.6.9; filled in by itself at the next contact with WorkTrust)");
  // THE CONNECTION, ASKED (0.11.34): one check with WorkTrust at most every ten minutes, not kept by status (it only reads);
  // offline is "not checked", never "connected"; a refused or copied key is said plainly and names connect.
  const standing = key ? await keyStanding(key, { keep: false }) : null;
  say(`  Connection: ${standingText(standing, PAINT, key?.coupledAt)}${standing === "refused" || standing === "moved" ? " · npx -y worktrust connect couples this computer" : ""}`);
  say(sessionHookHere() ? "  Session hook: installed" : "  Session hook: not installed");
  if (typeof globalThis.WebSocket !== "function") say(`  Remote Agent: needs Node 22.4 or later (this is ${process.versions.node})`);
  say(`  AI work lines: ${doorLine()}`);
  if (measurePaused()) say(`  Measuring: paused by you in Sources since ${String(measureState()?.since ?? "").slice(0, 10)}; nothing is measured or sent until you turn it on there`);
  // THE LAST UPDATE ON TURN-ON (0.10.37): what happened, in words; the details are in ~/.worktrust/update.log, on this computer only.
  { const state = updateState(); if (state) { const code = (await selfUpdateModule()).updateResult(state);
    const words = { installed: `updated itself to ${state.version}`, current: `already on ${state.version} or newer`, python: "installed with Python: update it with the package manager you installed WorkTrust with", unsupported: "this installation cannot update itself: run npx -y worktrust@latest update", unverified: `${state.version} could not be verified, so nothing was installed`, failed: `the update to ${state.version} did not finish; the CLI stays as it was` };
    say(`  Update when turned on: ${words[code] ?? `to ${state.version}, under way`}${["unverified", "failed"].includes(code) ? " (~/.worktrust/update.log)" : ""}`); } }
  // A TRANSCRIPT THE HOOK COULD NOT READ (0.10.32): the count of its last run that had any, never which file; WorkTrust has the count too.
  { let unread = null; try { unread = JSON.parse(readFileSync(join(HOME_DIR, "sessions.json"), "utf8")).__unreadable ?? null; } catch { /* no state yet */ }
    if (Number(unread?.count) > 0) say(`  Transcripts: ${unread.count} could not be read on ${String(unread.at).slice(0, 10)}; their days are not measured until they can be (WorkTrust was told the count, nothing else)`); }
  if (existsSync(join(homedir(), ".codex"))) { const notify = codexNotify().text ?? ""; say(isOurNotify(notify) ? "  Codex: wakes the session hook" : "  Codex: does not wake the session hook (npx worktrust update asks)"); }
  if (existsSync(join(homedir(), ".hermes"))) { let text = ""; try { text = readFileSync(join(homedir(), ".hermes", "config.yaml"), "utf8"); } catch { /* none */ } say(/worktrust(?:-launch)?\.(?:mjs|py)\\?" hook --hermes/.test(text) ? "  Hermes Agent: wakes the session hook" : "  Hermes Agent: does not wake the session hook (npx worktrust update writes it)"); }
  if (antigravityHere()) say(agyHooks()?.worktrust ? "  Antigravity: wakes the session hook" : "  Antigravity: does not wake the session hook (npx worktrust update asks)");
  say("  Counter: from this release, checked by the official launcher");
  await measuredHere();
}

/**
 * WHAT THIS COMPUTER MEASURES (0.8.3): the last thirty days of its own sessions, as the hook derives them and sends them
 * with each stretch (kinds and counts, never text). Read here by the hook beside this file; nothing is sent to show it.
 */
async function measuredHere() {
  const hook = join(HERE, "log-session.mjs");
  if (!hook) return;
  // Through the CLI's one way of starting a script (never a synchronous child: check-computer-pairing), with no door to send to.
  const read = await busy("Counting what this computer measured", () => run(hook, ["--evidence-summary"], "", true, { WORKTRUST_MCP_URL: "", WORKTRUST_HOOK_INPUT: "" }));
  let m = null;
  try { m = JSON.parse(read.out.trim().split("\n").filter((text) => text.startsWith("{")).pop()); } catch { return; }
  // 0.11.10: the lines are cli-look.mjs's measuredLines (pure; the changed files and the classes now say what they count).
  const { measuredLines } = await import("./cli-look.mjs");
  for (const line of measuredLines(m)) say(line);
  if (m?.stretches) say("  Each AI app's sessions on this computer, counted: npx worktrust look");
}

/**
 * LOOK AT THIS COMPUTER (`npx worktrust look`, 0.11.10; owner, 2026-11-14): per AI app the sessions its own files hold and
 * their first and last day (cli-look.mjs). It reads no key, writes nothing and calls no network: not the registry either
 * (look is not a RELAY_COMMAND). In a person's own terminal (menuWanted) a short list follows, each row a command as a child.
 */
async function look(agentShell) {
  if (!existsSync(join(HERE, "cli-look.mjs"))) fail("worktrust look needs the complete WorkTrust package. Nothing was read.");
  const { lookAt, lookLines, lookNext } = await import("./cli-look.mjs");
  const live = Boolean(process.stderr.isTTY), tell = (words) => process.stderr.write(live ? `\r\x1b[K  ${words}` : `  ${words}\n`);
  tell("Looking for AI apps…");
  const found = lookAt({ progress: (name) => tell(`Reading ${name}…`) });
  if (live) process.stderr.write("\r\x1b[K");
  for (const line of lookLines(found, { columns: process.stdout.columns || 80 })) say(line);
  if (!process.stdin.isTTY || !process.stdout.isTTY) return;
  const menu = await import("./cli-menu.mjs");
  if (!menu.menuWanted({ args: [], env: process.env, stdinTTY: true, stdoutTTY: true, agentShell })) return;
  const runCli = (cliArgs) => new Promise((resolve) => {
    const child = spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", cliArgs)], { stdio: "inherit", env: { ...process.env, WORKTRUST_MENU: "off", WORKTRUST_RELAYED: "1" } });
    child.on("error", () => resolve(1));
    child.on("exit", (code, signal) => resolve(code ?? (signal ? 130 : 1)));
  });
  process.exitCode = await lookNext({ runCli }, { connected: existsSync(KEY_FILE) });
}

/** Claude Code's `cleanupPeriodDays` (its default 30), or null without Claude Code here. Read only: preserve.mjs changes it, on a yes. */
function claudeKeepsDays() {
  if (!existsSync(join(homedir(), ".claude"))) return null;
  try { const days = JSON.parse(readFileSync(join(homedir(), ".claude", "settings.json"), "utf8")).cleanupPeriodDays; return typeof days === "number" ? days : 30; } catch { return 30; }
}

/**
 * KEEP YOUR HISTORY (`npx worktrust@latest preserve`, 2026-10-06): preserve.mjs beside this file, run as it is. Local only: no
 * key, no account, no connection. From a single downloaded file it is not offered, since fetching it would be one.
 */
async function preserve() {
  const script = join(HERE, "preserve.mjs");
  if (!existsSync(script)) fail("preserve runs from the package: npx worktrust@latest preserve");
  const child = spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "preserve.mjs", args.filter((arg) => arg !== "preserve"))], { stdio: "inherit", env: { ...process.env, WORKTRUST_COLLECTOR: `worktrust-cli/${CLI_VERSION}` } });
  const pass = (signal) => { try { child.kill(signal); } catch { /* already gone */ } }; process.on("SIGINT", pass); process.on("SIGTERM", pass); // preserve.mjs stops safely, 130
  track(child);
  process.exitCode = await new Promise((resolve) => child.on("exit", (code, signal) => resolve(code ?? (signal ? 130 : 1))));
}

/**
 * YOUR OWN COMMITS, MEASURED HERE (`npx worktrust git`, 0.10.34; option C, owner 2026-10-29; docs/GITHUB.md). git-commits.mjs
 * reads them with git log and makes the GitHub walk's keys of them on this computer; this file lends it the key, the signed
 * send to the CLI's commits door, the question (Enter is No) and the consent file. Nothing is sent without a typed yes.
 */
function archiveSalt() {
  const file = join(HOME_DIR, "archive-salt");
  try { const kept = readPrivateFile(file)?.trim(); if (/^[0-9a-f]{64}$/.test(kept ?? "")) return kept; } catch { /* first run */ }
  try { ensureHome(); const made = randomBytes(32).toString("hex"); writePrivateFile(file, `${made}\n`); return made; } catch { return null; }
}
async function gitCommits() {
  if (!["git-commits.mjs", "commit-rules.mjs"].every((name) => existsSync(join(HERE, name)))) fail("worktrust git needs the complete WorkTrust npm/Python package. Nothing was read or sent.");
  const { gitMain } = await import("./git-commits.mjs");
  const sub = args.slice(args.indexOf("git") + 1).filter((arg) => !arg.startsWith("--"));
  const local = ["list", "emails", "remove"].includes(sub[0]) || has("dry-run");
  const key = local ? keyStore.load() : await freshKey();
  if (!key && !local) fail("this computer is not coupled. Run `npx worktrust` first.");
  const url = key ? `${new URL(key.url).origin}/api/cli/commits` : null;
  const send = async (body) => {
    if (!key || !url) return null;
    const text = JSON.stringify({ ...body, cli_version: CLI_VERSION });
    try {
      const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.token}`, "user-agent": `worktrust-cli/${CLI_VERSION}`, ...proof(key.device, url, text, key.devicePq) }, body: text, redirect: "error", signal: AbortSignal.timeout(30_000) });
      if (response.status === 200) return await response.json();
      // A fair-use refusal (0.10.34, docs/FAIR-USE.md §2): its own sentence, said as it is; the commits stay for the next run.
      if (response.status === 429 || response.status === 503) {
        const refusal = await response.json().catch(() => null);
        if (typeof refusal?.message === "string") return { refused: { message: refusal.message.slice(0, 400), retryAfter: Number(response.headers.get("retry-after")) || null } };
      }
      return null;
    } catch { return null; }
  };
  process.exitCode = await gitMain(sub, { say, ask, send, consent: await consent(), salt: archiveSalt(), dryRun: has("dry-run") });
}

/**
 * HOURS ONLY, OR ALSO WORK LINES (owner, 2026-10-31, after an engineer: "every session loads ~600 tokens from the WorkTrust
 * MCP"). The passport's hours come from the session hook, which reads the AI apps' own transcripts and needs no door; the
 * door adds only the AI's own `log_work` lines, and loads its instruction (and, in clients that load every tool, its tool
 * definitions) into every session. So the person chooses, here, and the choice is kept in ~/.worktrust/door.json (600):
 * `mcp off` takes the door out of every app and `update` leaves it out; `mcp on` puts it back. The hook runs in both, and
 * names the mode to WorkTrust beside the CLI version (a closed word in its user-agent), so a pause in work lines reads as
 * the person's choice. Turning the door on sends nothing from the off period: work lines are live only, and earlier work
 * goes only through `history`, on the person's yes.
 */
const DOOR_FILE = join(HOME_DIR, "door.json");
const DOOR_MODES = ["hours_only", "work_lines"];
const DOOR_SWITCH = "npx worktrust mcp on / mcp off";
function doorState() { try { const state = JSON.parse(readPrivateFile(DOOR_FILE) ?? "null"); return DOOR_MODES.includes(state?.mode) ? state : null; } catch { return null; } }
function saveDoorState(next) { if (has("dry-run")) return; try { ensureHome(); writePrivateFile(DOOR_FILE, `${JSON.stringify({ ...(doorState() ?? {}), ...next, ...(next.mode && next.mode !== doorState()?.mode ? { since: new Date().toISOString() } : {}) })}\n`); } catch { /* not kept: asked again next time */ } }
const doorOff = () => doorState()?.mode === "hours_only";
/** The mode and the moment it last changed here (whole seconds), so the last change wins against a wish from Sources. */
const doorSaid = () => { const state = doorState(); if (!state) return null; const at = Math.floor(Date.parse(state.since ?? state.asked ?? "") / 1000); return Number.isFinite(at) && at > 0 ? `${state.mode}.${at}` : state.mode; };
const doorModeEnv = () => (doorSaid() ? { WORKTRUST_DOOR_MODE: doorSaid() } : {});
const doorModeAgent = () => `${doorSaid() ? ` worktrust-mode/${doorSaid()}` : ""}${measureSaid() ? ` worktrust-measure/${measureSaid()}` : ""}${updateSaid() ? ` worktrust-update/${updateSaid()}` : ""}`;
const doorLine = () => { const state = doorState(); return state ? `${state.mode === "hours_only" ? "off (hours only)" : "on"}${state.since ? ` since ${String(state.since).slice(0, 10)}` : ""}` : "on (not chosen yet: npx worktrust update asks once)"; };
/** The first question: Enter, --yes and a closed terminal keep the door, as before; --hours-only and --work-lines say it in advance. */
async function chooseDoor() {
  if (has("hours-only")) return "hours_only";
  if (has("work-lines")) return "work_lines";
  say();
  say("  How should your AI apps work with WorkTrust?");
  say("    1  Hours only: the session hook measures your hours; nothing of WorkTrust loads into your sessions");
  say("    2  Also let your AI log finished work: the WorkTrust door in each app, about 40 tokens per session");
  if (has("yes") || has("dry-run") || !process.stdin.isTTY) { say(`  Kept: 2, the door, as before. Switch any time: ${DOOR_SWITCH}`); return "work_lines"; }
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = (await prompt.question("  Which one? [1/2, Enter = 2] ")).trim();
  prompt.close();
  return answer === "1" ? "hours_only" : "work_lines";
}
/**
 * TWO DOORS IN ONE CLAUDE CODE (owner, 2026-10-31). Claude Code also loads the connectors of the person's claude.ai account,
 * so a WorkTrust connector added there arrives beside the local door and its instruction loads twice. The local door is the
 * one to keep (it carries this computer's device key); a claude.ai connector is managed only at claude.ai, so the CLI says
 * where, once. Claude Code records the connectors it has EVER connected (`claudeAiMcpEverConnected`), not the ones on now,
 * and asking `claude mcp list` would start every server; so this is a notice, never a removal and never a claim.
 */
function claudeAiDoor() { try { return (JSON.parse(readFileSync(join(homedir(), ".claude.json"), "utf8")).claudeAiMcpEverConnected ?? []).find((name) => typeof name === "string" && /^claude\.ai .*worktrust/i.test(name)) ?? null; } catch { return null; } }
function doubleDoorNotice(always = false) {
  const connector = claudeAiDoor();
  if (!connector || (!always && doorState()?.noticed)) return;
  say();
  say(doorOff() ? `  ! Claude Code has also been connected to your claude.ai WorkTrust connector ("${connector}"): while it is on there, it still loads in your sessions.`
    : `  ! Claude Code has also been connected to your claude.ai WorkTrust connector ("${connector}"): with the local door, WorkTrust may load twice. Keep the local one (it carries this computer's key).`);
  say("    Remove the other at https://claude.ai/customize/connectors (the CLI cannot change your claude.ai account).");
  if (!always) saveDoorState({ noticed: new Date().toISOString() });
}
/**
 * THE OWNER'S SWITCH IN SOURCES, DONE HERE (owner, 2026-10-31). At a session's start or end the hook asks WorkTrust, with
 * this computer's signed key, whether the owner asked for a mode (at most every ten minutes, three seconds at most, silent
 * on any failure). A wish newer than the last choice made on this computer is done on WorkTrust's own entries in the AI
 * apps, recorded in door.json and reported back beside the version, which settles it; a choice made here later wins.
 * Nothing is printed: the hook's output belongs to the AI app.
 */
async function followDoorWish(key) {
  const state = doorState();
  if (!key.device || (state?.checkedAt && Date.now() - Date.parse(state.checkedAt) < 10 * 60_000)) return;
  let wish = null, doorClock = NaN;
  try {
    const url = new URL("/api/cli/door", key.url).href, body = doorBody(key);
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.token}`, "user-agent": `worktrust-cli/${CLI_VERSION}`, ...proof(key.device, url, body, key.devicePq) }, body, redirect: "error", signal: AbortSignal.timeout(3000) });
    if (response.ok) { wish = await response.json(); doorClock = Date.parse(response.headers.get("date") ?? ""); }
  } catch { /* offline: asked again next time */ }
  saveDoorState({ checkedAt: new Date().toISOString() });
  await keepPhoneApp(wish); await fillAccount(key, wish?.account);
  await followMeasureWish(key, wish);
  await followUpdateWish(key, wish, doorClock);
  if (!DOOR_MODES.includes(wish?.mode) || wish.mode === state?.mode || !(Date.parse(wish.at) > Date.parse(state?.since ?? state?.asked ?? 0))) return;
  const paths = await scripts();
  if (wish.mode === "work_lines") { await prepareBundledRuntime(); await run(paths["setup-mcp.mjs"], ["--remove", "--write"], key.token, true); }
  const done = await run(paths["setup-mcp.mjs"], wish.mode === "hours_only" ? ["--remove", "--write"] : ["--write", "--bridge", STABLE], key.token, true);
  if (done.code !== 0) return;
  saveDoorState({ mode: wish.mode, asked: state?.asked ?? new Date().toISOString() });
  await accepted(key.url, key.token, key.device, doorModeAgent(), key.devicePq);
}
/**
 * A KEY COUPLED BEFORE 0.6.9 FILLS ITS OWN ACCOUNT (CLI 0.11.27; the owner's iMac, 2026-11-26: "Account not recorded: run Check
 * this computer", "connected since not known" for a computer coupled for months). The key records `account`, `accountRef` and
 * `coupledAt` only since 0.6.9, and only `connect` writes them; an update, a renewal and "Check this computer" never did. Until
 * the key holds all three, both door asks send `{"identity":true}` (doorBody) and WorkTrust answers the masked account, its
 * opaque reference and this key's coupling moment (api/cli/door); fillAccount writes ONLY the missing fields, under the renewal
 * lock, into the key just read again, and only while it holds the same token. Nothing is overwritten; offline, an older server
 * or a malformed answer changes nothing. The key then reads as a key coupled today would.
 */
const keyLacksAccount = (key) => !key?.account || !key?.accountRef || !key?.coupledAt;
const doorBody = (key) => (keyLacksAccount(key) ? JSON.stringify({ identity: true }) : "{}");
const accountLabelOk = (v) => typeof v === "string" && v.length <= 80 && /^[^\s@]{0,4}\*\*\*@[^\s@]{0,4}\*\*\*(\.[A-Za-z0-9-]{1,24})?$/.test(v);
const coupledOk = (v) => typeof v === "string" && Number.isFinite(Date.parse(v)) && Date.parse(v) <= Date.now() + 86_400_000;
async function fillAccount(key, account) {
  if (!keyLacksAccount(key) || !account || typeof account !== "object" || has("dry-run")) return;
  const found = { account: accountLabelOk(account.label) ? account.label : null, accountRef: typeof account.ref === "string" && /^[A-Za-z0-9_-]{22}$/.test(account.ref) ? account.ref : null, coupledAt: coupledOk(account.coupledAt) ? new Date(Date.parse(account.coupledAt)).toISOString() : null };
  try {
    await withLock(async () => {
      const now = keyStore.load();
      if (!now || now.token !== key.token) return;
      const missing = Object.fromEntries(Object.entries(found).filter(([field, value]) => value !== null && !now[field]));
      if (Object.keys(missing).length > 0) keyStore.save({ ...now, ...missing });
    });
  } catch { /* not filled: asked again at the next door ask */ }
}
/**
 * THE NEWEST PHONE APP (CLI 0.11.27; owner, 2026-11-26; remote-phone-app.mjs): the door's `phone_app` (the newest build per
 * platform and its link) is kept for the Remote Agent menu's "Update the phone app (QR)", only where Remote Agent is set up.
 * An older server sends none: nothing is kept and no row is shown. Never fails the ask.
 */
async function keepPhoneApp(answer) { try { if (answer?.phone_app) (await import("./remote-phone-app.mjs")).keepNewest(answer.phone_app); } catch { /* not kept: asked again next time */ } }
/**
 * THE ACCOUNT'S TYPE, FOR THE MENU (owner, 2026-11-14; 0.11.10): the same signed ask as followDoorWish, read-only here (no
 * wish is acted on), three seconds at most. `account` is WorkTrust's own answer for this key's owner: `plan` (free | premium,
 * else not known), `remote` (open | premium_required, else not known: only premium_required locks Remote Agent in the menu)
 * and `upgrade`, kept only when it is an address on this key's own WorkTrust. Offline or refused: null, which claims nothing.
 */
async function askAccount(key) {
  if (!key?.device) return null;
  try {
    const url = new URL("/api/cli/door", key.url).href, body = doorBody(key);
    const response = await fetch(url, { method: "POST", headers: { "content-type": "application/json", authorization: `Bearer ${key.token}`, "user-agent": `worktrust-cli/${CLI_VERSION}`, ...proof(key.device, url, body, key.devicePq) }, body, redirect: "error", signal: AbortSignal.timeout(3000) });
    const answer = response.ok ? await response.json() : null, account = answer?.account;
    await keepPhoneApp(answer); await fillAccount(key, account);
    if (!account || typeof account !== "object") return null;
    let upgrade = null; try { const at = new URL(account.upgrade); upgrade = at.origin === new URL(key.url).origin && /^https?:$/.test(at.protocol) ? at.href : null; } catch { upgrade = null; }
    return { plan: ["free", "premium"].includes(account.plan) ? account.plan : null, remoteAccess: ["open", "premium_required"].includes(account.remote) ? account.remote : null, upgrade };
  } catch { return null; }
}
/**
 * CLI ACTIVE, PER COMPUTER (owner, 2026-11-05; 0.10.37). The owner may pause this computer's CLI from Sources: the same answer
 * from api/cli/door carries `measure` (active | paused) and its moment. A wish newer than the last change here is kept in
 * ~/.worktrust/measure.json (0600); while paused the hook measures nothing and sends nothing and the bridge forwards nothing.
 * The state is reported back beside the version as worktrust-measure/<state>.<epoch> (retried until WorkTrust accepted it),
 * which settles the wish; until then Sources says "asked", never "off". Nothing is deleted. A CLI before 0.10.37 never reads
 * the wish and keeps measuring. Turning on installs a newer CLI only through the one-shot instruction below (followUpdateWish).
 */
const MEASURE_FILE = join(HOME_DIR, "measure.json");
const MEASURES = ["active", "paused"];
function measureState() { try { const state = JSON.parse(readPrivateFile(MEASURE_FILE) ?? "null"); return MEASURES.includes(state?.state) ? state : null; } catch { return null; } }
function saveMeasureState(next) { if (has("dry-run")) return; try { ensureHome(); writePrivateFile(MEASURE_FILE, `${JSON.stringify({ ...(measureState() ?? {}), ...next })}\n`); } catch { /* not kept: asked again next time */ } }
const measurePaused = () => measureState()?.state === "paused";
const measureSaid = () => { const state = measureState(); if (!state) return null; const at = Math.floor(Date.parse(state.since ?? "") / 1000); return Number.isFinite(at) && at > 0 ? `${state.state}.${at}` : state.state; };
async function followMeasureWish(key, wish) {
  const here = measureState();
  if (MEASURES.includes(wish?.measure) && wish.measure !== (here?.state ?? "active") && Date.parse(wish.measureAt) > Date.parse(here?.since ?? 0)) saveMeasureState({ state: wish.measure, since: new Date().toISOString(), reported: null });
  const now = measureState();
  if (now && now.reported !== now.since && (await accepted(key.url, key.token, key.device, doorModeAgent(), key.devicePq)) === true) saveMeasureState({ reported: now.since });
}
/**
 * TURNED ON, IT UPDATES ITSELF (owner, 2026-11-05; 0.10.37; SECURITY.md "Updating itself when you turn it on"). When the owner
 * turns CLI active back on in Sources for this computer after it had paused, the door's answer carries ONE instruction:
 * `update: { version, at }`, `at` being that resume (its id). Taken once per id, never while paused, never from a version
 * string alone: it is kept in ~/.worktrust/update.json (0600) and handed to `self-update`, detached, so the hook returns at
 * once. Everything else (the method, a newer version, npm's registry signature and provenance bound to WorkTrust's publish
 * workflow, WorkTrust's own release signature) is decided there (self-update.mjs). The outcome goes back as
 * worktrust-update/<code>.<id> beside the version, a code and never content, which settles the instruction in WorkTrust.
 */
const UPDATE_FILE = join(HOME_DIR, "update.json");
function updateState() { try { const state = JSON.parse(readPrivateFile(UPDATE_FILE) ?? "null"); return Number.isSafeInteger(state?.id) ? state : null; } catch { return null; } }
function saveUpdateState(next) { if (has("dry-run")) return; try { ensureHome(); writePrivateFile(UPDATE_FILE, `${JSON.stringify({ ...(updateState() ?? {}), ...next })}\n`); } catch { /* not kept: no attempt is started */ } }
let updateModule = null;
const selfUpdateModule = async () => (updateModule ??= await import("./self-update.mjs"));
/** The outcome not yet accepted by WorkTrust, as `<code>.<id>`; null while nothing is to be said. */
const updateSaid = () => { const state = updateState(); const code = state && updateModule?.updateResult(state); return code && state.reported !== state.id ? `${code}.${state.id}` : null; };
/** How this CLI was installed, for the one decision: the launcher-verified npm copy, a Python installation, or neither. */
function installMethod() {
  if (moduleExecutable(HERE) !== process.execPath || process.env.WORKTRUST_BUNDLED_PYTHON || process.env.WORKTRUST_BUNDLED_RUNTIME_DIR) return "python";
  return globalThis[Symbol.for("worktrust.verifiedReleaseRoot")] === HERE && existsSync(join(HERE, "package.json")) && existsSync(join(HERE, "package-release.json")) ? "npm" : "unknown";
}
async function followUpdateWish(key, wish, doorClock = NaN, agentEnv = AGENT_ENV) {
  const { updateOffer, updateResult } = await selfUpdateModule();
  const offer = updateOffer(wish?.update), here = updateState();
  // A HOSTILE OR BROKEN ANSWER (security review L3): an id past the door's own clock (its Date header) would outrank every
  // later turn-on; it is refused. One attempt that did not install backs off a day; one under way is left to finish.
  const clock = Number.isFinite(doorClock) ? doorClock : Date.now();
  const outcome = here ? updateResult(here) : null;
  const waiting = here && (outcome === null || (outcome !== "installed" && Date.now() - Date.parse(here.at ?? "") < 24 * 3600_000));
  if (offer && offer.id * 1000 <= clock + 5 * 60_000 && !measurePaused() && !(here && here.id >= offer.id) && !waiting) {
    saveUpdateState({ id: offer.id, version: offer.version, state: "pending", at: new Date().toISOString(), reported: null });
    if (updateState()?.id === offer.id) {
      // Detached, without an agent's markers (this is the owner's act from Sources, not an agent's command), output to nobody.
      const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !agentEnv.includes(name)));
      try { spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", ["self-update"])], { detached: true, stdio: "ignore", env, cwd: HOME_DIR, windowsHide: true }).unref(); } catch { /* reported as failed once stale */ }
    }
  }
  const said = updateSaid();
  if (said && (await accepted(key.url, key.token, key.device, doorModeAgent(), key.devicePq)) === true) saveUpdateState({ reported: Number(said.split(".")[1]) });
}
/** `worktrust self-update`: started by the hook, acts only on an instruction it recorded (update.json, pending). */
async function selfUpdate(agentEnv) {
  const { runSelfUpdate } = await selfUpdateModule();
  const { verifyPackage, installSignedPackage } = await import("./package-integrity.mjs");
  await runSelfUpdate({ home: HOME_DIR, method: installMethod(), current: CLI_VERSION, readState: updateState, saveState: saveUpdateState, verifyPackage, installSignedPackage, nodeArgs: NODE_FLAGS, agentEnv, env: process.env });
}
async function doorCommand(sub) {
  say();
  if (sub !== "off" && sub !== "on") { say(`  AI work lines on this computer: ${doorLine()}`); say("  Your hours are measured by the session hook either way."); say(`  ${DOOR_SWITCH}`); doubleDoorNotice(true); return; }
  const key = await freshKey();
  if (!key) fail("this computer has no WorkTrust key file yet. Run npx worktrust connect.");
  const paths = await scripts();
  await critical(async () => { // ONE WRITE STEP (0.11.12): the doors and the recorded mode; a stop waits for its end
  if (sub === "off") {
    if ((await run(paths["setup-mcp.mjs"], ["--remove", "--write"], key.token)).code !== 0) fail("taking the door out failed; the output above says where. Nothing was recorded.");
    saveDoorState({ mode: "hours_only", asked: doorState()?.asked ?? new Date().toISOString() });
    say("  ✓ Hours only: the WorkTrust door is out of every AI app here, and update leaves it out.");
    say("    The session hook keeps measuring your hours. npx worktrust mcp on brings the door back.");
  } else {
    await prepareBundledRuntime(); ensureHome(); saveStableEntry();
    await run(paths["setup-mcp.mjs"], ["--remove", "--write"], key.token, true);
    if ((await run(paths["setup-mcp.mjs"], ["--write", "--bridge", STABLE], key.token)).code !== 0) fail("coupling the AI apps failed; the output above says where. Nothing was recorded.");
    saveDoorState({ mode: "work_lines", asked: doorState()?.asked ?? new Date().toISOString() });
    say("  ✓ The WorkTrust door is back: your AI can log finished work from now on. Nothing from the time it was off is sent.");
  }
  });
  const reported = await accepted(key.url, key.token, key.device, doorModeAgent(), key.devicePq);
  say(reported === true ? "  ✓ WorkTrust was told the mode (shown under Sources, Devices)." : "  ! Kept here; WorkTrust is told on the next connection.");
  doubleDoorNotice();
  say("  Quit your AI apps completely and open them again.");
}

function help() {
  say("WorkTrust: couple this computer to your record. Metadata only.");
  say();
  say("  worktrust              in your terminal: the menu (every command below, with the short form it runs)");
  say("                         npx -y worktrust skips npm's own \"Ok to proceed?\" question; --no-color (or NO_COLOR) turns colours off");
  say("                         in the menu, Esc stops a running command; typed directly, Ctrl+C stops it, as always");
  say("                         without a terminal, or with any option: couple this computer: show the plan, ask,");
  say("                         approve in your browser (already coupled: shows what is coupled here)");
  say("    --dry-run            the plan only: nothing is written, nothing is sent");
  say("    --yes                no question (the computer is still approved in the browser)");
  say("    --device             no browser here (SSH): type a code on another device");
  say("    --name <name>        the name this computer gets (default: its host name)");
  say("    --direct             put the key in each app's settings instead of the key file");
  say("  worktrust connect      couple again, also when this computer is already coupled (asks first)");
  say("    --replace            yes in advance to coupling a computer that is already coupled");
  say("  worktrust update       this computer onto the newest CLI: same key, no new pairing; what you agreed to before is");
  say("                         refreshed without a question, a new AI app or hook is asked about (--yes: skipped)");
  say("                         already on this version with nothing waiting: says so and changes nothing");
  say("    --force              set everything up again all the same (the repair road)");
  say("    --keep-key-file      keep the key in its private file (update moves it into the OS vault once, and says so)");
  say("    --rebuild            yes in advance to the re-measure update offers after a new version (the plan is still shown)");
  say("    --codex              yes in advance to letting Codex wake the session hook (also for connect)");
  say("    --antigravity        yes in advance to letting Antigravity wake the session hook (also for connect)");
  say("  worktrust history      send this computer's earlier sessions as history (asks first)");
  say("    --resume             retry saved metadata batches, even if source files are gone (asks first)");
  say("    --retry-review       explicitly retry held batches after support resolves their review");
  say("    --rebuild            re-measure them with the current rules; WorkTrust replaces this computer's earlier lines,");
  say("                         day by day, never counting a day twice (shows the plan per AI app, asks first; --dry-run: the plan only)");
  say("    --force-days         with --rebuild: send every day again, also the days WorkTrust holds unchanged, so lines");
  say("                         measured before an app was named per line get their app (every AI app at once)");
  say("    --from-archive [dir] send what your archive (preserve --archive) holds of sessions your AI apps already deleted,");
  say("                         marked as from your archive: a day this computer's key signed as measured, every other day");
  say("                         as reconstructed, never verified hours (shows the plan, asks first)");
  say("    --export <path>      a ChatGPT or Claude data export (the zip, its folder, conversations.json, a conversations part or the manifest) as history:");
  say("                         hours reconstructed from its clocks, shown with their origin, never verified hours (asks first);");
  say("                         on its days the export replaces the product's earlier connector lines (withdrawn, kept)");
  say("    --withdraw-unknown   with --export: yes in advance to withdrawing the earlier lines your connector of that vendor reported for those days under no product");
  say("    --from-folder <dir>  your own copy of an AI app's session folder (a backed-up ~/.claude/projects, ~/.codex/sessions):");
  say("                         days this computer's own sessions lack, reconstructed, never verified hours (asks first)");
  say("  worktrust disconnect   take WorkTrust out of every AI app here (asks first)");
  say("  worktrust status       what is coupled here");
  say("  worktrust look         what your AI apps recorded here: sessions per app and their first and last day; reads only, sends nothing");
  say("  worktrust project      a folder's mode: exclude (nothing read), confidential (hours and tokens count, no name,");
  say("                         branch, path or commit sent) or normal; `project list` shows them (default folder: here)");
  say("  worktrust remote       steer this computer's agents from your phone (opt-in, its own key, never your AI Hours):");
  say("    app | web            approve this computer: with the WorkTrust app (a QR here) | in the browser");
  say("    pair                 link a phone (a QR)          status · pause · resume · disable · phones");
  say("    connections          every phone and browser linked here; disconnect <n|name|fingerprint> | --all closes them");
  say("    projects · roots     the folders a phone may steer an agent in; roots open the git projects inside them");
  say("    modes allow|deny edit|auto   the agent modes a phone may start (default: manual and plan)");
  say("  worktrust mail         e-mail through this computer for your phone (accounts in this computer's keychain):");
  say("    accounts · status    the accounts here     add outlook <address> · remove <address>");
  say("  worktrust mcp off      hours only: the WorkTrust door out of every AI app here, nothing of it in your sessions;");
  say("                         the session hook keeps measuring your hours, and update leaves the door out");
  say("  worktrust mcp on       the door back in, so your AI can log finished work (about 40 tokens per session)");
  say("  worktrust mcp          which of the two this computer is in");
  say("  worktrust protect-key  move credential protection into the OS vault (asks first); connect and update do it by");
  say("                         themselves where the vault is there, and this is the retry when it was not");
  say("  worktrust orchestration report --file recording.jsonl   inspect local agent metadata; sends nothing");
  say("  worktrust mod          the WorkTrust mod for Claude Code: what it counts, and whether it is on");
  say("    install              turn it on: counts permission answers, effort levels, context peaks and subagents (asks first)");
  say("    remove               turn it off and delete what it counted");
  say("  worktrust git          send your own commits, measured on this computer: counts and kinds, never a file name,");
  say("                         a message, code or the commit's id (asks once, with the list of repositories; Enter is No)");
  say("    add <folder>         offer one more repository        remove <folder>   read nothing more from it");
  say("    list                 what is offered and agreed       emails add <e-mail>   another author e-mail of yours");
  say("  worktrust preserve     keep your AI history: the report, then the settings and a local archive, each on your yes");
  say("    --apply              keep them: asks per change, backs the file up first (--yes: no question)");
  say("    --archive [dir]      a local, metadata-only, hash-chained record of the measured days (~/AI-Evidence)");
  say("    --verify [dir]       check that record: every hash, the chain, each day's root and signature");
  say("    --summary [dir]      hours, tokens per model, cache share and parallel sessions, counted from that record");
  if (agentGuard) { say(); for (const line of agentGuard.AGENT_NOTICE) say(`  ${line}`); }
}

// THE BARE COMMAND COUPLES (owner, 2026-10-03: "zo kort mogelijk"). `npx worktrust` on a computer
// An existing key shows the current coupling; no key starts the pairing plan.
// AN AGENT DOES NOT RUN WORKTRUST FOR A PERSON (owner, 2026-10-08; AGENTS.md). The commands that change what this
// computer sends, couples or rebuilds are the person's to run in their own terminal: in an AI agent's shell they stop
// before anything is read or written, --yes included. The hook and the MCP bridge are started by the agent's client
// itself and stay as they are; `status` only reads.
async function main() {
if (!moduleArgs || !moduleExecutable || !createCredentialStore) fail("Use the complete WorkTrust package from npm/PyPI or the signed preservation kit; individual scripts cannot run.");
if (Number(process.versions.node.split(".")[0]) < 18) fail("needs Node 18 or later (fetch is built in from 18).");
// `self-update` is never an agent's either: the hook starts it without the markers, on the owner's turn-on in Sources.
const PERSON_ONLY = new Set(["default", "connect", "update", "history", "disconnect", "preserve", "codex", "antigravity", "sources", "web", "import", "orchestration", "mod", "protect-key", "git", "self-update"]);
const agentShell = AGENT_ENV.find((name) => process.env[name] && process.env[name] !== "0");
// `mcp off` and `mcp on` change what this computer's AI apps load: the person's. Bare `mcp` stays the bridge the apps start.
const doorSwitch = command === "mcp" && ["off", "on"].includes(args[args.indexOf("mcp") + 1]);
// Remote control (2026-11-07) is the person's act at the keyboard: an agent cannot enable, pair, extend or run its own leash; `remote status` only reads.
const remoteAct = command === "remote" && args[args.indexOf("remote") + 1] !== "status";
// A project's mode is the person's (2026-11-09): an agent could otherwise set a confidential folder back to normal; `project list` only reads.
const projectAct = command === "project" && ![undefined, "list"].includes(args[args.indexOf("project") + 1]);
// E-mail (2026-11-24, MAIL.md) is the person's: an agent neither reads which accounts are here nor adds or removes one.
// 0.11.34 (owner, 2026-12-08; docs/AGENT-GUARD.md §2, agent-guard.mjs): a command that sends to, replaces in or changes what feeds
// the record also stops, in the account's own home, under an AI agent's process (its markers unset) or with no terminal on stdin
// and stdout. The two signals are the person's terminal, not a proof: the server stays the control.
const personAct = PERSON_ONLY.has(command) || doorSwitch || remoteAct || projectAct || command === "mail";
const guard = personAct && !agentShell ? agentGuard : null;
const notPerson = !personAct ? null : agentShell ? { why: "marker", name: agentShell }
  : guard?.notThePerson({ record: guard.recordAct(command, args), ownHome: homedir() === userInfo().homedir, stdinTTY: process.stdin.isTTY === true, stdoutTTY: process.stdout.isTTY === true }) ?? null;
if (notPerson) {
  say();
  const name = `worktrust${command === "default" ? "" : ` ${command}`}`;
  if (notPerson.why === "terminal") say(`  ${name} sends to or changes your WorkTrust record, so it is run by the person, in their own terminal (here stdin and stdout are not a terminal).`);
  else say(`  ${name} is run by the person, in their own terminal, never by an AI agent for them (${notPerson.why === "marker" ? "this shell is an agent's" : "it runs under an AI agent's process"}: ${notPerson.name}).`);
  say("  Nothing was read, sent or changed. See AGENTS.md in the package: https://www.npmjs.com/package/worktrust");
  return (process.exitCode = 3);
}

/** Interactive version notice only. Registry metadata is not a trusted signed release catalogue, and a notice never
 * installs. Hooks, bridge and offline preserve never check. Installation remains with the person's package manager, with
 * one exception the notice never drives: the owner's turn-on in Sources (followUpdateWish, self-update.mjs, SECURITY.md).
 */
const RELAY_COMMANDS = new Set(["default", "connect", "update", "history", "status", "disconnect", "codex", "antigravity"]);
const semverNewer = (a, b) => { const x = a.split(".").map(Number), y = b.split(".").map(Number); for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
async function newestVersion() {
  try {
    const response = await fetch(process.env.WORKTRUST_REGISTRY_URL || "https://registry.npmjs.org/worktrust/latest", { signal: AbortSignal.timeout(2000), headers: { accept: "application/json" } });
    if (!response.ok) return null;
    const version = (await response.json())?.version;
    return typeof version === "string" && /^\d+\.\d+\.\d+$/.test(version) ? version : null;
  } catch { return null; }
}
async function relayToNewest() {
  if (process.env.WORKTRUST_RELAYED === "1" || !RELAY_COMMANDS.has(command) || !process.stdin.isTTY || !process.stdout.isTTY) return;
  const latest = await newestVersion();
  if (!latest || !semverNewer(latest, CLI_VERSION)) return;
  say(`  WorkTrust ${latest} is available. Automatic execution is paused until signed release verification is configured.`);
  say("  Update explicitly using the package manager you installed with. This invocation keeps its current version.");
}
// THE MENU (0.11.7, owner 2026-11-12): bare `npx worktrust` in a person's own terminal, nowhere else (cli-menu.mjs menuWanted:
// both ends a terminal, no argument, not relayed, not a hook or the MCP door, not an agent's shell, WORKTRUST_MENU not off).
// Each item runs one direct command as a child of this CLI, the terminal handed over and the menu kept out of it.
if (command === "default" && BUNDLED && (await import("./cli-menu.mjs")).menuWanted({ args, env: process.env, stdinTTY: Boolean(process.stdin.isTTY), stdoutTTY: Boolean(process.stdout.isTTY), agentShell })) {
  try { keyStore.load(); }
  catch { fail("The local WorkTrust key file is unsafe or damaged, or the OS vault is locked or unavailable. Unlock your OS vault and retry. Do not delete the key file or reset the keychain."); }
  let latest, latestKnown = false; // 0.11.9: whether the registry answered at all (no answer is not "up to date")
  let account = null, accountAt = 0; // 0.11.10: the account's type and Remote Agent's access, asked again after a minute or an upgrade
  // STOP WITH ESC (0.11.12, cli-stop.mjs): the child gets a channel to the menu. A command that asks questions reads Esc
  // itself while it is busy and asks the menu to stop it; for one that only reads, the menu reads the keys. Either way the
  // menu stops it (SIGINT, SIGTERM, SIGKILL as the last resort) and answers STOPPED, which runShown turns into one line.
  // The channel only where the child is Node itself (the Python launcher would not pass it on): elsewhere, as before.
  const stoppable = Boolean(superviseChild) && moduleExecutable(HERE) === process.execPath;
  const runCli = (cliArgs) => new Promise((resolve) => {
    const keys = readsOnly(cliArgs) ? { WORKTRUST_MENU_KEYS: "menu" } : {};
    // 0.11.34 (cli-stop.mjs menuChildPlace): Update and Connect run from home, without what npx added for the folder it was typed in.
    const place = menuChildPlace(cliArgs, { cwd: process.cwd(), home: homedir(), env: process.env });
    const child = spawn(moduleExecutable(HERE), [...moduleArgs(HERE, "worktrust.mjs", cliArgs)], { cwd: place.cwd, stdio: stoppable ? ["inherit", "inherit", "inherit", "ipc"] : "inherit", env: { ...place.env, WORKTRUST_MENU: "off", WORKTRUST_RELAYED: "1", ...(stoppable ? { WORKTRUST_MENU_CHILD: "1", ...keys } : {}), ...(has("no-color") || has("no-colour") ? { NO_COLOR: "1" } : {}) } });
    const watch = stoppable ? superviseChild(child) : null;
    const release = watch && keys.WORKTRUST_MENU_KEYS ? menuKeys(process.stdin, { onEsc: watch.stop, onCtrlC: () => { try { child.kill("SIGINT"); } catch { /* gone */ } } }) : () => {};
    child.on("error", () => { release(); resolve(1); });
    child.on("exit", (code, signal) => { release(); resolve(watch?.stopped() ? STOPPED : code ?? (signal ? 130 : 1)); }); // stopped by Ctrl+C: 130, which the first menu reads as cancelled
  });
  const state = async () => {
    if (latest === undefined) { const v = await newestVersion(); latestKnown = v !== null; latest = v && semverNewer(v, CLI_VERSION) ? v : null; }
    let key = null; try { key = keyStore.load(); } catch { key = null; }
    if (key && Date.now() - accountAt > 60_000) { account = await askAccount(key); accountAt = Date.now(); try { key = keyStore.load() ?? key; } catch { /* as read */ } } // 0.11.27: the ask may just have filled an older key's account
    // `installed` is read again at every ask (0.11.8): the menu's Update item says "up to date" the moment an update ends.
    // THE SUMMARY'S FACTS (0.11.9): what this computer's own files say, never the key: its name, the day it was coupled, whether
    // the session hook stands in Claude Code's settings, and how many AI apps' doors the person agreed to (the consent record).
    let apps = null; try { apps = Object.keys(JSON.parse(readPrivateFile(CONSENT_FILE) ?? "null")?.entries ?? {}).filter((name) => name.startsWith("door:")).length; } catch { apps = null; }
    // THE KEY'S STANDING (0.11.34): one check with WorkTrust at most every ten minutes (keyStanding); offline is "not checked".
    const standing = key ? await keyStanding(key) : null;
    return { version: CLI_VERSION, installed: stableVersion(), latest, latestKnown, connected: Boolean(key), standing, account: key?.account ?? null, door: doorOff() ? "off" : "on",
      host: hostname().replace(/\.local$/i, ""), since: key?.coupledAt ?? null, hook: sessionHookHere(), apps,
      plan: key ? account?.plan ?? null : null, remoteAccess: key ? account?.remoteAccess ?? null : null, upgrade: key ? account?.upgrade ?? null : null };
  };
  const openUrl = (url) => { openBrowser(url); accountAt = 0; }; // after an upgrade, the next read asks the account again
  return (await import("./cli-menu.mjs")).runMenu({ runCli, state, openUrl });
}
if (await relayToNewest()) return;

if (!["version", "help", "preserve", "project", "look"].includes(command)) { // 0.11.10: look reads no key (it reads, prints and writes nothing)
  try { keyStore.load(); }
  catch { fail("The local WorkTrust key file is unsafe or damaged, or the OS vault is locked or unavailable. Upload stopped. Unlock your OS vault and retry. Do not delete the key file or reset the keychain."); }
}
if (command === "version") say(CLI_VERSION);
else if (command === "default") { if (keyStore.load()) await again(); else await connect(); }
else if (command === "mcp" && (doorSwitch || args[args.indexOf("mcp") + 1] === "status" || (process.stdin.isTTY && process.stdout.isTTY))) await doorCommand(args[args.indexOf("mcp") + 1]);
else if (command === "mcp") await bridge();
else if (command === "hook") await hook();
else if (command === "connect") await connect();
else if (command === "update") await update();
else if (command === "self-update") await selfUpdate(AGENT_ENV);
else if (command === "protect-key") await protectKey();
else if (command === "history") await history();
// NOT FROM THE TERMINAL (owner, 2026-10-04): an ACCOUNT is connected under Sources in the app, where the
// page also says what is already connected: Claude and ChatGPT on the web and their earlier
// conversations, GitHub, Vercel, Supabase and Hugging Face. The CLI does what happens on this
// computer. The old words still answer, with the address.
else if (command === "sources" || command === "web" || command === "import") { say(); say(`  Claude and ChatGPT on the web, their earlier conversations, GitHub, Vercel, Supabase and Hugging Face`); say(`  are connected in WorkTrust, under Sources: ${new URL("/sources", ORIGIN)}`); }
// CODEX IS ASKED BY CONNECT AND BY UPDATE (owner, 2026-10-04): a person knows those two. `codex` stays, unlisted,
// as plumbing like `mcp` and `hook`: the one question alone, which is also what check-cli-package runs on real configs.
else if (command === "codex") await offerCodex();
else if (command === "antigravity") await offerAntigravity();
else if (command === "disconnect") await disconnect();
else if (command === "status") await status();
else if (command === "look") await look(agentShell);
else if (command === "project") { if (!projectCommand) fail("worktrust project needs the complete WorkTrust package. Nothing was changed."); projectCommand(args.slice(args.indexOf("project") + 1).filter((arg) => !arg.startsWith("--")), { say, fail }); }
else if (command === "remote") await (await import("./remote-cli.mjs")).remoteCommand(args.slice(args.indexOf("remote") + 1).filter((a, i, all) => !a.startsWith("--") && !(i > 0 && ["--gateway", "--origin"].includes(all[i - 1]))), { say, fail, ask, has, flag, agentShell: Boolean(agentShell), connected: () => { try { return Boolean(keyStore.load()); } catch { return false; } }, origin: ORIGIN, os: OS, openBrowser, version: CLI_VERSION, computerId: () => computerIds().device_id ?? null, prepare: async () => { await prepareBundledRuntime(); return { node: NODE, nodeArgs: [...NODE_FLAGS, ...NODE_ARGS], entry: STABLE }; } });
else if (command === "mail") await (await import("./remote-mail-cli.mjs")).mailCommand(args.slice(args.indexOf("mail") + 1).filter((a) => !a.startsWith("--")), { say, fail, openBrowser, has }); // has (CLI 0.11.26): mail instructions --reset
else if (command === "preserve") await preserve();
else if (command === "mod") await mod();
else if (command === "git") await gitCommits();
else if (command === "orchestration") {
  if (!["orchestration-report.mjs", "orchestration-evidence.mjs", "orchestration-contract.mjs"].every((name) => existsSync(join(HERE, name)))) fail("Local agent reports need the complete WorkTrust npm/Python package or preservation kit. No file was read or sent.");
  const { reportFile } = await import("./orchestration-report.mjs"); reportFile(args.slice(1));
}
// A word the CLI does not know (the owner typed `update,` on 2026-11-11 and got the help with no reason): say so, then the
// help, and end with a failure code so a script notices.
else { if (command !== "help") { say(`  Unknown command: ${command}. The commands are below.`); process.exitCode = 1; } help(); }

}
try { await main(); } catch (error) { if (!(error instanceof CliFailure)) throw error; process.exitCode = 1; }
