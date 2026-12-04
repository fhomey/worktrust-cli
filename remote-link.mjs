/**
 * IS THIS COMPUTER'S LINK STILL ALIVE? (CLI 0.11.29; owner, 2026-12-02: "this must be automatic, nobody types --repair";
 * docs/remote-agents/ISSUER.md §11 "A dead link"). On 2026-11-30 a computer was paired, waited for the phone, was never
 * confirmed and expired. Its identity.json had been written before the confirmation, so every later `remote app` said
 * "Already paired", made no request, and drew a pairing code for a computer the account no longer had.
 *
 *   ask       `linkState` asks the issuer, signed by this computer's own key (the assertion door): alive, pending, ended,
 *             doubt or unreachable. ONLY the issuer's word on HOW it ended is an end: `revoked` with `ended: expired | removed`
 *             (told to this key alone) or `pending_expired`. A bare `revoked` is a DOUBT (an unknown id, a held account, a
 *             restored database, a clock that is off, an older issuer): kept and said, made new only on this keyboard's yes.
 *             No answer, a slow one, 429, 5xx, a proxy's page or any other word is "unreachable": kept.
 *   end       `forgetLink` removes exactly what a link wrote (LINK_FILES) and turns the service off (settings.enabled, which
 *             its daemon reads within three seconds and exits 0). The phones, folders, grants and journal stay for the SAME
 *             account (last-link.json keeps its opaque reference); for another one they go, on this keyboard's yes.
 *   new       keys and identity are written only once the phone confirmed (remote-cli.mjs). Until then a link lives in memory
 *             only; `abandon` ends it at the issuer (the device's own revocation, §10) on Ctrl+C or when the wait runs out.
 *   one       `takeAttempt` names this process in pairing.json, so a second terminal does not start a second attempt.
 *   service   `createLinkGuard` is the daemon's authorize: two refusals that name the end, apart, write link-ended.json and
 *             stop it (exit 0: launchd and systemd do not start it again); at a later start the same file stops it at once.
 * The measurement key is never read here. No Passport credential: the requests are signed by the remote key alone.
 */
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { join } from "node:path";
import * as P from "./remote-protocol.mjs";
import { startCountdown, waitKey } from "./remote-countdown.mjs";
import { CONFIRMATION_EXPIRED, IssuerMissing, PairingDenied, PairingExpired, PairingRefused, assertionReply, awaitConfirmation, compactForQr, oneScan, oneScanInvite, pairComputer, post } from "./remote-pairing.mjs";
import { personAtKeyboard } from "./remote-keyboard.mjs";
import { terminalQr } from "./remote-qr.mjs";
import { issuerKeys, loadSettings, newKeys, random, readJson, remotePath, removeFile, saveIdentity, saveKeys, saveSettings, writeJson } from "./remote-store.mjs";

