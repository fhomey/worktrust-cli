/**
 * `npx worktrust remote ...`: STEER THIS COMPUTER'S AGENTS FROM YOUR PHONE (2026-11-07). Opt-in, at this keyboard only (an
 * AI agent's shell is refused by worktrust.mjs, `status` excepted). docs/remote-agents/PROTOCOL.md is the contract.
 *
 *   remote app | web [--gateway <wss://…>] [--device]   make this computer's REMOTE keys (not the measurement key), have
 *                                                     them approved in the WorkTrust app (a QR here, no browser) | in the
 *                                                     browser's approval page, start the service, show a pairing QR.
 *                                                     `remote enable`, which asked which of the two, is gone (owner,
 *                                                     2026-11-12, CLI 0.11.7): an unknown subcommand that names them
 *   remote pair [--code]                              a new QR for a phone (ten minutes, one phone, once); --code also prints its code to type or paste, for a computer without a screen (0.11.27, remote-headless.mjs)
 *   remote status [--details|--json]                  this computer, each phone with its verdict, what a phone may do, the agent
 *                                                     (remote-status.mjs, 2026-12-05); --details every line of before
 *   remote pause | resume                             refuse every command for now | take them again
 *   remote disable [--forget]                         the hard off: the service removed; --forget also deletes the keys
 *   remote connections                                every phone and browser linked here, and this computer's own link
 *   remote disconnect <n|name|fingerprint> | --all    close one (y, then its short fingerprint or name typed) | every one
 *                                                     (`close all` typed); remote-connections.mjs
 *   remote phones [confirm <id> | remove <id>|--all]  phones: pending ones are confirmed here; --all cuts every one at once
 *   remote phones allow-endorse on|off                may a confirmed phone add a browser it scanned (default off)
 *   remote projects add <folder> | remove <id> | list the folders a phone may steer an agent in
 *   remote run                                        the daemon in the foreground (Windows runs only this way)
 *   remote pipeline review <folder> | status          read a granted folder's .worktrust/pipeline.json, show every stage
 *                                                     and command, and on a yes (y or yes) let a phone start it (pins a hash)
 *   remote roots add <dir> [--git-init] | remove <id|dir> | list | default on|off|status   parent folders where a phone may open the git projects
 *                                                     already in them (0.11.7) and create ONE new, empty project folder
 *                                                     (project.create); --git-init runs `git init` in it
 *   remote modes allow|deny edit|auto | status        the ceiling of agent modes a phone may start (0.11.7; default manual
 *                                                     and plan), remote-settings.mjs
 *   remote admin on|off · read-along on|off           managing this computer from the app or the web (part B) · may a phone READ ALONG, live and read-only, with this computer's own sessions (on when a phone is linked here, with steering and voice, unless you turned it off here: CLI 0.11.26; `desk-history on|off`: their closed turns only); `desk-steer on|off` (0.11.20): may it SEND a prompt into a session open here (remote-desk-steer.mjs; needs read along); `voice on|off|remove` (0.11.21): may a phone's voice key (Siri) send one (remote-voice.mjs; needs desk-steer); `awake on|off|status` and `awake lan on|off` (0.11.25): keep this computer awake while the service runs, and Wake-on-LAN through another of your computers (remote-awake.mjs, remote-wake.mjs)
 *   remote preview allow|deny <port|file> <folder> | list   what a phone may preview: a dev-server port on 127.0.0.1 or a
 *                                                     built HTML file, per granted folder (rendered with your Chrome)
 *   remote codex on | off                             offer Codex to a phone (off by default): Codex runs the reads it
 *                                                     deems safe without asking, which the person accepts here
 *   remote opencode on | off                          the same for OpenCode (off by default; remote-agent-switch.mjs)
 *   remote releases [released <number>]               the releases on this computer; mark a ready one released (the
 *                                                     phone never can: publishing stays at the desk)
 *   remote terminal on | off | list | start [<folder>] and remote attach <id>   terminal sessions (release 19): Claude Code
 *                                                     in tmux on WorkTrust's own socket, seen on the phone, attached here
 *                                                     (remote-terminal-cli.mjs; off by default)
 */
