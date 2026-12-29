"""Revisión del índice, de las referencias por subir o de todo el historial de CI."""
import json
import os
from pathlib import Path
import re
import subprocess
import sys
import tempfile

BIN = Path(".tools/gitleaks")
CONFIG = Path(".gitleaks.toml")
LOCKS = ["*.lock", "package-lock.json", "npm-shrinkwrap.json", "pnpm-lock.yaml", "go.sum"]
LOG = ["--root", "--full-history", "-m", "--no-renames", "--no-ext-diff", "--no-textconv"]
os.environ["GIT_NO_REPLACE_OBJECTS"] = "1"


def git(*args):
    return subprocess.check_output(["git", *args])


def outgoing():
    # Git entrega una línea por referencia. El objeto puede no pertenecer a HEAD.
    tips = set()
    for line in sys.stdin.buffer:
        _, oid, _, _ = line.split()
        if not re.fullmatch(rb"[0-9a-f]{40}|[0-9a-f]{64}", oid):
            raise ValueError
        if oid.strip(b"0"):  # Ignorar solo eliminaciones de referencias.
            tips.add(oid.decode("ascii"))
    return sorted(tips)


def check_paths(paths):
    # --no-index descubre incluso los archivos incorporados a la fuerza con git add -f.
    result = subprocess.run(
        ["git", "-c", "core.excludesFile=/dev/null", "check-ignore", "--no-index", "--stdin", "-z"],
        input=paths, stdout=subprocess.PIPE,
    )
    if result.returncode == 0:
        count = len(set(result.stdout.rstrip(b"\0").split(b"\0")))
        sys.exit(f"Bloqueado. Se incluyeron {count} rutas excluidas. Revisa git ls-files -ci --exclude-standard.")
    if result.returncode != 1:
        raise RuntimeError


def scan(mode, *args, data=None):
    # El informe vive en memoria. Nunca copiar el fragmento, el mensaje ni el secreto al log.
    with tempfile.TemporaryDirectory() as empty:
        result = subprocess.run(
            [str(BIN), mode, *args, "--config", str(CONFIG), "--no-banner", "--no-color",
             "--ignore-gitleaks-allow", "--gitleaks-ignore-path", empty,
             "--redact=100", "--report-path=-", "--report-format=json", "--exit-code=12"],
            input=data, capture_output=True,
        )
    if result.returncode == 12:
        for hit in json.loads(result.stdout)[:12]:
            file = hit.get("File") or "mensaje de commit o archivo de dependencias"
            print(f"Gitleaks · {hit['RuleID']} · {file!r} · línea {hit['StartLine']}", file=sys.stderr)
        sys.exit("Bloqueado. Retira las credenciales de los cambios y del historial antes de continuar.")
    if result.returncode != 0:
        raise RuntimeError


def main(action):
    if not BIN.is_file() or not CONFIG.is_file():
        sys.exit("Falta la configuración o el ejecutable. Ejecuta sh scripts/install-gitleaks.sh.")
    if action == "staged":
        check_paths(git("diff", "--cached", "--name-only", "--no-renames", "--diff-filter=AM", "-z"))
        scan("git", "--staged")
        extra = git("diff", "--cached", "--no-ext-diff", "--no-textconv", "-U0", "--", *LOCKS)
    else:
        if git("rev-parse", "--is-shallow-repository").strip() != b"false":
            sys.exit("Gitleaks necesita el historial completo. Usa git fetch --unshallow.")
        refs = outgoing() if action == "push" else ["--all", "HEAD"]
        if not refs:
            return
        opts = [*LOG, *refs]
        check_paths(git("log", *opts, "--name-only", "--format=", "--diff-filter=AM", "-z"))
        scan("git", "--log-opts=" + " ".join(opts))
        # Gitleaks puede omitir mensajes y dependencias por la extensión del archivo.
        extra = git("log", *opts, "--format=%B")
        extra += b"\n" + git("log", *opts, "--format=", "-p", "-U0", "--", *LOCKS)
        if action == "push":
            for oid in refs:
                if git("cat-file", "-t", oid).strip() == b"tag":
                    extra += b"\n" + git("cat-file", "tag", oid)
    if extra.strip():
        scan("stdin", data=extra)
    print("Gitleaks OK · " + action)


if __name__ == "__main__":
    if len(sys.argv) != 2 or sys.argv[1] not in ("staged", "push", "history"):
        sys.exit("Uso: python3 scripts/check-secrets.py staged|push|history")
    try:
        main(sys.argv[1])
    except (OSError, ValueError, RuntimeError, subprocess.CalledProcessError):
        sys.exit("No se completó la revisión. Verifica Git, .gitleaks.toml y sh scripts/install-gitleaks.sh.")