export const LINK_FILES = Object.freeze(["identity.json", "remote-keys.json", "invite.json", "channels.json", "link-ended.json"]);
export const ATTEMPT_FILE = "pairing.json", LAST_LINK_FILE = "last-link.json", ENDED_FILE = "link-ended.json";
export const ASK_TIMEOUT_MS = 6_000, ASK_PAUSES_MS = Object.freeze([1_000, 3_000]);
/** An attempt is at most the request's ten minutes and the confirmation's ten; a minute over. */
export const ATTEMPT_MS = 21 * 60_000;
/** A pending computer whose window is longer than a day was asked the lost-phone code road (ISSUER.md §11): it is kept. */
export const CODE_ROAD_MS = 25 * 3600_000;
const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** One answer, read. Pure: what the issuer said about this computer, or "unreachable" for anything that is not its word. */
export function linkWord(reply) {
  if (reply?.status === 200 && typeof reply.json?.assertion === "string") return { state: "alive" };
  const error = reply?.json?.error;
  if (reply?.status !== 403 || typeof error !== "string") return { state: "unreachable", status: reply?.status ?? null };
  if (error === "pending_confirmation") return { state: "pending", confirmBy: Number.isSafeInteger(reply.json.confirm_by) ? reply.json.confirm_by : null };
  if (error === "pending_expired") return { state: "ended", why: "expired" };
  if (error !== "revoked") return { state: "unreachable", status: 403 };
  const ended = reply.json.ended;
  return ended === "expired" || ended === "removed" ? { state: "ended", why: ended } : { state: "doubt" };
}
/** Asked at most three times: an answer that is not the issuer's word about this computer is asked again, then kept as unreachable. */
export async function linkState({ origin, deviceId, secret, now = Date.now, sleep = pause, timeoutMs = ASK_TIMEOUT_MS }) {
  let word = { state: "unreachable", status: null };
  for (let i = 0; i <= ASK_PAUSES_MS.length; i += 1) {
    word = linkWord(await assertionReply({ origin, deviceId, secret, now, timeoutMs }));
    if (word.state !== "unreachable") return word;
    if (i < ASK_PAUSES_MS.length) await sleep(ASK_PAUSES_MS[i]);
  }
  return word;
}

/** What a link wrote, gone; the service is off until a new link (its daemon reads the settings and exits by itself). */
export function forgetLink() {
  try { const sub = readJson("identity.json")?.sub; if (typeof sub === "string") writeJson(LAST_LINK_FILE, { v: 1, sub }); } catch { /* not known: the next link asks nothing it cannot compare */ }
  for (const file of LINK_FILES) removeFile(file); // identity.json first: never an identity without its keys
  const s = loadSettings();
  if (s.enabled) saveSettings({ ...s, enabled: false });
}
/** This computer ends its own binding (ISSUER.md §10), best effort and bounded: a link nobody will finish is not left waiting. → null when the issuer took it, else its word. */
export async function abandon({ origin, deviceId, secret, now = Date.now, timeoutMs = 3_000 }) {
  const body = { device_id: deviceId, iat: now() };
  const reply = await post(origin, "/api/remote/revoke", { ...body, signature: P.toBase64Url(P.ed25519Sign(P.selfRevokeBytes(body), secret.ed25519)) }, { timeoutMs }).catch(() => null);
  return reply?.status === 200 ? null : String(reply?.json?.error ?? reply?.status ?? "no answer");
}

const alivePid = (pid) => { try { process.kill(pid, 0); return true; } catch (e) { return e?.code === "EPERM"; } };
/** One attempt per computer. → { pid } of the terminal that links it now, or null (then this one holds it until `release`). */
export function takeAttempt({ now = Date.now, pid = process.pid, alive = alivePid } = {}) {
  let held = null;
  try { held = readJson(ATTEMPT_FILE); } catch { /* unreadable: nobody's */ }
  if (Number.isSafeInteger(held?.pid) && held.pid !== pid && Number.isSafeInteger(held.until) && held.until > now() && held.until - now() <= ATTEMPT_MS && alive(held.pid)) return { busy: held.pid, release: () => {} };
  writeJson(ATTEMPT_FILE, { v: 1, pid, until: now() + ATTEMPT_MS });
  const release = () => { try { if (readJson(ATTEMPT_FILE)?.pid === pid) removeFile(ATTEMPT_FILE); } catch { /* the next run reads a pid that is gone */ } };
  return { busy: null, release };
}