import { basename } from "node:path"; import { homedir, hostname } from "node:os";
import { createInterface } from "node:readline/promises";
import * as P from "./remote-protocol.mjs";
import { ensureRemoteDir, gatewayOf, isLoopbackGateway, issuerKeys, PRODUCTION_GATEWAY, loadIdentity, loadKeys, loadPhones, loadProjects, loadSettings, newKeys, random, readJson, removeFile, saveIdentity, saveKeys, savePhones, saveSettings, writeJson } from "./remote-store.mjs";
import { canonicalProject } from "./remote-policy.mjs";
import { SAID, endedLine, endedLink, linkComputer, settleLink } from "./remote-link.mjs"; // CLI 0.11.29: is the link alive, and the pairing itself
import { accessCommand, askLine, connectionsCommand, disconnectCommand, linkedSummary, linkPhone, reachStep, removeOneCommand, removePhones, withName } from "./remote-connections.mjs";
import { NOT_THIS_HOME, ownHome, removeService, servicePlatform } from "./remote-service.mjs"; import { handoverCommand, serviceFacts, serviceLines, startService } from "./remote-service-restart.mjs"; // 0.11.26: a bounded restart that says what is true
import { terminalQr } from "./remote-qr.mjs"; import { behindPhones, loadNewest, statusLine as phoneAppLine } from "./remote-phone-app.mjs"; // CLI 0.11.27: a linked phone on an older build
import { gatewayLine, keptGatewayState, webSocketAvailable } from "./remote-transport.mjs";
import { healthLine, keptHealth } from "./remote-health.mjs";
import { guideToNode, remoteStopsHere } from "./node-guide.mjs";
import { inventory } from "./remote-inventory.mjs";
import { allowCommand, parsePipelineConfig, PIPELINE_FILE } from "./remote-pipeline-config.mjs";
import { pipelineState, projectReviewHash, readProjectFile } from "./remote-pipeline.mjs";
import { openJournal } from "./remote-journal.mjs";
import { deskReadOf, loadChosen, loadPreviewGrants, savePreviewGrants, loadDeskMarks, loadPipelineReviews, loadRoots, remotePath, saveDeskMarks, savePipelineReviews } from "./remote-store.mjs";
import { switchOn, switchesAtLink, switchesOffLines } from "./remote-read-along.mjs"; import { codeGuard, headlessLines } from "./remote-headless.mjs"; import { alwaysCommand, alwaysLine, alwaysState } from "./remote-always.mjs"; import { deskSteerCommand, withdrawInboxes } from "./remote-desk-steer.mjs"; import { steerModInstalled, uninstallSteerMod } from "./remote-steer-mod.mjs"; import { voiceCommand, voiceLine } from "./remote-voice.mjs"; import { awakeCommand, awakeLines } from "./remote-awake.mjs"; import { ownCard } from "./remote-wake.mjs"; // CLI 0.11.25: Stay reachable and Wake-on-LAN (docs/remote-agents/WAKE.md)
import { rootLabel } from "./remote-projects.mjs"; import { autoNotice, projectsCommand } from "./remote-projects-cli.mjs"; import { defaultRootCommand, offerDefaultRoot } from "./remote-default-root.mjs"; import { adminCommand, deskHistoryCommand, deskReadLine, keptReaders, readAlongCommand, allowedModes, applySettingsChange, askMacFolderAccess, folderCheck, modesCommand } from "./remote-settings.mjs"; import { webCommand } from "./remote-web.mjs";
import { CONFIRM, confirmYes } from "./remote-keyboard.mjs"; import { linkSetup } from "./remote-setup.mjs"; // owner, 2026-11-24: every confirmation takes y / yes / n / no
import { turnOnFirst } from "./remote-keyboard.mjs"; // CLI 0.11.29: a command refused because Remote Agent is off asks to turn it on
import { statusLines } from "./remote-status.mjs"; import { coloursFor } from "./cli-colour.mjs"; // owner, 2026-12-05: a calm `remote status`; --details keeps every line of before

const fingerprintOf = (keys) => P.deviceFingerprint(keys.public);
/** A question only a person at this keyboard answers: a terminal, then y or yes (confirmYes); --yes, Enter, n and no are No. */
export async function askTyped(question) {
  if (!process.stdin.isTTY) return false;
  const prompt = createInterface({ input: process.stdin, output: process.stdout });
  const answer = await prompt.question(`  ${question} ${CONFIRM} `);
  prompt.close();
  return confirmYes(answer);
}

function needPaired(io) {
  const keys = loadKeys(), identity = loadIdentity();
  if (!keys || !identity) io.fail("this computer is not paired for remote yet: run `npx worktrust remote app` (or `remote web`)");
  return { keys, identity };
}

/** What turning Remote Agent on means, shown before its `Continue?`. */
const CONSENT = ["", "  WorkTrust remote lets your phone steer the AI agents on this computer. It will:", "    - make a REMOTE key pair for this computer (not the measurement key), approved in WorkTrust with your second factor", "    - run a small service while you are logged in, holding one outbound connection; it opens no port", "    - let a phone steer agents only in folders you grant here, and approve only edits inside them, reviewed test,", "      build and lint commands, and messages shown whole; everything else is decided at this keyboard", "    - mark every session it steers, so remote work never counts as your AI Hours"];

