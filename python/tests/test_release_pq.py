"""THE RELEASE'S ML-DSA-65 HALF (CLI 0.11.34; docs/POST-QUANTUM.md "The CLI"). Disposable keys, packages and homes only.

A quantum attacker who can forge Ed25519 can re-sign a manifest; the ML-DSA-65 half beside it is what stops them. So the
cases that matter re-sign the Ed25519 manifest CONSISTENTLY (as such an attacker could) and leave only the ML-DSA half
wrong or missing: the launcher must refuse each. And a launcher that pins no ML-DSA key (every release before the owner
adds one, the running 0.11.33 that verifies its successor at a handover) must still accept a release that carries both.

The ML-DSA keys are made by Node (pycryptodomex has no ML-DSA); on a Node without it (before 24.6) these cases are
skipped and say so: there, the launcher verifies Ed25519 alone, as it always did.
"""
import base64
import hashlib
import importlib.util
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import tempfile
import unittest
from unittest import mock
from Cryptodome.PublicKey import ECC

PACKAGE = Path(__file__).resolve().parents[1]
CLI = Path(os.environ.get("WORKTRUST_TEST_CLI_SOURCE", PACKAGE.parent / "worktrust-cli")).resolve()
SIGNER = next((p for p in (PACKAGE.parent / "worktrust-release/sign-pq.mjs", PACKAGE.parent / "release/sign-pq.mjs") if p.is_file()), None)
NODE = os.environ.get("WORKTRUST_TEST_NODE", shutil.which("node"))
spec = importlib.util.spec_from_file_location("sign_release", PACKAGE / "sign_release.py")
signer = importlib.util.module_from_spec(spec); spec.loader.exec_module(signer)
# The verifier as it stood before the half existed (CLI 0.11.33), to show such a release still verifies there.
OLD_VERIFIER = os.environ.get("WORKTRUST_TEST_OLD_INTEGRITY")


def node_has_ml_dsa():
    if not NODE:
        return False
    probe = subprocess.run([NODE, "-e", "require('node:crypto').generateKeyPairSync('ml-dsa-65')"], capture_output=True)
    return probe.returncode == 0


def ml_dsa_key(directory, name):
    """A disposable ML-DSA-65 pair: the private PEM in a 0600 file, the public PEM and its id returned."""
    script = ("const c=require('node:crypto');const k=c.generateKeyPairSync('ml-dsa-65');"
              "const pub=k.publicKey.export({format:'pem',type:'spki'});"
              "process.stdout.write(JSON.stringify({priv:k.privateKey.export({format:'pem',type:'pkcs8'}),pub,"
              "id:c.createHash('sha256').update(k.publicKey.export({format:'der',type:'spki'})).digest('hex')}))")
    made = json.loads(subprocess.run([NODE, "-e", script], capture_output=True, text=True, check=True).stdout)
    path = Path(directory) / f"{name}.pem"
    path.write_text(made["priv"]); path.chmod(0o600)
    return path, made["pub"], made["id"]


