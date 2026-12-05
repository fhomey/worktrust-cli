/**
 * ROOTS AND NEW PROJECTS (owner, 2026-11-07: the phone's projects, each with its sessions, and a "New session" sheet
 * whose project may be New, with a storage location). docs/remote-agents/PROTOCOL.md "Projects and sessions".
 *
 * A ROOT is a parent folder the person added at the keyboard (`worktrust remote roots add <dir> [--git-init]`), held to
 * the same rule as a granted project (canonical, every symlink resolved, never the disk's root, the home folder or above
 * it, never a folder of secrets). A phone may ask for ONE new, empty folder inside a root (`project.create`): a single
 * name of [A-Za-z0-9._-] that does not start with a dot and does not exist yet. The computer makes that folder and nothing
 * else (no parents, no files), checks after making it that it sits directly inside the root, grants it as a project, and
 * runs `git init` in it only when the person enabled that for the root. Nothing a phone sends names a path.
 *
 * BROAD ROOTS OPEN EXISTING PROJECTS (owner, 2026-11-12: "broad roots, not full access"; CLI 0.11.7). The inventory also
 * lists the git projects that already lie DIRECTLY inside each root (rootProjects), most recently changed first, within
 * the inventory's 30; a phone may start a session in one by the id the inventory gave, never by a path. Each is held to
 * the granted-project rule (canonicalProject: never the home folder or above it, never a folder of secrets) and must
 * still sit directly inside its root once every link is resolved, so a link in a root that points elsewhere opens nothing.
 */
import { execFileSync } from "node:child_process";
import { createHmac } from "node:crypto";
import { existsSync, lstatSync, mkdirSync, readdirSync, realpathSync, rmdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, join, relative, sep } from "node:path";
import * as P from "./remote-protocol.mjs";
import { canonicalProject } from "./remote-policy.mjs";
import { encodeProjectDir, transcriptFacts } from "./remote-desk-sessions.mjs";
import { loadAutoShare, projectIdOf } from "./remote-store.mjs";

export const MAX_ROOTS = 20;
/** The inventory lists 30 projects; a phone creates no more than that (review 2026-11-07, P3-9). */
export const MAX_PROJECTS = 30;

export const rootIdOf = (projectSecret, canonicalPath) =>
  `rot_${P.toBase64Url(createHmac("sha256", Buffer.from(projectSecret)).update(`worktrust-remote/v1/root\n${canonicalPath}`).digest().subarray(0, 16))}`;

/** "Desktop/WorkTrust" for a folder under the home folder; else its last two segments. Sealed, for the phone's picker. */
export function rootLabel(path) {
  const home = homedir();
  const inside = path.startsWith(home + sep) ? relative(home, path) : path.split(sep).filter(Boolean).slice(-2).join("/");
  return (inside || basename(path) || path).split(sep).join("/").slice(0, 256);
}

/** `roots add`: the folder's canonical path under the project rule, or why not. */
export function checkRoot(dir) {
  const canonical = canonicalProject(dir);
  return canonical.ok ? { ok: true, path: canonical.path } : { ok: false, reason: canonical.reason.replace("granted: grant one project folder", "a root: add the folder your projects go in") };
}

/**
 * The main repository a project's folder is a git WORKTREE of (owner, 2026-11-08: a worktree's sessions sit under its
 * main repository on the phone), or null: the main checkout itself, a folder outside git, or git not answering in time.
 * `git rev-parse --git-common-dir` names the main repository's .git for a worktree and the folder's own for the main
 * checkout. Asked once per folder per run of the daemon; never a path a phone sent.
 */
const mains = new Map();
export function worktreeMain(path) {
  if (mains.has(path)) return mains.get(path);
  let main = null;
  try {
    const ask = (flag) => execFileSync("git", ["rev-parse", "--path-format=absolute", flag], { cwd: path, encoding: "utf8", stdio: ["ignore", "pipe", "ignore"], timeout: 5_000, windowsHide: true }).trim();
    const common = ask("--git-common-dir");
    const top = realpathSync(ask("--show-toplevel"));
    if (basename(common) === ".git") { const repo = realpathSync(dirname(common)); if (repo !== top) main = repo; }
  } catch { main = null; }
  mains.set(path, main);
  return main;
}

/**
 * project.create: → { ok: true, project, git } or { ok: false, reason } with a protocol reject reason. `o`: { name,
 * root (a roots.json entry), projectSecret, projects, saveProjects, now }.
 */