/** `remote app` | `remote web`: the two roads to approve this computer; each does all of what `remote enable` did. */
async function approve(io, road, settled = null) {
  const settings = loadSettings();
  // THE GATEWAY (owner, 2026-11-14: on by default): --gateway, then WORKTRUST_REMOTE_GATEWAY, then this computer's saved choice,
  // then WorkTrust's (PRODUCTION_GATEWAY). Only a choice is saved; null keeps "the default" (remote-store.mjs gatewayOf).
  const chosen = io.flag("gateway") ?? process.env.WORKTRUST_REMOTE_GATEWAY ?? settings.gateway ?? null;
  const gateway = chosen ?? PRODUCTION_GATEWAY;
  if (gateway && !P.isGatewayOrigin(gateway)) io.fail("--gateway is an origin: wss://host[:port], or ws://127.0.0.1:<port> for the dev relay");
  // CONSENT BEFORE ANYTHING (0.11.29; `settled`: `remote pair` looked at the link itself, which it does only where Remote Agent is on): what turns Remote Agent ON is agreed to here first, before the link is looked at or cleaned up.
  const wasOn = settled === "fresh" || settings.enabled === true, consent = () => { for (const line of CONSENT) io.say(line); return io.ask("Continue?"); };
  if (!wasOn && !(await consent())) return;
  // THE SERVER FIRST (0.11.29, remote-link.mjs): a link it says ended is cleaned up here and made new, with no flag to type.
  let identity = loadIdentity(), old = settled ?? (identity && !io.has("repair") ? await settleLink(io, { identity, keys: loadKeys() ?? io.fail("this computer's remote keys are missing: npx worktrust remote app --repair") }) : null);
  if (old === "stop") return; if (old === "fresh") identity = null;
  // A RESTART ASKS NOTHING (0.11.26, the owner's iMac): `--no-pair` on a computer paired and switched on agrees to nothing new; nor does a
  // link made new where Remote Agent was on (it was agreed to, and its phone approves the new one). Off before: asked above.
  const restart = wasOn && (old === "fresh" || (io.has("no-pair") && !io.has("repair") && Boolean(identity)));
  if (wasOn && !restart && !(await consent())) return;
  ensureRemoteDir();
  let ready = null, waitingForPhone = ["waiting", "unreachable", "kept"].includes(old);
  if (!identity || io.has("repair")) {
    const made = await linkComputer(io, { road, gateway, dropGrants }); // another account is given nothing of the earlier one's // remote-link.mjs: the request, the approval, the phone's confirmation; nothing on disk before it
    if (!made) return;
    identity = made.identity; ready = made.ready; waitingForPhone = made.waiting;
  } else if (old === "alive") io.say(`  Already paired (${identity.device_id}); --repair pairs again with new keys.`);
  saveSettings({ ...loadSettings(), enabled: true, paused: null, gateway: chosen, agent_path: process.env.PATH ?? null });
  if (loadProjects().length === 0 && loadRoots().length === 0) io.say("  No folder is granted yet: npx worktrust remote roots add <folder> (or the menu: npx worktrust › Remote Agent › Roots)");
  if (servicePlatform() === "foreground") { io.say("  ✓ This computer is connected to Remote Agent."); io.say("  Windows: there is no service; run `npx worktrust remote run` and keep that terminal open."); return; }
  const service = await startService(io, await io.prepare(), { connect: !waitingForPhone }); // bounded: launchd's job taken, then the daemon's word (remote-service-restart.mjs)
  for (const line of service.lines) io.say(line); if (!service.ok) process.exitCode = 1;
  if (waitingForPhone) return void io.say(old === "unreachable" ? SAID.restart : old === "kept" ? SAID.keptOff : "  Once it is confirmed: npx worktrust remote pair links a phone, if none is linked yet."); // no relay yet: a phone could not reach it
  if (!io.has("no-pair")) await linkAndGrant(io, ready);
}

/**
 * THE SCAN, THEN THE PHONE AND ITS REACH (0.11.12, remote-connections.mjs accessStep): the summary the moment the daemon confirmed the
 * phone, then the access step through the keyboard's one door (applySettingsChange, the macOS folder question after it), so
 * it ends exactly where Remote Agent › Roots or › Projects would. A refused folder is said and the others still go.
 */
async function linkAndGrant(io, ready = null) {
  const phone = await linkPhone(io, ready);
  if (!phone) return;
  for (const line of linkedSummary(await withName(phone))) io.say(line);
  const setup = linkSetup(io, phone.device_id), sio = { ...io, setup }; // CLI 0.11.26: every question below, mirrored on the phone that linked (remote-setup.mjs)
  try { switchesAtLink(sio); // CLI 0.11.26 (owner, 2026-11-25): read along, steering and voice ON, not asked; an off typed here stays off (remote-read-along.mjs)
    autoNotice(sio, { at: "link" }); await reachStep(sio, keyboardApply(sio)); await offerDefaultRoot(sio); } finally { setup?.end(); } // CLI 0.11.21: and the default folder for new projects, once, Enter is yes (remote-default-root.mjs)
}
/** The keyboard's one door for the access step: applySettingsChange, then the macOS folder question; a refusal is said, not fatal. */
const keyboardApply = (io) => async (change) => {
  const done = applySettingsChange(change, { kind: "keyboard" });
  if (!done.ok) return io.say(`  ! ${done.reason}`);
  io.say(`  ✓ ${done.message}`);
  if (done.paths && !io.has("no-folder-check")) await askMacFolderAccess(io, done.paths);
};