export const SAID = Object.freeze({
  expired: "  The old link had expired. Making a new one.",
  never: "  The last attempt was never confirmed. Making a new one.",
  doubt: "  WorkTrust says this computer's link is not active, but not that it ended. The link is kept.",
  notEnded: (word) => `  WorkTrust could not be told that the attempt ended (${word}): it stays on your phone's list until it expires. Choose "Not mine" there.`,
  other: "  This computer was linked to another WorkTrust account. Its phones, folders, settings and journal belong to that account.",
  otherMail: "  Mail accounts of the earlier link are on this computer: remove them first (npx worktrust mail remove <address>). Nothing was changed.",
  otherKept: "  Not linked. Nothing on this computer was changed.",
  removed: "  This computer's link was removed from your account.",
  unreachable: (status) => `  ${status ? `WorkTrust could not check this computer's link just now (it answered ${status})` : "WorkTrust did not answer, so this computer's link could not be checked"}. The link is kept.`,
  road: "  This computer waits for the authenticator-code road you asked for on your phone. It connects once that code confirms it.",
  restart: "  Its service is started and connects by itself. Run this again when you are online to link a phone.",
  keptOff: "  Its service is started; it connects if WorkTrust accepts this link again. Run this again to make a new one.",
  busy: (pid) => `  Another terminal is linking this computer now (process ${pid}). Finish there, or press Ctrl+C there first.`,
});

/** A yes of the person at this keyboard: a terminal at both ends, no agent's shell, never `--yes`, and Enter is No. */
const keyboardSays = async (io, question) => personAtKeyboard(io) && !io.has?.("yes") && (await io.ask(question, false)) === true;

/**
 * EVERY `remote app | web | pair` STARTS HERE, with an identity on disk. → "alive" (touch nothing), "unreachable" (kept),
 * "waiting" (the code road, kept), "kept" (a doubt, or the person said no to it), "fresh" (pair now) or "stop" (removed, and no).
 * A link REMOVED in the account is made again only on this keyboard's yes; so is a DOUBT, and then the old link stays on disk
 * until the new one is made. `--yes` is no answer to either (the question's default is No).
 */
export async function settleLink(io, { identity, keys, ask = linkState, end = abandon }) {
  const link = { origin: identity.origin ?? io.origin, deviceId: identity.device_id, secret: keys.secret };
  const word = await ask(link);
  if (word.state === "alive") { removeFile(ENDED_FILE); return "alive"; }
  if (word.state === "unreachable") { io.say(SAID.unreachable(word.status)); return "unreachable"; }
  if (word.state === "pending") {
    if (word.confirmBy !== null && Number.isSafeInteger(identity.paired_at) && word.confirmBy - identity.paired_at > CODE_ROAD_MS) { io.say(SAID.road); return "waiting"; }
    const word2 = await end(link); // nobody finished it: not left waiting in the account either
    forgetLink();
    io.say(SAID.never); if (word2 !== null) io.say(SAID.notEnded(word2));
    return "fresh";
  }
  if (word.state === "doubt") { io.say(SAID.doubt); return (await keyboardSays(io, "Make a new link now?")) ? "fresh" : "kept"; }
  forgetLink();
  if (word.why === "expired") { io.say(SAID.expired); return "fresh"; }
  io.say(SAID.removed);
  return (await keyboardSays(io, "Link it again?")) ? "fresh" : "stop";
}

/** The daemon's own word on a link it found dead, for the next command: { device_id, why, at }, only for this identity. */
export function endedLink(identity) {
  try { const e = readJson(ENDED_FILE); return e && identity && e.device_id === identity.device_id ? { why: e.why ?? null, at: e.at ?? null } : null; } catch { return null; }
}
export const endedLine = (e) => `  Link: ended${e.why === "expired" ? " (it was never confirmed in time)" : e.why === "removed" ? " (removed from your account)" : ""}. The service stopped by itself: npx worktrust remote app links this computer again.`;

