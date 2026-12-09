/**
 * A SWITCH THAT ONLY THE PERSON AT THIS KEYBOARD TURNS ON (CLI 0.11.21, S0; coordinator re-review 2026-11-22).
 *
 * `remote voice on`, `remote voice read on`, `remote desk-steer on`, `remote read-along on` and `remote roots default on`
 * each open this computer a little further to a phone. Like `phones confirm` and `phones allow-endorse on`
 * (remote-cli.mjs), the ON direction needs all three of:
 *   a terminal       stdin and stdout are a TTY (a script, a pipe or an agent's tool call has none)
 *   no agent shell   none of the variables an AI agent's client sets (the CLI's own AGENT_ENV, worktrust.mjs; the
 *                    test-cli-agent-brake check holds the three copies equal), and not `io.agentShell`
 *   a yes            y or yes, any case (owner, 2026-11-24: every confirmation of the CLI takes y / yes / n / no, confirmYes
 *                    below); Enter, n, no and `--yes` are No
 * OFF stays scriptable: closing never needs the person. The menu's rows satisfy this without a second path: each row
 * runs the same command as a child of the CLI in the person's own terminal (cli-menu.mjs runShown), so this asks there.
 * `io.tty` and `io.prompt` are the tests' seams (an object handed in by code, never something an environment can set);
 * worktrust.mjs passes neither. check-remote-cli rule W refuses an ON path that does not come through here first.
 */
import { createInterface } from "node:readline";
import { installedProgram, servicePlatform } from "./remote-service.mjs";
import { defaultRootOf, loadIdentity, loadKeys, loadSettings } from "./remote-store.mjs";

export const AGENT_ENV = ["CLAUDECODE", "CLAUDE_CODE_ENTRYPOINT", "AI_AGENT", "CODEX_SANDBOX", "CODEX_CI", "CODEX_THREAD_ID", "GEMINI_CLI", "CURSOR_AGENT", "OPENCODE", "OPENCODE_CLIENT", "AUGMENT_AGENT", "CLINE_ACTIVE", "AIDER_CHAT", "ANTIGRAVITY_AGENT", "WINDSURF_AGENT"];
const ANSWER_WAIT_MS = 120_000;

export function askLine(question) {
  return new Promise((resolve) => {
    const rl = createInterface({ input: process.stdin, output: process.stdout });
    let done = false;
    const end = (value) => { if (done) return; done = true; clearTimeout(timer); rl.close(); resolve(value); };
    const timer = setTimeout(() => end(null), ANSWER_WAIT_MS);
    rl.on("close", () => end(null));
    rl.question(question, (answer) => end(answer));
  });
}

/**
 * ONE ANSWER FOR EVERY CONFIRMATION (owner, 2026-11-24): y / yes / n / no, in any case, spaces around ignored. `answerWord` →
 * "yes", "no", "" (Enter alone) or null (anything else, or no answer); `confirmYes` → true for y or yes only, Enter alone
 * giving the prompt's own default (`fallback`, No unless that prompt's default is Yes). The question ends in CONFIRM.
 */
export function answerWord(said) {
  if (typeof said !== "string") return null;
  const a = said.trim().toLowerCase();
  return a === "y" || a === "yes" ? "yes" : a === "n" || a === "no" ? "no" : a === "" ? "" : null;
}
export const confirmYes = (said, fallback = false) => { const word = answerWord(said); return word === "yes" || (word === "" && fallback === true); };
export const CONFIRM = "Confirm? (y/n)";

/** → true only when the person at this terminal said y or yes; otherwise it refused (io.fail) or said "Not changed." and → false. */
export async function keyboardYes(io, question, env = process.env) {
  const terminal = (io.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)) === true;
  const agent = io.agentShell === true || AGENT_ENV.some((name) => env[name] && env[name] !== "0");
  if (!terminal || agent) { io.fail(agent ? "this is turned on by the person, in their own terminal, never in an AI agent's shell" : "this is turned on at this keyboard, in a terminal (turning it off works anywhere)"); return false; }
  const said = await (io.prompt ?? askLine)(`  ${question} ${CONFIRM} `);
  if (!confirmYes(said)) { io.say("  Not changed."); return false; }
  return true;
}