/** `remote pair`: a new QR for a phone (remote-connections.mjs `linkPhone`, which also ends `remote app`), then its reach. */
async function pair(io) {
  const identity = loadIdentity(), keys = identity ? loadKeys() : null;
  if (!identity || !keys || !loadSettings().enabled) return linkAndGrant(io); // off, or never linked: refused there, before the link is looked at; a link made new never turns Remote Agent on
  const old = await settleLink(io, { identity, keys }); // 0.11.29: never a code for a computer the account no longer has
  return old === "alive" ? linkAndGrant(io) : old === "fresh" ? approve(io, "app", "fresh") : old === "unreachable" || old === "kept" ? void (process.exitCode = 1) : undefined;
}

async function phones(io, rest) {
  const list = loadPhones();
  const find = (key) => [...list.pending, ...list.confirmed].find((p) => p.fingerprint === key?.toUpperCase() || p.device_id === key);
  if (rest[0] === "confirm") {
    const phone = list.pending.find((p) => p === find(rest[1]));
    if (!phone) io.fail("no pending phone by that fingerprint or id (`npx worktrust remote phones` lists them)");
    if (!process.stdin.isTTY) io.fail("a phone is confirmed at this keyboard, in a terminal");
    io.say(`  Your phone should show this computer's key and its own: ${phone.fingerprint}`);
    if (!(await askTyped(`Is ${phone.fingerprint} the fingerprint your phone shows?`))) { io.say("  Not confirmed."); return; }
    savePhones({ ...list, pending: list.pending.filter((p) => p !== phone), confirmed: [...list.confirmed.filter((p) => p.fingerprint !== phone.fingerprint), { ...phone, how: "keyboard", confirmed_at: Date.now() }] });
    io.say(`  ✓ Confirmed: phone · ${phone.fingerprint}`);
    autoNotice(io, { at: "link" }); // CLI 0.11.30: sharing by sessions said with the block below (remote-projects-cli.mjs)
    return void switchesAtLink(io); // a phone confirmed at this keyboard: the same three on, the same block
  }
  if (rest[0] === "allow-endorse") {
    // At this keyboard only (2026-11-09, remote-endorse.mjs): a phone confirmed here may then add a browser it scanned.
    if (rest[1] !== "on" && rest[1] !== "off") io.fail("npx worktrust remote phones allow-endorse on|off");
    if (rest[1] === "on" && !process.stdin.isTTY) io.fail("endorsements are allowed at this keyboard, in a terminal");
    if (rest[1] === "on" && !(await askTyped("  A phone confirmed here may then add a browser it scanned as a controller of this computer. Allow it?"))) { io.say("  Not changed."); return; }
    const done = applySettingsChange({ what: "endorse", on: rest[1] === "on" }, { kind: "keyboard" }); // the one door (remote-settings.mjs)
    io.say(`  ✓ ${done.message}`);
    return;
  }
  if (rest[0] === "remove" && (rest[1] === "--all" || io.has("all"))) { // EVERY DEVICE OFF, FROM THE SOURCE (owner, 2026-11-09): the daemon reads this list per message
    const all = [...list.confirmed, ...list.pending], at = Date.now(); if (all.length === 0) return io.say("  No phone or browser is connected to this computer.");
    if (process.stdin.isTTY && !(await askTyped(`  Disconnect all ${all.length} phones and browsers from this computer now?`))) return io.say("  Nothing changed.");
    removePhones(all.map((p) => p.fingerprint), at, "keyboard_all");
    return io.say(`  ✓ Disconnected ${all.length}: none of them can steer this computer any more. Live sessions they started keep running here; stop them with npx worktrust remote disable, or pause everything with npx worktrust remote pause.\n  End their keys for your whole account too: app.worktrust.io › Settings › Remote Agent, or Remote Agent settings on your phone.`);
  }
  if (rest[0] === "remove") return removeOneCommand(io, rest[1], askLine); // 0.11.22: names the device and asks first in a terminal (Enter is no)
  if (io.has("history")) return (await import("./remote-device-history.mjs")).historyCommand(io, { json: io.has("json"), plain: io.has("plain"), pick: rest[0] ?? null }); // 0.11.22: every device ever linked, newest first; 0.11.26: a table, one device by its number
  io.say(`  Confirmed phones (${list.confirmed.length}):`);
  const when = (ms) => new Date(ms).toISOString().slice(0, 16).replace("T", " ");
  const how = (p) => p.how === "endorsed" ? `a browser, added by phone ${p.endorsed_by?.fingerprint ?? "?"}${[...list.confirmed, ...list.removed].some((x) => x.device_id === p.endorsed_by?.device_id && !list.confirmed.includes(x)) ? " (since removed)" : ""} on ${when(p.confirmed_at)}` : p.how === "qr" ? "scanned the QR" : "confirmed at the keyboard";
  for (const p of list.confirmed) io.say(`    ${p.fingerprint}  ${p.device_id}  (${how(p)})`);
  io.say(`  Phones may add a browser: ${loadSettings().allow_endorse ? "yes" : "no"} (npx worktrust remote phones allow-endorse on|off)`);
  io.say(`  Pending phones (${list.pending.length}):`);
  for (const p of list.pending) io.say(`    ${p.fingerprint}  ${p.device_id}   confirm: npx worktrust remote phones confirm ${p.fingerprint}`);
  // 0.11.22 (owner, 2026-11-23): active devices only; a removed one leaves this list at once. Who was linked, and how long: --history.
  io.say("  Every device ever linked here, with how long and how it ended: npx worktrust remote phones --history");
}