export function createProject(o) {
  if (!P.projectNameOk(o.name)) return { ok: false, reason: "unsupported" };
  if (!o.root) return { ok: false, reason: "not_found" };
  if (o.projects().length >= MAX_PROJECTS) return { ok: false, reason: "busy" };
  const root = checkRoot(o.root.path);
  if (!root.ok || root.path !== o.root.path) return { ok: false, reason: "not_found" }; // moved, gone, or now a link elsewhere
  const target = join(root.path, o.name);
  let exists = existsSync(target);
  try { lstatSync(target); exists = true; } catch { /* free */ }
  if (exists) return { ok: false, reason: "conflict" };
  try { mkdirSync(target, { mode: 0o755 }); } catch { return { ok: false, reason: "conflict" }; } // one folder, no parents
  const made = realpathSync(target);
  if (dirname(made) !== root.path || basename(made) !== o.name) { try { rmdirSync(target); } catch { /* left empty */ } return { ok: false, reason: "conflict" }; }
  let git = false;
  if (o.root.git_init === true) {
    try { execFileSync("git", ["init", "-q"], { cwd: made, stdio: "ignore", timeout: 15_000, windowsHide: true }); git = true; } catch { git = false; }
  }
  const list = o.projects();
  const project_id = projectIdOf(o.projectSecret, made); // the id `worktrust remote projects add` gives the folder
  o.saveProjects([...list.filter((p) => p.project_id !== project_id), { project_id, path: made, added_at: o.now(), root_id: o.root.root_id }]);
  return { ok: true, git, project: { project_id, label: o.name.slice(0, 256), path: made.slice(0, 4096), root_id: o.root.root_id } };
}


/** A git project's folder: it holds `.git` (a folder, or a worktree's file). */
const isGitProject = (path) => { try { lstatSync(join(path, ".git")); return true; } catch { return false; } };

/**
 * The existing git projects directly inside the roots, as session projects { project_id, path, root_id, from_root: true },
 * newest change first, leaving out what `granted` already lists; at most `limit`. Read at the computer, every time.
 */
export function rootProjects(roots, projectSecret, granted = [], limit = MAX_PROJECTS) {
  const taken = new Set(granted.map((p) => p.path)), found = [];
  for (const r of roots) {
    const root = checkRoot(r.path);
    if (!root.ok || root.path !== r.path) continue; // moved, gone, or now a link elsewhere
    let names = [];
    try { names = readdirSync(root.path, { withFileTypes: true }).filter((d) => (d.isDirectory() || d.isSymbolicLink()) && !d.name.startsWith(".")).map((d) => d.name); } catch { continue; }
    for (const name of names.slice(0, 2000)) {
      const canonical = canonicalProject(join(root.path, name));
      if (!canonical.ok || dirname(canonical.path) !== root.path || taken.has(canonical.path) || !isGitProject(canonical.path)) continue;
      let changed = 0;
      try { changed = statSync(canonical.path).mtimeMs; } catch { continue; }
      taken.add(canonical.path);
      found.push({ project_id: projectIdOf(projectSecret, canonical.path), path: canonical.path, root_id: r.root_id, from_root: true, changed });
    }
  }
  return found.sort((a, b) => b.changed - a.changed).slice(0, Math.max(0, limit)).map(({ changed, ...p }) => p);
}

/**
 * What a session may run in: the granted projects, then the existing projects inside the roots, then (CLI 0.11.30, while the
 * keyboard's `remote projects auto` is on) the folders shared by their own Claude Code sessions (autoProjects), 30 in all.
 */
export function sessionProjects({ projects, roots, projectSecret }) {
  const granted = projects().slice(0, MAX_PROJECTS), added = roots();
  const reach = [...granted, ...rootProjects(added, projectSecret, granted, MAX_PROJECTS - granted.length)];
  if (!autoOn() || reach.length >= MAX_PROJECTS) return reach;
  return [...reach, ...autoProjects({ shared: reach.map((p) => p.path), roots: added.map((r) => r.path), projectSecret, limit: MAX_PROJECTS - reach.length })];
}

/**
 * A NEW PROJECT ON THE PHONE AT ONCE (CLI 0.11.30; the owner, 2026-12-04: "als je nieuwe projecten maakt, en sinds de CLI alle
 * projecten doet, dan moet het ook de nieuwe projecten kunnen toevoegen in de mobiele app gelijk"). Claude Code keeps each session
 * under `~/.claude/projects/<the folder, encoded>/<uuid>.jsonl`; a folder whose newest session there is at most AUTO_DAYS old is
 * SHARED BY ITS OWN SESSION, without `projects add`, while the keyboard's switch is on (`npx worktrust remote projects auto
 * on|off`, settings `auto_projects`, default on; written by remote-cli.mjs alone, never by a phone, the web or the daemon:
 * check-remote-cli rule K). Of a transcript only its recorded working folder is read, here, on this computer.
 *
 * NEVER MORE THAN A PROJECT. A folder is refused (autoShareRefusal) when the grant rule refuses it (canonicalProject: gone, the
 * disk's root, the home folder or above it, a folder of secrets), when it lies outside the home folder, under a hidden folder of
 * home or a system one (~/Library, ~/Applications, ~/Public), when it is a folder that holds projects (~/Desktop, ~/Documents,
 * ~/code …, or an added root), and when another project lies inside it (a parent is never shared for its child's sounds; it needs
 * its own session AND holds no other project). Grants and roots keep working; a folder already reachable through them is theirs.
 */
