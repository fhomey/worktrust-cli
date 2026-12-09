#!/usr/bin/env node
/**
 * THE RELEASE'S ML-DSA-65 HALF (CLI 0.11.34, owner 2026-12-08; docs/POST-QUANTUM.md "The CLI"). Called by the protected
 * signing job's python/sign_release.py once per signed manifest, because the Python signer's library (pycryptodomex) has
 * no ML-DSA: Node 24.6+ on OpenSSL 3.5 has it built in (FIPS 204), so the CLI ships no dependency for it.
 *
 *   node sign-pq.mjs --id [--key-file <pem>]      the key id (SHA-256 of the public key's SPKI DER) the roots must pin
 *   node sign-pq.mjs [--key-file <pem>] < message  {"keyId","signature"} on stdout: the message signed and verified back
 *
 * The private key is a PKCS#8 PEM in WORKTRUST_RELEASE_PQ_SIGNING_KEY (the cli-signing environment's secret) or a file
 * with private permissions (local rehearsals, tests). It is never printed, never on a command line, never written.
 */
import { createPrivateKey, createPublicKey, createHash, sign, verify } from "node:crypto";
import { lstatSync, readFileSync } from "node:fs";

function fail(category) { process.stderr.write(`${category}\n`); process.exit(1); }
const at = process.argv.indexOf("--key-file");
let material;
if (at !== -1) {
  const path = process.argv[at + 1];
  let stat; try { stat = lstatSync(path); } catch { fail("RELEASE_PQ_KEY_REQUIRED"); }
  if (stat.isSymbolicLink() || !stat.isFile() || (process.platform !== "win32" && (stat.mode & 0o077))) fail("RELEASE_PRIVATE_KEY_PERMISSIONS");
  material = readFileSync(path, "utf8");
} else material = process.env.WORKTRUST_RELEASE_PQ_SIGNING_KEY ?? "";
if (!material.includes("PRIVATE KEY")) fail("RELEASE_PQ_KEY_REQUIRED");
let key;
// A Node without ML-DSA (before 24.6) cannot read the key either: the job's Node is pinned to one that can.
try { key = createPrivateKey(material); } catch { fail("RELEASE_PQ_KEY_INVALID"); }
if (key.asymmetricKeyType !== "ml-dsa-65") fail("RELEASE_ML_DSA_65_REQUIRED");
const publicKey = createPublicKey(key);
const keyId = createHash("sha256").update(publicKey.export({ format: "der", type: "spki" })).digest("hex");
if (process.argv.includes("--id")) { process.stdout.write(`${keyId}\n`); process.exit(0); }
const chunks = [];
for await (const chunk of process.stdin) chunks.push(chunk);
const message = Buffer.concat(chunks);
if (!message.toString("utf8").startsWith("worktrust:package-pq:1\n") || message.length > 1024 * 1024) fail("RELEASE_PQ_MESSAGE_INVALID");
const signature = sign(null, message, key);
if (!verify(null, message, publicKey, signature)) fail("RELEASE_PQ_SIGNATURE_FAILED");
process.stdout.write(`${JSON.stringify({ keyId, signature: signature.toString("base64url") })}\n`);
