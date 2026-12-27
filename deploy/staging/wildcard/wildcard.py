#!/usr/bin/python3 -I
"""One isolated lego v5 account per ACME environment. No DNS routing changes."""
import argparse
import fcntl
import hashlib
import json
import os
from pathlib import Path
import re
import ssl
import stat
import subprocess
import sys
import tempfile

ETC = Path("/etc/cobrario-wildcard")
STATE = Path("/var/lib/cobrario-wildcard")
DYNAMIC = Path("/data/coolify/proxy/dynamic")
MOUNT = "/traefik/dynamic"
RULE = "cobrario-wildcard.yaml"
LEGO = Path("/usr/local/bin/lego")
WEB = "point-web-dctvpsbvabx3xjgqecmvmrxm"
DOMAIN = "*.cobrario.com"
ROOT_UID = 0
SERVERS = {"stage": "https://acme-staging-v02.api.letsencrypt.org/directory",
           "live": "https://acme-v02.api.letsencrypt.org/directory"}
# Mirrors the service namespace in scripts/store-domain.ts. Go RE2, no lookahead.
RESERVED = """www cobrario admin superadmin soporte support api caja wallet app mail correo
avisos smtp webmail login auth cdn static staging dev status pagos pay seguridad tienda panel
beta help security billing ssl ssh ftp imap pop pop3 ns1 ns2 dns proxy vpn sso reset registro
register cuenta account cuentas idp verify verificar webhooks assets images dashboard checkout
payments payment cobros facturacion www2 portal mobile test demo docs blog root localhost
localhostlocaldomain traefik coolify monitor monitoring metrics prometheus grafana backup database
alerts push notificaciones firebase brevo mercadopago ionos autodiscover autoconfig postmaster
abuse privacidad privacidadlegal legal pos desktop descargas oauth oauth2 helpdesk www1 web access""".split()
HOST = r"^[a-z0-9]{3,48}(-[a-f0-9]{8})?\.cobrario\.com$"
EXCLUDED = r"^(" + "|".join(RESERVED) + r")\.cobrario\.com$"


def require(condition, message):
    if not condition:
        raise ValueError(message)


def checked(path, mode=None, directory=False):
    info = path.lstat()
    good_type = stat.S_ISDIR(info.st_mode) if directory else stat.S_ISREG(info.st_mode)
    require(good_type and path.resolve(strict=True) == path, f"Ruta insegura {path}")
    # Coolify owns this one directory. Never relax ownership for its children,
    # the ACME state, the provider grant or the private credentials.
    managed = (directory and path == DYNAMIC and info.st_uid == 9999
               and info.st_gid == 0 and stat.S_IMODE(info.st_mode) == 0o700)
    require(managed or (info.st_uid == ROOT_UID and not info.st_mode & 0o022),
            f"Revisar propietario o escritura de {path}")
    if not directory:
        require(info.st_nlink == 1, f"Enlace múltiple {path}")
    if mode is not None:
        require(stat.S_IMODE(info.st_mode) == mode, f"Se requiere modo {mode:o} para {path}")
    return path


def permissions():
    checked(ETC, 0o700, True)
    key = checked(ETC / "ionos.key", 0o400)
    receipt = checked(ETC / "approval.json", 0o600)
    require(0 < key.stat().st_size <= 4096 and receipt.stat().st_size <= 4096, "Archivos inválidos")
    grant = json.loads(receipt.read_text())
    require(isinstance(grant, dict) and grant.get("writeOnly") == "TXT _acme-challenge.cobrario.com"
            and isinstance(grant.get("providerEvidence"), str)
            and re.fullmatch("[A-Za-z0-9._/-]{6,120}", grant.get("providerEvidence", ""))
            and grant.get("keySha256") == hashlib.sha256(key.read_bytes()).hexdigest()
            and grant.get("acceptTos") is True, "Falta confirmar alcance, clave o términos")
    return key


def config(version):
    base = f"{MOUNT}/cobrario-tls/{version}"
    return {
        "tls": {"certificates": [{"certFile": base + ".crt", "keyFile": base + ".key"}]},
        "http": {
            "routers": {"cobrario-wildcard": {
                "entryPoints": ["https"], "tls": {}, "priority": 1,
                "rule": f"HostRegexp(`{HOST}`) && !HostRegexp(`{EXCLUDED}`)",
                "service": "cobrario-storefront"}},
            "services": {"cobrario-storefront": {"loadBalancer": {
                "passHostHeader": True, "servers": [{"url": f"http://{WEB}:8080"}]}}}}}


def current():
    target = DYNAMIC / RULE
    if not os.path.lexists(target):
        return None
    raw = checked(target, 0o600).read_text()
    version = re.search(r"/cobrario-tls/([0-9a-f]{64})\.crt", raw)
    require(version and json.loads(raw) == config(version[1]), "Configuración ajena o modificada")
    return version[1]


def atomic(path, data):
    if os.path.lexists(path):
        checked(path, 0o600)
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        tmp.write(data)
        tmp.flush()
        os.fsync(tmp.fileno())
    try:
        os.replace(tmp.name, path)
    finally:
        Path(tmp.name).unlink(missing_ok=True)


