"""Prueba los hooks en dos repositorios desechables sin acceso de Git a la red."""

import base64
import json
import os
from pathlib import Path
import secrets
import shutil
import subprocess
import sys
import tempfile


ROOT = Path(__file__).resolve().parents[1]


def test_guard(tmp):
    work = tmp / "work"
    work.mkdir()
    remote = str(tmp / "remote.git")
    env = dict(PATH=os.environ["PATH"], HOME=str(tmp), TMPDIR=str(tmp), LC_ALL="C",
               GIT_CONFIG_NOSYSTEM="1", GIT_ALLOW_PROTOCOL="file", GIT_CEILING_DIRECTORIES=str(tmp))
    markers = []

    def git(*args, message="", blocked=False):
        result = subprocess.run(["git", *args], cwd=work, env=env, input=message.encode(),
                                stdout=subprocess.PIPE, stderr=subprocess.STDOUT, timeout=60)
        if any(marker in result.stdout for marker in markers):
            raise AssertionError("Se reveló parte de un dato de prueba en " + args[0])
        if (result.returncode != 0) != blocked or (blocked and b"Bloqueado." not in result.stdout):
            raise AssertionError("Resultado inesperado de git " + args[0] + " en " + case)
        return result.stdout

    def ci(blocked=False):
        result = subprocess.run([sys.executable, "-B", "scripts/check-secrets.py", "history"],
                                cwd=work, env=env, capture_output=True, timeout=60)
        output = result.stdout + result.stderr
        if any(marker in output for marker in markers):
            raise AssertionError("El informe de CI reveló el marcador sintético")
        if (result.returncode != 0) != blocked or (blocked and b"Bloqueado." not in output):
            raise AssertionError("Resultado inesperado del historial en " + case)

    def put(name, text):
        target = work / name
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_text(text + "\n", encoding="utf-8")

    def token(prefix, length=64, suffix=""):
        value = secrets.token_hex(length // 2)
        markers.append(value[:16].encode())
        return prefix + value + suffix

    case = "inicio limpio"
    git("init", "-q", "-b", "main")
    git("init", "-q", "--bare", remote)
    git("config", "user.name", "Prueba local")
    git("config", "user.email", "prueba@example.invalid")
    git("config", "core.hooksPath", ".githooks")
    for name in (".gitignore", ".gitleaks.toml", "scripts/check-secrets.py",
                 ".githooks/pre-commit", ".githooks/pre-push", ".tools/gitleaks"):
        (work / name).parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(ROOT / name, work / name)

    ignored = (".env", ".env.local", ".tools/private.txt", "signing.key", "cert.pem", "signing.p12",
               "config/brevo.env", "mp-seller-token", "google-services.json", "fcm-sender.json",
               "hosted/super-admin.json", "point.sqlite-wal", "gitleaks-report.json")
    for case in ignored:
        put(case, "archivo de prueba")
        git("check-ignore", "-q", "--", case)
    put(".env.example", "POINT_TOTP_KEY=")
    git("add", ".")
    staged = git("ls-files").decode().splitlines()
    if ".env.example" not in staged or set(staged).intersection(ignored) or ".tools/gitleaks" in staged:
        raise AssertionError("Selección de archivos incorrecta")
    case = "commit y push limpios"
    git("commit", "-q", "-m", "Base limpia")
    git("push", "-q", remote, "HEAD:refs/heads/main")
    ci()

    def reject(name, force=False):
        git("add", *(["-f"] if force else []), "--", name)
        git("commit", "-q", "-m", "Cambio local", blocked=True)
        git("reset", "-q", "HEAD", "--", name)
        (work / name).unlink()

    for case in ignored:
        reject(case, force=True)

    body = base64.b64encode(secrets.token_bytes(96)).decode()
    markers.append(body[:16].encode())
    pem = "-----BEGIN " + "PRIVATE KEY-----\n" + body + "\n-----END " + "PRIVATE KEY-----\n"
    firebase = json.dumps({"type": "service_account", "private_key": pem})
    for case, value in (
        ("README.md", token("xsmtp" + "sib-", suffix="-" + secrets.token_hex(8))),
        ("bun.lock", token("xkey" + "sib-", suffix="-" + secrets.token_hex(8))),
        ("pubspec.lock", token("APP_" + "USR-1234567890123456-120100-", 32, "-123456789")),
        ("tests/payment.ts", token("TE" + "ST-1234567890123456-120100-", 32, "-123456789")),
        ("tests/provider.json", firebase),
        ("sample.json", json.dumps({"password": secrets.token_urlsafe(24)})),
        ("account.json", json.dumps({"phone": "55" + "0" * 8, "pin": "9" * 6})),
        ("wallet/src/main.ts", token("gh" + "p_", 36) + " // gitleaks:allow"),
        ("deploy/staging/ops/backup.sh", token("xsmtp" + "sib-")),
        ("mobile/test/payments_test.dart", token("APP_" + "USR-")),
        ("package-lock.json", token("https://user:", suffix="@example.invalid/path")),
        ("private.md", token("- Contraseña  `", suffix="`")),
        ("settings.ini", token("POINT_" + "TOTP_KEY=")),
        ("google.txt", token("A" + "Iza", 34, "X")),
        ("notes.md", token("POINT_MP_" + "WEBHOOK_SECRET=")),
        ("config.txt", token("POINT_BREVO_" + "PASSWORD=")),
        ("tests/sample.py", token("gh" + "p_", 36)),
    ):
        put(case, value)
        reject(case)

    case = "falta el binario"
    (work / ".tools/gitleaks").rename(work / ".tools/offline")
    result = subprocess.run(["git", "commit", "--allow-empty", "-q", "-m", "Sin detector"],
                            cwd=work, env=env, capture_output=True, timeout=20)
    if result.returncode == 0 or b"install-gitleaks" not in result.stderr:
        raise AssertionError("Se esperaba bloqueo seguro sin detector")
    (work / ".tools/offline").rename(work / ".tools/gitleaks")

    case = "secreto borrado en el siguiente commit"
    put("history.md", token("gh" + "p_", 36))
    git("add", "history.md")
    git("commit", "-q", "--no-verify", "-m", "Cambio intermedio")
    git("rm", "-q", "history.md")
    git("commit", "-q", "--no-verify", "-m", "Retirada")
    git("push", "-q", remote, "HEAD:refs/heads/main", blocked=True)

    ci(blocked=True)

    case = "secreto solo en mensaje"
    git("switch", "-q", "-c", "message", "HEAD~2")
    git("commit", "-q", "--allow-empty", "--no-verify", "-F", "-", message=token("gh" + "p_", 36))
    git("push", "-q", remote, "HEAD:refs/heads/main", blocked=True)
    ci(blocked=True)
    case = "actualización limpia"
    git("switch", "-q", "-c", "clean", "HEAD~1")
    put("README.md", "Documentación de prueba")
    git("add", "README.md")
    git("commit", "-q", "-m", "Documentación")
    git("push", "-q", remote, "HEAD:refs/heads/main")
    # La selección depende de las referencias de entrada, incluso fuera de HEAD.
    git("push", "-q", remote, "message:refs/heads/other", blocked=True)


if __name__ == "__main__":
    with tempfile.TemporaryDirectory(prefix="point-hooks-") as directory:
        test_guard(Path(directory).resolve())
    print("OK · Hooks locales, archivos ignorados, historial y mensajes de commit.")