/** Two refusals that name the end, at least this far apart: one odd answer never stops a working computer. */
export const GUARD_APART_MS = 5_000;
export function createLinkGuard({ origin, deviceId, secret, onEnded, now = Date.now, log = () => {}, reply = assertionReply, sleep = pause }) {
  let firstAt = null, over = false;
  const ask = async () => {
    if (over) return null;
    const r = await reply({ origin, deviceId, secret, now });
    const word = linkWord(r);
    if (word.state !== "ended" && word.state !== "unreachable") firstAt = null; // alive, pending, a doubt: it goes on
    if (word.state === "ended") {
      if (firstAt === null) { firstAt = now(); log("link_ended_once", { why: word.why }); }
      else if (now() - firstAt >= GUARD_APART_MS && !over) {
        over = true;
        try { writeJson(ENDED_FILE, { v: 1, device_id: deviceId, why: word.why, at: now() }); } catch { /* said in the log */ }
        log("link_ended", { why: word.why });
        onEnded(word.why);
      }
    }
    return word.state === "alive" && r.json.assertion.length <= 4096 ? r.json.assertion : null;
  };
  /** The relay closed it as revoked: the issuer is asked itself, twice, before the service stops. */
  const check = async () => { await ask(); if (!over && firstAt !== null) { await sleep(GUARD_APART_MS + 250); await ask(); } };
  return { authorize: ask, check, over: () => over };
}

/** The account this computer was linked to last (its opaque reference), or null when it never was. */
function lastSub() { for (const file of ["identity.json", LAST_LINK_FILE]) { try { const sub = readJson(file)?.sub; if (typeof sub === "string" && sub) return sub; } catch { /* the next */ } } return null; }
/** Another account, at this keyboard only. A mailbox linked here is refused, not handed over: its own command removes it. */
async function otherAccount(io, account) {
  io.say(SAID.other);
  if (existsSync(join(remotePath("mail"), "accounts.sealed"))) { io.say(SAID.otherMail); return false; }
  if (await keyboardSays(io, `Link it to ${account ?? "this account"} and remove them here?`)) return true;
  io.say(SAID.otherKept);
  return false;
}

/**
 * THE PAIRING ITSELF (`remote app | web`; moved here from remote-cli.mjs with 0.11.29). `dropGrants`: remote-cli.mjs's own, which names the files. One attempt per computer. CTRL+C, a closed
 * terminal, a refusal or the end of the wait leaves nothing: before the phone confirmed, the keys and the binding are in this
 * process only, and the issuer is told that this device ends. → { identity, ready, waiting } or null (said why).
 */