def install(cert, key):
    previous = current()
    version = hashlib.sha256(cert).hexdigest()
    directory = DYNAMIC / "cobrario-tls"
    directory.mkdir(mode=0o700, exist_ok=True)
    checked(directory, 0o700, True)
    if previous == version:
        require(checked(directory / (version + ".key"), 0o600).read_bytes() == key
                and checked(directory / (version + ".crt"), 0o600).read_bytes() == cert,
                "Los archivos instalados difieren del certificado verificado")
        return
    for ext, content in [(".key", key), (".crt", cert)]:
        atomic(directory / (version + ext), content)
    # JSON is a YAML subset. A new path forces a reload of the certificate pair.
    atomic(DYNAMIC / RULE, json.dumps(config(version), indent=2).encode())
    for copy in directory.iterdir():
        if re.fullmatch(r"[a-f0-9]{64}\.(key|crt)", copy.name) and copy.stem not in (version, previous):
            checked(copy, 0o600).unlink()


def run(args, cwd=None, env=None, timeout=20):
    # Never inherit external provider credentials, CA overrides or deploy hooks.
    result = subprocess.run(args, cwd=cwd, env=env or {"PATH": "/usr/bin:/bin"},
                            stdin=subprocess.DEVNULL, capture_output=True, timeout=timeout)
    require(result.returncode == 0, f"Falló {Path(args[0]).name} en {args[1]}")
    return result.stdout.decode()


def certificate(stage):
    base = STATE / stage / ".lego" / "certificates"
    cert = checked(base / "_.cobrario.com.crt")
    key = checked(base / "_.cobrario.com.key", 0o600)
    ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER).load_cert_chain(cert, key)
    output = run(["/usr/bin/openssl", "x509", "-noout", "-ext", "subjectAltName",
                  "-checkend", "604800", "-in", cert])
    require([line.strip() for line in output.splitlines() if "DNS:" in line] == ["DNS:" + DOMAIN],
            "El certificado no corresponde al comodín solicitado")
    if stage == "live":
        run(["/usr/bin/openssl", "verify", "-purpose", "sslserver", "-verify_hostname",
             "tiendaprueba.cobrario.com", "-untrusted", cert, cert])
    return cert.read_bytes(), key.read_bytes()


def proxy_check():
    def inspect(field, name="coolify-proxy"):
        return json.loads(run(["/usr/bin/docker", "inspect", "--format", "{{json ." + field + "}}", name]))
    require(re.search(r"traefik:v?3\.6(\.|@|$)", inspect("Config.Image")), "Revisar versión de Traefik")
    require(inspect("Config.User") in ("", "root", "0", "0:0"), "Traefik no podría leer la clave 0600")
    require(any((m["Source"], m["Destination"]) in [(str(DYNAMIC), MOUNT),
                (str(DYNAMIC.parent), "/traefik")] for m in inspect("Mounts")), "Revisar montaje dinámico")
    args = [s.lower().rstrip("/") for s in inspect("Config.Cmd")]
    require("--providers.file.directory=" + MOUNT in args and "--providers.file.watch=false" not in args
            and "--entrypoints.https.address=:443" in args, "Revisar proveedor de archivos o HTTPS")
    shared = inspect("NetworkSettings.Networks").keys() & inspect("NetworkSettings.Networks", WEB).keys()
    require(shared and inspect("State.Running") and inspect("State.Running", WEB), "Comprobar red y servicio web")


def execute(action):
    live = current()
    if action == "rollback":
        if live:
            (DYNAMIC / RULE).unlink()
        return
    require(action != "renew" or live, "Falta la activación explícita")
    if live:
        folder = checked(DYNAMIC / "cobrario-tls", 0o700, True)
        checked(folder / (live + ".key"), 0o600)
        checked(folder / (live + ".crt"), 0o600)
    key = permissions()
    checked(LEGO)
    require(re.search(r"\bv?5\.\d+\.\d+\b", run([LEGO, "--version"])), "Se necesita lego v5")
    if action != "renew":
        proxy_check()
    if action == "preflight":
        return
    if action == "activate":
        certificate("stage")
    stage = "stage" if action == "stage" else "live"
    work = STATE / stage
    work.mkdir(mode=0o700, exist_ok=True)
    checked(work, 0o700, True)
    run([LEGO, "run", "--accept-tos", "--server", SERVERS[stage], "--dns", "ionos",
         "--domains", DOMAIN], work,
        {"PATH": "/usr/bin:/bin", "HOME": str(work), "IONOS_API_KEY_FILE": str(key)}, 1500)
    cert, private = certificate(stage)
    if stage == "live":
        install(cert, private)


def main():
    parser = argparse.ArgumentParser()
    parser.add_argument("action", choices=["preflight", "stage", "activate", "renew", "rollback"])
    args = parser.parse_args()
    os.umask(0o077)
    require(os.geteuid() == 0, "Ejecutar como root")
    checked(DYNAMIC, directory=True)
    checked(STATE, 0o700, True)
    lock = os.open(STATE, os.O_RDONLY | os.O_DIRECTORY)
    try:
        fcntl.flock(lock, fcntl.LOCK_EX | fcntl.LOCK_NB)
        execute(args.action)
    finally:
        os.close(lock)
    print("Comprobación local completada" if args.action == "preflight" else "Operación completada")


if __name__ == "__main__":
    try:
        main()
    except (OSError, ValueError, subprocess.TimeoutExpired) as exc:
        sys.exit(str(exc))