export const AUTO_DAYS = 14, UNSHARED_DAYS = AUTO_DAYS, AUTO_SCAN_MS = 2_000;
const TRANSCRIPT = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\.jsonl$/;
const SYSTEM = new Set(["Library", "Applications", "Public", "AppData"]); // AppData: Windows (review of ac7e6dd84)
const CONTAINERS = new Set(["Desktop", "Documents", "Downloads", "Developer", "Projects", "projects", "code", "Code", "src", "repos", "Repos", "git", "dev", "work", "workspace", "Sites", "Pictures", "Movies", "Music", "Dropbox", "OneDrive", "Google Drive"]);
const realHome = () => { try { return realpathSync.native(homedir()); } catch { return homedir(); } };
/** The keyboard's switch (auto-projects.json, remote-store.mjs): on unless typed off; a file that cannot be read shares nothing more (the allow-list). */
export const autoOn = () => { try { return loadAutoShare().on !== false; } catch { return false; } };
const hiddenNow = () => { try { return loadAutoShare().hidden; } catch { return []; } };
/**
 * A git project one or two levels down (review of ac7e6dd84 B; final review 3: ~/clients/acme/api holds ~/clients): the folder
 * holds a project, seen or not. Read bounded: a folder of more than READ_MAX entries, or more than READ_MAX folders looked at in
 * all, is taken to hold one (fail closed: what cannot be read whole is never shared). Kept AUTO_SCAN_MS per folder.
 */
const READ_MAX = 2000, held = new Map();
function holdsGitChild(path, now = Date.now()) {
  const kept = held.get(path);
  if (kept && now - kept.at < AUTO_SCAN_MS && now >= kept.at) return kept.value;
  let budget = READ_MAX;
  const dirs = (dir) => { const all = readdirSync(dir, { withFileTypes: true }); if (all.length > READ_MAX) throw new Error("too large"); return all.filter((d) => d.isDirectory() && !d.name.startsWith(".")).map((d) => join(dir, d.name)); };
  let value = false;
  try {
    outer: for (const child of dirs(path)) {
      if ((budget -= 1) < 0) throw new Error("too large");
      if (isGitProject(child)) { value = true; break; }
      let below = [];
      try { below = dirs(child); } catch (e) { if (e?.message === "too large") throw e; continue; }
      for (const grand of below) { if ((budget -= 1) < 0) throw new Error("too large"); if (isGitProject(grand)) { value = true; break outer; } }
    }
  } catch (e) { value = e?.message === "too large"; }
  if (held.size > 500) held.clear();
  held.set(path, { at: now, value });
  return value;
}

/** Why a folder is never shared by its sessions, or null. `roots`: the added roots' paths (each a folder that holds projects). */
export function autoShareRefusal(path, home = realHome(), roots = []) {
  const canonical = canonicalProject(path);
  if (!canonical.ok) return canonical.reason;
  // The name as the disk spells it (review of ac7e6dd84, A): on a case-insensitive disk `~/desktop` IS ~/Desktop and `~/library/keychains` IS ~/Library/Keychains.
  let spelled = null;
  try { spelled = realpathSync.native(path); } catch { spelled = null; }
  if (canonical.path !== path || spelled !== path) return "not its own canonical path";
  if (!path.startsWith(home + sep)) return "outside the home folder";
  const first = relative(home, path).split(sep)[0];
  if (first.startsWith(".") || SYSTEM.has(first)) return "a hidden or system folder";
  if ((dirname(path) === home && CONTAINERS.has(basename(path))) || roots.includes(path) || holdsGitChild(path)) return "a folder that holds projects";
  return null;
}

