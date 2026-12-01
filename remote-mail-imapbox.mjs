/**
 * AN APP-PASSWORD MAILBOX: GMAIL, ICLOUD, YAHOO OR ANY IMAP + SMTP SERVER (docs/remote-agents/MAIL.md §Providers). The
 * transport the sync engine (remote-mail-sync.mjs), the thread view and the outbox use, on remote-mail-imap.mjs,
 * remote-mail-smtp.mjs and remote-mail-mime.mjs.
 *
 *   presets   gmail imap.gmail.com 993 / smtp.gmail.com 465; icloud imap.mail.me.com 993 / smtp.mail.me.com 587 STARTTLS
 *             (polled: no IDLE); yahoo imap.mail.yahoo.com 993 / smtp.mail.yahoo.com 465; imap: the hosts the person gave
 *             (a cPanel / Dovecot server such as Vimexx: LOGIN, often no SPECIAL-USE)
 *   folders   INBOX and Sent: Sent by its \Sent flag (SPECIAL-USE), else the first of the usual names that exists
 *   reading   UID SEARCH SINCE for the baseline (30 days, the newest MAIL_BASELINE), UID n:* after it; UID FETCH of FLAGS,
 *             INTERNALDATE, RFC822.SIZE, ENVELOPE, BODYSTRUCTURE and the first MAIL_FETCH_CAP bytes (BODY.PEEK[]: never
 *             marks read); a cut message says so (`text_is_preview`) and the thread view fetches it again up to 1 MiB
 *   sending   one SMTP connection per message, then APPEND to Sent where the server does not keep a copy itself (Gmail
 *             does). The APPEND failing never turns a sent message into a failed one.
 *   moving    archive and trash (CLI 0.11.28, MAIL-ARCHIVE-TRASH.md): to the folder the server MARKS (RFC 6154 \Archive, \Trash;
 *             Gmail's \All is its archive, X-GM-EXT-1), never a folder guessed by name; UID MOVE, else UID COPY + \Deleted +
 *             UID EXPUNGE of exactly those UIDs (UIDPLUS), else refused `no_move`; UIDVALIDITY compared before anything moves
 *             (`stale`); the way back from COPYUID (UIDPLUS), Gmail's archive undone by a COPY back to INBOX (a label added)
 *   watching  IDLE where advertised (renewed every four minutes with a NOOP between, so a half-dead socket fails its
 *             timeout), polling otherwise
 * `connect` maps a server to where a test dials and which CA it trusts (code only, never the environment).
 */
import * as P from "./remote-protocol.mjs";
import { ImapError, openImap } from "./remote-mail-imap.mjs";

const moveCode = (e) => (e?.code === "auth_failed" || e?.code === "app_password_needed" ? "auth_failed" : e?.code === "rejected" ? "rejected" : e?.code === "unsupported" ? "no_move" : "unreachable");
const splitRef = (ref) => { const [folder, validity, uid] = String(ref).split("\n"); return { folder, validity, uid: Number(uid) }; };
import { sendSmtp, verifySmtp } from "./remote-mail-smtp.mjs";
import { readMessage, writeMessage } from "./remote-mail-mime.mjs";
import { decodeWords } from "./remote-mail-text.mjs";

export const MAIL_FETCH_CAP = 65_536, MAIL_BODY_CAP = 1_048_576, IDLE_MS = 4 * 60_000;
export const IMAP_PRESETS = Object.freeze({
  gmail: { imap: { host: "imap.gmail.com", port: 993, tls: "tls" }, smtp: { host: "smtp.gmail.com", port: 465, tls: "tls" }, appendSent: false, idle: true },
  icloud: { imap: { host: "imap.mail.me.com", port: 993, tls: "tls" }, smtp: { host: "smtp.mail.me.com", port: 587, tls: "starttls" }, appendSent: true, idle: false },
  yahoo: { imap: { host: "imap.mail.yahoo.com", port: 993, tls: "tls" }, smtp: { host: "smtp.mail.yahoo.com", port: 465, tls: "tls" }, appendSent: true, idle: true },
});
export const SENT_NAMES = Object.freeze(["Sent", "INBOX.Sent", "INBOX/Sent", "Sent Items", "Sent Messages", "Sent Mail", "[Gmail]/Sent Mail", "Verzonden items", "INBOX.Sent Items"]);
export const serversOf = (a) => (IMAP_PRESETS[a.provider] ?? { imap: a.imap, smtp: a.smtp, appendSent: true, idle: true });

