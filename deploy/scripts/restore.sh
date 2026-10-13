#!/bin/sh
# Restores a backup into a NEW database, so the live one is untouched until you switch.
#   docker compose run --rm --entrypoint /bin/sh backup /scripts/restore.sh /backups/africart-XXXX.dump africart_restore
set -eu
file="$1"
target="${2:-africart_restore}"
createdb "$target"
pg_restore --no-owner --dbname="$target" --exit-on-error "$file"
psql -d "$target" -c "SELECT count(*) AS orders FROM orders;" -c "SELECT max(id) AS last_audit_row FROM audit_logs;"
echo "Restored into database \"$target\". Check it, then point DATABASE_URL at it (or rename databases)."
