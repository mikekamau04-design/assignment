#!/bin/sh
# Creates (once) a private CA and a TLS certificate for the "db" service, so the API
# talks to PostgreSQL encrypted and verifies who it is talking to (DB_SSL=true).
set -eu
if [ -f /certs/server.crt ]; then
  echo "Database certificates already exist."
  exit 0
fi
apk add --no-cache openssl >/dev/null
cd /certs
openssl req -x509 -newkey rsa:3072 -nodes -days 3650 -subj "/CN=AfriCart internal CA" \
  -keyout ca.key -out ca.crt 2>/dev/null
openssl req -newkey rsa:3072 -nodes -subj "/CN=db" -keyout server.key -out server.csr 2>/dev/null
printf "subjectAltName=DNS:db\nextendedKeyUsage=serverAuth\n" > ext.cnf
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 3650 \
  -extfile ext.cnf -out server.crt 2>/dev/null
rm -f server.csr ext.cnf ca.srl
# PostgreSQL (uid 999 in the image) must own its key and nobody else may read it.
chown 999:999 server.key server.crt
chmod 600 server.key ca.key
chmod 644 server.crt ca.crt
echo "Database certificates created."
