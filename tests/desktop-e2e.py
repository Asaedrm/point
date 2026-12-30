"""macOS only. Run with python3 -B tests/desktop-e2e.py in a GUI session.

Requires installed Bun and Cargo dependencies. No login, Apple credentials,
system trust changes or remote servers. Opens a temporary .app twice. Default
mode checks signature rejection and retry. Pass --clean for a one-click update.
"""
import argparse
import hashlib
import json
import os
from pathlib import Path
import plistlib
import shutil
import ssl
import subprocess
import sys
import tempfile
import threading
import time
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

ROOT = Path(__file__).resolve().parents[1]
ARCHIVE = "/desktop/staging/0.4.1/Cobrario.app.tar.gz"
FEED = "/desktop/staging/latest.json"
APP = "Cobrario E2E.app"
EXE = "Contents/MacOS/point"


def require(condition, message):
    if not condition:
        raise RuntimeError(message)


class Feed(BaseHTTPRequestHandler):
    def log_message(self, *_args):
        pass

    def do_GET(self):
        s = self.server
        print("HTTPS", self.path, flush=True)
        if self.path == FEED:
            s.checks += 1
            self.send_response(200)
            self.send_header("Content-Type", "application/json")
            self.send_header("Content-Length", str(len(s.manifest)))
            self.end_headers()
            self.wfile.write(s.manifest)
        elif self.path == ARCHIVE:
            s.downloads += 1
            data = s.archive
            if s.corrupt and s.downloads == 1:
                data = data[:-1] + bytes([data[-1] ^ 1])
            self.send_response(200)
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            chunk = len(data) // 35
            for offset in range(0, len(data), chunk):
                self.wfile.write(data[offset:offset+chunk])
                time.sleep(0.04)
        else:
            self.send_error(404)


def tls(tmp, server):
    # A private CA trusted only by the two test binaries, with an IP SAN.
    (tmp / "ca.cnf").write_text(
        "[req]\ndistinguished_name=dn\nx509_extensions=ca\n[dn]\n[ca]\n"
        "basicConstraints=critical,CA:TRUE\nkeyUsage=critical,keyCertSign\n")
    (tmp / "leaf.cnf").write_text(
        "basicConstraints=critical,CA:FALSE\nsubjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth\n")
    for args in [
        "req -config ca.cnf -newkey rsa:2048 -nodes -x509 -sha256 -days 1 "
        "-subj /CN=E2E -keyout ca.key -out ca.crt",
        "req -new -newkey rsa:2048 -nodes -subj /CN=localhost -keyout leaf.key -out leaf.csr",
        "x509 -req -in leaf.csr -CA ca.crt -CAkey ca.key -set_serial 1 -days 1 "
        "-sha256 -extfile leaf.cnf -out leaf.crt",
    ]:
        subprocess.run(["openssl", *args.split()], cwd=tmp, check=True, capture_output=True)
    ctx = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    ctx.load_cert_chain(tmp / "leaf.crt", tmp / "leaf.key")
    server.socket = ctx.wrap_socket(server.socket, server_side=True)


def replace(file, old, new):
    text = file.read_text()
    require(text.count(old) == 1, f"Review test instrumentation for {file.name}")
    file.write_text(text.replace(old, new))


def instrument(tmp, source, identifier, url, corrupt):
    updates = source / "src-tauri/src/updates.rs"
    replace(updates, "com.cobrario.staging.pos", identifier)
    replace(updates, "https://app.staging.cobrario.com" + FEED, url + FEED)
    replace(updates, ".https_only(true)",
            f'.https_only(true).no_proxy().tls_certs_only([reqwest::Certificate::from_pem('
            f'include_bytes!("{tmp}/ca.crt")).unwrap()])')
    main = source / "src-tauri/src/main.rs"
    replace(main, "fn main() {", f'''#[tauri::command]
fn e2e_report(app: tauri::AppHandle, event: String) -> String {{
    use std::io::Write;
    let version = app.package_info().version.to_string();
    let mut f = std::fs::OpenOptions::new().create(true).append(true).open("{tmp}/events").unwrap();
    writeln!(&mut f, "{{}} {{}} {{}}", std::process::id(), version, event).unwrap();
    if event == "done" || event.starts_with("failed") {{ app.exit(0); }}
    version
}}
fn main() {{
    for k in ["HOME", "CFFIXED_USER_HOME", "TMPDIR"] {{ std::env::set_var(k, "{tmp}/home"); }}
    std::thread::spawn(|| {{
        std::thread::sleep(std::time::Duration::from_secs(60));
        std::process::exit(1);
    }});''')
    replace(main, "reader::reader_addresses,", "e2e_report, reader::reader_addresses,")
    assets = source / "dist/staging/point/browser"
    probe = (ROOT / "tests/desktop-e2e.js").read_text()
    (assets / "probe.js").write_text(f"const corruptFirst = {json.dumps(corrupt)};\n" + probe)
    replace(assets / "index.html", "<head>", """<head>
    <meta http-equiv="Content-Security-Policy" content="default-src 'self' data: blob:;
    style-src 'self' 'unsafe-inline'; connect-src 'self' ipc: http://ipc.localhost">""")
    replace(assets / "index.html", "</body>", '<script src="probe.js" type="module"></script></body>')


