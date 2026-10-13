#!/bin/sh
# Dumps the database every night at about 02:00 Nairobi time (23:00 UTC) and keeps
# BACKUP_KEEP_DAYS days. Restore: deploy/scripts/restore.sh (see PHASE-18.md).
set -eu
backup() {
  file="/backups/africart-$(date -u +%Y%m%dT%H%M%SZ).dump"
  pg_dump --format=custom --compress=9 --no-owner --file="$file.partial" && mv "$file.partial" "$file"
  echo "Backup written: $file ($(du -h "$file" | cut -f1))"
  find /backups -name 'africart-*.dump' -mtime +"$BACKUP_KEEP_DAYS" -delete
}
backup # one at start-up, so a fresh server is never without a backup
while true; do
  now=$(date -u +%s)
  next=$(date -u -d "$(date -u +%Y-%m-%d) 23:00:00" +%s 2>/dev/null || echo $((now + 86400)))
  [ "$next" -le "$now" ] && next=$((next + 86400))
  sleep $((next - now))
  backup || echo "Backup FAILED at $(date -u)" >&2
done
