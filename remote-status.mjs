/**
 * `remote status`, CALM, AND EVERY PHONE WITH ITS VERDICT (owner, 2026-12-05, after screenshots of CLI 0.11.31: "maak in de CLI de
 * status clean, dat het leesbaar is; en doe bij devices of bij status dat je de device ziet en ook ziet of de CLI geüpdatet is met
 * de telefoon (of dat het opnieuw QR gescand moet worden)"; docs/remote-agents/PHONE-APP-UPDATE.md §Status).
 *
 *   sections   This computer, Phones, What a phone may do, Agent: a label column and a value in plain words, wrapped at the
 *              terminal's width without cutting a word. No toggle command inside a line: one footer names how to change a
 *              setting; an act a person must take is one `! ` line. The key is masked to its last four; `--details` prints
 *              the full lines of before (remote-cli.mjs), `--json` is unchanged.
 *   verdict    phoneVerdict, from what this computer itself recorded, never from what a phone might run now:
 *                pair_again       this computer's link ended (link-ended.json) or the gateway stopped it (gateway.json
 *                                 `stopped`): every phone links again (remote app, then the QR)
 *                confirm          a phone whose hello was refused as not confirmed (phones.json `pending`)
 *                browser          a browser: no app build
 *                not_seen         never seen, or last heard by another release than the one that runs here (`seen_cli`,
 *                                 written by the daemon at every hello): what it runs now is not confirmed
 *                update_app       heard by this release and it named no build: a build before 39, which never names it
 *                update_for       below a PHONE_FEATURES build this computer serves, once WorkTrust's newest reaches it
 *                update_computer  the phone carries a feature this computer's release does not serve yet
 *                newer            below WorkTrust's newest build (the door's phone_app), nothing named
 *                up_to_date       at or above WorkTrust's newest build
 *                works            the newest build is not known here (the door was never asked)
 *              The protocol has ONE version (version.ts) and every newer field is an optional ask, so no build is "too old
 *              to work" but the one that cannot name itself; that is the only "Update the app".
 * Pure but for localContext, which reads files of this computer; nothing here is sent anywhere.
 */
import { visibleLength } from "./cli-colour.mjs";
import { connections, seenWords } from "./remote-connections.mjs";
import { PHONE_FEATURES, loadNewest } from "./remote-phone-app.mjs";
import { appBuildOf } from "./remote-protocol.mjs";
import { endedLink } from "./remote-link.mjs";
import { anyDaemon } from "./remote-service-restart.mjs";
import { installedRelease } from "./remote-launchers.mjs";
import { keptGatewayState } from "./remote-transport.mjs";
import { loadIdentity } from "./remote-store.mjs";

const LABEL = 15, INDENT = 4;
const PLAIN = { bold: (t) => t, dim: (t) => t };
const parts = (v) => String(v ?? "").split(".").map(Number);
/** a < b, both releases x.y.z; anything else is not before. */
export function releaseBefore(a, b) {
  if (!/^\d+\.\d+\.\d+$/.test(a ?? "") || !/^\d+\.\d+\.\d+$/.test(b ?? "")) return false;
  const [x, y] = [parts(a), parts(b)];
  for (let i = 0; i < 3; i += 1) if (x[i] !== y[i]) return x[i] < y[i];
  return false;
}
export const maskKey = (fingerprint) => (typeof fingerprint === "string" && fingerprint.length >= 4 ? `····-····-····-${fingerprint.replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase()}` : "none");
const last4 = (fingerprint) => String(fingerprint ?? "").replace(/[^A-Za-z0-9]/g, "").slice(-4).toUpperCase();
export const healthWord = (level) => ({ green: "Good", yellow: "Busy", red: "Strained (new sessions wait)" })[level] ?? "Not measured yet";

/**
 * Words joined up to `room` visible characters a line; a word is never cut (one longer than the room stands alone). Only a plain
 * space breaks: "build\u00a047" stays together. `tokens`: whole pieces added after the text, never broken (a command to copy).
 */