@unittest.skipUnless(node_has_ml_dsa() and SIGNER, "this Node has no ML-DSA-65 (24.6+): the launcher verifies Ed25519 alone here")
class ReleasePostQuantumTests(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory(prefix="wt-release-pq-")
        self.root = Path(self.temp.name)
        self.key = ECC.generate(curve="Ed25519")
        self.roots = {signer.key_identity(self.key): self.key.public_key().export_key(format="PEM")}
        self.pq_file, pq_pub, pq_id = ml_dsa_key(self.root, "pq")
        self.pq_roots = {pq_id: pq_pub}
        self.version = json.loads((CLI / "package.json").read_text())["version"]
        self.pq = signer.pq_signer(NODE, SIGNER, self.pq_file, self.pq_roots)

    def tearDown(self):
        self.temp.cleanup()

    def modules(self, pq_roots):
        names = [n for n in json.loads((CLI / "package.json").read_text())["files"] if n.endswith(".mjs")]
        result = {name: (CLI / name).read_bytes() for name in names}
        for module in ("package-integrity.mjs", "worktrust-launch.mjs"):
            source = result[module].decode()
            source = re.sub(r"^(export )?const RELEASE_KEYS = .*; // GENERATED_RELEASE_KEYS$", lambda m: (m[1] or "") + "const RELEASE_KEYS = " + json.dumps(self.roots) + "; // GENERATED_RELEASE_KEYS", source, flags=re.M)
            source, pinned = re.subn(r"^(export )?const RELEASE_PQ_KEYS = .*; // GENERATED_RELEASE_PQ_KEYS$", lambda m: (m[1] or "") + "const RELEASE_PQ_KEYS = " + json.dumps(pq_roots) + "; // GENERATED_RELEASE_PQ_KEYS", source, flags=re.M)
            self.assertEqual(pinned, 1, f"{module} pins its ML-DSA keys at its marker")
            result[module] = source.encode()
        return result

    def package(self, name, pq_roots, pq):
        files = self.modules(pq_roots)
        files["package.json"] = json.dumps({"name": "worktrust", "version": self.version, "type": "module"}).encode()
        signer.sign_engine(files, "", self.version, self.key, pq)
        signer.sign_package(files, "", "npm", self.version, self.key, pq)
        root = self.root / name; root.mkdir()
        for file, data in files.items():
            (root / file).write_bytes(data)
        return root

    def launch(self, root):
        env = {"HOME": str(self.root / "home"), "USERPROFILE": str(self.root / "home"), "PATH": "", "WORKTRUST_RELAYED": "1"}
        if os.name == "nt":
            env.update({k: os.environ[k] for k in ("SYSTEMROOT", "WINDIR", "COMSPEC") if k in os.environ})
        return subprocess.run([NODE, str(root / "worktrust-launch.mjs"), "--version"], env=env, capture_output=True, text=True, timeout=15)

    def resign(self, root, half):
        """What a forger of Ed25519 could do: put any half in, list its hash, re-sign the manifest with the Ed25519 key."""
        (root / "package-release.json").unlink()
        if half is None:
            (root / "package-release-pq.json").unlink()
        else:
            (root / "package-release-pq.json").write_bytes(half)
        files = {p.name: p.read_bytes() for p in root.iterdir() if p.is_file() and p.name != "package-release.json"}
        (root / "package-release.json").write_bytes(signer.signed_tree(files, "npm", self.version, self.key))

    def test_both_halves_verify_and_the_package_runs(self):
        root = self.package("good", self.pq_roots, self.pq)
        self.assertTrue((root / "package-release-pq.json").is_file() and (root / "engine-release-pq.json").is_file())
        listed = json.loads((root / "package-release.json").read_text())["payload"]["files"]
        self.assertIn("package-release-pq.json", listed, "the npm manifest lists its half (older verifiers then accept the release)")
        self.assertIn("engine-release-pq.json", listed)
        result = self.launch(root)
        self.assertEqual((result.returncode, result.stdout.strip()), (0, self.version), result.stderr)
        check = f"import {{verifyPackage}} from {json.dumps((root / 'package-integrity.mjs').as_uri())}; const a=verifyPackage({json.dumps(str(root))},'npm'), b=verifyPackage({json.dumps(str(root))},'engine'); console.log(a.postQuantum, b.postQuantum);"
        both = subprocess.run([NODE, "--input-type=module", "-e", check], capture_output=True, text=True)
        self.assertEqual(both.stdout.strip(), "true true", both.stderr)

    def test_a_bad_ml_dsa_half_is_refused_even_with_a_valid_ed25519_manifest(self):
        root = self.package("forged", self.pq_roots, self.pq)
        half = json.loads((root / "package-release-pq.json").read_text())
        signature = bytearray(base64.urlsafe_b64decode(half["signature"] + "=")); signature[7] ^= 1
        bent = json.dumps({"keyId": half["keyId"], "signature": base64.urlsafe_b64encode(bytes(signature)).decode().rstrip("=")}).encode()
        self.resign(root, bent)
        result = self.launch(root)
        self.assertEqual(result.returncode, 1)
        self.assertIn("PACKAGE_UNTRUSTED_SIGNATURE", result.stderr)

    def test_a_half_by_another_ml_dsa_key_is_refused(self):
        other_file, _pub, _id = ml_dsa_key(self.root, "other")
        other = signer.pq_signer(NODE, SIGNER, other_file, {_id: _pub})
        root = self.package("other", self.pq_roots, self.pq)
        payload = json.loads((root / "package-release.json").read_text())["payload"]
        files = {k: v for k, v in payload["files"].items() if k != "package-release-pq.json"}
        forged = other("worktrust:package-pq:1\n" + signer.canonical({**payload, "files": files}))
        self.resign(root, json.dumps({"keyId": next(iter(self.pq_roots)), "signature": forged["signature"]}).encode())
        self.assertIn("PACKAGE_UNTRUSTED_SIGNATURE", self.launch(root).stderr)
        self.resign(root, json.dumps(forged).encode())
        self.assertIn("PACKAGE_UNTRUSTED_SIGNATURE", self.launch(root).stderr, "an unpinned key id is refused")

    def test_a_stripped_half_is_refused_once_a_key_is_pinned(self):
        root = self.package("stripped", self.pq_roots, self.pq)
        self.resign(root, None)
        result = self.launch(root)
        self.assertEqual(result.returncode, 1)
        self.assertIn("PACKAGE_UNTRUSTED_SIGNATURE", result.stderr)

    def test_the_engine_half_is_verified_too(self):
        root = self.package("engine", self.pq_roots, self.pq)
        half = json.loads((root / "engine-release-pq.json").read_text())
        signature = bytearray(base64.urlsafe_b64decode(half["signature"] + "=")); signature[0] ^= 1
        (root / "engine-release-pq.json").write_text(json.dumps({"keyId": half["keyId"], "signature": base64.urlsafe_b64encode(bytes(signature)).decode().rstrip("=")}))
        check = f"import {{verifyPackage}} from {json.dumps((root / 'package-integrity.mjs').as_uri())}; try {{ verifyPackage({json.dumps(str(root))},'engine'); console.log('accepted'); }} catch (e) {{ console.log(e.message); }}"
        self.assertEqual(subprocess.run([NODE, "--input-type=module", "-e", check], capture_output=True, text=True).stdout.strip(), "PACKAGE_UNTRUSTED_SIGNATURE")

    def test_a_launcher_without_a_pinned_ml_dsa_key_still_accepts_a_release_that_carries_both(self):
        root = self.package("unpinned", {}, self.pq)
        result = self.launch(root)
        self.assertEqual((result.returncode, result.stdout.strip()), (0, self.version), result.stderr)

    @unittest.skipUnless(OLD_VERIFIER, "WORKTRUST_TEST_OLD_INTEGRITY names the 0.11.33 package-integrity.mjs")
    def test_the_previous_verifier_accepts_a_release_that_carries_both(self):
        # The running 0.11.33 hands over to (and self-updates into) 0.11.34 by verifying it with ITS keys and code.
        root = self.package("handover", self.pq_roots, self.pq)
        old = self.root / "old-integrity.mjs"
        old.write_text(re.sub(r"^export const RELEASE_KEYS = .*; // GENERATED_RELEASE_KEYS$", lambda _: "export const RELEASE_KEYS = " + json.dumps(self.roots) + "; // GENERATED_RELEASE_KEYS", Path(OLD_VERIFIER).read_text(), flags=re.M))
        check = f"import {{verifyPackage}} from {json.dumps(old.as_uri())}; verifyPackage({json.dumps(str(root))},'npm'); verifyPackage({json.dumps(str(root))},'engine'); console.log('accepted');"
        result = subprocess.run([NODE, "--input-type=module", "-e", check], capture_output=True, text=True)
        self.assertEqual(result.stdout.strip(), "accepted", result.stderr)

    def test_the_signer_requires_the_half_once_pinned_and_refuses_one_nobody_pins(self):
        roots = self.root / "roots.json"
        source = self.root / "inputs"; source.mkdir()
        (self.root / "ed.pem").write_bytes(self.key.export_key(format="PEM", use_pkcs8=True).encode()); (self.root / "ed.pem").chmod(0o600)
        def sign(pinned, extra):
            roots.write_text(json.dumps({"format": "worktrust-release-keys/1", "keys": self.roots, "pqKeys": pinned}))
            output = self.root / f"signed-{len(list(self.root.glob('signed-*')))}"
            env = {k: v for k, v in os.environ.items() if k != "WORKTRUST_RELEASE_PQ_SIGNING_KEY"}
            return subprocess.run([os.environ.get("PYTHON", __import__("sys").executable), str(PACKAGE / "sign_release.py"), "--input", str(source), "--output", str(output), "--roots", str(roots), "--version", self.version, "--commit", "a" * 40, "--key-file", str(self.root / "ed.pem"), "--node", NODE, *extra], capture_output=True, text=True, env=env)
        self.assertIn("RELEASE_PQ_SIGNING_KEY_REQUIRED", sign(self.pq_roots, []).stderr)
        self.assertIn("RELEASE_UNTRUSTED_PQ_SIGNING_KEY", sign({}, ["--pq-signer", str(SIGNER), "--pq-key-file", str(self.pq_file)]).stderr)
        other_file, other_pub, other_id = ml_dsa_key(self.root, "unpinned")
        self.assertIn("RELEASE_UNTRUSTED_PQ_SIGNING_KEY", sign(self.pq_roots, ["--pq-signer", str(SIGNER), "--pq-key-file", str(other_file)]).stderr)

    def test_python_bootstrap_holds_the_half_once_pinned(self):
        self.bootstrap_holds_the_half("worktrust_cli")

    def test_the_bootstrap_fixture_is_the_signed_bytes_where_text_files_get_crlf(self):
        """WINDOWS WRITES A TEXT FILE WITH CRLF (and reads one in the machine's own code page): a fixture written as text is
        then not the bytes that were signed, and the bootstrap rightly answers PACKAGE_FILE_CHANGED (the mirror's win-arm64
        job, 2026-12-09, the one platform whose Node has ML-DSA). Here every text write is given Windows' line ends, on
        any machine: what is signed must be what is on disk, so it is written as bytes."""
        def as_windows(path, data, encoding=None, errors=None, newline=None):
            with open(path, "w", encoding=encoding or "cp1252", errors=errors, newline="\r\n" if newline is None else newline) as file:
                return file.write(data)
        with mock.patch.object(Path, "write_text", as_windows):
            self.bootstrap_holds_the_half("worktrust_cli_crlf")

    def bootstrap_holds_the_half(self, name):
        root = self.root / name; root.mkdir()
        source = (PACKAGE / "src/worktrust_cli/_release.py").read_bytes().decode("utf-8")
        source = re.sub(r"^RELEASE_KEYS = .*  # GENERATED_RELEASE_KEYS$", lambda _: "RELEASE_KEYS = " + json.dumps(self.roots) + "  # GENERATED_RELEASE_KEYS", source, flags=re.M)
        source = re.sub(r"^RELEASE_PQ_KEYS = .*  # GENERATED_RELEASE_PQ_KEYS$", lambda _: "RELEASE_PQ_KEYS = " + json.dumps(self.pq_roots) + "  # GENERATED_RELEASE_PQ_KEYS", source, flags=re.M)
        (root / "_release.py").write_bytes(source.encode("utf-8"))  # the bytes that are signed below, never a text write
        files = {"_release.py": source.encode(), "bundle/worktrust.mjs": f'const CLI_VERSION = "{self.version}";'.encode()}
        (root / "bundle").mkdir(); (root / "bundle/worktrust.mjs").write_bytes(files["bundle/worktrust.mjs"])
        signer.sign_package(files, "", "python", self.version, self.key, self.pq)
        for name in ("package-release.json", "package-release-pq.json"):
            (root / name).write_bytes(files[name])
        module_spec = importlib.util.spec_from_file_location("fixture_release_pq", root / "_release.py")
        module = importlib.util.module_from_spec(module_spec); module_spec.loader.exec_module(module)
        self.assertEqual(module.verify_distribution(root)["version"], self.version)
        (root / "package-release-pq.json").unlink()
        listed = {k: v for k, v in files.items() if k not in ("package-release.json", "package-release-pq.json")}
        (root / "package-release.json").write_bytes(signer.signed_tree(listed, "python", self.version, self.key))
        with self.assertRaisesRegex(ValueError, "PACKAGE_UNTRUSTED_SIGNATURE"):
            module.verify_distribution(root)


if __name__ == "__main__":
    unittest.main()
