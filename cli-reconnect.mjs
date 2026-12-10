/**
 * A COMPUTER RECONNECTS ITSELF (CLI 0.11.35; owner, 2026-12-10: "doe het dat het automatisch gaat en in de CLI verwerkt is").
 * The MacBook still held its key of 2026-11-30, refused since 12-01; `npx worktrust connect` then failed with device_limit,
 * because the slot of a key minted at the 12-08 pairing (whose token never reached it) and two old keys were counted. Three
 * things, each the server's half in apps/worktrust/app/src/app/api/cli/token/route.ts and analysis.cli_mint_computer_key:
 *   1 THE SAME COMPUTER NEVER NEEDS A FREE SLOT. When this computer holds a device key, the exchange names that key's prefix
 *     (`replaces`) and is signed with it (the caller's `proof`, the signing every call uses, both halves once bound).
 *     WorkTrust replaces the key it proves instead of counting a new one; another account's key is simply not used.
 *   2 AN EXCHANGE WHOSE ANSWER WAS LOST IS ASKED AGAIN, with the same device code and verifier: WorkTrust answers the same
 *     key, never a second one (no orphan). Network failures and 5xx only; an answer is an answer.
 *   3 AT THE LIMIT the answer gives the count; it lists the account's devices (name, kind, last seen; no key material) only
 *     when the person allowed this computer to replace one when they approved it in the browser. In a person's terminal
 *     only, one may then be disconnected after an explicit y, and the exchange is tried once more; never in a run without a
 *     terminal or under --yes. The words say that measurements are kept: only the key ends.
 * Pure: the caller passes its own `send`, `say` and `question`, so scripts/test-cli-reconnect.mjs runs it as it is.
 */

/** What the exchange names of the key this computer holds: its prefix, when the computer also holds its device key. */
export function replacesOf(previous) {
  const prefix = typeof previous?.token === "string" ? previous.token.slice(0, 11) : "";
  return previous?.device && /^wt_[A-Za-z0-9_-]{8}$/.test(prefix) ? { replaces: { prefix } } : {};
}

/** The exchange, asked again when the network or the server failed (a lost answer); `send(payload)` re-signs every time. */
export async function exchangeOnce(send, payload, { attempts = 3, pause = (ms) => new Promise((done) => setTimeout(done, ms)) } = {}) {
  let answer = null;
  for (let tries = 0; tries < attempts; tries += 1) {
    if (tries > 0) await pause(1000 * tries);
    answer = await send(payload).catch(() => null);
    if (answer && answer.status < 500) return answer;
  }
  return answer;
}

const WHEN = (iso) => (typeof iso === "string" && Number.isFinite(Date.parse(iso)) ? `last seen ${iso.slice(0, 10)}` : "not seen yet");
/** The account's devices as the terminal shows them: number, name, kind, last seen. */
export function slotLines(slots) {
  return (Array.isArray(slots) ? slots : []).map((slot, at) => `    ${at + 1}. ${String(slot?.label ?? "device").slice(0, 60)}  ${slot?.kind === "key" ? "key without a computer" : "computer"} · ${WHEN(slot?.last_seen_at)}`);
}
export const KEPT_WORDS = "Its measurements stay in WorkTrust; only its key ends.";

/**
 * AT THE LIMIT: the list, and in a person's terminal the offer. → the chosen slot's reference, or null (nothing chosen, no
 * terminal, --yes). `question(text)` reads one line; the y must be typed, Enter is no.
 */
export async function chooseSlot({ slots, count = null, interactive, say, question }) {
  const list = Array.isArray(slots) ? slots.filter((slot) => typeof slot?.ref === "string") : [];
  if (list.length === 0) {
    if (Number.isInteger(count) && count > 0) say(`  This account uses ${count} devices: all its plan allows.`);
    return null;
  }
  say("  The devices this account may connect are all in use:");
  for (const line of slotLines(list)) say(line);
  if (!interactive) return null;
  say(`  Disconnect one to connect this computer instead. ${KEPT_WORDS}`);
  const picked = Number.parseInt((await question(`  Number to disconnect (Enter: none) `)).trim(), 10);
  const slot = Number.isInteger(picked) && picked >= 1 && picked <= list.length ? list[picked - 1] : null;
  if (!slot) { say("  Nothing was disconnected."); return null; }
  const yes = (await question(`  Disconnect "${String(slot.label).slice(0, 60)}"? ${KEPT_WORDS} [y/N] `)).trim().toLowerCase();
  if (yes !== "y" && yes !== "yes") { say("  Nothing was disconnected."); return null; }
  return slot.ref;
}

/**
 * Step three with all three: `send(payload)` posts and signs one exchange. → the answer to show (the key, or the refusal to
 * say). At the limit with a slot chosen, the exchange is asked ONCE more with `end_slot`: the disconnect and the new key are
 * one transaction at WorkTrust, so a refusal then changes nothing.
 */
export async function collectKey({ send, payload, interactive, say, question, attempts }) {
  const first = await exchangeOnce(send, payload, { attempts });
  if (first?.json?.error !== "device_limit") return first;
  const chosen = await chooseSlot({ slots: first.json.slots, count: first.json.count, interactive, say, question });
  if (!chosen) return first;
  return exchangeOnce(send, { ...payload, end_slot: chosen }, { attempts });
}
