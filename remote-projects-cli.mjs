/**
 * `npx worktrust remote projects …` AT THIS KEYBOARD (CLI 0.11.30; split out of remote-cli.mjs). What a phone may reach, said and
 * changed here alone: the granted folders (`add`, `remove`), the projects inside the roots, and the folders SHARED BY THEIR OWN
 * Claude Code sessions (owner, 2026-12-04, remote-projects.mjs autoProjects) with their switch and their exceptions:
 *
 *   auto on|off|status   sharing by sessions (auto-projects.json, remote-store.mjs; default on). Off: grants and roots only.
 *   hide|show <folder>   one folder (and what lies inside it) kept out of sharing by sessions, or let back in.
 *   (bare)               the lists, and what no phone may reach with the command that shares it, the path shell-quoted.
 *
 * Only this module writes auto-projects.json (saveAutoShare; check-remote-cli rule K): no phone, browser, app door or daemon can
 * turn it on, off or change what it hides. `autoNotice` says once, at the first remote command a person runs after the update
 * on a paired computer, that sharing by sessions is on and how to turn it off.
 */
import { basename, resolve } from "node:path";
import { canonicalProject } from "./remote-policy.mjs";
import { autoOn, sessionProjects, shellQuote, UNSHARED_DAYS, unsharedFolders } from "./remote-projects.mjs";
import { loadAutoShare, loadIdentity, loadProjects, loadRoots, saveAutoShare } from "./remote-store.mjs";

const reachNow = () => sessionProjects({ projects: loadProjects, roots: loadRoots, projectSecret: Buffer.alloc(32) });
const folderOf = (typed) => { const c = canonicalProject(typed ?? ""); return c.ok ? c.path : resolve(typed ?? ""); };

/** `settingsChange`: remote-cli.mjs's one keyboard door for a grant (applySettingsChange { kind: "keyboard" }). */
export async function projectsCommand(io, rest, settingsChange) {
  const list = loadProjects(), [word, ...args] = rest;
  if (word === "add" && args.length > 1) io.fail("  One folder at a time: put a path with spaces in quotes (npx worktrust remote projects add '<folder>').");
  if (word === "add") return settingsChange(io, { what: "projects", add: args[0] ?? "" });
  if (word === "remove") {
    const gone = list.find((p) => p.project_id === args[0] || p.path === folderOf(args[0]));
    await settingsChange(io, { what: "projects", remove: args[0] ?? "" });
    if (gone && reachNow().some((p) => p.auto && p.path === gone.path)) io.say(`  It stays reachable through its Claude Code sessions. Keep it out of that too: npx worktrust remote projects hide ${shellQuote(gone.path)}`);
    return;
  }
  if (word === "auto") return autoCommand(io, args[0] ?? "status");
  if (word === "hide" || word === "show") return hideCommand(io, word, args);
  io.say(`  Granted folders (${list.length}):`); for (const p of list) io.say(`    ${p.path}  (${basename(p.path)})`);
  const reach = reachNow(), inRoots = reach.filter((p) => p.root_id && !p.auto).map((p) => p.path), auto = reach.filter((p) => p.auto).map((p) => p.path);
  if (inRoots.length) io.say(`  Inside your roots (${inRoots.length}): ${inRoots.map((p) => basename(p)).join(", ")}`);
  io.say(autoOn() ? `  Shared by their Claude Code sessions (${auto.length}; last ${UNSHARED_DAYS} days; off: npx worktrust remote projects auto off):` : "  Sharing by Claude Code sessions is off (on: npx worktrust remote projects auto on).");
  for (const p of auto) io.say(`    ${p}`);
  const hidden = loadAutoShare().hidden; if (hidden.length) io.say(`  Hidden from sharing by sessions: ${hidden.join(", ")}`);
  const unshared = unsharedFolders({ shared: { paths: [...list.map((p) => p.path), ...inRoots] }, auto, roots: loadRoots().map((r) => r.path) });
  if (!unshared.length) return;
  io.say(`  Not shared with your phone (Claude Code sessions in the last ${UNSHARED_DAYS} days):`);
  for (const f of unshared) { io.say(`    ${f.path}  (${f.sessions} session${f.sessions === 1 ? "" : "s"}${f.why ? `; ${f.why}` : ""})`); io.say(`      share it: npx worktrust remote projects add ${shellQuote(f.path)}`); }
}

/** `remote projects auto on|off|status`. */
function autoCommand(io, word) {
  if (word === "on" || word === "off") {
    saveAutoShare({ on: word === "on", told: true });
    return io.say(word === "on" ? "  ✓ Every folder with its own Claude Code session (last 14 days) is reachable by your phone, never home, a system folder or one that holds projects." : "  ✓ Only granted folders and the projects inside your roots are reachable by your phone (npx worktrust remote projects add <folder>).");
  }
  if (word !== "status") io.fail("npx worktrust remote projects auto on|off|status");
  io.say(`  Sharing by Claude Code sessions: ${autoOn() ? "on" : "off"}`);
}

/** `remote projects hide|show <folder>`: one folder kept out of sharing by sessions (a grant still shares it), or let back in. */
function hideCommand(io, word, args) {
  if (args.length !== 1 || !args[0]) io.fail(`  npx worktrust remote projects ${word} <folder> (one folder; a path with spaces in quotes)`);
  const folder = folderOf(args[0]), hidden = loadAutoShare().hidden.filter((p) => p !== folder);
  saveAutoShare({ hidden: word === "hide" ? [...hidden, folder].slice(-200) : hidden });
  io.say(word === "hide" ? `  ✓ ${folder} is not shared by its Claude Code sessions any more (a grant still shares it). Again: npx worktrust remote projects show ${shellQuote(folder)}` : `  ✓ ${folder} is shared by its Claude Code sessions again, as every other folder.`);
}

/**
 * Once, on a paired computer: at a link, as the line after the switches' block (remote-cli.mjs, after switchesAtLink; `at: "link"`),
 * or at the first remote command a person runs after the update. Either marks it said; it never turns anything on or off.
 */
export function autoNotice(io, { at = "update" } = {}) {
  try {
    if (io.has?.("json") || loadAutoShare().told || !loadIdentity()) return false;
    saveAutoShare({ told: true });
    if (at === "link") { io.say(`  ${autoOn() ? "✓ Projects shared by their own Claude Code sessions: on (every folder with its own session, never home, a system folder or one that holds projects). Off: npx worktrust remote projects auto off" : "Projects shared by their own Claude Code sessions: off (on: npx worktrust remote projects auto on)"}`); return true; }
    if (!autoOn()) return false;
    io.say("  New: every folder with its own Claude Code session (last 14 days) is reachable by your linked phones by itself, never your");
    io.say("  home folder, a system folder or one that holds projects. Turn it off: npx worktrust remote projects auto off · keep one");
    io.say("  folder out: npx worktrust remote projects hide <folder> · see them: npx worktrust remote projects");
    return true;
  } catch { return false; }
}
