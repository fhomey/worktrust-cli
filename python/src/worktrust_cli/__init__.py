"""Distribution launcher only. All evidence calculation remains in the Node CLI."""
import hashlib
import json
import os
import platform
from pathlib import Path
import re
import subprocess
import sys

# BEGIN_GENERATED_RELEASE_VERIFIER
"""Authenticate installed files before starting the bundled Node runtime. No network access."""
import base64
import hashlib
import json
from pathlib import Path
import re

RELEASE_PQ_KEYS = {}  # GENERATED_RELEASE_PQ_KEYS
RELEASE_KEYS = {"608168ccdef72562fc91f9c0f9f2c2d6876bece7f7362cb545b818f7947da6b5":"-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAxe/h8yLe+e4iKYSx/2lzS7MgHIgzM+mi1XjofW1VKo4=\n-----END PUBLIC KEY-----\n"}  # GENERATED_RELEASE_KEYS


def _canonical(value):
    # Signed payload paths, kinds, versions and SHA-256 values are restricted to ASCII.
    return json.dumps(value, ensure_ascii=False, sort_keys=True, separators=(",", ":"))


def verify_distribution(root):
    from Cryptodome.PublicKey import ECC
    from Cryptodome.Signature import eddsa

    root = Path(root)
    path = root / "package-release.json"
    if root.is_symlink() or path.is_symlink() or not path.is_file() or path.stat().st_size > 1024 * 1024:
        raise ValueError("PACKAGE_MANIFEST_REQUIRED")
    signed = json.loads(path.read_text(encoding="utf-8"))
    if set(signed) != {"keyId", "payload", "signature"} or signed["keyId"] not in RELEASE_KEYS or not re.fullmatch(r"[A-Za-z0-9_-]{86}", signed["signature"]):
        raise ValueError("PACKAGE_UNTRUSTED_SIGNATURE")
    key = ECC.import_key(RELEASE_KEYS[signed["keyId"]])
    identity = hashlib.sha256(key.public_key().export_key(format="DER")).hexdigest()
    if key.curve != "Ed25519" or key.has_private() or identity != signed["keyId"]:
        raise ValueError("PACKAGE_UNTRUSTED_SIGNATURE")
    payload = signed["payload"]
    try:
        eddsa.new(key, "rfc8032").verify(("worktrust:package:1\n" + _canonical(payload)).encode("utf-8"), base64.urlsafe_b64decode(signed["signature"] + "=="))
    except ValueError as error:
        raise ValueError("PACKAGE_UNTRUSTED_SIGNATURE") from error
    if set(payload) != {"format", "kind", "version", "files"} or payload["format"] != "worktrust-package/1" or payload["kind"] != "python" or not re.fullmatch(r"\d+\.\d+\.\d+", payload["version"]):
        raise ValueError("PACKAGE_INVALID_MANIFEST")
    files = payload["files"]
    if not isinstance(files, dict) or not files or len(files) > 2000:
        raise ValueError("PACKAGE_INVALID_MANIFEST")
    found = set()
    for item in root.rglob("*"):
        if item.is_symlink():
            raise ValueError("PACKAGE_NON_REGULAR_FILE")
        relative = item.relative_to(root)
        if "__pycache__" in relative.parts:
            continue  # Interpreter cache is not release evidence; Python/bootstrap trust remains required.
        if item.is_file() and relative.as_posix() != "package-release.json":
            found.add(relative.as_posix())
    if found != set(files):
        raise ValueError("PACKAGE_FILE_LIST_CHANGED")
    for name, digest in files.items():
        if not all(re.fullmatch(r"[A-Za-z0-9_][A-Za-z0-9._-]*", part) and part != ".." for part in name.split("/")) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("PACKAGE_INVALID_MANIFEST")
        item = root / name
        if not item.is_file() or item.stat().st_size > 128 * 1024 * 1024 or hashlib.sha256(item.read_bytes()).hexdigest() != digest:
            raise ValueError("PACKAGE_FILE_CHANGED")
    # THE POST-QUANTUM HALF (CLI 0.11.34; docs/POST-QUANTUM.md "The CLI"): listed above like every file. This bootstrap's
    # library (pycryptodomex) has no ML-DSA, so with a pinned ML-DSA key it holds the half's presence, shape and key id;
    # the ML-DSA signature itself is verified by Node (package-integrity.mjs) where the runtime has ML-DSA.
    if RELEASE_PQ_KEYS:
        half_path = root / "package-release-pq.json"
        if half_path.is_symlink() or not half_path.is_file() or half_path.stat().st_size > 65536 or "package-release-pq.json" not in files:
            raise ValueError("PACKAGE_UNTRUSTED_SIGNATURE")
        half = json.loads(half_path.read_text(encoding="utf-8"))
        if set(half) != {"keyId", "signature"} or half["keyId"] not in RELEASE_PQ_KEYS or not re.fullmatch(r"[A-Za-z0-9_-]{4412}", half["signature"]):
            raise ValueError("PACKAGE_UNTRUSTED_SIGNATURE")
    return payload