export function wrapText(text, room, tokens = []) {
  const lines = [];
  let line = "";
  for (const word of [...String(text ?? "").split(/ +/).filter(Boolean), ...tokens]) {
    if (!line) line = word;
    else if (visibleLength(line) + 1 + visibleLength(word) <= room) line += ` ${word}`;
    else { lines.push(line); line = word; }
  }
  return line ? [...lines, line] : lines.length ? lines : [""];
}
/** One label and its value; the value wraps under itself. A label longer than its column is cut with an ellipsis. */
export function row(label, value, { width = 80 } = {}) {
  const name = label.length > LABEL - 1 ? `${label.slice(0, LABEL - 2)}…` : label;
  return wrapText(value, Math.max(12, width - INDENT - LABEL)).map((p, i) => `${" ".repeat(INDENT)}${(i === 0 ? name : "").padEnd(LABEL)}${p}`);
}
/** A free sentence at the left margin (`lead`), continued two columns further in; `command` is never broken. */
const free = (lead, text, width, command = null) => wrapText(text, Math.max(12, width - lead.length - 2), command ? [command] : []).map((p, i) => `${i === 0 ? lead : " ".repeat(lead.length + 2)}${p}`);
const NB = "\u00a0"; // between "build" and its number: never apart at a line's end

/** The facts the verdict needs, read from this computer: the release that runs, WorkTrust's newest builds, a link that ended. */
export function localContext({ cli = null } = {}) {
  const read = (f, fallback) => { try { return f(); } catch { return fallback; } };
  return { cli: read(() => anyDaemon()?.version, null) || read(() => installedRelease(), null) || cli, newest: read(loadNewest, null), features: PHONE_FEATURES,
    linkEnded: Boolean(read(() => endedLink(loadIdentity()), null)), gatewayStopped: read(() => keptGatewayState()?.state === "stopped", false) };
}

/** What this computer can say about one phone or browser (module comment). `phone`: { kind, state, seen_at, seen_cli, app }. */
export function phoneVerdict(phone, { cli = null, newest = null, features = PHONE_FEATURES, linkEnded = false, gatewayStopped = false } = {}) {
  if (linkEnded) return { kind: "pair_again", words: "Pair again (scan the QR): this computer's link ended" };
  if (gatewayStopped) return { kind: "pair_again", words: "Pair again (scan the QR): WorkTrust stopped this computer's link" };
  if (phone?.state === "pending") return { kind: "confirm", words: "Not confirmed: pair again (scan the QR) or confirm its key here" };
  if (phone?.kind === "browser") return { kind: "browser", words: "A browser: no app to update" };
  if (!Number.isFinite(phone?.seen_at)) return { kind: "not_seen", words: "Not seen yet" };
  if (cli && phone.seen_cli !== cli) return { kind: "not_seen", words: "Not seen since this computer's update" };
  const app = appBuildOf(phone.app ? { build: phone.app.build, platform: phone.app.platform } : null);
  if (!app) return { kind: "update_app", words: `Update the app: it names no build (build${NB}38 or older)` };
  const top = newest?.[app.platform]?.build ?? null, served = (f) => !cli || !releaseBefore(cli, f.cli);
  const missing = features.filter((f) => served(f) && app.build < f.build && top !== null && top >= f.build).at(-1);
  if (missing) return { kind: "update_for", feature: missing.id, words: `Works; update the app for ${missing.words} (build${NB}${missing.build})` };
  const ahead = features.filter((f) => !served(f) && app.build >= f.build).at(-1);
  if (ahead) return { kind: "update_computer", feature: ahead.id, words: `Works; update WorkTrust on this computer for ${ahead.words}` };
  if (top === null) return { kind: "works", words: "Works (the newest build is not known here)" };
  return app.build < top ? { kind: "newer", words: `Works; build${NB}${top} is out` } : { kind: "up_to_date", words: "Up to date" };
}

