#!/bin/bash
# No Internet downloads, no proxy changes, no other applications.
set -euo pipefail
umask 077
base=/var/lib/cobrario-staging
test "$(id -u)" = 0
test -f recipient.pem
openssl x509 -in recipient.pem -noout -checkend 604800
if test -f "$base/recipient.pem"; then cmp recipient.pem "$base/recipient.pem"; fi
install -d -m 700 "$base" "$base/archives"
install -m 600 recipient.pem "$base/recipient.pem"
for job in health backup; do
  install -Z -m 700 "ops/$job.sh" "/usr/local/sbin/cobrario-staging-$job"
  when='*-*-* *:0/5:00'
  if test "$job" = backup; then when='*-*-* 04:10:00 UTC'; fi
  unit="/etc/systemd/system/cobrario-staging-$job"
  cat > "$unit.service" <<SERVICE
[Unit]
Description=Cobrario staging $job
After=docker.service network-online.target
[Service]
Type=oneshot
ExecStart=/usr/local/sbin/cobrario-staging-$job
UMask=0077
PrivateTmp=yes
ProtectHome=yes
NoNewPrivileges=yes
TimeoutStartSec=180
SERVICE
  cat > "$unit.timer" <<TIMER
[Unit]
Description=Cobrario staging $job
[Timer]
OnCalendar=$when
Persistent=true
[Install]
WantedBy=timers.target
TIMER
  chmod 644 "$unit.service" "$unit.timer"
done
systemctl daemon-reload
systemctl start cobrario-staging-backup.service
systemctl start cobrario-staging-health.service
systemctl enable --now cobrario-staging-{backup,health}.timer
systemctl list-timers 'cobrario-staging-*' --no-pager