export async function linkComputer(io, { road, gateway, dropGrants, quitProcess = (code) => process.exit(code), waits = {} }) {
  const attempt = takeAttempt();
  if (attempt.busy) { process.exitCode = 1; io.say(SAID.busy(attempt.busy)); return null; }
  let half = null;
  const left = new AbortController();
  const quit = () => { left.abort(); void (half ? abandon(half).then((word) => { if (word !== null) io.say(SAID.notEnded(word)); }) : Promise.resolve()).finally(() => { attempt.release(); quitProcess(130); }); };
  for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.once(signal, quit);
  process.once("exit", attempt.release);
  const keys = newKeys(), secret = P.importSecretKeys(keys), pub = P.publicKeysOf(secret);
  try {
    // The request's own clock under the QR or link (remote-countdown.mjs); after an expiry, Enter asks again with a new one.
    let paired = null, once = null;
    while (!paired) {
      // ONE SCAN (0.11.10, remote-pairing.mjs): the app's road carries the pairing secret in the QR's fragment; a new one per QR.
      // --no-pair links no phone, so it carries no pairing secret and writes no invite (review 2026-11-14, P3-6).
      once = road === "app" && !io.has("device") && !io.has("no-pair") ? oneScan({ gateway, publicKeys: pub, nowMs: Date.now(), random }) : null;
      try {
        paired = await pairComputer({ origin: io.origin, secret, publicKeys: pub, host: hostname(), os: io.os, device: io.has("device"), road, once, showLink: io.has("show-link"), showQr: (link) => io.say(terminalQr(compactForQr(link), { color: Boolean(process.stdout.isTTY) && !process.env.NO_COLOR })), issuerKeys: issuerKeys(gateway), say: io.say, openBrowser: io.openBrowser, countdown: (w) => startCountdown(w), computerId: io.computerId?.() ?? null });
      } catch (error) {
        if (error instanceof PairingDenied) return null;
        if (!(error instanceof PairingExpired) || !process.stdin.isTTY) throw error;
        io.say(`  Press Enter for a new ${road === "app" ? "QR code" : "approval page"}, or q to quit.`);
        if ((await waitKey()) !== "enter") return null;
      }
    }
    // A NEW COMPUTER WAITS FOR THE PHONE (CLI 0.11.23; ISSUER.md §11): until it is confirmed there, no assertion and no renewal.
    const link = { origin: io.origin, deviceId: paired.device_id, secret };
    const identity = { v: 1, device_id: paired.device_id, binding: paired.binding, sub: paired.sub, origin: io.origin, paired_at: Date.now() };
    half = link;
    // ANOTHER ACCOUNT (2026-12-02): what the earlier one granted here is not the new one's. Asked at this keyboard before anything else.
    const sameAccount = lastSub() === null || lastSub() === paired.sub;
    if (!sameAccount && (typeof dropGrants !== "function" || !(await otherAccount(io, paired.account)))) { const word = await abandon(link); if (word !== null) io.say(SAID.notEnded(word)); half = null; return null; }
    let confirmBy = null;
    const outcome = paired.pending ? await awaitConfirmation({ ...link, say: io.say, signal: left.signal, ...waits, onPending: (at) => { confirmBy = at; } }) : "linked";
    if (left.signal.aborted) return null; // Ctrl+C: `quit` told the issuer and leaves
    // The lost-phone code road was asked for on the phone: it takes a day (ISSUER.md §11), so this link is kept and waits.
    const road24 = outcome === "waiting" && confirmBy !== null && confirmBy - identity.paired_at > CODE_ROAD_MS;
    if (outcome !== "linked" && outcome !== "confirmed" && !road24) {
      const word = outcome === "expired" || outcome === "refused" ? null : await abandon(link);
      half = null;
      io.say(outcome === "expired" ? `  ${CONFIRMATION_EXPIRED}` : outcome === "refused" ? "  Not confirmed: this computer's link was ended on your phone or in your account, so it is not connected. Run `npx worktrust remote app` again if it is yours."
        : outcome === "waiting" ? "  Not confirmed on your phone in ten minutes, so nothing was kept. Run `npx worktrust remote app` again."
        : `  Not linked: WorkTrust answered ${outcome}${outcome === "invalid_signature" ? ". Check this computer's clock" : ""}, so nothing was kept. Run \`npx worktrust remote app\` again.`);
      if (word !== null) io.say(SAID.notEnded(word));
      return null;
    }
    half = null;
    removeFile("identity.json"); // never an identity beside keys that are not its own, however this ends
    if (!sameAccount) dropGrants();
    saveKeys(keys); saveIdentity(identity); writeJson(LAST_LINK_FILE, { v: 1, sub: paired.sub }); removeFile(ENDED_FILE); removeFile("invite.json");
    // The daemon confirms the phone that proves this QR's secret; read per hello, so it is there before the service starts.
    const ready = once && once.e * 1000 > Date.now() ? oneScanInvite(once, paired.device_id, P.generatePairingCode(random), Date.now()) : null;
    if (ready) writeJson("invite.json", ready);
    io.say(`  ✓ Paired${paired.account ? ` for ${paired.account}` : ""}. This computer's remote key: ${P.deviceFingerprint(pub)}`);
    if (outcome === "confirmed") io.say("  ✓ Confirmed on your phone.");
    if (road24) io.say(SAID.road);
    return { identity, ready, waiting: road24 };
  } catch (error) {
    if (error instanceof IssuerMissing || error instanceof PairingRefused) io.fail(error.message);
    throw error;
  } finally {
    for (const signal of ["SIGINT", "SIGTERM", "SIGHUP"]) process.off(signal, quit);
    process.off("exit", attempt.release);
    attempt.release();
  }
}