const str = (t) => (Buffer.isBuffer(t) ? t.toString("utf8") : t == null ? null : String(t));
const pairs = (list) => { const o = {}; if (Array.isArray(list)) for (let i = 0; i + 1 < list.length; i += 2) o[String(str(list[i])).toLowerCase()] = str(list[i + 1]); return o; };
/** An RFC 2231 value ("UTF-8''r%C3%A9sum%C3%A9.pdf") as text, or null. */
const ext = (v) => { const m = /^([^']*)'[^']*'(.*)$/.exec(v ?? ""); if (!m) return null; try { return new TextDecoder(m[1] || "utf-8").decode(Buffer.from(m[2].replace(/%([0-9a-f]{2})/gi, (_, h) => String.fromCharCode(parseInt(h, 16))), "latin1")); } catch { return null; } };
/** The parts of a BODYSTRUCTURE that are attachments: name, size (decoded estimate) and type. Nothing is fetched or opened. */
export function attachmentsOf(bs) {
  const out = [];
  const walk = (p, depth) => {
    if (!Array.isArray(p) || depth > 12) return;
    if (Array.isArray(p[0])) { for (const c of p) if (Array.isArray(c)) walk(c, depth + 1); return; }
    const type = `${str(p[0])}/${str(p[1])}`.toLowerCase(), params = pairs(p[2]), text = type.startsWith("text/");
    const disp = text ? p[9] : type === "message/rfc822" ? p[11] : p[8];
    const dp = Array.isArray(disp) ? pairs(disp[1]) : {}, kind = Array.isArray(disp) ? String(str(disp[0])).toLowerCase() : null;
    const name = dp.filename ?? ext(dp["filename*"]) ?? params.name ?? ext(params["name*"]) ?? null;
    if (kind === "attachment" || (name && !text) || (!text && type !== "message/rfc822")) {
      const size = Number(str(p[6])) || 0;
      out.push({ name: decodeWords(name ?? "attachment").slice(0, 255) || "attachment", size: String(str(p[5])).toLowerCase() === "base64" ? Math.floor(size * 3 / 4) : size, mime: type.slice(0, 127) });
    }
  };
  walk(bs, 0);
  return out.slice(0, P.MAIL_ATTACHMENTS_MAX);
}
const imapDate = (ms) => { const d = new Date(ms); return `${d.getUTCDate()}-${["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"][d.getUTCMonth()]}-${d.getUTCFullYear()}`; };
const ITEMS = (cap) => `UID FLAGS INTERNALDATE RFC822.SIZE ENVELOPE BODYSTRUCTURE BODY.PEEK[]<0.${cap}>`;

/** A fetched message as the sync engine's normalised message. */
export function normaliseImap(f, folder, role, uidvalidity, cap = MAIL_FETCH_CAP) {
  const m = readMessage(f.body ?? Buffer.alloc(0), { truncated: (f.size ?? 0) > cap });
  const fromBs = f.bodystructure ? attachmentsOf(f.bodystructure) : null;
  return {
    uid: f.uid, uidvalidity, folder: role, remote_ref: `${folder}\n${uidvalidity}\n${f.uid}`, header_message_id: m.message_id, references: m.references, in_reply_to: m.in_reply_to,
    from: m.from ?? { name: null, address: "unknown@unknown.invalid" }, to: m.to, cc: m.cc, reply_to: m.reply_to, date: m.date ?? f.internaldate ?? 0, subject: m.subject, text: m.text,
    text_is_preview: m.truncated, unread: !(f.flags ?? []).includes("\\Seen"), starred: (f.flags ?? []).includes("\\Flagged"), attachments: fromBs ?? m.attachments, labels: [],
  };
}

/**
 * account: the vault's record (provider, address, secret, imap?, smtp?). connect(server) → { connectHost, servername, ca } or {}
 * (tests only). → the transport: begin() / end() around a sync, status, latest, since, body, setFlags, send, verify, watch.
 */
export function createImapMailbox({ account, connect = () => ({}), now = Date.now, credentials = () => ({ user: account.address, pass: account.secret }) }) {
  const servers = serversOf(account);
  const open = async () => {
    const s = servers.imap, c = await openImap({ host: s.host, port: s.port, security: s.tls, ...connect(s) });
    try { const { user, pass } = credentials(); await c.login(user, pass); } catch (e) { c.close(); throw e; }
    return c;
  };
  let conn = null, uidv = new Map();
  /** LIST read once: the selectable folders with their flags, and the rules over them (remote-protocol mail-folders.ts). */
  const folderInfoOn = async (c) => {
    const boxes = (await c.list()).filter((b) => b.name).map((b) => ({ name: b.name, flags: b.flags }));
    const gmail = c.capabilities.has("X-GM-EXT-1"), facts = P.folderFacts(boxes, gmail);
    return { boxes, facts, names: facts.names, marked: facts.marked, options: facts.options, gmail, move: c.capabilities.has("MOVE"), plus: c.capabilities.has("UIDPLUS") };
  };
  const sentOf = async (c) => {
    const boxes = await c.list();
    return boxes.find((b) => b.flags.some((f) => f.toLowerCase() === "\\sent"))?.name ?? SENT_NAMES.find((n) => boxes.some((b) => b.name === n)) ?? null;
  };
  const fetch = async (c, folder, role, uids, cap) => {
    if (uids.length === 0) return [];
    const got = await c.uidFetch(uids.join(","), ITEMS(cap), { ms: 120_000 });
    return got.map((f) => normaliseImap(f, folder, role, uidv.get(folder), cap));
  };
  return {
    kind: "imap",
    /** Open for one sync: → [[folder, role]] (INBOX, and Sent when there is one). */
    async begin() { conn = await open(); const sent = await sentOf(conn); return [["INBOX", "inbox"], ...(sent ? [[sent, "sent"]] : [])]; },
    async end() { await conn?.logout(); conn = null; },
    async status(folder) { const s = await conn.select(folder); uidv.set(folder, s.uidvalidity); return { uidvalidity: s.uidvalidity, uidnext: s.uidnext ?? 1 }; },
    async latest(folder, n) {
      const role = folder === "INBOX" ? "inbox" : "sent";
      const uids = (await conn.uidSearch(`SINCE ${imapDate(now() - 30 * 86400_000)}`)).slice(-n);
      return fetch(conn, folder, role, uids, MAIL_FETCH_CAP);
    },
    async since(folder, uid, n) {
      const role = folder === "INBOX" ? "inbox" : "sent";
      const uids = (await conn.uidSearch(`UID ${Math.max(1, Math.trunc(uid))}:*`)).filter((u) => u >= uid).slice(0, n);
      return fetch(conn, folder, role, uids, MAIL_FETCH_CAP);
    },
    /** The whole text of one message (up to MAIL_BODY_CAP), or null when the folder was re-keyed or it is gone. */
    async body(ref) {
      const [folder, validity, uid] = String(ref).split("\n"), c = await open();
      try {
        const s = await c.select(folder);
        if (String(s.uidvalidity) !== validity) return null;
        const [f] = await c.uidFetch(String(Number(uid)), `UID RFC822.SIZE BODY.PEEK[]<0.${MAIL_BODY_CAP}>`, { ms: 120_000 });
        return f?.body ? readMessage(f.body).text : null;
      } finally { await c.logout(); }
    },
    async setFlags(ref, { read, starred }) {
      const [folder, validity, uid] = String(ref).split("\n"), c = await open();
      try {
        const s = await c.select(folder, { readOnly: false });
        if (String(s.uidvalidity) !== validity) return false;
        if (read !== undefined) await c.uidStore(uid, read ? "+" : "-", ["\\Seen"]);
        if (starred !== undefined) await c.uidStore(uid, starred ? "+" : "-", ["\\Flagged"]);
        return true;
      } catch { return false; } finally { await c.logout(); }
    },
    /** AFTER the phone's approval only (the outbox). `target`: the index row replied to or forwarded, or null. */
    async send(held, target, files = []) {
      const d = held.draft;
      const { raw } = writeMessage({ from: { name: account.display_name ?? null, address: account.address }, to: d.to, cc: d.cc, subject: d.subject, body: d.body, format: d.format, attachments: files,
        in_reply_to: d.mode === "reply" || d.mode === "reply_all" ? target?.header_message_id ?? null : null, references: d.mode === "new" ? [] : [...(target?.references ?? []), ...(target?.header_message_id ? [target.header_message_id] : [])], date: now() });
      const s = servers.smtp, { user, pass } = credentials(), sent = await sendSmtp({ host: s.host, port: s.port, security: s.tls, user, pass, from: account.address, rcpt: [...d.to, ...d.cc, ...d.bcc], raw, ...connect(s) });
      if (sent.ok && servers.appendSent) { try { const c = await open(); try { const box = await sentOf(c); if (box) await c.append(box, ["\\Seen"], raw); } finally { await c.logout(); } } catch { /* the copy in Sent is a convenience; the message went */ } }
      return sent;
    },
    /**
     * WHAT THIS MAILBOX CAN DO WITH ONE MESSAGE (MAIL-ARCHIVE-TRASH.md), measured: its marked folders and its commands.
     * → { archive, trash, undo, limit, folders: { archive, trash }, gmail, move, plus }.
     */
    async moveCaps(chosen = null) {
      const c = await open();
      try {
        const info = await folderInfoOn(c);
        // The server's mark wins; else the person's choice while it still fits its role (owner, 2026-12-01; mail-folders.ts); never a name guessed.
        const eff = P.effectiveFolders(info.facts, info.boxes, chosen), folders = { archive: eff.archive, trash: eff.trash };
        const { gmail, move, plus } = info, can = move || plus, archive = can && folders.archive !== null, trash = can && folders.trash !== null;
        const limit = !can ? "no_move" : !archive || !trash ? (eff.gone ? "folder_gone" : "no_folder") : !plus ? "no_undo" : null;
        // Gmail's archive is a label: put back by a COPY only when the archive IS the marked \All (re-review P3-5); any other folder moves back.
        const copyArchive = gmail && folders.archive !== null && folders.archive === info.facts.marked.archive;
        return { archive, trash, undo: plus && (archive || trash), limit, folders, marked: info.facts.marked, gmail, copyArchive, move, plus };
      } finally { await c.logout(); }
    },
    /** The server's folders (selectable ones, as LIST names them) and the ones it MARKS as archive and trash. */
    async folderInfo() { const c = await open(); try { return await folderInfoOn(c); } finally { await c.logout(); } },
    /**
     * Messages of INBOX (`refs`, as the index holds them) to the marked folder of `to`. Nothing moves when INBOX was re-keyed
     * since (`stale`); messages already gone are left out (none left: `not_in_inbox`). → { ok, moved: [{ ref, dest, dest_validity,
     * dest_uid }] } (dest_uid null: no COPYUID, so no way back) or { ok: false, code }.
     */
    async moveOut(refs, to, caps) {
      const dest = caps.folders[to];
      if (!dest) return { ok: false, code: "no_folder" };
      if (!caps.move && !caps.plus) return { ok: false, code: "no_move" };
      const wanted = refs.map(splitRef);
      if (wanted.some((r) => r.folder !== "INBOX" || !Number.isSafeInteger(r.uid))) return { ok: false, code: "not_in_inbox" };
      let c = null;
      try {
        c = await open();
        const s = await c.select("INBOX", { readOnly: false });
        if (wanted.some((r) => String(s.uidvalidity) !== r.validity)) return { ok: false, code: "stale" };
        const there = new Set(await c.uidSearch(`UID ${wanted.map((r) => r.uid).join(",")}`));
        const uids = wanted.map((r) => r.uid).filter((u) => there.has(u));
        // Asked but no longer in INBOX (deleted or filed elsewhere since the sync): said, so the index stops counting them as in (re-review P2-1).
        const absent = wanted.filter((r) => !there.has(r.uid)).map((r) => `INBOX\n${r.validity}\n${r.uid}`);
        if (uids.length === 0) return { ok: false, code: "not_in_inbox", absent };
        let copy;
        if (c.capabilities.has("MOVE")) copy = await c.uidMove(uids, dest);
        else {
          copy = await c.uidCopy(uids, dest);
          try { await c.uidExpunge(uids); } catch { return { ok: false, code: "partial" }; }
        }
        return { ok: true, absent, moved: uids.map((u) => ({ ref: `INBOX\n${s.uidvalidity}\n${u}`, dest, dest_validity: copy?.validity ?? null, dest_uid: copy?.map.get(u) ?? null })) };
      } catch (e) { return { ok: false, code: moveCode(e) }; } finally { await c?.logout(); }
    },
    /**
     * THE WAY BACK of moved messages: each from where it went back to INBOX, only while that folder keeps the same UIDVALIDITY.
     * Gmail's archive is a label taken off, so it is put back by a COPY to INBOX (never an expunge from All Mail). → { ok, back:
     * [{ dest_uid, ref }] } (ref: the new INBOX ref where COPYUID said it) or { ok: false, code }.
     */
    async moveBack(items, how, caps) {
      if (items.length === 0) return { ok: false, code: "not_in_inbox" };
      const from = items[0].dest;
      let c = null, wrote = false; // `sent`: whether the COPY or MOVE was written (a failure before it gives the way back again)
      try {
        c = await open();
        const s = await c.select(from, { readOnly: false });
        if (items.some((i) => i.dest !== from || String(s.uidvalidity) !== String(i.dest_validity))) return { ok: false, code: "stale" };
        const there = new Set(await c.uidSearch(`UID ${items.map((i) => i.dest_uid).join(",")}`));
        const uids = items.map((i) => i.dest_uid).filter((u) => there.has(u));
        if (uids.length === 0) return { ok: false, code: "not_in_inbox" };
        let copy;
        if (how !== "copy" && !c.capabilities.has("MOVE") && !caps.plus) return { ok: false, code: "no_move", sent: false };
        wrote = true;
        if (how === "copy") copy = await c.uidCopy(uids, "INBOX");
        else if (c.capabilities.has("MOVE")) copy = await c.uidMove(uids, "INBOX");
        else { copy = await c.uidCopy(uids, "INBOX"); try { await c.uidExpunge(uids); } catch { return { ok: false, code: "partial" }; } }
        return { ok: true, back: uids.map((u) => ({ dest_uid: u, ref: copy?.map.has(u) ? `INBOX\n${copy.validity}\n${copy.map.get(u)}` : null })) };
      } catch (e) { return { ok: false, code: moveCode(e), sent: wrote }; } finally { await c?.logout(); }
    },
    /** Adding the account: IMAP sign-in and folders, then SMTP sign-in. → { ok } or { ok: false, code }. */
    async verify() {
      try { const c = await open(); try { await c.list(); } finally { await c.logout(); } } catch (e) { return { ok: false, code: e instanceof ImapError ? e.code : "unreachable" }; }
      const s = servers.smtp, { user, pass } = credentials(), v = await verifySmtp({ host: s.host, port: s.port, security: s.tls, user, pass, ...connect(s) });
      return v.ok ? { ok: true } : { ok: false, code: v.code };
    },
    /** IDLE on INBOX until `stopped()`; `onNew()` on new mail. → "unsupported" at once when the server has no IDLE (poll). */
    async watch({ onNew, stopped, hold = () => {}, pause = (ms) => new Promise((r) => { setTimeout(r, ms).unref?.(); }) }) {
      if (servers.idle === false) return "unsupported";
      let failures = 0;
      while (!stopped()) {
        let c = null;
        try {
          c = await open(); hold(c);
          if (!c.capabilities.has("IDLE")) return "unsupported";
          await c.select("INBOX");
          failures = 0;
          while (!stopped()) { const r = await c.idle(IDLE_MS); if (r === "exists") onNew(); await c.noop(); }
        } catch (e) {
          if (e?.code === "auth_failed" || e?.code === "app_password_needed") return "auth_failed";
          if (stopped()) break;
          failures += 1;
          await pause(Math.min(300_000, 5_000 * 2 ** Math.min(failures, 6)));
        } finally { c?.close(); }
      }
      return "stopped";
    },
  };
}