/** A change at this keyboard, through the one door (remote-settings.mjs); macOS is asked at once for a guarded folder. */
async function settingsChange(io, change) {
  if (change.add !== undefined) needPaired(io);
  const done = applySettingsChange(change, { kind: "keyboard" });
  if (!done.ok) io.fail(done.reason);
  io.say(`  ✓ ${done.message}`);
  if (done.paths && !io.has("no-folder-check")) await askMacFolderAccess(io, done.paths);
}

/** `remote roots …`: where a phone may create a new project folder, added here at the keyboard only. */
function roots(io, rest) {
  const list = loadRoots();
  if (rest[0] === "add") return settingsChange(io, { what: "roots", add: rest[1] ?? "", git_init: io.has("git-init") });
  if (rest[0] === "remove") return settingsChange(io, { what: "roots", remove: rest[1] ?? "" }); if (rest[0] === "default") return defaultRootCommand(io, rest.slice(1)); // CLI 0.11.21: ~/Desktop/WorkTrust, at this keyboard only
  io.say(`  Roots (${list.length}):`);
  for (const r of list) io.say(`    ${r.path}  (${rootLabel(r.path)}${r.git_init ? ", git init" : ""})`);
}

/** `remote pipeline review <folder>`: the person reads every stage and command, then a yes (y or yes) pins what they read. */
async function pipeline(io, rest) {
  const reviews = loadPipelineReviews();
  if (rest[0] === "status" || rest[0] === undefined) {
    for (const p of loadProjects()) io.say(`    ${p.path}  ${pipelineState(p, reviews).state}`);
    return;
  }
  if (rest[0] !== "review") io.fail("npx worktrust remote pipeline review <folder> | status");
  const canonical = canonicalProject(rest[1] ?? "");
  const project = canonical.ok ? loadProjects().find((p) => p.path === canonical.path) : null;
  if (!project) io.fail("that folder is not granted: npx worktrust remote projects add <folder>");
  const text = readProjectFile(project.path, PIPELINE_FILE, 65_536);
  if (text === null) io.fail(`no ${PIPELINE_FILE} in ${project.path}`);
  let scripts = null;
  try { scripts = JSON.parse(readProjectFile(project.path, "package.json", 1_048_576) ?? "null")?.scripts ?? null; } catch { scripts = null; }
  const parsed = parsePipelineConfig(text, scripts);
  if (!parsed.ok) io.fail(`${PIPELINE_FILE}: ${parsed.detail}`);
  io.say(`  ${project.path}: ${parsed.config.stages.length} stages, run one after another${parsed.config.run_after_tasks ? " once a release's tasks are done" : " when you start them"}`);
  for (const s of parsed.config.stages) {
    if (s.desk) { io.say(`    ${s.id}  ${s.label}  (${s.kind}): at your desk, never run from a phone`); continue; }
    const argv = allowCommand(s.run, scripts);
    io.say(`    ${s.id}  ${s.label}  (${s.kind}, ${s.parser}): ${[argv.file, ...argv.args].join(" ")}${argv.form === "script" ? `  →  ${scripts[argv.script]}` : ""}`);
    if (argv.form === "script") for (const hook of [`pre${argv.script}`, `post${argv.script}`]) if (typeof scripts[hook] === "string") io.say(`        and first/after it, ${hook}  →  ${scripts[hook]}`);
  }
  if (readProjectFile(project.path, ".npmrc", 65_536) !== null) io.say("    The project has an .npmrc: it is part of what you review (script-shell, node-options).");
  io.say("    What you review: this file, every package.json script, the .npmrc and the files the node stages run. A change to any needs a new review.");
  if (parsed.config.path_prepend.length > 0) io.say(`    PATH first: ${parsed.config.path_prepend.join(", ")}`);
  if (!(await askTyped("  A phone may start these stages on this computer, as you. Allow it?"))) io.fail("not reviewed");
  savePipelineReviews({ ...reviews, [project.project_id]: { sha256: projectReviewHash(project), reviewed_at: Date.now(), stages: parsed.config.stages.length } });
  io.say("  ✓ Reviewed. A change to the file or to a script it names needs a new review.");
}

