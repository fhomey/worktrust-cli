/**
 * ARCHIVE, TRASH AND THE WAY BACK ON THIS COMPUTER (CLI 0.11.28; owner, 2026-11-29; docs/remote-agents/MAIL-ARCHIVE-TRASH.md).
 * The mail door (remote-mail.mjs) hands mail.caps.get, mail.move and mail.restore here; each is answered with ONE receipt for
 * the asking phone (mail.caps, mail.moved, mail.restored), never a word of mail.
 *
 *   caps      measured per mailbox (remote-mail-imapbox.mjs `moveCaps`: the folders the server MARKS and its MOVE / UIDPLUS;
 *             remote-mail-graph.mjs: Graph's archive folder), kept CAPS_MS in memory, measured again on `refresh` or when
 *             a move found the server changed; a mailbox that could not be asked now says so (`offline`, `auth_failed`) and
 *             is not kept
 *   move      the thread's messages IN THE INBOX only (its Sent copies stay where they are), one move at a time per mailbox
 *   journal   moves.json (0600, beside the index): each receipt by its command id, so a command handed here twice answers
 *             the same receipt and moves nothing twice (the daemon's own journal already answers a duplicate before it
 *             reaches a door); each way back by its restore id with where every message came from and went, single use,
 *             MAIL_RESTORE_MS, pruned on every write. Ids, folders and UIDs only: no address, subject or text.
 * Logs carry ids, kinds, counts and classes.
 */
import { join } from "node:path";
import * as P from "./remote-protocol.mjs";
import { readMailFile, writeMailFile } from "./remote-mail-files.mjs";

export const CAPS_MS = 6 * 60 * 60_000;
const LABEL = { archive: "archived", trash: "trashed" };
const CLASS = new Set(P.MAIL_MOVE_CLASSES);
const classOf = (code) => (CLASS.has(code) ? code : "rejected");