def run(tmp, server):
    source = tmp / "source"
    home = tmp / "home"
    home.mkdir()
    target = Path(os.environ.get("DESKTOP_E2E_CACHE", tmp / "build")).resolve()
    require(target.parent.parent == Path("/private/tmp") and
            target.parent.name.startswith(("cobrario-e2e.", "cobrario-update-")) and
            target.name == "build", "Use an isolated temporary build directory")
    url = f"https://127.0.0.1:{server.server_port}"
    identifier = "com.cobrario.test.e" + os.urandom(6).hex()
    env = {k: os.environ[k] for k in ("PATH", "USER", "HOME", "TMPDIR") if k in os.environ}
    env.update(CI="true", NG_CLI_ANALYTICS="false", CARGO_NET_OFFLINE="true",
               CARGO_TARGET_DIR=str(target), CARGO_PROFILE_RELEASE_OPT_LEVEL="0",
               CARGO_PROFILE_RELEASE_DEBUG_ASSERTIONS="false")

    def command(*args, cwd=source, quiet=False, **extra):
        subprocess.run(args, cwd=cwd, env={**env, **extra}, check=True,
                       stdout=subprocess.DEVNULL if quiet else None)

    command("bun", "--no-env-file", "deploy/ci/profile.ts", "staging", source,
            "--working-tree", cwd=ROOT)
    (source / "node_modules").symlink_to(ROOT / "node_modules")
    replace(source / "scripts/release.ts", "['point', 'wallet', 'admin']", "['point']")
    command("bun", "--no-env-file", "scripts/release.ts", "--staging", quiet=True)
    tls(tmp, server)
    instrument(tmp, source, identifier, url, server.corrupt)
    key = tmp / "updater.key"
    command("bun", "run", "tauri", "signer", "generate", "--ci", "-p", "", "-w", key, quiet=True)
    channel = "src-tauri/target/channel.json"
    installed = tmp / APP
    package = target / "release/bundle/macos" / APP
    for version in ("0.4.0", "0.4.1"):
        print("Building", version, flush=True)
        command("bun", "--no-env-file", "deploy/ci/desktop.ts", "staging", version,
                TAURI_UPDATER_PUBLIC_KEY=(tmp / "updater.key.pub").read_text().strip())
        config = json.loads((source / channel).read_text())
        config.update(identifier=identifier, productName="Cobrario E2E")
        config["app"]["windows"][0].update(incognito=True, title="Cobrario E2E")
        config["plugins"]["updater"]["endpoints"] = [url + FEED]
        (source / channel).write_text(json.dumps(config))
        command("bun", "run", "tauri", "build", "--ci", "--config", channel,
                "--no-bundle", "--", "--locked")
        command("bun", "run", "tauri", "bundle", "--ci", "--config", channel, "--bundles", "app",
                APPLE_SIGNING_IDENTITY="-", TAURI_SIGNING_PRIVATE_KEY=str(key),
                TAURI_SIGNING_PRIVATE_KEY_PASSWORD="")
        command("codesign", "--verify", "--strict", "--deep", package)
        if version == "0.4.0":
            shutil.copytree(package, installed)
    item = {"url": url + ARCHIVE, "signature": Path(str(package) + ".tar.gz.sig").read_text().strip()}
    server.archive = Path(str(package) + ".tar.gz").read_bytes()
    server.manifest = json.dumps({"version": "0.4.1", "platforms": {
        "darwin-aarch64": item, "darwin-x86_64": item}}).encode()
    server.downloads = server.checks = 0
    threading.Thread(target=server.serve_forever, daemon=True).start()
    runtime = dict(PATH="/usr/bin:/bin", HOME=str(home), CFFIXED_USER_HOME=str(home), TMPDIR=str(home))
    with subprocess.Popen([installed / EXE], cwd=tmp, env=runtime) as app:
        before = []
        clicked = None
        for _ in range(600):
            time.sleep(0.1)
            if not (tmp / "events").exists():
                continue
            events = (tmp / "events").read_text().splitlines()
            for line in events[len(before):]:
                if line.endswith(" click"):
                    clicked = time.monotonic()
                if line.endswith(" 0.4.1 login") and clicked:
                    print(f"Click to updated login: {time.monotonic() - clicked:.1f}s")
                print(line, flush=True)
            before = events
            if any("failed:" in event or event.endswith(" done") for event in events):
                break
        if app.poll() is None:
            app.terminate()
        require(app.wait() == 0, "Initial app did not restart normally")
    server.shutdown()
    expected = ["boot", "login", "click", "progress-1"]
    if server.corrupt:
        expected.extend(["rejected", "progress-2"])
    expected.append("installing")
    require([s.split(" ", 2)[2] for s in before] == expected + ["boot", "login", "done"],
            "Expected download, rejection, retry and successful restart")
    old, new = before[:len(expected)], before[len(expected):]
    pid = new[0].split()[0]
    require(pid != str(app.pid) and all(e.startswith(f"{app.pid} 0.4.0 ") for e in old)
            and all(e.startswith(f"{pid} 0.4.1 ") for e in new), "Wrong version or process")
    downloads = 2 if server.corrupt else 1
    require(server.checks >= 2 + downloads and server.downloads == downloads,
            "Missing manifest check or unexpected download")
    plist = plistlib.loads((installed / "Contents/Info.plist").read_bytes())
    require(plist["CFBundleShortVersionString"] == "0.4.1" and plist["CFBundleIdentifier"] == identifier,
            "Installed an unexpected build")
    require((installed / EXE).read_bytes() == (package / EXE).read_bytes(), "Executable mismatch")
    command("codesign", "--verify", "--strict", "--deep", installed)
    print("PASS", server.checks, "checks,", len(server.archive), "bytes,", hashlib.sha256(server.archive).hexdigest())


if __name__ == "__main__":
    require(sys.platform == "darwin", "Requires macOS")
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--clean", action="store_true", help="Use the signed archive on the first click")
    args = parser.parse_args()
    with tempfile.TemporaryDirectory(prefix="cobrario-update-", dir="/private/tmp") as directory:
        with ThreadingHTTPServer(("127.0.0.1", 0), Feed) as httpd:
            httpd.corrupt = not args.clean
            run(Path(directory), httpd)