/**
 * A PERSON AT THIS TERMINAL, ASKED NOTHING (CLI 0.11.26; owner, 2026-11-25): the guard of keyboardYes without its question, for
 * what linking a phone turns on (remote-read-along.mjs). Both ends a TTY (io.tty only as the tests' seam) and no AI agent's shell.
 */
export function personAtKeyboard(io, env = process.env) {
  const terminal = (io.tty ?? Boolean(process.stdin.isTTY && process.stdout.isTTY)) === true;
  const agent = io.agentShell === true || AGENT_ENV.some((name) => env[name] && env[name] !== "0");
  return terminal && !agent;
}

/**
 * REMOTE AGENT IS OFF, AND A PERSON IS HERE (CLI 0.11.29; owner, 2026-12-02: `remote pair` ended on "remote is off"; he wants to
 * be asked, and have it done right there). `askableHere`: a person at a terminal on both ends, no agent's shell, not CI, no
 * --yes or --json, not a hook; anyone else reads today's refusal, word for word. `askTurnOn` says what turns on,
 * then asks yes or no (Enter is yes here: the road's own consent screen still follows, and its approval) and which road. →
 * "app", "web", or null: n, EOF, Ctrl+C, no answer in time, or anything else. It writes nothing.
 */
export const askableHere = (io, env = process.env) => personAtKeyboard(io, env) && !io.has?.("yes") && !io.has?.("json")
  && (!env.CI || env.CI === "0" || env.CI === "false") && !env.WORKTRUST_HOOK_INPUT;

export async function askTurnOn(io, { foreground = process.platform === "win32" } = {}) {
  const ask = async (question) => { const said = await (io.prompt ?? askLine)(question); if (typeof said !== "string") io.say(); return said; }; // EOF or Ctrl+C: the refusal starts on its own line
  for (const line of ["", "  Remote Agent is off on this computer.", foreground ? "  On: a process in a terminal on this computer that your phone can reach" : "  On: a background service on this computer that your phone can reach", "  through WorkTrust's relay, end-to-end encrypted."]) io.say(line);
  if (!confirmYes(await ask("  Turn it on now? [Y/n] "), true)) return null;
  for (const line of ["    1  for my phone (app)", "    2  for a browser (web)"]) io.say(line);
  const road = await ask("  Which one? [1] ");
  const word = typeof road !== "string" ? null : road.trim().toLowerCase();
  return ["", "1", "app"].includes(word) ? "app" : ["2", "web"].includes(word) ? "web" : null;
}

/** When a command refuses because Remote Agent is off here or was never set up; any other command is never asked about it. */
const unpaired = () => !loadKeys() || !loadIdentity(), isOff = () => unpaired() || !loadSettings().enabled;
function refusesOff(sub, [a, b]) {
  if (sub === "pair" || sub === "run") return isOff;
  if (sub === "access" || ((sub === "projects" || sub === "roots") && a === "add")) return unpaired;
  if (sub === "roots" && a === "default" && b === "on") return () => !loadKeys();
  return sub === "service" && a === "always" && b === "on" ? () => isOff() && servicePlatform() === "launchd" && installedProgram() === null : () => false;
}
/** What turning it on already did: the road links a phone and asks its reach; the service runs (not on Windows); the default folder was made. */
const doneOn = (sub, [a]) => sub === "pair" || sub === "access" || (sub === "run" && servicePlatform() !== "foreground") || (sub === "roots" && a === "default" && defaultRootOf() !== null);

/**
 * Before a command that refuses on a computer that is off: ask, then run exactly `remote app` or `remote web` (`approve`, with its
 * consent screen, its checks and its confirmation on the phone; the asked command's own --repair and --no-pair never reach it).
 * → true when the asked command is done with it. False: the command goes on, and says its own refusal when still off.
 */
export async function turnOnFirst(io, sub, rest, approve, env = process.env) {
  const refuses = refusesOff(sub, rest);
  if (!refuses() || !askableHere(io, env)) return false;
  const road = await askTurnOn(io);
  if (road === null) return false;
  await approve({ ...io, has: (name) => name !== "repair" && name !== "no-pair" && Boolean(io.has?.(name)) }, road);
  return !refuses() && doneOn(sub, rest);
}