/** o: { dir, now, random, log, index, accountOf(id), transportOf(account) }. */
export function createMoves(o) {
  const file = join(o.dir, "moves.json");
  let journal = { receipts: {}, ways: {} };
  try { const read = JSON.parse(readMailFile(file)); if (read && typeof read === "object") journal = { receipts: read.receipts ?? {}, ways: read.ways ?? {} }; } catch { /* none yet */ }
  const save = () => {
    const since = o.now() - P.MAIL_RESTORE_MS;
    for (const [k, r] of Object.entries(journal.receipts)) if (r.at < since) delete journal.receipts[k];
    for (const [k, w] of Object.entries(journal.ways)) if (w.at < since) delete journal.ways[k];
    writeMailFile(file, JSON.stringify(journal));
  };
  /** Receipts and ways back older than MAIL_RESTORE_MS go, at start, on every write and on the hourly sweep (review P3). */
  const prune = () => { const before = JSON.stringify(journal); const since = o.now() - P.MAIL_RESTORE_MS; for (const [k, r] of Object.entries(journal.receipts)) if (r.at < since) delete journal.receipts[k]; for (const [k, w] of Object.entries(journal.ways)) if (w.at < since) delete journal.ways[k]; if (JSON.stringify(journal) !== before) writeMailFile(file, JSON.stringify(journal)); };
  prune();
  const caps = new Map(); // account_id → { row, folders, gmail, move, plus, at }
  const tails = new Map(); // account_id → the promise of its last act: one at a time per mailbox
  const serial = (accountId, job) => { const run = (tails.get(accountId) ?? Promise.resolve()).then(job, job); tails.set(accountId, run.catch(() => {})); return run; };

  /** One mailbox's measured abilities; `refresh` measures again. */
  async function capsOf(account, refresh = false) {
    const held = caps.get(account.account_id);
    if (held && !refresh && o.now() - held.at < CAPS_MS) return held;
    const none = (limit) => ({ row: { account_id: account.account_id, archive: false, trash: false, undo: false, limit, checked_at: null } });
    const t = o.transportOf(account);
    if (!t?.moveCaps) return none("not_configured");
    let got;
    try { got = await t.moveCaps(account.folders ?? null); } catch (e) { return none(e?.code === "auth_failed" || e?.code === "app_password_needed" ? "auth_failed" : "offline"); }
    if (got.limit === "offline" || got.limit === "auth_failed") return none(got.limit);
    // `chosen` only for a role the person's choice IS the folder of (final review P3 a): not when the server now marks it, nor when it no longer fits.
    const mine = (role) => (account.folders?.[role] && got.folders?.[role] === account.folders[role] && !got.marked?.[role] ? account.folders[role] : null);
    const pick = mine("archive") || mine("trash") ? { chosen: { archive: mine("archive"), trash: mine("trash") } } : {};
    const measured = { ...got, row: { account_id: account.account_id, archive: got.archive, trash: got.trash, undo: got.undo, limit: got.limit, checked_at: o.now(), ...pick }, at: o.now() };
    caps.set(account.account_id, measured);
    o.log("mail_caps", { account_id: account.account_id, archive: got.archive, trash: got.trash, undo: got.undo, limit: got.limit });
    return measured;
  }

  async function capsBody(req, accounts, refresh) {
    const rows = [];
    for (const a of accounts.slice(0, P.MAIL_MAX_ACCOUNTS)) rows.push((await capsOf(a, refresh)).row);
    return { request_id: req, accounts: rows };
  }

  /** A receipt kept by its command id, then told; the same command id answers the same receipt again. */
  const remember = (req, type, body) => { journal.receipts[req] = { type, body, at: o.now() }; save(); return { type, body }; };
  const again = (req) => journal.receipts[req] ?? null;

  async function move({ req, threadId, to }) {
    const kept = again(req);
    if (kept) return kept;
    const no = (outcome, code) => remember(req, "mail.moved", { request_id: req, thread_id: threadId, to, outcome, code, moved: 0, restore_id: null, restore_until: null });
    const msgs = o.index.thread(threadId);
    const account = msgs.length ? o.accountOf(msgs[0].account_id) : null;
    if (!account) return no("not_found", "not_in_inbox");
    return serial(account.account_id, async () => {
      const done = again(req); // a twin of this command that waited behind the first
      if (done) return done;
      const c = await capsOf(account);
      if (!c.row[to]) { const l = c.row.limit; return l === "auth_failed" ? no("failed", "auth_failed") : l === "offline" || l === "not_configured" ? no("failed", "unreachable") : no("unsupported", l === "no_move" ? "no_move" : "no_folder"); }
      const inbox = o.index.thread(threadId).filter((m) => m.folder === "inbox" && m.remote_ref).slice(0, P.MAIL_MOVE_MAX);
      if (inbox.length === 0) return no("not_found", "not_in_inbox");
      const r = await o.transportOf(account).moveOut(inbox.map((m) => m.remote_ref), to, c);
      const byRef = new Map(inbox.map((m) => [m.remote_ref, m.message_id]));
      // Messages the server no longer has in INBOX (re-review P2-1): out of the index's inbox too, so the thread does not stay listed by a ghost.
      const gone = new Map((r.absent ?? []).filter((ref) => byRef.has(ref)).map((ref) => [byRef.get(ref), null]));
      if (gone.size) o.index.moved(threadId, "gone", gone, true); // gone, not moved: never shown under Archived or Trashed
      if (!r.ok) {
        if (r.code === "stale" || r.code === "no_folder" || r.code === "no_move") caps.delete(account.account_id); // measured again next time
        o.log("mail_move", { account_id: account.account_id, act: to, outcome: r.code });
        return no(r.code === "not_in_inbox" ? "not_found" : r.code === "no_folder" || r.code === "no_move" ? "unsupported" : "failed", classOf(r.code));
      }
      const placeOf = (x) => (x.dest_uid === null ? null : x.dest_validity === null ? x.dest_uid : `${x.dest}\n${x.dest_validity}\n${x.dest_uid}`); // Graph: the same immutable id
      const refs = new Map(r.moved.map((x) => [byRef.get(x.ref), placeOf(x)]));
      o.index.moved(threadId, LABEL[to], refs, true);
      const back = r.moved.every((x) => x.dest_uid !== null) ? { how: c.copyArchive && to === "archive" ? "copy" : "move", items: r.moved.map((x) => ({ message_id: byRef.get(x.ref), dest: x.dest, dest_validity: x.dest_validity, dest_uid: x.dest_uid })) } : null;
      const restore_id = back ? P.mintId("mrs", o.random) : null;
      if (back) journal.ways[restore_id] = { account_id: account.account_id, thread_id: threadId, to, ...back, at: o.now(), used: false };
      o.log("mail_move", { account_id: account.account_id, act: to, outcome: "done", moved: r.moved.length, undo: back !== null });
      return remember(req, "mail.moved", { request_id: req, thread_id: threadId, to, outcome: "done", code: null, moved: r.moved.length, restore_id, restore_until: restore_id ? o.now() + P.MAIL_RESTORE_MS : null });
    });
  }

  async function restore({ req, restoreId }) {
    const kept = again(req);
    if (kept) return kept;
    const way = journal.ways[restoreId];
    const no = (outcome, code) => remember(req, "mail.restored", { request_id: req, restore_id: restoreId, thread_id: way?.thread_id ?? null, outcome, code, moved: 0 });
    if (!way) return no("not_found", "expired");
    if (way.used) return no("not_found", "used");
    if (o.now() - way.at > P.MAIL_RESTORE_MS) return no("not_found", "expired");
    const account = o.accountOf(way.account_id);
    if (!account) return no("not_found", "not_in_inbox");
    return serial(account.account_id, async () => {
      const done = again(req);
      if (done) return done;
      if (journal.ways[restoreId]?.used) return no("not_found", "used");
      way.used = true; save(); // single use: taken before the server is asked, so a second ask can never move it twice
      const r = await o.transportOf(account).moveBack(way.items, way.how, await capsOf(account));
      // Nothing was written: the way back stays, and the receipt says so (`not_sent`, re-review P3-1), so a phone offers Undo again only then.
      if (!r.ok && r.sent === false && (r.code === "unreachable" || r.code === "auth_failed" || r.code === "no_move")) { way.used = false; save(); o.log("mail_restore", { account_id: account.account_id, outcome: "not_sent" }); return no("failed", "not_sent"); }
      if (!r.ok) { o.log("mail_restore", { account_id: account.account_id, outcome: r.code }); return no(r.code === "not_in_inbox" || r.code === "stale" ? "not_found" : r.code === "no_move" ? "unsupported" : "failed", classOf(r.code)); }
      const byUid = new Map(way.items.map((i) => [String(i.dest_uid), i.message_id]));
      o.index.moved(way.thread_id, LABEL[way.to], new Map(r.back.map((b) => [byUid.get(String(b.dest_uid)), b.ref])), false);
      o.log("mail_restore", { account_id: account.account_id, outcome: "done", moved: r.back.length });
      return remember(req, "mail.restored", { request_id: req, restore_id: restoreId, thread_id: way.thread_id, outcome: "done", code: null, moved: r.back.length });
    });
  }

  /**
   * THE PERSON'S ARCHIVE AND TRASH FOLDERS (owner, 2026-12-01): an IMAP mailbox's own folders listed, a choice kept with the
   * mailbox (o.saveChoice: the vault's record on this computer), refused for INBOX, a folder the server does not list, or the
   * same folder for both. → the mail.folders body.
   */
  async function folders({ req, accountId, choice }) {
    const account = o.accountOf(accountId);
    if (!account) return null;
    const held = account.folders ?? { archive: null, trash: null };
    const body = (info, refused, now) => ({ request_id: req, account_id: accountId, options: info?.options ?? { archive: [], trash: [] }, archive: now.archive, trash: now.trash, marked: { archive: !!info?.marked.archive, trash: !!info?.marked.trash }, refused });
    const t = o.transportOf(account);
    if (!t?.folderInfo) return body(null, "not_imap", held);
    let info;
    try { info = await t.folderInfo(); } catch (e) { return body(null, e?.code === "auth_failed" || e?.code === "app_password_needed" ? "auth_failed" : "unreachable", held); }
    if (choice === undefined) return body(info, null, held);
    const refused = P.folderChoiceRefusal(info.facts, info.boxes, choice); // checked against the whole list (re-review P3-7) and both roles' folders (P2-3)
    if (refused) return body(info, refused, held);
    o.saveChoice(accountId, { archive: choice.archive, trash: choice.trash });
    caps.delete(accountId); // measured again with the choice
    o.log("mail_folders", { account_id: accountId, archive: choice.archive !== null, trash: choice.trash !== null });
    return body(info, null, choice);
  }

  return { capsBody, capsOf, move, restore, folders, prune, receiptOf: again, forget: (accountId) => { caps.delete(accountId); } };
}
