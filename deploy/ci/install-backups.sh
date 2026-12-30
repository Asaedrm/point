#!/usr/bin/env bash
# Opt in on a provisioned Linux host, after reviewing storage and off-host replication.
set -euo pipefail
umask 077
[[ $EUID == 0 && $# == 1 && ($1 == production || $1 == staging) ]] || exit 2
channel=$1
receiver=/etc/cobrario/$channel/receive.py
name=cobrario-$channel-db
units=/etc/systemd/system
cmp deploy/ci/receive.py "$receiver"
test -s "/srv/cobrario/$channel/current.json"
for file in "$units/$name"-{scheduled,check}.{service,timer}; do
  [[ ! -e $file && ! -L $file ]] || { echo "Ya existe $file" >&2; exit 1; }
done
# A successful rehearsal is required before enabling unattended jobs.
for job in scheduled check; do
  /usr/bin/python3 -I -B "$receiver" "$channel" "$job"
done
set -C
for job in scheduled check; do
  minute=10
  if [[ $job == check ]]; then minute=40; fi
  unit=$units/$name-$job
  cat > "$unit.service" <<SERVICE
[Unit]
Description=Cobrario $channel database $job
After=docker.service
[Service]
Type=oneshot
ExecStart=/usr/bin/python3 -I -B $receiver $channel $job
UMask=0077
PrivateTmp=yes
NoNewPrivileges=yes
TimeoutStartSec=20min
SERVICE
  cat > "$unit.timer" <<TIMER
[Unit]
Description=Cobrario $channel database $job
[Timer]
OnCalendar=*-*-* *:$minute:00 UTC
Persistent=true
[Install]
WantedBy=timers.target
TIMER
  chmod 0644 "$unit.service" "$unit.timer"
done
systemctl daemon-reload
systemctl enable --now "$name"-{scheduled,check}.timer
