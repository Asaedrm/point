#!/usr/bin/env python3
"""Fixed SSH command installed on the deployment host. Never evaluate SSH_ORIGINAL_COMMAND."""
import base64
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import shutil
import subprocess
import sys
import tempfile
import time

DOMAINS = {"staging": "staging.cobrario.com", "production": "cobrario.com"}
REGISTRY = "ghcr.io/asaedrm/point"
VERSION = r"(?:0|[1-9][0-9]{0,4})(?:\.(?:0|[1-9][0-9]{0,4})){2}"
DIGEST = r"sha256:[a-f0-9]{64}"
MAX_BYTES = 128 * 1024 * 1024
ARCHIVE = "Cobrario.app.tar.gz"
BINARY = "/app/backend/target/release/point-api"
MAX_AGE_NS = 150 * 60 * 10**9


def require(value):
    if not value:
        raise ValueError("Solicitud o estado de despliegue no válido")


def parse(channel, scope, request):
    require(channel in DOMAINS and scope in ("services", "desktop"))
    tail = f"({DIGEST}) ({DIGEST})" if scope == "services" else f"({VERSION})"
    match = re.fullmatch(f"{scope} {channel} ([0-9a-f]{{40}}) {tail}", request)
    require(match)
    return match.groups()


def sync_dir(path):
    fd = os.open(path, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(fd)
    finally:
        os.close(fd)


def write_json(path, obj, public=False, exclusive=False):
    with tempfile.TemporaryDirectory(dir=path.parent) as tmp:
        staged = Path(tmp) / "new"
        with staged.open("x") as output:
            os.fchmod(output.fileno(), 0o644 if public else 0o600)
            json.dump(obj, output)
            output.write("\n")
            output.flush()
            os.fsync(output.fileno())
        if exclusive:
            os.link(staged, path)
        else:
            staged.replace(path)
        sync_dir(path.parent)


def version_tuple(value):
    require(re.fullmatch(VERSION, value))
    return tuple(map(int, value.split(".")))


PLATFORMS = ("darwin-aarch64", "darwin-x86_64")


def verified_package(stream, signature, size, version, config, package, sig):
    require(signature.endswith(b"\n"))
    raw = base64.b64decode(signature[:-1], validate=True)
    fields = raw.decode().splitlines()
    require(len(fields) == 4 and fields[2].startswith("trusted comment: "))
    versions = [x for x in fields[2].split("\t") if x.startswith("version:")]
    require(versions == ["version:" + version])
    sig.write_bytes(raw)
    with package.open("xb") as out:
        while size is None or out.tell() < size:
            count = 1024 * 1024
            chunk = stream.read(count if size is None else min(count, size - out.tell()))
            if not chunk:
                break
            require(out.tell() + len(chunk) <= MAX_BYTES)
            out.write(chunk)
        require(out.tell() > 0 and (size is None or out.tell() == size))
        out.flush()
        os.fsync(out.fileno())
    subprocess.run(["minisign", "-V", "-q", "-p", config / "updater.pub",
                    "-x", sig, "-m", package], check=True)
    package.chmod(0o644)


def desktop(channel, base, config, revision, version, stream):
    # Old clients pin the universal URL. Verify the whole set before exposing
    # the new version. No caller-supplied filenames or paths are accepted.
    require(json.loads((base / "current.json").read_text())["revision"] == revision)
    public = base / "updates"
    latest = public / "latest.json"
    prior = json.loads(latest.read_text())["version"] if latest.exists() else "0.3.0"
    require(version_tuple(version) > version_tuple(prior))
    header = stream.readline(2048)
    multiple = header == b"cobrario-macos-v2\n"
    require(not multiple or channel == "staging")
    packages = {}
    with tempfile.TemporaryDirectory(dir=public) as tmp:
        release = Path(tmp) / "release"
        release.mkdir(mode=0o700)
        for platform in (("", *PLATFORMS) if multiple else ("",)):
            size, signature = None, header
            if multiple:
                line = stream.readline(16)
                require(re.fullmatch(rb"[1-9][0-9]{0,8}\n", line))
                size = int(line)
                require(size <= MAX_BYTES)
                signature = stream.readline(2048)
            relative = Path(platform) / ARCHIVE
            package = release / relative
            if platform:
                package.parent.mkdir()
                package.parent.chmod(0o755)
            verified_package(stream, signature, size, version, config, package, Path(tmp) / "signature")
            packages[platform] = {
                "url": f"https://app.{DOMAINS[channel]}/desktop/{channel}/{version}/{relative}",
                "signature": signature.decode().strip(),
            }
        if multiple:
            require(not stream.read(1))
        target = public / version
        if os.path.lexists(target):
            raise FileExistsError(target)
        release.chmod(0o755)
        release.rename(target)
        sync_dir(public)
    universal = packages.pop("")
    manifest = {"version": version, "revision": revision,
                "platforms": {platform: universal for platform in PLATFORMS}}
    if multiple:
        manifest["native"] = packages
    write_json(latest, manifest, public=True)


def regular(path):
    require(not path.is_symlink() and path.is_file() and path.stat().st_size > 0)
    return path.stat().st_size


def checksum(path):
    digest = hashlib.sha256()
    with open(path, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as source:
        for block in iter(lambda: source.read(1024 * 1024), b""):
            digest.update(block)
    return digest.hexdigest()


def check_archive(channel, archive, fresh=False):
    match = re.fullmatch(r"(before|scheduled)-([0-9]{19})\.cms", archive.name)
    require(channel in DOMAINS and match)
    if fresh:
        require(match[1] == "scheduled" and 0 <= time.time_ns() - int(match[2]) <= MAX_AGE_NS)
    manifest = archive.with_suffix(".json")
    require(regular(manifest) <= 4096)
    metadata = json.loads(manifest.read_text())
    require(metadata["name"] == archive.name and metadata["channel"] == channel)
    require(re.fullmatch("[a-f0-9]{64}", metadata["sqlite_sha256"]))
    require(regular(archive) == metadata["bytes"] and checksum(archive) == metadata["sha256"])
    return metadata


def restore_check(channel, archive, key, binary):
    # Only on a separate recovery machine, never via the SSH command or on the live volume.
    for path in (archive, key):
        regular(path)
        require(path.stat().st_mode & 0o077 == 0)
    metadata = check_archive(channel, archive)
    with tempfile.TemporaryDirectory(prefix="cobrario-restore-") as tmp:
        db = Path(tmp) / "isolated.sqlite"
        subprocess.run(["openssl", "cms", "-decrypt", "-binary", "-inform", "DER",
                        "-in", archive, "-inkey", key, "-out", db], check=True)
        require(regular(db) and checksum(db) == metadata["sqlite_sha256"])
        subprocess.run([binary.resolve(strict=True), "verify"], check=True,
                       env={"POINT_API_DB": str(db)})
    print("Copia descifrada y verificada en un directorio temporal")


def isolated(env, source, action):
    # Share the SELinux label with Compose and the offline verifier.
    mount = ["--volume", f"{source}:/data:z"]
    if action == "verify":
        mount = ["--mount", f"type=bind,source={source},target=/data/point.sqlite,readonly"]
    subprocess.run(["docker", "run", "--rm", "--network", "none", "--pull", "never",
                    "--read-only", "--no-healthcheck", "--cap-drop", "ALL", "--security-opt",
                    "no-new-privileges", *mount, "--env", "POINT_API_DB=/data/point.sqlite",
                    env["API_IMAGE"], BINARY, action], check=True)


def initialize(base, config, env):
    marker = config / "allow-init"
    regular(marker)
    require(marker.read_text() == env["CHANNEL"] + "\n")
    require(not any(os.path.lexists(base / name) for name in ("current.json", "previous.json")))
    require(not any((base / "backups").iterdir()))
    for entry in (base / "sqlite").iterdir():
        require(env["CHANNEL"] == "staging" and entry.name == "pilot"
                and not entry.is_symlink() and entry.is_dir())
    marker.unlink()
    sync_dir(config)
    isolated(env, base / "sqlite", "init")
    regular(base / "sqlite/point.sqlite")
    sync_dir(base / "sqlite")


def check_space(base):
    db = base / "sqlite/point.sqlite"
    size = regular(db)
    wal = db.with_name(db.name + "-wal")
    require(not wal.is_symlink() and (not wal.exists() or wal.is_file()))
    if wal.is_file():
        size += wal.stat().st_size
    for directory in (db.parent, base / "backups"):
        usage = shutil.disk_usage(directory)
        if usage.free < 3 * size + max(64 * 1024**2, usage.total // 10):
            raise ValueError("Falta espacio para una copia segura")


def backup(base, config, command, env, task):
    for directory in (base / "sqlite", base / "backups"):
        require(directory.is_dir() and not directory.is_symlink())
    if task == "before" and not os.path.lexists(base / "sqlite/point.sqlite"):
        initialize(base, config, env)
        return
    require(not os.path.lexists(config / "allow-init"))
    check_space(base)
    key = config / "recipient.pem"
    subprocess.run(["openssl", "x509", "-in", key, "-checkend", "604800", "-noout"], check=True)
    if task == "check":
        # A crash inside VACUUM INTO can leave the private, unsanitized
        # temporary file, even before the requested target is published.
        for pattern in ("before-*.sqlite*", "scheduled-*.sqlite*", ".point-backup-*"):
            if any((base / "sqlite").glob(pattern)):
                raise ValueError("Quedó una copia sin cifrar en el directorio de datos")
        latest = max((base / "backups").glob("scheduled-*.cms"), default=None)
        require(latest)
        check_archive(env["CHANNEL"], latest, fresh=True)
        return
    name = f"{task}-{time.time_ns()}"
    plain = base / "sqlite" / (name + ".sqlite")
    archive = base / "backups" / (name + ".cms")
    partial = archive.with_suffix(".partial")
    for path in (plain, archive, partial, archive.with_suffix(".json")):
        require(not os.path.lexists(path))
    try:
        subprocess.run([*command, "exec", "-T", "api", BINARY, "backup", "/data/" + plain.name],
                       env=env, check=True)
        plain_size = regular(plain)
        # Verify compatibility with the incoming image without exposing the live database.
        isolated(env, plain, "verify")
        plain_hash = checksum(plain)
        with open(plain, "rb", opener=lambda p, flags: os.open(p, flags | os.O_NOFOLLOW)) as source:
            subprocess.run(["openssl", "cms", "-encrypt", "-binary", "-aes-256-gcm",
                            "-outform", "DER", "-out", partial, key], stdin=source, check=True)
        size = regular(partial)
        # AES-GCM adds CMS framing. A truncated file must not get a valid new checksum.
        require(size > plain_size)
        subprocess.run(["openssl", "cms", "-cmsout", "-noout", "-inform", "DER",
                        "-in", partial], check=True)
        with partial.open("rb") as output:
            os.fchmod(output.fileno(), 0o600)
            os.fsync(output.fileno())
        # Publish the archive last. A crash may orphan a manifest, never a partial archive.
        write_json(archive.with_suffix(".json"), {
            "name": archive.name, "channel": env["CHANNEL"], "bytes": size,
            "sha256": checksum(partial), "sqlite_sha256": plain_hash,
        }, exclusive=True)
        os.link(partial, archive)
        sync_dir(archive.parent)
        check_archive(env["CHANNEL"], archive)
    finally:
        plain.unlink(missing_ok=True)
        partial.unlink(missing_ok=True)


def compose(channel, config, api, web):
    api_port, web_port = ("14303", "18080") if channel == "staging" else ("24303", "28080")
    env = dict(os.environ, CHANNEL=channel, API_PORT=api_port, WEB_PORT=web_port)
    for role, digest in (("api", api), ("web", web)):
        require(re.fullmatch(DIGEST, digest))
        env[role.upper() + "_IMAGE"] = f"{REGISTRY}-{channel}-{role}@{digest}"
    return ["docker", "compose", "--project-name", "cobrario-" + channel, "-f", config / "compose.yaml"], env


def login(directory, stream):
    actor = stream.readline(128)
    token = stream.readline(4096)
    require(re.fullmatch(rb"[A-Za-z0-9_-]+(?:\[bot\])?\n", actor))
    require(re.fullmatch(rb"[!-~]{16,4094}\n", token))
    subprocess.run(["docker", "--config", directory, "login", "ghcr.io",
                    "--username", actor.strip().decode("ascii"), "--password-stdin"],
                   input=token, check=True, stdout=subprocess.DEVNULL, stderr=subprocess.DEVNULL)


def services(channel, base, config, revision, api, web):
    current = base / "current.json"
    previous = None
    if os.path.lexists(current):
        regular(current)
        previous = json.loads(current.read_text())
        require(isinstance(previous.get("revision"), str))
    command, env = compose(channel, config, api, web)
    with tempfile.TemporaryDirectory() as directory:
        login(directory, sys.stdin.buffer)
        for image in (env["API_IMAGE"], env["WEB_IMAGE"]):
            subprocess.run(["docker", "--config", directory, "pull", "--quiet", image], check=True)
            labels = json.loads(subprocess.check_output(
                ["docker", "image", "inspect", "--format", "{{json .Config.Labels}}", image]))
            require(labels["org.opencontainers.image.revision"] == revision)
            require(labels["com.cobrario.environment"] == channel)
    subprocess.run([*command, "config", "--quiet"], check=True, env=env)
    backup(base, config, command, env, "before")
    # A failed migration must be reconciled, never auto-restore over new sales.
    subprocess.run([*command, "up", "-d", "--no-build", "--wait", "--wait-timeout", "120"],
                   check=True, env=env)
    if previous and previous["revision"] != revision:
        write_json(base / "previous.json", previous)
    write_json(current, {"revision": revision, "api": api, "web": web})


def main(channel, scope):
    local = scope in ("scheduled", "check")
    if local:
        require(channel in DOMAINS and "SSH_ORIGINAL_COMMAND" not in os.environ)
    else:
        args = parse(channel, scope, os.environ.get("SSH_ORIGINAL_COMMAND", ""))
    base = Path("/srv/cobrario") / channel
    config = Path("/etc/cobrario") / channel
    os.umask(0o077)
    os.chdir(config)
    with (base / "deploy.lock").open("a") as lock:
        fcntl.flock(lock, fcntl.LOCK_EX if local else fcntl.LOCK_EX | fcntl.LOCK_NB)
        if local:
            current = json.loads((base / "current.json").read_text())
            command, env = compose(channel, config, current["api"], current["web"])
            backup(base, config, command, env, scope)
        elif scope == "desktop":
            desktop(channel, base, config, *args, sys.stdin.buffer)
        else:
            services(channel, base, config, *args)


if __name__ == "__main__":
    if len(sys.argv) == 6 and sys.argv[1] == "restore-check":
        require("SSH_ORIGINAL_COMMAND" not in os.environ)
        os.umask(0o077)
        restore_check(sys.argv[2], *map(Path, sys.argv[3:]))
    else:
        main(*sys.argv[1:])