/** `remote releases [released <n>]`: read from the journal; the mark is a file the daemon reads, never a phone's. */
function releasesCommand(io, rest) {
  const list = openJournal(remotePath("journal.jsonl")).releases().sort((a, b) => b.number - a.number);
  if (rest[0] === "released") {
    const n = Number(rest[1]);
    const r = list.find((x) => x.number === n);
    if (!r) io.fail("no release by that number on this computer");
    if (r.state !== "ready") io.fail(`release ${n} is ${r.state}; only a ready release (its tasks and its pipeline passed) can be marked released`);
    saveDeskMarks([...loadDeskMarks(), n]);
    io.say(`  ✓ Release ${n} is marked released; the running daemon tells the phone.`);
    return;
  }
  io.say(`  Releases (${list.length}):`);
  for (const r of list) io.say(`    ${r.number}  ${r.state.padEnd(11)} ${r.tasks.filter((t) => t.state === "done").length}/${r.tasks.length} tasks  ${r.title}`);
}

function status(io) {
  const settings = loadSettings(), identity = loadIdentity(), keys = identity ? loadKeys() : null, phonesList = loadPhones(), service = serviceFacts();
  const agents = inventory({ env: { ...process.env, PATH: settings.agent_path ?? process.env.PATH } }).reports.filter((r) => r.installed);
  const summary = { enabled: settings.enabled, paused: settings.paused, paired: Boolean(identity), device_id: identity?.device_id ?? null, fingerprint: keys ? fingerprintOf(keys) : null,
    gateway: gatewayOf(settings), gateway_default: settings.gateway === null || settings.gateway === undefined, service, node_websocket: webSocketAvailable(), phones: { confirmed: phonesList.confirmed.length, pending: phonesList.pending.length, browsers_added: phonesList.confirmed.filter((p) => p.how === "endorsed").length, allow_endorse: settings.allow_endorse === true }, projects: loadProjects().length, modes_allowed: allowedModes(settings), admin: settings.admin !== false, desk_read: deskReadOf(settings), desk_steer: settings.desk_steer === true, voice: settings.voice === true, readers: keptReaders(),
    agents: agents.map((a) => ({ adapter: a.adapter, version: a.version, adapter_ready: a.capabilities.start, switched_off: a.capabilities.start && (a.adapter === "codex" || a.adapter === "opencode") && settings[a.adapter] !== true, models: a.models === null ? "not listed" : a.models.length })), invite_open: Boolean(readJson("invite.json")?.used === false), health: keptHealth(), connection: keptGatewayState() };
  if (io.has("json")) { io.say(JSON.stringify(summary, null, 2)); return; }
  if (!io.has("details")) return calmStatus(io, settings, identity, summary, phonesList);
  io.say(`  Remote: ${settings.enabled ? (settings.paused ? `paused (${settings.paused === "desk" ? "here" : "from a phone"})` : "on") : "off"}`);
  io.say(healthLine(summary.health)); if (summary.connection) io.say(gatewayLine(summary.connection)); // the newest sample, a minute old at most (remote-health.mjs); 0.11.17: stopped by the gateway, since when, the next try
  io.say(`  Paired: ${identity ? `${identity.device_id} · key ${summary.fingerprint}` : "no"}`); const over = endedLink(identity); if (over) io.say(endedLine(over));
  io.say(`  Gateway: ${summary.gateway === PRODUCTION_GATEWAY ? `${new URL(PRODUCTION_GATEWAY).host} (WorkTrust's)` : `${summary.gateway}${isLoopbackGateway(summary.gateway) ? " (this computer: dev relay)" : " (chosen here)"}`}`);
  for (const line of serviceLines(service, { cli: io.version })) io.say(line); // 0.11.26: installed, loaded, the release it runs and the one installed, connected since when
  io.say(`  Phones: ${summary.phones.confirmed} confirmed (${summary.phones.browsers_added} ${summary.phones.browsers_added === 1 ? "browser" : "browsers"} added by a phone), ${summary.phones.pending} pending · Folders granted: ${summary.projects}`);
  const behind = phoneAppLine((() => { try { return behindPhones(phonesList); } catch { return []; } })()); if (behind) io.say(behind); // CLI 0.11.27: one line only when a phone runs an older build
  io.say(`  Phones may add a browser: ${summary.phones.allow_endorse ? "yes" : "no"}`); io.say(deskReadLine(settings)); io.say(voiceLine(settings)); for (const line of [...switchesOffLines(settings), alwaysLine(), ...headlessLines(undefined, undefined, alwaysState().on), ...awakeLines()].filter(Boolean)) io.say(line);
  io.say(`  Agent modes a phone may start: ${allowedModes(settings).join(", ")} (npx worktrust remote modes)`);
  for (const a of summary.agents) io.say(`  Agent: ${a.adapter} ${a.version ?? ""} · ${a.switched_off ? `installed, switched off: npx worktrust remote ${a.adapter} on` : a.adapter_ready ? "remote adapter ready" : "installed, no adapter yet"} · models: ${a.models}`);
}

/** The calm sections (remote-status.mjs): the same reads as --json, and the phones' records for their verdicts. */
function calmStatus(io, settings, identity, s, phones) {
  const width = Math.max(40, (process.stdout.isTTY && process.stdout.columns) || Number(process.env.COLUMNS) || 80);
  const facts = { now: Date.now(), cli: io.version ?? null, remote: !settings.enabled ? "off" : settings.paused ? (settings.paused === "desk" ? "paused_here" : "paused_phone") : "on", key: s.fingerprint, linkEnded: endedLink(identity), gateway: s.connection, service: s.service, health: s.health?.level ?? null, phones, newest: loadNewest(), agents: s.agents,
    may: { read: deskReadOf(settings), steer: switchOn("desk_steering", settings), steerMod: steerModInstalled(), voice: switchOn("voice", settings), voiceRead: switchOn("voice_read", settings), modes: allowedModes(settings), projects: s.projects, roots: loadRoots().length, chosen: loadChosen() } };
  for (const line of statusLines(facts, { width, paint: coloursFor(process.stdout) })) io.say(line);
}

export const remoteCommand = (args, io) => remoteDispatch(args, io); // every `worktrust remote …` (CLI 0.11.26: no question at its end any more; read along turns on with a link)
async function remoteDispatch(args, io) {
  const [sub = "help", ...rest] = args;
  if (remoteStopsHere(sub)) return guideToNode(io, ["remote", ...args], { connected: io.connected?.() }); // Node before 22.4: node-guide.mjs
  if (!["run", "app", "web", "pair"].includes(sub) && loadSettings().enabled === true) autoNotice(io); // CLI 0.11.30: sharing by Claude Code sessions is on by default (after a self-update too); the first remote command a person runs on a computer with Remote Agent on says so once, unless a link said it (remote-projects-cli.mjs)
  if ((sub === "app" || sub === "web" || sub === "pair") && io.has("code")) codeGuard(io); // CLI 0.11.27: link a server, a person at a terminal only (remote-headless.mjs)
  if (sub === "app" || sub === "web") return approve(io, sub);
  if (await turnOnFirst(io, sub, rest, approve)) return;
  if (sub === "pair") return pair(io);
  if (sub === "access") { needPaired(io); return accessCommand(io, keyboardApply(io)); } // 0.11.12: a linked phone's reach, chosen later
  if (sub === "status") { status(io); return void (await offerDefaultRoot(io, { at: "later" })); } // CLI 0.11.21: asked once, never with --json
  if (sub === "pause" || sub === "resume") { const s = loadSettings(); saveSettings({ ...s, paused: sub === "pause" ? "desk" : null }); if (sub === "pause") withdrawInboxes(); io.say(sub === "pause" ? "  Paused: every command from a phone is refused until `npx worktrust remote resume`." : "  Resumed."); return; }
  if (sub === "disable") {
    const s = loadSettings();
    saveSettings({ ...s, enabled: false, paused: null, desk_steer: false, voice: false }); uninstallSteerMod(); // the hard off takes steering and its mod (CLI 0.11.20) and voice (0.11.21) with it
    const kind = removeService(); io.say(ownHome(homedir()) ? `  Off. The service is removed (${kind}); the daemon stops by itself within seconds.` : `  Off. The service files in this home are removed (${kind}); no service manager was asked (${NOT_THIS_HOME}).`); if (alwaysState().on) io.say("  The system service that starts it with nobody logged in stays installed (it stays off while Remote is off): npx worktrust remote service always off removes it.");
    if (io.has("forget")) { for (const f of ["remote-keys.json", "identity.json", "channels.json", "phones.json", "endorsements.json", "invite.json", "journal.jsonl", "projects.json", "link-ended.json", "last-link.json", "pipelines.json", "released.json", "roots.json", "previews.json", "readers.json", "read-along.json", "chosen.json", "voice.json", "awake.json", "default-root.json", "steer-origins.json", "notice-keys.json"]) removeFile(f); io.say("  The remote keys, phones, folders and journal are deleted. The steered-session ledger stays, so earlier remote work stays out of your AI Hours."); }
    return;
  }
  if (sub === "phones") return phones(io, rest);
  if (sub === "connections") return connectionsCommand(io);
  if (sub === "disconnect") return disconnectCommand(io, rest, askLine);
  if (sub === "projects") return projectsCommand(io, rest, settingsChange); // CLI 0.11.30: remote-projects-cli.mjs
  if (sub === "run") return (await import("./remote-run.mjs")).runDaemon({ say: io.say, version: io.version ?? null });
  if (sub === "pipeline") return pipeline(io, rest);
  if (sub === "roots") return roots(io, rest);
  if (sub === "modes") return modesCommand(io, rest); if (sub === "admin") return adminCommand(io, rest); if (sub === "desk-history") return deskHistoryCommand(io, rest); if (sub === "read-along") return readAlongCommand(io, rest); if (sub === "desk-steer") return deskSteerCommand(io, rest, { apply: applySettingsChange, settings: loadSettings }); if (sub === "voice") return voiceCommand(io, rest, { apply: applySettingsChange, settings: loadSettings }); if (sub === "awake") return awakeCommand(io, rest, { card: () => ownCard() });
  if (sub === "web-search" || sub === "web-pages") return webCommand(io, sub, rest); // CLI 0.11.26: the web tools of a remote session, at this keyboard
  if (sub === "service" && rest[0] === "always") return alwaysCommand(io, rest.slice(1)); // CLI 0.11.27: run with nobody logged in, a choice per computer at its keyboard (remote-always.mjs)
  if (sub === "folder-check") return folderCheck(); // internal: the one-shot launchd job of askMacFolderAccess
  if (sub === "handover") return handoverCommand(io); // internal (0.11.15): the one-shot job a daemon hands over through, run by the NEW launcher
  if (sub === "preview") {
    const grants = loadPreviewGrants();
    if (rest[0] === "allow" || rest[0] === "deny") {
      const canonical = canonicalProject(rest[2] ?? process.cwd());
      const project = canonical.ok ? loadProjects().find((p) => p.path === canonical.path) : null;
      if (!project) io.fail("name a granted folder: npx worktrust remote preview allow <port|file> <folder>");
      const port = /^\d{1,5}$/.test(rest[1] ?? "") ? Number(rest[1]) : null;
      const file = port === null && /^(?!\/)(?!.*\.\.)[A-Za-z0-9._/-]+\.html?$/.test(rest[1] ?? "") ? rest[1] : null;
      if ((port === null || port < 1 || port > 65_535) && file === null) io.fail("a port (1-65535) or an .html file inside the folder");
      const g = grants[project.project_id] ?? { ports: [], files: [] };
      const next = rest[0] === "allow"
        ? { ports: port ? [...new Set([...g.ports, port])].slice(0, 20) : g.ports, files: file ? [...new Set([...g.files, file])].slice(0, 50) : g.files }
        : { ports: g.ports.filter((x) => x !== port), files: g.files.filter((x) => x !== file) };
      savePreviewGrants({ ...grants, [project.project_id]: next });
      io.say(`  ✓ ${rest[0] === "allow" ? "A phone may preview" : "No longer previewed:"} ${port ? `http://127.0.0.1:${port}` : file} in ${project.path}.`);
      return;
    }
    for (const p of loadProjects()) { const g = grants[p.project_id]; if (g) io.say(`    ${p.path}: ports ${g.ports.join(", ") || "none"} · files ${g.files.join(", ") || "none"}`); }
    return;
  }
  if (sub === "codex" || sub === "opencode") return (await import("./remote-agent-switch.mjs")).agentSwitch(io, sub, rest, askTyped);
  if (sub === "releases") return releasesCommand(io, rest);
  if (sub === "terminal") return (await import("./remote-terminal-cli.mjs")).terminalCommand(io, rest, askTyped);
  if (sub === "attach") return (await import("./remote-terminal-cli.mjs")).attachCommand(io, rest);
  if (sub !== "help") { io.say(sub === "enable" ? "  Unknown command: remote enable. Use `npx worktrust remote app` (approve with your phone) or `npx worktrust remote web` (approve in the browser)." : `  Unknown command: remote ${sub}. The remote commands are below.`); process.exitCode = 1; }
  io.say("  npx worktrust remote app | web | pair [--code] | service always on|off | access | connections | disconnect <n|name|fingerprint>|--all | status | pause | resume | disable [--forget] | phones [confirm|remove <id>|remove --all|allow-endorse on|off] | projects add|remove|list | run | pipeline review <folder>|status | roots add|remove|list|default on|off | modes allow|deny edit|auto|status | admin on|off | read-along on|off|status | desk-steer on|off|status | voice on|off|remove|status | awake on|off|status | awake lan on|off | web-search on|off|status | web-pages ask|off|status | desk-history on|off | preview allow|deny|list | codex on|off | opencode on|off | terminal on|off|list|start | attach <id> | releases [released <n>]");
}

/** The earlier account's grants here, when this computer is linked to another (remote-link.mjs, on the keyboard's yes); the steered ledger stays. */
const GRANTS = ["channels.json", "phones.json", "endorsements.json", "invite.json", "journal.jsonl", "projects.json", "pipelines.json", "released.json", "roots.json", "previews.json", "readers.json", "read-along.json", "chosen.json", "voice.json", "awake.json", "steer-origins.json", "notice-keys.json", "settings.json"];
function dropGrants() { uninstallSteerMod(); for (const f of GRANTS) removeFile(f); }
