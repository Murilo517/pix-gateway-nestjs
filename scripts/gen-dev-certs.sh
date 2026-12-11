#!/usr/bin/env bash
# Generates a throwaway CA, a server certificate for the mock PSP and a client
# certificate for the gateway (mTLS). Development and tests only.
set -euo pipefail
OUT="${1:-certs}"
mkdir -p "$OUT"
cd "$OUT"
if [[ -f ca.crt && -f server.crt && -f client.crt ]]; then exit 0; fi

openssl req -x509 -newkey rsa:2048 -nodes -days 825 -subj "/CN=pix-gateway dev CA" \
  -keyout ca.key -out ca.crt 2>/dev/null

openssl req -newkey rsa:2048 -nodes -subj "/CN=localhost" -keyout server.key -out server.csr 2>/dev/null
printf "subjectAltName=DNS:localhost,IP:127.0.0.1\nextendedKeyUsage=serverAuth\n" > server.ext
openssl x509 -req -in server.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 \
  -extfile server.ext -out server.crt 2>/dev/null

openssl req -newkey rsa:2048 -nodes -subj "/CN=pix-gateway client" -keyout client.key -out client.csr 2>/dev/null
printf "extendedKeyUsage=clientAuth\n" > client.ext
openssl x509 -req -in client.csr -CA ca.crt -CAkey ca.key -CAcreateserial -days 825 \
  -extfile client.ext -out client.crt 2>/dev/null

rm -f ./*.csr ./*.ext ./*.srl
echo "Dev certificates written to $(pwd)"