const PLATFORM = { ios: "iOS", android: "Android" };
const buildWords = (d) => { const app = appBuildOf(d.app ? { build: d.app.build, platform: d.app.platform } : null); return d.kind === "browser" ? "Browser" : app ? `Build ${app.build}` : "Build not reported"; };
/** Every phone and browser of phones.json with what the verdict reads (connections() names and kinds them as the menu does). */
export const devicesOf = (phones) => { const by = new Map([...(phones.confirmed ?? []), ...(phones.pending ?? [])].map((p) => [p.device_id, p])); return connections(phones).map((c) => ({ ...c, seen_at: c.last_seen, seen_cli: by.get(c.device_id)?.seen_cli, app: by.get(c.device_id)?.app ?? null })); };

/** The device's screen above its acts (Connections › a phone): its facts, labelled. */
export function deviceLines(device, ctx, width = 80) {
  const d = { kind: device.kind ?? (device.how === "endorsed" ? "browser" : "phone"), state: device.state ?? "confirmed", seen_at: device.seen_at ?? device.last_seen, seen_cli: device.seen_cli, app: device.app ?? null };
  const app = appBuildOf(d.app ? { build: d.app.build, platform: d.app.platform } : null), r = (l, v) => row(l, v, { width });
  return ["", ...r("Last seen", seenWords(d.seen_at, ctx.now ?? Date.now())), ...(d.kind === "browser" ? [] : r("App build", app ? `${app.build} (${PLATFORM[app.platform]})` : "Not reported")),
    ...r("Heard by", d.seen_cli ? `WorkTrust ${d.seen_cli}${ctx.cli && ctx.cli !== d.seen_cli ? ` (this computer runs ${ctx.cli})` : ""}` : "Not recorded yet"), ...r("Status", phoneVerdict(d, ctx).words)];
}

const since = (ms, now) => { const d = new Date(ms), day = (x) => new Date(x).toDateString(), hm = `${String(d.getHours()).padStart(2, "0")}:${String(d.getMinutes()).padStart(2, "0")}`; return day(ms) === day(now) ? `today ${hm}` : day(ms) === day(now - 86_400_000) ? `yesterday ${hm}` : d.toISOString().slice(0, 10); };
function serviceWords(s, cli) {
  if (!s) return "Not known";
  if (s.kind === "foreground") return "None on this system: it runs in a terminal";
  if (!s.installed) return "Not installed";
  if (s.handover) return `Runs ${s.runs ?? "an earlier release"}, moving to the new release now`;
  if (!s.runs) return "Not running";
  const installed = s.release ?? cli;
  return installed && releaseBefore(s.runs, installed) ? `Runs ${s.runs}, update ready (${installed} installed)` : `Runs ${s.runs}`;
}
function connectionWords(f) {
  if (f.gateway) return f.gateway.state === "stopped" ? "Stopped by WorkTrust" : `Held by the gateway, tries again ${f.gateway.retry_at ? `around ${since(f.gateway.retry_at, f.now).replace(/^today /, "")}` : "by itself"}`;
  if (!f.service?.runs) return "None (the service is not running)";
  if (!f.service.link) return "Not reported yet";
  return `${f.service.link.state === "connected" ? "Connected" : "Not connected"} since ${since(f.service.link.since, f.now)}`;
}
const AGENTS = { "claude-code": "Claude Code", codex: "Codex", opencode: "OpenCode", terminal: "Terminal" };
const REMOTE = { on: "On", off: "Off", paused_here: "Paused here", paused_phone: "Paused from a phone" };
const capital = (t) => (t ? `${t[0].toUpperCase()}${t.slice(1)}` : t);

