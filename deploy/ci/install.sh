#!/usr/bin/env bash
# Host bootstrap from a reviewed checkout, never run by GitHub Actions.
# Arguments: channel, directory of public keys and backup encryption certificate.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# == 2 && ($1 == production || $1 == staging) ]] || exit 2
channel=$1
keys=$2
base=/srv/cobrario/$channel
config=/etc/cobrario/$channel
for cmd in visudo openssl docker ssh-keygen python3 minisign; do command -v "$cmd" >/dev/null; done
docker compose version
openssl x509 -in "$keys/recipient.pem" -noout -checkend 604800
for role in services desktop; do
  ssh-keygen -l -f "$keys/$role.pub" >/dev/null
  [[ $(awk 'END {print NR}' "$keys/$role.pub") == 1 ]]
  grep -Eq '^ssh-ed25519 [A-Za-z0-9+/]{68}( |$)' "$keys/$role.pub"
done
[[ $(cut -d' ' -f2 "$keys/services.pub") != "$(cut -d' ' -f2 "$keys/desktop.pub")" ]]
test ! -e "$config" && test ! -e "$base" || { echo 'El entorno ya existe.' >&2; exit 1; }
install -d -m 0700 "$base" "$config" "$base/backups"
install -d -m 0700 -o 10001 -g 10001 "$base/sqlite"
install -d -m 0755 "$base/updates"
install -m 0600 "$keys/recipient.pem" "$config/"
install -m 0600 deploy/ci/{compose.yaml,receive.py} "$config/"
# Only a brand-new host may create the database. The receiver consumes this
# authorization before starting init, even if that process never returns.
printf '%s\n' "$channel" > "$config/allow-init"
install -m 0600 /dev/null "$config/runtime.env"
printf 'POINT_TOTP_KEY=%s\n' "$(openssl rand -hex 32)" > "$config/runtime.env"
# No interactive account, docker group, user-managed files, or unrestricted sudo.
for role in services desktop; do
  user="cobrario-$channel-$role"
  home=/home/$user
  useradd --system --no-create-home --home-dir "$home" --shell /bin/sh "$user"
  install -d -m 0755 "$home" "$home/.ssh"
  command="/usr/bin/python3 -I -B $config/receive.py $channel $role"
  printf 'restrict,command="sudo -n %s" %s\n' "$command" "$(cut -d' ' -f1,2 "$keys/$role.pub")" > "$home/.ssh/authorized_keys"
  chmod 0644 "$home/.ssh/authorized_keys"
  if command -v restorecon >/dev/null; then restorecon -R "$home"; fi
  policy=$(mktemp)
  printf 'Defaults:%s env_keep += "SSH_ORIGINAL_COMMAND"\n%s ALL=(root) NOPASSWD: %s\n' "$user" "$user" "$command" > "$policy"
  visudo -c -f "$policy"
  install -m 0440 "$policy" "/etc/sudoers.d/$user"
  unlink "$policy"
done
echo "Revisa $config/runtime.env antes del primer arranque. Respalda sus secretos por separado."