/** The working folders of this computer's recent Claude Code sessions, canonical and existing: [{ path, sessions, last_activity_at }], newest first. */
let scanned = null;
const cwds = new Map();
export function claudeFolders({ home = homedir(), now = Date.now(), days = AUTO_DAYS } = {}) {
  const store = join(home, ".claude", "projects"), since = now - days * 86_400_000, byPath = new Map();
  let stamp = 0;
  try { stamp = statSync(store).mtimeMs; } catch { stamp = 0; }
  // One scan serves AUTO_SCAN_MS (a session added to a folder is seen after it); a new folder in the store is seen at once.
  if (scanned && scanned.home === home && scanned.stamp === stamp && now - scanned.at < AUTO_SCAN_MS && now >= scanned.at) return scanned.rows;
  let folders = [];
  try { folders = readdirSync(store, { withFileTypes: true }).filter((d) => d.isDirectory()).map((d) => d.name).slice(0, 2000); } catch { folders = []; }
  const PER_FOLDER = 500; // transcripts looked at per folder, at most
  for (const folder of folders) {
    let recent = [];
    try { recent = readdirSync(join(store, folder)).filter((n) => TRANSCRIPT.test(n)).slice(0, PER_FOLDER).map((n) => { try { return { file: join(store, folder, n), mtime: Math.floor(lstatSync(join(store, folder, n)).mtimeMs) }; } catch { return null; } }).filter((f) => f && f.mtime >= since); } catch { continue; }
    if (!recent.length) continue;
    recent.sort((a, b) => b.mtime - a.mtime);
    const key = `${recent[0].file}|${recent[0].mtime}`;
    let cwd = cwds.get(key);
    if (cwd === undefined) { try { cwd = transcriptFacts(recent[0].file).cwd ?? null; } catch { cwd = null; } cwds.set(key, cwd); }
    const canonical = cwd ? canonicalProject(cwd) : { ok: false };
    // The store's folder must be the one Claude Code names for that working folder: a transcript copied into another folder claims nothing.
    if (!canonical.ok || (encodeProjectDir(cwd) !== folder && encodeProjectDir(canonical.path) !== folder)) continue;
    const was = byPath.get(canonical.path);
    byPath.set(canonical.path, { path: canonical.path, sessions: (was?.sessions ?? 0) + recent.length, last_activity_at: Math.max(was?.last_activity_at ?? 0, recent[0].mtime) });
  }
  if (cwds.size > 4000) cwds.clear();
  const rows = [...byPath.values()].sort((a, b) => b.last_activity_at - a.last_activity_at);
  scanned = { home, stamp, at: now, rows };
  return rows;
}

const within = (path, list) => list.some((p) => path === p || path.startsWith(p + sep));
/** The folders shared by their own sessions, as session projects { project_id, path, root_id: null, auto: true }, newest first. */
export function autoProjects({ shared = [], roots = [], projectSecret, home = realHome(), now = Date.now(), limit = MAX_PROJECTS }) {
  const hidden = hiddenNow(); // `remote projects hide <folder>` at the keyboard: that folder and what lies inside it
  const passed = claudeFolders({ now }).filter((f) => !within(f.path, hidden) && autoShareRefusal(f.path, home, roots) === null);
  const everyProject = [...shared, ...claudeFolders({ now }).map((f) => f.path)]; // every folder seen, hidden and refused ones included: hiding a child never exposes its parent (final review 1)
  return passed.filter((f) => !within(f.path, shared) && !everyProject.some((p) => p !== f.path && p.startsWith(f.path + sep)))
    .slice(0, Math.max(0, limit)).map((f) => ({ project_id: projectIdOf(projectSecret, f.path), path: f.path, root_id: null, auto: true }));
}

/**
 * What `npx worktrust remote projects` names as NOT shared (read at the keyboard alone, sent nowhere): the folders of recent
 * Claude Code sessions a phone cannot reach (not a grant or a root's project, not inside one, not a git worktree of one, and,
 * while `auto` is on, not shared by their own sessions either), with why. → [{ path, sessions, last_activity_at, why }].
 */
export function unsharedFolders({ shared, auto = [], roots = [], now = Date.now(), limit = 20 }) {
  const home = realHome(), all = claudeFolders({ now }), hidden = hiddenNow();
  const why = (f) => (!autoOn() ? null : within(f.path, hidden) ? "hidden at this keyboard (npx worktrust remote projects show)" : autoShareRefusal(f.path, home, roots)
    ?? ([...shared.paths, ...all.map((x) => x.path)].some((p) => p !== f.path && p.startsWith(f.path + sep)) ? "holds another project" : "beyond the 30 a phone lists"));
  return all.filter((f) => !within(f.path, shared.paths) && !auto.includes(f.path) && !((m) => m && within(m, shared.paths))(worktreeMain(f.path)))
    .slice(0, limit).map((f) => ({ ...f, why: why(f) }));
}

/** A path as one shell word, for a command printed to be typed (boundary review F1, 2026-12-04: an unquoted path with a space granted another folder; check-remote-cli rule K). */
export const shellQuote = (text) => (/^[A-Za-z0-9_./~@%+=:,-]+$/.test(text) ? text : `'${text.replace(/'/g, "'\\''")}'`);