/** The calm status. `f`: remote-cli.mjs status's facts; `paint`: cli-colour painter (bold titles, a dim footer, words unchanged). */
export function statusLines(f, { width = 80, paint = PLAIN } = {}) {
  const out = [], acts = new Map(), act = (say, command) => acts.set(`${say}|${command}`, { say, command }), r = (l, v) => out.push(...row(l, v, { width })), title = (t) => out.push("", `  ${paint.bold(t)}`);
  const cli = f.service?.runs ?? f.service?.release ?? f.cli, ctx = { cli, newest: f.newest, features: PHONE_FEATURES, linkEnded: Boolean(f.linkEnded), gatewayStopped: f.gateway?.state === "stopped" };
  title("This computer");
  r("Remote Agent", REMOTE[f.remote] ?? "Off");
  if (f.linkEnded) r("Link", `Ended${f.linkEnded.why === "expired" ? " (never confirmed in time)" : f.linkEnded.why === "removed" ? " (removed from your account)" : ""}`);
  r("Connection", connectionWords(f));
  r("Service", serviceWords(f.service, f.cli));
  r("Health", healthWord(f.health));
  r("Key", f.key ? maskKey(f.key) : "Not linked");
  if (!f.key) act("Link this computer:", "npx worktrust remote app");
  if (f.linkEnded || ctx.gatewayStopped) act("Link this computer again, then scan the QR:", "npx worktrust remote app");
  if (f.remote !== "off" && f.service?.installed && !f.service.runs && !f.service.handover) act("Start the service:", "npx worktrust remote app --no-pair");
  if (f.service?.runs && releaseBefore(f.service.runs, f.service.release ?? f.cli)) act("Update this computer:", "npx worktrust update");
  const devices = devicesOf(f.phones ?? { confirmed: [], pending: [] });
  title(`Phones (${devices.length})`);
  if (devices.length === 0) { out.push(`${" ".repeat(INDENT)}No phone is linked.`); if (f.key && !f.linkEnded) act("Link a phone:", "npx worktrust remote pair"); }
  for (const d of devices) {
    const verdict = phoneVerdict(d, ctx), what = `${capital(d.kind)} · …${last4(d.fingerprint)} · ${d.state === "pending" ? "waiting, " : ""}last seen ${seenWords(d.seen_at, f.now)}`;
    out.push(...row(d.name, what, { width }), ...row("", `${buildWords(d)} · ${verdict.words}`, { width }));
    if (verdict.kind === "confirm") act("Confirm a waiting phone:", "npx worktrust remote phones");
    if (["update_for", "newer", "update_app"].includes(verdict.kind)) act("Update the phone app, in the menu under Remote Agent:", "npx worktrust");
    if (verdict.kind === "update_computer") act("Update this computer:", "npx worktrust update");
  }
  const may = f.may ?? {};
  title("What a phone may do");
  const offWords = (name) => (may.chosen?.[name] === "off" ? "Off (turned off here)" : "Off"); // remote-read-along.mjs: a link turns on only what was not turned off here
  r("Read along", { live: "On", history: "Closed turns only" }[may.read] ?? offWords("read_along"));
  r("Send prompts", may.steer ? (may.steerMod === false ? "On, but its helper is missing in Claude Code" : "On") : offWords("desk_steering"));
  r("Voice (Siri)", may.voice ? (may.voiceRead ? "On, replies read aloud" : "On") : offWords("voice"));
  r("Agent modes", capital((may.modes ?? []).join(", ")) || "Manual, plan");
  r("Folders", `${may.projects ?? 0} ${may.projects === 1 ? "project" : "projects"}, ${may.roots ?? 0} ${may.roots === 1 ? "root" : "roots"}`);
  if (may.steer && may.steerMod === false) act("Add the helper again:", "npx worktrust remote desk-steer on");
  title("Agent");
  if (!(f.agents ?? []).length) out.push(`${" ".repeat(INDENT)}No agent found on this computer.`);
  for (const a of f.agents ?? []) r(AGENTS[a.adapter] ?? a.adapter, `${/\d+\.\d+\.\d+/.exec(a.version ?? "")?.[0] ?? a.version ?? "version not known"} · ${a.switched_off ? "installed, switched off" : a.adapter_ready ? "ready" : "installed, no remote adapter yet"}`);
  if (acts.size) out.push("", ...[...acts.values()].flatMap((a) => free("  ! ", a.say, width, a.command)));
  out.push("", ...free("  ", "Change a setting:", width, "npx worktrust remote <setting> on|off").map(paint.dim), ...free("    ", "settings: read-along, desk-steer, voice, awake", width).map(paint.dim), ...free("  ", "Every detail:", width, "npx worktrust remote status --details").map(paint.dim));
  return out;
}