# END_GENERATED_RELEASE_VERIFIER

def verified_entry():
    root = Path(__file__).resolve().parent / "bundle"
    manifest_path = root / "manifest.json"
    if manifest_path.is_symlink():
        raise ValueError("bundle manifest must not be a symlink")
    manifest = json.loads(manifest_path.read_text(encoding="utf-8"))
    if set(manifest) != {"version", "files"} or not re.fullmatch(r"\d+\.\d+\.\d+", manifest["version"]):
        raise ValueError("invalid bundle manifest")
    files = manifest["files"]
    if not isinstance(files, dict) or "worktrust.mjs" not in files:
        raise ValueError("invalid bundle file list")
    # engine-release-pq.json (0.11.34): the engine manifest's ML-DSA-65 half, present in a release signed with one.
    if set(p.name for p in root.iterdir()) - {"engine-release-pq.json"} != set(files) | {"manifest.json", "engine-release.json"}:
        raise ValueError("bundle file list mismatch")
    for name, digest in files.items():
        if not re.fullmatch(r"[a-z][a-z0-9-]*\.mjs", name) or not re.fullmatch(r"[a-f0-9]{64}", digest):
            raise ValueError("invalid bundle file identity")
        path = root / name
        if path.is_symlink() or not path.is_file() or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("bundle integrity check failed")
    return root / "worktrust-launch.mjs"


def verified_runtime():
    root = Path(__file__).resolve().parent / "runtime"
    descriptor = root / "runtime.json"
    if root.is_symlink() or descriptor.is_symlink():
        raise ValueError("bundled runtime must not use symlinks")
    metadata = json.loads(descriptor.read_text(encoding="utf-8"))
    if set(metadata) != {"version","platform","executable","archive_sha256","files"}:
        raise ValueError("invalid bundled runtime descriptor")
    system = {"Darwin":"darwin","Linux":"linux","Windows":"win"}.get(platform.system())
    arch = {"x86_64":"x64","amd64":"x64","aarch64":"arm64","arm64":"arm64"}.get(platform.machine().lower())
    if metadata["platform"] != f"{system}-{arch}":
        raise ValueError("bundled runtime does not support this OS/architecture")
    executable = "node.exe" if os.name == "nt" else "node"
    if metadata["executable"] != executable or set(metadata["files"]) != {executable,"LICENSE"}:
        raise ValueError("invalid bundled runtime file list")
    if not re.fullmatch(r"\d+\.\d+\.\d+", metadata["version"]) or not re.fullmatch(r"[a-f0-9]{64}", metadata["archive_sha256"]):
        raise ValueError("invalid bundled runtime identity")
    if {path.name for path in root.iterdir()} != {executable,"LICENSE","runtime.json"}:
        raise ValueError("bundled runtime file list mismatch")
    for name,digest in metadata["files"].items():
        path = root/name
        if path.is_symlink() or not path.is_file() or not re.fullmatch(r"[a-f0-9]{64}",digest) or hashlib.sha256(path.read_bytes()).hexdigest() != digest:
            raise ValueError("bundled runtime integrity check failed")
    return root/executable


def main():
    try:
        verify_distribution(Path(__file__).resolve().parent)
        entry = verified_entry()
        node = verified_runtime()
        env = dict(os.environ)
        # Package-manager selection is authoritative. This does not disable agent detection.
        env["WORKTRUST_RELAYED"] = "1"
        env["WORKTRUST_BUNDLED_RUNTIME_DIR"] = str(node.parent)
        env["WORKTRUST_BUNDLED_PYTHON"] = str(Path(getattr(sys, "_base_executable", sys.executable)).resolve())
        env.pop("NODE_OPTIONS", None)
        env.pop("NODE_PATH", None)
        argv = [str(node), str(entry), *sys.argv[1:]]
        if os.name != "nt":
            os.execve(node, argv, env)
        child = subprocess.Popen(argv, env=env)
        try:
            return child.wait()
        except KeyboardInterrupt:
            # Windows delivers console Ctrl-C to both processes; allow the child to finish.
            try:
                return child.wait(timeout=5)
            except subprocess.TimeoutExpired:
                child.terminate()
                child.wait()
                return 130
    except (OSError, ValueError, TypeError, KeyError, ImportError, subprocess.SubprocessError) as error:
        category = str(error) if re.fullmatch(r"PACKAGE_[A-Z_]+", str(error)) else "PACKAGE_VERIFICATION_FAILED"
        print(f"worktrust: {category}. Execution stopped; reinstall an official release.", file=sys.stderr)
        return 1


if __name__ == "__main__":
    sys.exit(main())
